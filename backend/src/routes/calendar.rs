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
// Bounded: malformed requests are refused before they count; each caller (by
// IP, held only in memory for the current minute, never stored or logged)
// gets a few calls a minute, everyone together a global cap; each call to
// Google has a timeout. Every answer, refusals included, is `no-store`, and
// none echoes what the caller sent.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::{
    extract::{rejection::JsonRejection, State},
    http::{
        header::{CACHE_CONTROL, PRAGMA},
        HeaderMap,
    },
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
/// For everyone together. An active extension refreshes about once an hour.
const CALLS_PER_MINUTE: u32 = 600;
/// For one caller: a sign-in is one call, a refresh one an hour, so a few a
/// minute leaves room for several devices behind one address.
const CALLS_PER_CALLER_PER_MINUTE: u32 = 20;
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

/// Every answer of the route, refusals too: `no-store`, since a success
/// carries credentials and a refusal is about them.
pub async fn token(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: std::result::Result<Json<TokenRequest>, JsonRejection>,
) -> Response {
    no_store(exchange(state, &headers, body).await)
}

async fn exchange(
    state: AppState,
    headers: &HeaderMap,
    body: std::result::Result<Json<TokenRequest>, JsonRejection>,
) -> Result<Response> {
    // A fixed message: axum's own would echo parts of what was sent.
    let Json(body) = body.map_err(|_| AppError::BadRequest("invalid token request".into()))?;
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

    let admitted = {
        static LIMITS: Mutex<Option<Limits>> = Mutex::new(None);
        let mut limits = LIMITS.lock().unwrap_or_else(|e| e.into_inner());
        limits
            .get_or_insert_with(|| Limits::new(Instant::now()))
            .admit(caller_ip(headers), Instant::now())
    };
    if !admitted {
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
        return Ok(Json(passed(&answer)).into_response());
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

/// The caller's address as Railway's edge saw it: `X-Real-IP`, which it
/// sets, or else the last `X-Forwarded-For` entry, the one the proxy appended
/// (earlier entries, in any of the header's lines, are whatever the caller
/// claimed).
fn caller_ip(headers: &HeaderMap) -> Option<IpAddr> {
    let real = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse().ok());
    real.or_else(|| {
        headers
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .next_back()?
            .trim()
            .parse()
            .ok()
    })
}

/// One minute of calls, in memory only: in total and per caller. A caller's
/// address is recorded only when its call is admitted, so the map holds at
/// most CALLS_PER_MINUTE entries. They are dropped by the first call after
/// the minute ends (with no more calls they wait in memory until then, or
/// until a restart); nothing is stored or logged. Calls with no address to go
/// by (none in production, where Railway sets one; local development) share a
/// single caller's allowance rather than escaping it.
struct Limits {
    started: Instant,
    total: u32,
    callers: HashMap<Option<IpAddr>, u32>,
}

impl Limits {
    fn new(now: Instant) -> Self {
        Self {
            started: now,
            total: 0,
            callers: HashMap::new(),
        }
    }

    fn admit(&mut self, caller: Option<IpAddr>, now: Instant) -> bool {
        if now.duration_since(self.started) >= Duration::from_secs(60) {
            *self = Self::new(now);
        }
        if self.total >= CALLS_PER_MINUTE {
            return false;
        }
        if self.callers.get(&caller).copied().unwrap_or(0) >= CALLS_PER_CALLER_PER_MINUTE {
            return false;
        }
        *self.callers.entry(caller).or_insert(0) += 1;
        self.total += 1;
        true
    }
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
    fn the_caller_is_who_the_proxy_saw() {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-for", "6.6.6.6, 203.0.113.7".parse().unwrap());
        assert_eq!(caller_ip(&h), Some("203.0.113.7".parse().unwrap()));
        // Over several lines, the proxy's entry is still the last one.
        h.append("x-forwarded-for", "203.0.113.8".parse().unwrap());
        assert_eq!(caller_ip(&h), Some("203.0.113.8".parse().unwrap()));
        h.remove("x-forwarded-for");
        h.insert("x-forwarded-for", "nonsense".parse().unwrap());
        assert_eq!(caller_ip(&h), None);
        assert_eq!(caller_ip(&HeaderMap::new()), None);
        h.insert("x-real-ip", "192.0.2.4".parse().unwrap());
        assert_eq!(caller_ip(&h), Some("192.0.2.4".parse().unwrap()));
    }

    #[test]
    fn each_caller_has_its_own_minute() {
        let t = Instant::now();
        let mut limits = Limits::new(t);
        let a: IpAddr = "203.0.113.7".parse().unwrap();
        let b: IpAddr = "198.51.100.1".parse().unwrap();
        for _ in 0..CALLS_PER_CALLER_PER_MINUTE {
            assert!(limits.admit(Some(a), t));
        }
        assert!(!limits.admit(Some(a), t));
        // Another caller isn't held back by the first.
        assert!(limits.admit(Some(b), t));
        // A new minute forgets everyone.
        assert!(limits.admit(Some(a), t + Duration::from_secs(61)));
        assert_eq!(limits.callers.len(), 1);
    }

    #[test]
    fn the_global_cap_holds_and_refused_callers_leave_no_trace() {
        let t = Instant::now();
        let mut limits = Limits::new(t);
        // Many callers, each within its own allowance, until the total runs out.
        for i in 0..CALLS_PER_MINUTE {
            let ip = IpAddr::from([10, 0, (i / 256) as u8, (i % 256) as u8]);
            assert!(limits.admit(Some(ip), t));
        }
        // Refused by the global cap: its address isn't recorded.
        let late: IpAddr = "203.0.113.9".parse().unwrap();
        assert!(!limits.admit(Some(late), t));
        assert!(!limits.callers.contains_key(&Some(late)));
        assert_eq!(limits.callers.len(), CALLS_PER_MINUTE as usize);
        assert!(limits.admit(Some(late), t + Duration::from_secs(61)));
    }

    #[test]
    fn calls_with_no_address_share_one_allowance() {
        let t = Instant::now();
        let mut limits = Limits::new(t);
        for _ in 0..CALLS_PER_CALLER_PER_MINUTE {
            assert!(limits.admit(None, t));
        }
        assert!(!limits.admit(None, t));
    }
}
