// Google Calendar's OAuth token exchange, done here so the client secret
// never ships inside the extension (Google flags a secret found in a public
// bundle, and the Web Store zip is public). The extension still opens
// Google's consent screen itself and keeps the tokens in its own storage;
// this route only adds the secret to the two calls that need it:
//
// - `authorization_code`: the code from the consent screen → access and
//   refresh tokens.
// - `refresh_token`: a refresh token → a new access token.
//
// Public, like Calendar itself (it works signed out, on the Free plan).
// Nothing is stored and nothing about the tokens is logged: the body never
// reaches a log line, answers carry `Cache-Control: no-store`, and a refusal
// goes back as Google's error code only. A caller needs a code or a refresh
// token Google issued to Pomodoso's client, which only exists after a user
// consented; a code also needs the PKCE verifier of the extension that asked
// for it, and only Pomodoso's own extension ids are accepted as redirects.
// Bounded: malformed requests are refused before they count, a global cap
// limits the calls to Google, and each call has a timeout.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::{
    extract::State,
    http::header::{CACHE_CONTROL, PRAGMA},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::{
    error::{AppError, Result},
    AppState,
};

const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
/// Google's codes and refresh tokens are a few hundred characters at most.
const MAX_TOKEN_CHARS: usize = 2048;
/// The whole request body: two tokens and a redirect fit well within it.
pub const MAX_BODY_BYTES: usize = 8 * 1024;
/// Google answers in well under a second. Past this the call gives up, and
/// the extension tries again on its next sync. Covers reading the answer too.
const GOOGLE_TIMEOUT: Duration = Duration::from_secs(10);
/// For everyone together: no IP is kept, so there's no per-caller limit. An
/// active extension refreshes about once an hour.
const CALLS_PER_MINUTE: u32 = 600;
/// What goes back to the client from Google's answer; `id_token` and
/// anything else Google adds stay here.
const PASSED_FIELDS: &[&str] = &[
    "access_token",
    "expires_in",
    "refresh_token",
    "scope",
    "token_type",
];

#[derive(Deserialize)]
#[serde(tag = "grant_type", rename_all = "snake_case")]
pub enum TokenRequest {
    AuthorizationCode {
        code: String,
        redirect_uri: String,
        /// PKCE (RFC 7636): proves the caller is the extension that started
        /// the sign-in, so a leaked code alone can't be exchanged here.
        code_verifier: String,
    },
    RefreshToken {
        refresh_token: String,
    },
}

pub async fn token(
    State(state): State<AppState>,
    Json(body): Json<TokenRequest>,
) -> Result<Response> {
    let (Some(client_id), Some(client_secret)) = (
        state.config.google_calendar_client_id.as_deref(),
        state.config.google_calendar_client_secret.as_deref(),
    ) else {
        return Err(AppError::Internal(anyhow::anyhow!(
            "GOOGLE_CALENDAR_CLIENT_ID / GOOGLE_CALENDAR_CLIENT_SECRET not set"
        )));
    };
    // Checked before the cap: a malformed request costs nothing and can't use
    // up the calls everyone shares.
    let form = google_form(
        &body,
        client_id,
        client_secret,
        &state.config.calendar_extension_ids,
    )?;

    static WINDOW: Mutex<Option<(Instant, u32)>> = Mutex::new(None);
    let allowed = {
        let mut window = WINDOW.lock().unwrap_or_else(|e| e.into_inner());
        call_allowed(&mut window, Instant::now())
    };
    if !allowed {
        return Err(AppError::TooManyRequests(
            "too many calendar sign-ins; try again in a minute".into(),
        ));
    }

    let resp = state
        .http
        .post(GOOGLE_TOKEN_URL)
        .form(&form)
        .timeout(GOOGLE_TIMEOUT)
        .send()
        .await
        // Without the URL or the body: just that Google couldn't be reached.
        .map_err(|e| {
            AppError::Internal(anyhow::anyhow!(
                "google token endpoint unreachable: {}",
                e.without_url()
            ))
        })?;
    let status = resp.status();
    let answer: Value = resp.json().await.map_err(|_| {
        AppError::Internal(anyhow::anyhow!("google token answer unreadable ({status})"))
    })?;

    if status.is_success() {
        return Ok(no_store(Json(passed(&answer))));
    }
    // invalid_grant (a revoked or expired refresh token, a used code) and the
    // like: the client's to fix, by connecting again. Google's code only.
    if status.is_client_error() {
        return Err(AppError::BadRequest(google_error(&answer)));
    }
    Err(AppError::Internal(anyhow::anyhow!(
        "google token endpoint answered {status}"
    )))
}

/// The form Google's token endpoint takes, after checking what the client sent.
fn google_form<'a>(
    body: &'a TokenRequest,
    client_id: &'a str,
    client_secret: &'a str,
    extension_ids: &[String],
) -> Result<Vec<(&'static str, &'a str)>> {
    let mut form = vec![("client_id", client_id), ("client_secret", client_secret)];
    match body {
        TokenRequest::AuthorizationCode {
            code,
            redirect_uri,
            code_verifier,
        } => {
            bounded(code, "code")?;
            // Only Pomodoso's own extension: this isn't a general proxy for
            // whatever else the client is registered for.
            if !extension_redirect_id(redirect_uri)
                .is_some_and(|id| extension_ids.iter().any(|x| x == id))
            {
                return Err(AppError::BadRequest("unexpected redirect_uri".into()));
            }
            if !is_pkce_verifier(code_verifier) {
                return Err(AppError::BadRequest("invalid code_verifier".into()));
            }
            form.extend([
                ("grant_type", "authorization_code"),
                ("code", code.as_str()),
                ("redirect_uri", redirect_uri.as_str()),
                ("code_verifier", code_verifier.as_str()),
            ]);
        }
        TokenRequest::RefreshToken { refresh_token } => {
            bounded(refresh_token, "refresh_token")?;
            form.extend([
                ("grant_type", "refresh_token"),
                ("refresh_token", refresh_token.as_str()),
            ]);
        }
    }
    Ok(form)
}

fn bounded(value: &str, name: &str) -> Result<()> {
    if value.is_empty() || value.len() > MAX_TOKEN_CHARS {
        return Err(AppError::BadRequest(format!(
            "{name} is missing or too long"
        )));
    }
    Ok(())
}

/// The extension id in `https://<id>.chromiumapp.org` (with or without the
/// trailing slash), what `chrome.identity.getRedirectURL` makes. An extension
/// id is 32 letters from a to p.
fn extension_redirect_id(uri: &str) -> Option<&str> {
    let host = uri
        .strip_prefix("https://")
        .map(|rest| rest.strip_suffix('/').unwrap_or(rest))
        .and_then(|rest| rest.strip_suffix(".chromiumapp.org"))?;
    (host.len() == 32 && host.bytes().all(|b| (b'a'..=b'p').contains(&b))).then_some(host)
}

/// RFC 7636: 43 to 128 characters of A–Z, a–z, 0–9 and `-._~`.
fn is_pkce_verifier(v: &str) -> bool {
    (43..=128).contains(&v.len())
        && v.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~'))
}

/// Tokens are credentials: no cache along the way may keep them.
fn no_store(body: impl IntoResponse) -> Response {
    ([(CACHE_CONTROL, "no-store"), (PRAGMA, "no-cache")], body).into_response()
}

/// Google's error code (`invalid_grant`), which says what to do. Its free
/// text stays here; a code that isn't a plain identifier becomes a generic one.
fn google_error(answer: &Value) -> String {
    answer["error"]
        .as_str()
        .filter(|c| {
            !c.is_empty() && c.len() <= 64 && c.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
        })
        .unwrap_or("google_error")
        .to_owned()
}

fn passed(answer: &Value) -> Value {
    let mut out = Map::new();
    for field in PASSED_FIELDS {
        if let Some(v) = answer.get(*field) {
            out.insert((*field).to_owned(), v.clone());
        }
    }
    Value::Object(out)
}

/// A fixed one-minute window: when it started and how many calls it took.
fn call_allowed(window: &mut Option<(Instant, u32)>, now: Instant) -> bool {
    match window {
        Some((started, count)) if now.duration_since(*started) < Duration::from_secs(60) => {
            if *count >= CALLS_PER_MINUTE {
                return false;
            }
            *count += 1;
            true
        }
        _ => {
            *window = Some((now, 1));
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const EXT: &str = "https://kloaflkoffpkpldhaipegeabhhkijhbj.chromiumapp.org";
    const VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

    fn ids() -> Vec<String> {
        vec!["kloaflkoffpkpldhaipegeabhhkijhbj".into()]
    }

    fn parse(v: Value) -> TokenRequest {
        serde_json::from_value(v).unwrap()
    }

    fn code(redirect: &str, verifier: &str) -> TokenRequest {
        parse(json!({
            "grant_type": "authorization_code",
            "code": "4/abc",
            "redirect_uri": redirect,
            "code_verifier": verifier,
        }))
    }

    #[test]
    fn a_redirect_names_an_extension() {
        assert_eq!(
            extension_redirect_id(EXT),
            Some("kloaflkoffpkpldhaipegeabhhkijhbj")
        );
        assert!(extension_redirect_id(&format!("{EXT}/")).is_some());
        assert!(extension_redirect_id("https://evil.example.com").is_none());
        assert!(
            extension_redirect_id("http://kloaflkoffpkpldhaipegeabhhkijhbj.chromiumapp.org")
                .is_none()
        );
        assert!(
            extension_redirect_id("https://kloaflkoffpkpldhaipegeabhhkijhbz.chromiumapp.org")
                .is_none()
        );
        assert!(extension_redirect_id("https://short.chromiumapp.org").is_none());
        assert!(extension_redirect_id(&format!("{EXT}/path")).is_none());
    }

    #[test]
    fn a_code_exchange_carries_the_secret_the_redirect_and_the_verifier() {
        let body = code(EXT, VERIFIER);
        let form = google_form(&body, "id", "secret", &ids()).unwrap();
        assert_eq!(
            form,
            vec![
                ("client_id", "id"),
                ("client_secret", "secret"),
                ("grant_type", "authorization_code"),
                ("code", "4/abc"),
                ("redirect_uri", EXT),
                ("code_verifier", VERIFIER),
            ]
        );
    }

    #[test]
    fn a_refresh_carries_the_secret() {
        let body = parse(json!({ "grant_type": "refresh_token", "refresh_token": "1//r" }));
        let form = google_form(&body, "id", "secret", &ids()).unwrap();
        assert!(form.contains(&("client_secret", "secret")));
        assert!(form.contains(&("refresh_token", "1//r")));
    }

    #[test]
    fn bad_requests_never_reach_google() {
        let refused = |body: &TokenRequest| google_form(body, "id", "secret", &ids()).is_err();
        // Another site, or an extension that isn't Pomodoso.
        assert!(refused(&code("https://evil.example.com", VERIFIER)));
        assert!(refused(&code(
            "https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.chromiumapp.org",
            VERIFIER
        )));
        // No PKCE, or a malformed verifier.
        assert!(serde_json::from_value::<TokenRequest>(json!({
            "grant_type": "authorization_code", "code": "4/abc", "redirect_uri": EXT
        }))
        .is_err());
        assert!(refused(&code(EXT, "short")));
        assert!(refused(&code(EXT, &format!("{VERIFIER}!"))));
        // Empty or oversized tokens, unknown grants.
        assert!(refused(&parse(
            json!({ "grant_type": "refresh_token", "refresh_token": "" })
        )));
        assert!(refused(&parse(
            json!({ "grant_type": "refresh_token", "refresh_token": "x".repeat(MAX_TOKEN_CHARS + 1) })
        )));
        assert!(
            serde_json::from_value::<TokenRequest>(json!({ "grant_type": "password" })).is_err()
        );
    }

    #[test]
    fn only_the_tokens_go_back() {
        let answer = json!({ "access_token": "a", "expires_in": 3599, "refresh_token": "r", "id_token": "jwt", "token_type": "Bearer" });
        assert_eq!(
            passed(&answer),
            json!({ "access_token": "a", "expires_in": 3599, "refresh_token": "r", "token_type": "Bearer" })
        );
    }

    #[test]
    fn a_refusal_carries_googles_code_only() {
        assert_eq!(
            google_error(
                &json!({ "error": "invalid_grant", "error_description": "Token has been expired or revoked." })
            ),
            "invalid_grant"
        );
        assert_eq!(
            google_error(&json!({ "error": "<script>" })),
            "google_error"
        );
        assert_eq!(google_error(&json!({})), "google_error");
    }

    #[test]
    fn token_answers_are_never_cached() {
        let r = no_store(Json(json!({})));
        assert_eq!(r.headers()[CACHE_CONTROL], "no-store");
        assert_eq!(r.headers()[PRAGMA], "no-cache");
    }

    #[test]
    fn the_window_caps_calls_per_minute() {
        let mut window = None;
        let t = Instant::now();
        for _ in 0..CALLS_PER_MINUTE {
            assert!(call_allowed(&mut window, t));
        }
        assert!(!call_allowed(&mut window, t));
        assert!(call_allowed(&mut window, t + Duration::from_secs(61)));
    }
}
