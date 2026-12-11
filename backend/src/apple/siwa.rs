//! Sign in with Apple token revocation.
//!
//! Apple requires an app offering Sign in with Apple to revoke the user's
//! tokens when they delete their account; otherwise the app stays listed under
//! Settings → Apple ID → Sign in with Apple as if the account still existed.
//!
//! The app cannot hold a refresh token (the login itself goes through
//! Supabase), so at deletion it asks Apple for a fresh authorization code and
//! sends it here. This exchanges the code for a refresh token and revokes it.
//! Both calls authenticate with a client secret: a short-lived ES256 JWT signed
//! with the team's Sign in with Apple key.

use anyhow::{anyhow, Context, Result};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::{Deserialize, Serialize};

const APPLE_AUDIENCE: &str = "https://appleid.apple.com";
const TOKEN_URL: &str = "https://appleid.apple.com/auth/token";
const REVOKE_URL: &str = "https://appleid.apple.com/auth/revoke";

/// Credentials for the Sign in with Apple REST API.
#[derive(Clone, Debug)]
pub struct SiwaConfig {
    pub team_id: String,
    pub key_id: String,
    /// The `.p8` contents (PEM). Railway variables keep newlines only when
    /// pasted as such, so `\n` escapes are accepted too.
    pub private_key: String,
    /// The app's bundle id: native sign-in issues tokens to it.
    pub client_id: String,
}

#[derive(Serialize)]
struct ClientSecretClaims<'a> {
    iss: &'a str,
    iat: i64,
    exp: i64,
    aud: &'a str,
    sub: &'a str,
}

#[derive(Deserialize)]
struct TokenResponse {
    refresh_token: Option<String>,
    access_token: Option<String>,
    id_token: Option<String>,
}

/// Apple authorization codes are short opaque strings (`c` + hex segments
/// joined by dots). Anything else is refused before Apple is contacted.
pub fn looks_like_authorization_code(code: &str) -> bool {
    (16..=512).contains(&code.len())
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

/// The `sub` claim of the id_token Apple returned from the token endpoint.
/// Not signature-checked: it comes straight from Apple over TLS in the
/// response to our own authenticated request, so there is nothing to forge.
fn id_token_subject(id_token: &str) -> Option<String> {
    use base64::Engine;
    let payload = id_token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    let claims: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    claims["sub"].as_str().map(str::to_owned)
}

fn client_secret(cfg: &SiwaConfig) -> Result<String> {
    let now = chrono::Utc::now().timestamp();
    let mut header = Header::new(Algorithm::ES256);
    header.kid = Some(cfg.key_id.clone());
    let pem = cfg.private_key.replace("\\n", "\n");
    let key = EncodingKey::from_ec_pem(pem.as_bytes()).context("invalid Sign in with Apple key")?;
    let claims = ClientSecretClaims {
        iss: &cfg.team_id,
        iat: now,
        exp: now + 300,
        aud: APPLE_AUDIENCE,
        sub: &cfg.client_id,
    };
    encode(&header, &claims, &key).context("signing the Sign in with Apple client secret")
}

/// Exchanges `authorization_code` and revokes the resulting token — only if
/// the code belongs to `expected_subject`, the Apple user linked to the
/// account being deleted. A device signed into another Apple ID would hand us
/// a code for that one; revoking it would leave the real authorization behind.
pub async fn revoke(
    http: &reqwest::Client,
    cfg: &SiwaConfig,
    authorization_code: &str,
    expected_subject: &str,
) -> Result<()> {
    let secret = client_secret(cfg)?;

    let resp = http
        .post(TOKEN_URL)
        .form(&[
            ("client_id", cfg.client_id.as_str()),
            ("client_secret", secret.as_str()),
            ("code", authorization_code),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await
        .context("Apple token exchange request")?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(anyhow!("Apple token exchange failed ({status}): {body}"));
    }
    let tokens: TokenResponse = resp.json().await.context("Apple token response")?;

    let subject = tokens
        .id_token
        .as_deref()
        .and_then(id_token_subject)
        .ok_or_else(|| anyhow!("Apple token exchange returned no usable id_token"))?;
    if subject != expected_subject {
        return Err(anyhow!(
            "Apple authorization belongs to a different Apple ID than the account"
        ));
    }

    // The refresh token is the one that matters (revoking it ends the
    // authorization); the access token is a fallback for a code exchange that
    // somehow returned none.
    let (token, hint) = match (tokens.refresh_token, tokens.access_token) {
        (Some(t), _) => (t, "refresh_token"),
        (None, Some(t)) => (t, "access_token"),
        (None, None) => return Err(anyhow!("Apple token exchange returned no token")),
    };

    let resp = http
        .post(REVOKE_URL)
        .form(&[
            ("client_id", cfg.client_id.as_str()),
            ("client_secret", secret.as_str()),
            ("token", token.as_str()),
            ("token_type_hint", hint),
        ])
        .send()
        .await
        .context("Apple revoke request")?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(anyhow!("Apple revoke failed ({status}): {body}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // A throwaway P-256 key, generated for this test only.
    const TEST_KEY: &str = "-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgiaDUsGCzpPvyFIHO
12VJg3p+NKSN8QlJW9+BmF9e27ChRANCAATHMPLgLonIKp5elkXupBlLxeHm7UBI
0F0ic2mFOIU/q8OSZI38GnLliV9Llr4dd7Ijmta0/wnY1cvhlFX5oXT0
-----END PRIVATE KEY-----";

    #[test]
    fn client_secret_carries_the_kid_and_apple_audience() {
        let cfg = SiwaConfig {
            team_id: "TEAM123456".into(),
            key_id: "KEY1234567".into(),
            private_key: TEST_KEY.replace('\n', "\\n"),
            client_id: "com.pomodoso.app".into(),
        };
        let jwt = client_secret(&cfg).expect("signs");
        let header = jsonwebtoken::decode_header(&jwt).expect("header");
        assert_eq!(header.alg, Algorithm::ES256);
        assert_eq!(header.kid.as_deref(), Some("KEY1234567"));
        let payload = jwt.split('.').nth(1).unwrap();
        use base64::Engine;
        let claims: serde_json::Value = serde_json::from_slice(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(payload)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(claims["aud"], APPLE_AUDIENCE);
        assert_eq!(claims["iss"], "TEAM123456");
        assert_eq!(claims["sub"], "com.pomodoso.app");
    }

    #[test]
    fn authorization_code_shape() {
        assert!(looks_like_authorization_code(
            "c1a2b3c4d5e6f7.0.abcd.Ef12_GH-34ij56kl78"
        ));
        assert!(!looks_like_authorization_code("x"));
        assert!(!looks_like_authorization_code("not a code; drop table"));
        assert!(!looks_like_authorization_code(&"a".repeat(600)));
    }

    #[test]
    fn reads_the_subject_from_an_id_token() {
        use base64::Engine;
        let enc = |v: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(v);
        let token = format!(
            "{}.{}.sig",
            enc(r#"{"alg":"RS256"}"#),
            enc(r#"{"sub":"001234.abc.5678"}"#)
        );
        assert_eq!(id_token_subject(&token).as_deref(), Some("001234.abc.5678"));
        assert_eq!(id_token_subject("garbage"), None);
    }
}
