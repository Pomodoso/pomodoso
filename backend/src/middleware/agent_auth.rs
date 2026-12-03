use axum::{extract::FromRequestParts, http::request::Parts};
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
        let secret = token.strip_prefix("pmd_").ok_or(AppError::Unauthorized)?;
        if secret.len() != 64 || !secret.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(AppError::Unauthorized);
        }
        let row = sqlx::query!(
            r#"SELECT a.id, a.user_id, a.scopes, COALESCE(s.plan, 'free') AS "plan!",
                      s.feature_overrides
               FROM agent a LEFT JOIN subscription s ON s.user_id = a.user_id
               WHERE a.token_hash = $1 AND a.revoked_at IS NULL"#,
            &hash(token),
        )
        .fetch_optional(&state.pool)
        .await?
        .ok_or(AppError::Unauthorized)?;
        let features = EntitlementFeatures::resolve(&row.plan, row.feature_overrides.as_ref());
        if !features.agents {
            return Err(AppError::Forbidden);
        }
        Ok(Self {
            id: row.id,
            user_id: row.user_id,
            scopes: row.scopes,
            uses_per_day: features.agent_uses_per_day,
        })
    }
}
