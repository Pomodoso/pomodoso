use std::{
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    Extension, Json,
};
use reqwest::Url;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::{agent_auth::OAUTH_IAT_CLOCK_SKEW, auth::AuthUser},
    AppState,
};

use super::{agent_sync, limit, private_json, valid_scopes};

static PROVIDER: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("OAuth provider client")
});
static WINDOW: Mutex<Option<(Instant, u32)>> = Mutex::new(None);

#[derive(Deserialize)]
struct ProviderDetails {
    authorization_id: String,
    client: ProviderClient,
    user: ProviderUser,
    redirect_uri: String,
    scope: String,
}

#[derive(Deserialize)]
struct ProviderClient {
    id: Uuid,
    name: String,
}
#[derive(Deserialize)]
struct ProviderUser {
    id: Uuid,
}

#[derive(Deserialize, Serialize)]
struct Redirect {
    redirect_url: String,
}

#[derive(Serialize)]
struct Preview {
    client_id: Uuid,
    client_name: String,
    redirect_uri: String,
    identity_scope: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Approve {
    agent_id: Uuid,
    client_id: Uuid,
    scopes: Vec<String>,
    consent_to_sync: bool,
    /// The approving browser's IANA timezone (see `remember_timezone`).
    #[serde(default)]
    timezone: Option<String>,
}

fn unavailable() -> AppError {
    AppError::Internal(anyhow::anyhow!(
        "OAuth provider unavailable or unexpected response"
    ))
}

fn provider_request(
    state: &AppState,
    headers: &HeaderMap,
    id: &str,
    action: Option<&'static str>,
) -> Result<reqwest::RequestBuilder> {
    // Managed Supabase uses opaque URL-safe identifiers, not OAuth client UUIDs.
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        || state.config.agents_oauth_audience.is_none()
    {
        return Err(AppError::NotFound);
    }
    let anon_key = state
        .config
        .agents_oauth_anon_key
        .as_deref()
        .ok_or(AppError::NotFound)?;
    let token = headers.get("authorization").ok_or(AppError::Unauthorized)?;
    let url = format!(
        "{}/auth/v1/oauth/authorizations/{id}",
        state.config.supabase_url.trim_end_matches('/')
    );
    let request = if let Some(action) = action {
        PROVIDER
            .post(format!("{url}/consent"))
            .json(&serde_json::json!({"action":action}))
    } else {
        PROVIDER.get(url)
    };
    Ok(request
        .header("apikey", anon_key)
        .header("authorization", token))
}

async fn provider_json<T: DeserializeOwned>(request: reqwest::RequestBuilder) -> Result<T> {
    let mut response = request.send().await.map_err(|_| unavailable())?;
    match response.status().as_u16() {
        200 => {}
        400 | 401 | 403 | 404 | 409 | 410 => return Err(AppError::NotFound),
        _ => return Err(unavailable()),
    }
    read_provider_json(&mut response).await
}

async fn read_provider_json<T: DeserializeOwned>(response: &mut reqwest::Response) -> Result<T> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
        if bytes.len() + chunk.len() > 16 * 1024 {
            return Err(unavailable());
        }
        bytes.extend(chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| AppError::NotFound)
}

fn callback(input: &str) -> Option<Url> {
    let url = Url::parse(input).ok()?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || (url.scheme() != "https" && !(url.scheme() == "http" && loopback))
    {
        return None;
    }
    Some(url)
}

fn verify_redirect(registered: &Url, proposed: &str, approved: bool) -> Result<()> {
    let verified = callback(proposed).ok_or_else(unavailable)?;
    let params = verified.query_pairs().collect::<Vec<_>>();
    let mut codes = params.iter().filter(|(key, _)| key == "code");
    let mut errors = params.iter().filter(|(key, _)| key == "error");
    let correct_outcome = if approved {
        codes.next().is_some_and(|(_, code)| !code.is_empty())
            && codes.next().is_none()
            && errors.next().is_none()
    } else {
        codes.next().is_none()
            && errors
                .next()
                .is_some_and(|(_, error)| error == "access_denied")
            && errors.next().is_none()
    };
    if registered.origin() != verified.origin()
        || registered.path() != verified.path()
        || !correct_outcome
    {
        return Err(unavailable());
    }
    Ok(())
}

async fn details(
    state: &AppState,
    auth: &AuthUser,
    headers: &HeaderMap,
    id: &str,
) -> Result<(Preview, Url)> {
    let detail: ProviderDetails =
        provider_json(provider_request(state, headers, id, None)?).await?;
    let name = detail.client.name.trim();
    if detail.authorization_id != id
        || detail.user.id != auth.id
        || detail.client.id.is_nil()
        || !state
            .config
            .oauth_agent_available_for(auth.id, detail.client.id)
        || name.is_empty()
        || name.chars().count() > 80
        || name.chars().any(char::is_control)
    {
        return Err(AppError::NotFound);
    }
    let redirect = callback(&detail.redirect_uri).ok_or(AppError::NotFound)?;
    Ok((
        Preview {
            client_id: detail.client.id,
            client_name: name.to_owned(),
            redirect_uri: redirect.to_string(),
            identity_scope: detail.scope,
        },
        redirect,
    ))
}

pub(super) async fn preview(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    limit(&WINDOW, 300)?;
    let (preview, _) = details(&state, &auth, &headers, &id).await?;
    Ok(private_json(StatusCode::OK, preview))
}

pub(super) async fn approve(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Approve>,
) -> Result<Response> {
    limit(&WINDOW, 300)?;
    if body.agent_id.get_version() != Some(uuid::Version::Random)
        || !body.consent_to_sync
        || !valid_scopes(&body.scopes)
    {
        return Err(AppError::BadRequest(
            "agent ID, scopes and explicit sync consent are required".into(),
        ));
    }
    let (info, registered) = details(&state, &auth, &headers, &id).await?;
    if body.client_id != info.client_id {
        return Err(AppError::NotFound);
    }

    let minimum_iat = {
        let mut tx = state.pool.begin().await?;
        agent_sync::lock_account(&mut tx, auth.id).await?;
        let minimum_iat = check_grant(&mut tx, auth.id, info.client_id).await?;
        tx.commit().await?;
        minimum_iat
    };
    // Never hold the sync lock across a network request. Supabase authorizes
    // this user's pending request; only return its authorization code once
    // the local grant and sync activation are committed together.
    let approved: Redirect =
        provider_json(provider_request(&state, &headers, &id, Some("approve"))?).await?;
    verify_redirect(&registered, &approved.redirect_url, true)?;
    let mut tx = state.pool.begin().await?;
    agent_sync::lock_account(&mut tx, auth.id).await?;
    if check_grant(&mut tx, auth.id, info.client_id).await? != minimum_iat {
        return Err(AppError::Conflict("oauth_grant_changed".into()));
    }
    let result = sqlx::query!(
        "INSERT INTO agent (id, user_id, oauth_client_id, name, scopes, oauth_token_min_iat) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
        body.agent_id, auth.id, info.client_id, info.client_name, &body.scopes, minimum_iat,
    ).execute(&mut *tx).await?;
    if result.rows_affected() != 1 {
        return Err(AppError::Conflict("oauth_grant_exists".into()));
    }
    agent_sync::activate(&mut tx, auth.id).await?;
    crate::routes::agent_tools::remember_timezone(&mut tx, auth.id, body.timezone.as_deref())
        .await?;
    tx.commit().await?;
    Ok(private_json(StatusCode::OK, approved))
}

pub(super) async fn deny(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    limit(&WINDOW, 300)?;
    let (_, registered) = details(&state, &auth, &headers, &id).await?;
    let denied: Redirect =
        provider_json(provider_request(&state, &headers, &id, Some("deny"))?).await?;
    verify_redirect(&registered, &denied.redirect_url, false)?;
    Ok(private_json(StatusCode::OK, denied))
}

pub(super) async fn revoke_provider(
    state: &AppState,
    headers: &HeaderMap,
    id: Uuid,
    user: Uuid,
    client: Uuid,
) -> Result<bool> {
    let token = headers.get("authorization").ok_or(AppError::Unauthorized)?;
    let mut tx = state.pool.begin().await?;
    let lock = format!("pomodoso:agent-provider-revoke:{id}");
    // Serialize only provider calls for this tombstone, not account sync.
    let locked = sqlx::query_scalar!(
        "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS \"locked!\"",
        lock
    )
    .fetch_one(&mut *tx)
    .await?;
    if !locked {
        return Ok(false);
    }
    let already = sqlx::query_scalar!("SELECT (oauth_provider_revoked_at IS NOT NULL) AS \"confirmed!\" FROM agent WHERE id = $1 AND user_id = $2 AND oauth_client_id = $3 AND revoked_at IS NOT NULL", id, user, client)
        .fetch_optional(&mut *tx).await?.ok_or(AppError::NotFound)?;
    if already {
        return Ok(true);
    }
    let Some(anon_key) = state.config.agents_oauth_anon_key.as_deref() else {
        return Ok(false);
    };
    let url = format!(
        "{}/auth/v1/user/oauth/grants",
        state.config.supabase_url.trim_end_matches('/')
    );
    let Ok(mut response) = PROVIDER
        .delete(url)
        .query(&[("client_id", client)])
        .header("authorization", token)
        .header("apikey", anon_key)
        .send()
        .await
    else {
        return Ok(false);
    };
    let confirmed = match response.status().as_u16() {
        204 => true,
        // Supabase's exact idempotent response, not a generic proxy or 404.
        404 => read_provider_json::<serde_json::Value>(&mut response)
            .await
            .ok()
            .is_some_and(|body| body["error_code"] == "oauth_consent_not_found"),
        _ => false,
    };
    if !confirmed {
        return Ok(false);
    }
    sqlx::query!(
        "UPDATE agent SET oauth_provider_revoked_at = clock_timestamp() WHERE id = $1",
        id
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

async fn check_grant(conn: &mut sqlx::PgConnection, user: Uuid, client: Uuid) -> Result<i64> {
    let (features, _) = agent_sync::sync_features(conn, user).await?;
    if !features.agents {
        return Err(AppError::Forbidden);
    }
    let history = sqlx::query!(r#"SELECT COALESCE(BOOL_OR(revoked_at IS NULL), FALSE) AS "active!",
        COALESCE(BOOL_OR(revoked_at IS NOT NULL AND oauth_provider_revoked_at IS NULL), FALSE) AS "pending!",
        COALESCE(MAX(FLOOR(EXTRACT(EPOCH FROM oauth_provider_revoked_at))::bigint + 1), 0) AS "minimum_iat!"
        FROM agent WHERE user_id = $1 AND oauth_client_id = $2"#, user, client).fetch_one(conn).await?;
    if history.active {
        return Err(AppError::Conflict("oauth_grant_exists".into()));
    }
    if history.pending {
        return Err(AppError::Conflict(
            "oauth_provider_revocation_pending".into(),
        ));
    }
    if history.minimum_iat == 0 {
        return Ok(0);
    }
    // Exclude the whole revocation second and the permitted issuer clock
    // lead. Wait until even an issuer behind us by that margin can mint a
    // fresh acceptable token, before consuming the new authorization code.
    let cutoff = history.minimum_iat + OAUTH_IAT_CLOCK_SKEW;
    if chrono::Utc::now().timestamp() < cutoff + OAUTH_IAT_CLOCK_SKEW {
        return Err(AppError::Conflict("oauth_revocation_cooling_down".into()));
    }
    Ok(cutoff)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_only_approved_network_callback_and_nonempty_code() {
        let registered = callback("http://127.0.0.1:8951/callback").unwrap();
        assert!(verify_redirect(
            &registered,
            "http://127.0.0.1:8951/callback?code=ok&state=state",
            true,
        )
        .is_ok());
        for value in [
            "https://other.invalid/callback?code=ok",
            "http://127.0.0.1:8951/different?code=ok",
            "http://127.0.0.1:8951/callback?error=denied",
            "http://127.0.0.1:8951/callback?code=one&code=two",
        ] {
            assert!(verify_redirect(&registered, value, true).is_err());
        }
        assert!(verify_redirect(
            &registered,
            "http://127.0.0.1:8951/callback?error=access_denied&state=state",
            false
        )
        .is_ok());
        assert!(verify_redirect(
            &registered,
            "http://127.0.0.1:8951/callback?error=access_denied&code=unexpected",
            false
        )
        .is_err());
        assert!(callback("javascript:alert(1)").is_none());
        assert!(callback("http://example.invalid/callback").is_none());
        assert!(callback("https://user@example.invalid/callback").is_none());
    }
}
