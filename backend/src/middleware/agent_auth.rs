use axum::{extract::FromRequestParts, http::request::Parts};
use jsonwebtoken::{
    decode, decode_header,
    jwk::{JwkSet, KeyAlgorithm},
    Algorithm, DecodingKey, Validation,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    models::EntitlementFeatures,
    AppState,
};

/// Agent credentials are not Supabase user credentials. Only the dedicated
/// agent API uses this extractor, never `/sync`, account management or billing.
pub struct AgentAuth {
    pub id: Uuid,
    pub user_id: Uuid,
    pub scopes: Vec<String>,
    pub uses_per_day: Option<i32>,
}

pub(crate) fn hash(value: &str) -> Vec<u8> {
    Sha256::digest(value.as_bytes()).to_vec()
}

/// Maximum clock lead allowed for the issuer's whole-second `iat` claim.
pub(crate) const OAUTH_IAT_CLOCK_SKEW: i64 = 5;

#[derive(Deserialize)]
struct OAuthAgentClaims {
    sub: Uuid,
    client_id: Uuid,
    role: String,
    iat: u64,
}

fn oauth_binding(
    token: &str,
    jwks: &JwkSet,
    issuer: &str,
    audience: &str,
) -> Result<(Uuid, Uuid, i64)> {
    if token.len() > 8192 {
        return Err(AppError::Unauthorized);
    }
    let header = decode_header(token).map_err(|_| AppError::Unauthorized)?;
    let expected_key_algorithm = match header.alg {
        Algorithm::ES256 => KeyAlgorithm::ES256,
        Algorithm::RS256 => KeyAlgorithm::RS256,
        _ => return Err(AppError::Unauthorized),
    };
    let jwk = header
        .kid
        .as_deref()
        .and_then(|kid| jwks.find(kid))
        .ok_or(AppError::Unauthorized)?;
    if jwk
        .common
        .key_algorithm
        .is_some_and(|algorithm| algorithm != expected_key_algorithm)
    {
        return Err(AppError::Unauthorized);
    }
    let key = DecodingKey::from_jwk(jwk).map_err(|_| AppError::Unauthorized)?;
    let mut validation = Validation::new(header.alg);
    validation.set_required_spec_claims(&["sub", "iss", "aud", "exp"]);
    validation.set_issuer(&[issuer]);
    validation.set_audience(&[audience]);
    validation.validate_nbf = true;
    validation.leeway = 0;
    let claims = decode::<OAuthAgentClaims>(token, &key, &validation)
        .map_err(|_| AppError::Unauthorized)?
        .claims;
    if claims.role != "authenticated"
        || claims.iat > (chrono::Utc::now().timestamp() + OAUTH_IAT_CLOCK_SKEW) as u64
        || claims.sub.is_nil()
        || claims.client_id.is_nil()
    {
        return Err(AppError::Unauthorized);
    }
    Ok((claims.sub, claims.client_id, claims.iat as i64))
}

impl FromRequestParts<AppState> for AgentAuth {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self> {
        if !state.config.agents_enabled {
            return Err(AppError::NotFound);
        }
        let token = parts
            .headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .ok_or(AppError::Unauthorized)?;
        let (token_hash, owner, client, issued) = if let Some(secret) = token.strip_prefix("pmd_") {
            if secret.len() != 64 || !secret.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(AppError::Unauthorized);
            }
            (Some(hash(token)), None, None, None)
        } else {
            let audience = state
                .config
                .agents_oauth_audience
                .as_deref()
                .ok_or(AppError::Unauthorized)?;
            let issuer = format!(
                "{}/auth/v1",
                state.config.supabase_url.trim_end_matches('/')
            );
            let (owner, client, issued) = oauth_binding(token, &state.jwks, &issuer, audience)?;
            if !state.config.oauth_agent_available_for(owner, client) {
                return Err(AppError::Unauthorized);
            }
            (None, Some(owner), Some(client), Some(issued))
        };
        let row = sqlx::query!(
            r#"SELECT a.id, a.user_id, a.scopes, COALESCE(s.plan, 'free') AS "plan!",
                      s.feature_overrides,
                      (a.last_used_at IS NULL OR a.last_used_at <= now() - interval '5 minutes') AS "record_use!"
               FROM agent a LEFT JOIN subscription s ON s.user_id = a.user_id
               WHERE a.revoked_at IS NULL AND (a.token_hash = $1 OR (a.user_id = $2 AND a.oauth_client_id = $3 AND a.oauth_token_min_iat <= $4))"#,
            token_hash.as_deref(), owner, client, issued,
        )
        .fetch_optional(&state.pool)
        .await?
        .ok_or(AppError::Unauthorized)?;
        if !state.config.agents_available_for(row.user_id) {
            return Err(AppError::Unauthorized);
        }
        let features = EntitlementFeatures::resolve(&row.plan, row.feature_overrides.as_ref());
        if !features.agents {
            return Err(AppError::Forbidden);
        }
        // Record successful authentication, not tool contents or metered uses.
        // Recheck the cutoff in the update for concurrent requests.
        if row.record_use {
            sqlx::query!(
                "UPDATE agent SET last_used_at = now() WHERE id = $1 AND revoked_at IS NULL
                 AND (last_used_at IS NULL OR last_used_at <= now() - interval '5 minutes')",
                row.id,
            )
            .execute(&state.pool)
            .await?;
        }
        Ok(Self {
            id: row.id,
            user_id: row.user_id,
            scopes: row.scopes,
            uses_per_day: features.agent_uses_per_day,
        })
    }
}

#[cfg(test)]
pub(crate) mod fixture {
    use super::*;
    use jsonwebtoken::{encode, EncodingKey, Header};
    use serde_json::{json, Value};

    pub const AUDIENCE: &str = "https://mcp.example.invalid/mcp";
    pub const ISSUER: &str = "http://unused.invalid/auth/v1";

    pub fn jwks() -> JwkSet {
        serde_json::from_value(json!({"keys":[{
            "alg":"ES256", "kid":"mcp-fixture", "kty":"EC", "crv":"P-256",
            "x":"Bw_V9q95nabcHrDMs-BOzJy34zoUi3_iQZBoUzHpKYA", "y":"8VnJXfhF3GsoL2zcblnuJqbdm-GSWot6uXoiHujmuo4"
        }]})).unwrap()
    }

    pub fn claims(sub: Uuid, client: Uuid) -> Value {
        let now = chrono::Utc::now().timestamp();
        json!({"sub":sub, "client_id":client, "iss":ISSUER, "aud":AUDIENCE, "role":"authenticated", "iat":now, "exp":now + 60})
    }

    pub fn sign(claims: &Value) -> String {
        // Generated test fixture; never a deployment signing key.
        let ec = b"-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgI1z0cX9jWNXhsU/Q\n911dKGV2y1fMZMq/XvZUIwUlN0OhRANCAAQHD9X2r3mdptwesMyz4E7MnLfjOhSL\nf+JBkGhTMekpgPFZyV34RdxrKC9s3G5Z7iam3ZvhklqLerl6Ih7o5rqO\n-----END PRIVATE KEY-----";
        let mut header = Header::new(Algorithm::ES256);
        header.kid = Some("mcp-fixture".into());
        encode(&header, claims, &EncodingKey::from_ec_pem(ec).unwrap()).unwrap()
    }

    #[test]
    fn oauth_agent_requires_asymmetric_signature_and_resource_bound_claims() {
        let user = Uuid::new_v4();
        let client = Uuid::new_v4();
        let jwks = jwks();
        let correct = claims(user, client);
        assert_eq!(
            oauth_binding(&sign(&correct), &jwks, ISSUER, AUDIENCE).unwrap(),
            (user, client, correct["iat"].as_i64().unwrap())
        );
        let now = chrono::Utc::now().timestamp();
        for (claim, value) in [
            ("iss", json!("https://other.invalid/auth/v1")),
            ("aud", json!("authenticated")),
            ("client_id", Value::Null),
            ("role", json!("service_role")),
            ("exp", json!(now - 10)),
            ("iat", json!(now + 600)),
            ("nbf", json!(now + 600)),
        ] {
            let mut altered = correct.clone();
            altered[claim] = value;
            assert!(
                oauth_binding(&sign(&altered), &jwks, ISSUER, AUDIENCE).is_err(),
                "{claim}"
            );
        }
        let hs = encode(
            &Header::default(),
            &correct,
            &EncodingKey::from_secret(b"fixture-secret"),
        )
        .unwrap();
        assert!(oauth_binding(&hs, &jwks, ISSUER, AUDIENCE).is_err());
    }
}
