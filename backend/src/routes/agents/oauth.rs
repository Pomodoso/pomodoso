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
    middleware::auth::AuthUser,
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
    authorization_id: Uuid,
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
}

fn unavailable() -> AppError {
    AppError::Internal(anyhow::anyhow!(
        "OAuth provider unavailable or unexpected response"
    ))
}

fn provider_request(
    state: &AppState,
    headers: &HeaderMap,
    id: Uuid,
    action: Option<&'static str>,
) -> Result<reqwest::RequestBuilder> {
    if state.config.agents_oauth_audience.is_none() {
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
    id: Uuid,
) -> Result<(Preview, Url)> {
    let detail: ProviderDetails =
        provider_json(provider_request(state, headers, id, None)?).await?;
    let name = detail.client.name.trim();
    if detail.authorization_id != id
        || detail.user.id != auth.id
        || detail.client.id.is_nil()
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
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Response> {
    limit(&WINDOW, 300)?;
    let (preview, _) = details(&state, &auth, &headers, id).await?;
    Ok(private_json(StatusCode::OK, preview))
}

pub(super) async fn approve(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    Path(id): Path<Uuid>,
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
    let (info, registered) = details(&state, &auth, &headers, id).await?;
    if body.client_id != info.client_id {
        return Err(AppError::NotFound);
    }

    {
        let mut tx = state.pool.begin().await?;
        agent_sync::lock_account(&mut tx, auth.id).await?;
        check_grant(&mut tx, auth.id, info.client_id).await?;
        tx.commit().await?;
    }
    // Never hold the sync lock across a network request. Supabase authorizes
    // this user's pending request; only return its authorization code once
    // the local grant and sync activation are committed together.
    let approved: Redirect =
        provider_json(provider_request(&state, &headers, id, Some("approve"))?).await?;
    verify_redirect(&registered, &approved.redirect_url, true)?;
    let mut tx = state.pool.begin().await?;
    agent_sync::lock_account(&mut tx, auth.id).await?;
    check_grant(&mut tx, auth.id, info.client_id).await?;
    let result = sqlx::query!(
        "INSERT INTO agent (id, user_id, oauth_client_id, name, scopes) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
        body.agent_id, auth.id, info.client_id, info.client_name, &body.scopes,
    ).execute(&mut *tx).await?;
    if result.rows_affected() != 1 {
        return Err(AppError::Conflict("oauth_grant_exists".into()));
    }
    agent_sync::activate(&mut tx, auth.id).await?;
    tx.commit().await?;
    Ok(private_json(StatusCode::OK, approved))
}

pub(super) async fn deny(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Response> {
    limit(&WINDOW, 300)?;
    let (_, registered) = details(&state, &auth, &headers, id).await?;
    let denied: Redirect =
        provider_json(provider_request(&state, &headers, id, Some("deny"))?).await?;
    verify_redirect(&registered, &denied.redirect_url, false)?;
    Ok(private_json(StatusCode::OK, denied))
}

async fn check_grant(conn: &mut sqlx::PgConnection, user: Uuid, client: Uuid) -> Result<()> {
    let (features, _) = agent_sync::sync_features(conn, user).await?;
    if !features.agents {
        return Err(AppError::Forbidden);
    }
    let exists = sqlx::query_scalar!("SELECT EXISTS(SELECT 1 FROM agent WHERE user_id = $1 AND oauth_client_id = $2) AS \"exists!\"", user, client)
        .fetch_one(conn).await?;
    if exists {
        return Err(AppError::Conflict("oauth_grant_exists".into()));
    }
    Ok(())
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
