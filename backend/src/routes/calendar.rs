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
// reaches a log line, and Google's answer goes back as it came. A caller
// needs a code or a refresh token Google issued to Pomodoso's client, which
// only exists after a user consented, so the route grants nothing on its
// own. A global cap bounds what it can cost us at Google.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::{
    error::{AppError, Result},
    AppState,
};

const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
/// Google's codes and refresh tokens are a few hundred characters at most.
const MAX_TOKEN_CHARS: usize = 2048;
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
    AuthorizationCode { code: String, redirect_uri: String },
    RefreshToken { refresh_token: String },
}

pub async fn token(
    State(state): State<AppState>,
    Json(body): Json<TokenRequest>,
) -> Result<Json<Value>> {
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

    let (Some(client_id), Some(client_secret)) = (
        state.config.google_calendar_client_id.as_deref(),
        state.config.google_calendar_client_secret.as_deref(),
    ) else {
        return Err(AppError::Internal(anyhow::anyhow!(
            "GOOGLE_CALENDAR_CLIENT_ID / GOOGLE_CALENDAR_CLIENT_SECRET not set"
        )));
    };

    let form = google_form(&body, client_id, client_secret)?;
    let resp = state
        .http
        .post(GOOGLE_TOKEN_URL)
        .form(&form)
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
        AppError::Internal(anyhow::anyhow!("google token answer not JSON ({status})"))
    })?;

    if status.is_success() {
        return Ok(Json(passed(&answer)));
    }
    // invalid_grant (a revoked or expired refresh token, a used code) and the
    // like: the client's to fix, by connecting again. Google's own words.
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
) -> Result<Vec<(&'static str, &'a str)>> {
    let mut form = vec![("client_id", client_id), ("client_secret", client_secret)];
    match body {
        TokenRequest::AuthorizationCode { code, redirect_uri } => {
            bounded(code, "code")?;
            // Only the extension's own redirect: this isn't a general proxy
            // for whatever else the client is registered for.
            if !is_extension_redirect(redirect_uri) {
                return Err(AppError::BadRequest("unexpected redirect_uri".into()));
            }
            form.extend([
                ("grant_type", "authorization_code"),
                ("code", code.as_str()),
                ("redirect_uri", redirect_uri.as_str()),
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

/// `https://<extension id>.chromiumapp.org`, with or without the trailing
/// slash: what `chrome.identity.getRedirectURL` makes. An extension id is 32
/// letters from a to p.
fn is_extension_redirect(uri: &str) -> bool {
    let Some(host) = uri
        .strip_prefix("https://")
        .map(|rest| rest.strip_suffix('/').unwrap_or(rest))
        .and_then(|rest| rest.strip_suffix(".chromiumapp.org"))
    else {
        return false;
    };
    host.len() == 32 && host.bytes().all(|b| (b'a'..=b'p').contains(&b))
}

/// "invalid_grant: Bad Request": Google's code, which says what to do, and its words.
fn google_error(answer: &Value) -> String {
    let code = answer["error"].as_str().unwrap_or("google_error");
    let text = match answer["error_description"].as_str() {
        Some(d) => format!("{code}: {d}"),
        None => code.to_owned(),
    };
    text.chars().take(200).collect()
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

    fn parse(v: Value) -> TokenRequest {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn only_the_extensions_own_redirect_is_taken() {
        assert!(is_extension_redirect(EXT));
        assert!(is_extension_redirect(&format!("{EXT}/")));
        assert!(!is_extension_redirect("https://evil.example.com"));
        assert!(!is_extension_redirect(
            "http://kloaflkoffpkpldhaipegeabhhkijhbj.chromiumapp.org"
        ));
        assert!(!is_extension_redirect(
            "https://kloaflkoffpkpldhaipegeabhhkijhbz.chromiumapp.org"
        ));
        assert!(!is_extension_redirect("https://short.chromiumapp.org"));
        assert!(!is_extension_redirect(&format!("{EXT}/path")));
    }

    #[test]
    fn a_code_exchange_carries_the_secret_and_the_redirect() {
        let body = parse(
            json!({ "grant_type": "authorization_code", "code": "4/abc", "redirect_uri": EXT }),
        );
        let form = google_form(&body, "id", "secret").unwrap();
        assert_eq!(
            form,
            vec![
                ("client_id", "id"),
                ("client_secret", "secret"),
                ("grant_type", "authorization_code"),
                ("code", "4/abc"),
                ("redirect_uri", EXT),
            ]
        );
    }

    #[test]
    fn a_refresh_carries_the_secret() {
        let body = parse(json!({ "grant_type": "refresh_token", "refresh_token": "1//r" }));
        let form = google_form(&body, "id", "secret").unwrap();
        assert!(form.contains(&("client_secret", "secret")));
        assert!(form.contains(&("refresh_token", "1//r")));
    }

    #[test]
    fn bad_requests_never_reach_google() {
        let foreign = parse(
            json!({ "grant_type": "authorization_code", "code": "4/abc", "redirect_uri": "https://evil.example.com" }),
        );
        assert!(google_form(&foreign, "id", "secret").is_err());
        let empty = parse(json!({ "grant_type": "refresh_token", "refresh_token": "" }));
        assert!(google_form(&empty, "id", "secret").is_err());
        let huge = parse(
            json!({ "grant_type": "refresh_token", "refresh_token": "x".repeat(MAX_TOKEN_CHARS + 1) }),
        );
        assert!(google_form(&huge, "id", "secret").is_err());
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
    fn googles_refusals_keep_their_code() {
        assert_eq!(
            google_error(&json!({ "error": "invalid_grant", "error_description": "Bad Request" })),
            "invalid_grant: Bad Request"
        );
        assert_eq!(
            google_error(&json!({ "error": "invalid_client" })),
            "invalid_client"
        );
        assert_eq!(google_error(&json!({})), "google_error");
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
