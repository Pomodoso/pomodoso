//! Stdio pairing and connection verification. No user-data tools live here.
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::{header::CACHE_CONTROL, StatusCode},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::{
        agent_auth::{hash, AgentAuth},
        auth::{require_auth, AuthUser},
    },
    models::EntitlementFeatures,
    AppState,
};

use super::{agent_sync, agent_tools};

mod oauth;

const SCOPES: &[&str] = &[
    "tasks:read",
    "tasks:write",
    "time:read",
    "time:write",
    "habits:read",
    "habits:write",
    "meetings:read",
    "meetings:write",
    "reports:read",
    "reports:summary:read",
    "apps:read",
    "apps:records:read",
    "apps:write",
];

pub fn router(state: AppState) -> Router<AppState> {
    let auth = tower::ServiceBuilder::new()
        .layer(middleware::from_fn_with_state(state.clone(), require_auth))
        .layer(middleware::from_fn_with_state(state, require_agent_account));
    Router::new()
        .route("/agent/v1/whoami", get(whoami))
        .route("/agents/pair", post(begin_pairing))
        .route("/agents/pair/{id}/token", post(redeem_pairing))
        .route(
            "/agents/pair/{id}",
            get(preview_pairing)
                .post(approve_pairing)
                .route_layer(auth.clone()),
        )
        .route(
            "/agents/oauth/{id}",
            get(oauth::preview)
                .post(oauth::approve)
                .route_layer(auth.clone()),
        )
        .route(
            "/agents/oauth/{id}/deny",
            post(oauth::deny).route_layer(auth.clone()),
        )
        .route("/agents", get(list_agents).route_layer(auth.clone()))
        .route("/agents/usage", get(get_usage).route_layer(auth.clone()))
        .route(
            "/agents/sync",
            get(agent_sync::get_state).route_layer(auth.clone()),
        )
        .route(
            "/agents/sync/device",
            post(agent_sync::switch_device).route_layer(auth.clone()),
        )
        .route(
            "/agents/sync/drain",
            post(agent_sync::acknowledge_drain).route_layer(auth.clone()),
        )
        .route(
            "/agents/{id}",
            axum::routing::delete(revoke_agent).route_layer(auth),
        )
        .layer(DefaultBodyLimit::max(4096))
        .merge(super::agent_apps::router())
        .merge(super::agent_context::router())
        .merge(super::agent_habits::router())
        .merge(super::agent_meetings::router())
        .merge(super::agent_reports::router())
        .merge(super::agent_tasks::router())
        .merge(super::agent_time::router())
        .merge(super::agent_today::router())
        // Metered agent writes report the day's usage in their response.
        .layer(middleware::from_fn(agent_tools::attach_usage))
}

/// Today's agent changes for the signed-in account (Settings → Agents).
async fn get_usage(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
) -> Result<Response> {
    let mut conn = state.pool.acquire().await?;
    let (features, _) = agent_sync::sync_features(&mut conn, auth.id).await?;
    if !features.agents {
        return Err(AppError::Forbidden);
    }
    let usage = agent_tools::usage(&mut conn, auth.id, features.agent_uses_per_day).await?;
    Ok(private_json(StatusCode::OK, usage))
}

async fn require_agent_account(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    request: axum::extract::Request,
    next: middleware::Next,
) -> Result<Response> {
    if !state.config.agents_available_for(auth.id) {
        return Err(AppError::NotFound);
    }
    Ok(next.run(request).await)
}

// Anonymous endpoints share a per-process budget without collecting caller IPs.
fn limit(window: &Mutex<Option<(Instant, u32)>>, max: u32) -> Result<()> {
    let mut entry = window.lock().unwrap_or_else(|e| e.into_inner());
    let (start, count) = entry.get_or_insert_with(|| (Instant::now(), 0));
    if start.elapsed() >= Duration::from_secs(60) {
        *start = Instant::now();
        *count = 0;
    }
    if *count >= max {
        return Err(AppError::TooManyRequests("try again in a minute".into()));
    }
    *count += 1;
    Ok(())
}

fn secret() -> String {
    // Two independently generated UUIDv4s give 244 bits of entropy.
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

fn private_json(status: StatusCode, value: impl Serialize) -> Response {
    (status, [(CACHE_CONTROL, "no-store")], Json(value)).into_response()
}

async fn whoami(State(state): State<AppState>, auth: AgentAuth) -> Result<Response> {
    let mut conn = state.pool.acquire().await?;
    let usage = agent_tools::usage(&mut conn, auth.user_id, auth.uses_per_day).await?;
    Ok(private_json(
        StatusCode::OK,
        serde_json::json!({
            "agent_id": auth.id,
            "user_id": auth.user_id,
            "scopes": auth.scopes,
            "uses_per_day": auth.uses_per_day,
            "usage": usage,
        }),
    ))
}

#[derive(Deserialize)]
struct BeginPairing {
    agent_id: Uuid,
    name: String,
}

#[derive(Serialize)]
struct StartedPairing {
    id: Uuid,
    pair_secret: String,
    code: String,
    connect_url: String,
    expires_at: DateTime<Utc>,
}

async fn begin_pairing(
    State(state): State<AppState>,
    Json(body): Json<BeginPairing>,
) -> Result<Response> {
    static WINDOW: Mutex<Option<(Instant, u32)>> = Mutex::new(None);
    limit(&WINDOW, 60)?;
    if body.agent_id.get_version() != Some(uuid::Version::Random) {
        return Err(AppError::BadRequest("agent id must be a UUIDv4".into()));
    }
    let name = body.name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err(AppError::BadRequest("invalid agent name".into()));
    }
    let pair_id = Uuid::new_v4();
    let pair_secret = secret();
    let code = Uuid::new_v4().simple().to_string()[..12].to_owned();
    let mut tx = state.pool.begin().await?;
    sqlx::query!("DELETE FROM agent_pairing WHERE expires_at <= now()")
        .execute(&mut *tx)
        .await?;
    let row = sqlx::query!(
        "INSERT INTO agent_pairing (id, agent_id, name, secret_hash, code_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + interval '10 minutes') RETURNING expires_at",
        pair_id,
        body.agent_id,
        name,
        &hash(&pair_secret),
        &hash(&code),
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(private_json(
        StatusCode::CREATED,
        StartedPairing {
            id: pair_id,
            pair_secret,
            code,
            connect_url: format!(
                "{}/agents/connect?p={}",
                state.config.frontend_url.trim_end_matches('/'),
                pair_id
            ),
            expires_at: row.expires_at,
        },
    ))
}

#[derive(Serialize)]
struct PairingPreview {
    name: String,
    expires_at: DateTime<Utc>,
}

async fn preview_pairing(State(state): State<AppState>, Path(id): Path<Uuid>) -> Result<Response> {
    let pairing = sqlx::query_as!(
        PairingPreview,
        "SELECT name, expires_at FROM agent_pairing
         WHERE id = $1 AND user_id IS NULL AND expires_at > now()",
        id,
    )
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    Ok(private_json(StatusCode::OK, pairing))
}

#[derive(Deserialize)]
struct Approval {
    code: String,
    scopes: Vec<String>,
    #[serde(default)]
    consent_to_sync: bool,
    /// The approving browser's IANA timezone (see `remember_timezone`).
    #[serde(default)]
    timezone: Option<String>,
}

fn valid_scopes(scopes: &[String]) -> bool {
    !scopes.is_empty()
        && scopes.len() <= SCOPES.len()
        && scopes
            .iter()
            .enumerate()
            .all(|(i, scope)| SCOPES.contains(&scope.as_str()) && !scopes[..i].contains(scope))
}

async fn approve_pairing(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    Path(id): Path<Uuid>,
    Json(body): Json<Approval>,
) -> Result<StatusCode> {
    if !body.consent_to_sync {
        return Err(AppError::BadRequest(
            "agent sync consent is required".into(),
        ));
    }
    if !valid_scopes(&body.scopes) {
        return Err(AppError::BadRequest("invalid scopes".into()));
    }
    let code = body.code.trim().to_ascii_lowercase();
    if code.len() != 12 || !code.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::NotFound);
    }
    let mut tx = state.pool.begin().await?;
    agent_sync::lock_account(&mut tx, auth.id).await?;
    let sub = sqlx::query!(
        r#"SELECT COALESCE(s.plan, 'free') AS "plan!", s.feature_overrides
           FROM "user" u LEFT JOIN subscription s ON s.user_id = u.id WHERE u.id = $1"#,
        auth.id,
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    if !EntitlementFeatures::resolve(&sub.plan, sub.feature_overrides.as_ref()).agents {
        return Err(AppError::Forbidden);
    }
    // No implicit account provisioning. Only an existing Pomodoso account
    // (created via /me after sign-in) can link an agent.
    let result = sqlx::query!(
        "UPDATE agent_pairing SET user_id = $1, scopes = $2
         WHERE id = $3 AND code_hash = $4 AND user_id IS NULL AND expires_at > clock_timestamp()",
        auth.id,
        &body.scopes,
        id,
        &hash(&code),
    )
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::NotFound);
    }
    agent_tools::remember_timezone(&mut tx, auth.id, body.timezone.as_deref()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Redeem {
    pair_secret: String,
}

#[derive(Serialize)]
struct Redeemed {
    token: String,
}

async fn redeem_pairing(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<Redeem>,
) -> Result<Response> {
    static WINDOW: Mutex<Option<(Instant, u32)>> = Mutex::new(None);
    limit(&WINDOW, 1800)?;
    if body.pair_secret.len() != 64 || !body.pair_secret.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::NotFound);
    }
    let secret_hash = hash(&body.pair_secret);
    let grant = sqlx::query!(
        "SELECT user_id FROM agent_pairing
         WHERE id = $1 AND secret_hash = $2 AND expires_at > clock_timestamp()",
        id,
        &secret_hash,
    )
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let Some(user) = grant.user_id else {
        return Ok((StatusCode::ACCEPTED, [(CACHE_CONTROL, "no-store")]).into_response());
    };
    if !state.config.agents_available_for(user) {
        return Err(AppError::NotFound);
    }
    let mut tx = state.pool.begin().await?;
    agent_sync::lock_account(&mut tx, user)
        .await
        .map_err(|err| match err {
            AppError::Forbidden => AppError::NotFound,
            other => other,
        })?;
    let (features, _) = agent_sync::sync_features(&mut tx, user).await?;
    if !features.agents {
        return Err(AppError::Forbidden);
    }
    let token = format!("pmd_{}", secret());
    // Recheck the grant under the account lock. Consume it, issue the token,
    // and activate sync together so revocation cannot race between them.
    let redeemed = sqlx::query!(
        "WITH consumed AS (
            DELETE FROM agent_pairing
            WHERE id = $1 AND secret_hash = $2 AND expires_at > clock_timestamp() AND user_id = $4
            RETURNING agent_id, user_id, name, scopes
         )
         INSERT INTO agent (id, user_id, name, scopes, token_hash)
         SELECT agent_id, user_id, name, scopes, $3 FROM consumed
         ON CONFLICT (id) DO NOTHING",
        id,
        &secret_hash,
        &hash(&token),
        user,
    )
    .execute(&mut *tx)
    .await?
    .rows_affected()
        == 1;
    if redeemed {
        agent_sync::activate(&mut tx, user).await?;
    }
    tx.commit().await?;
    if !redeemed {
        return Err(AppError::NotFound);
    }
    Ok(private_json(StatusCode::OK, Redeemed { token }))
}

#[derive(Serialize)]
struct AgentInfo {
    id: Uuid,
    name: String,
    scopes: Vec<String>,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
    transport: String,
    provider_revocation_pending: bool,
}

#[derive(Deserialize)]
struct AgentListQuery {
    #[serde(default)]
    include_pending_revocations: bool,
}

async fn list_agents(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    axum::extract::Query(query): axum::extract::Query<AgentListQuery>,
) -> Result<Response> {
    let agents = sqlx::query_as!(
        AgentInfo,
        r#"SELECT id, name, scopes, created_at, last_used_at,
                  CASE WHEN oauth_client_id IS NULL THEN 'stdio' ELSE 'oauth' END AS "transport!",
                  (revoked_at IS NOT NULL) AS "provider_revocation_pending!"
           FROM agent WHERE user_id = $1 AND (revoked_at IS NULL OR
             ($2 AND oauth_client_id IS NOT NULL AND oauth_provider_revoked_at IS NULL))
           ORDER BY created_at DESC, id"#,
        auth.id,
        query.include_pending_revocations,
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(private_json(StatusCode::OK, agents))
}

async fn revoke_agent(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    Path(id): Path<Uuid>,
    headers: axum::http::HeaderMap,
) -> Result<Response> {
    let mut tx = state.pool.begin().await?;
    agent_sync::lock_account(&mut tx, auth.id).await?;
    let revoked = sqlx::query!(
        "UPDATE agent SET revoked_at = COALESCE(revoked_at, clock_timestamp()), token_hash = NULL
         WHERE id = $1 AND user_id = $2 RETURNING oauth_client_id",
        id,
        auth.id,
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    super::agent_time::work::close_abandoned(&mut tx, auth.id, Some(id)).await?;
    agent_sync::start_drain_if_last(&mut tx, auth.id).await?;
    tx.commit().await?;
    if let Some(client) = revoked.oauth_client_id {
        if !oauth::revoke_provider(&state, &headers, id, auth.id, client).await? {
            return Ok(private_json(
                StatusCode::ACCEPTED,
                serde_json::json!({"provider_revocation_pending":true}),
            ));
        }
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[cfg(test)]
#[path = "agents/task_links_tests.rs"]
mod task_links_tests;

#[cfg(test)]
mod tests {
    use super::*;

    /// Metered receipts carry the day's usage; a no-op retry doesn't charge,
    /// so compare the rest.
    fn sans_usage(mut value: serde_json::Value) -> serde_json::Value {
        if let Some(object) = value.as_object_mut() {
            object.remove("usage");
        }
        value
    }

    trait SameReceipt {
        fn assert_same_receipt(&self, expected: &serde_json::Value);
    }

    impl SameReceipt for axum_test::TestResponse {
        fn assert_same_receipt(&self, expected: &serde_json::Value) {
            assert_eq!(
                sans_usage(self.json::<serde_json::Value>()),
                sans_usage(expected.clone())
            );
        }
    }

    #[tokio::test]
    #[ignore = "requires an isolated PostgreSQL database; backend CI runs it explicitly"]
    async fn pairing_lifecycle() {
        use axum_test::TestServer;
        use jsonwebtoken::{encode, EncodingKey, Header};
        use serde_json::json;

        let database_url = std::env::var("DATABASE_URL").expect("isolated test database URL");
        let pool = crate::db::create_pool(&database_url).await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        let config = crate::config::Config {
            database_url,
            supabase_url: "http://unused.invalid".into(),
            port: 0,
            frontend_url: "https://example.invalid".into(),
            agents_enabled: true,
            agents_app_engine_path: std::env::var_os("AGENTS_APP_ENGINE_PATH").map(Into::into),
            agents_oauth_audience: Some(crate::middleware::agent_auth::fixture::AUDIENCE.into()),
            agents_oauth_anon_key: None,
            agents_pilot_user_id: None,
            google_calendar_client_id: None,
            google_calendar_client_secret: None,
            calendar_extension_ids: Vec::new(),
            agents_oauth_pilot_client_id: None,
            supabase_jwt_secret: Some("fixture-secret".into()),
            supabase_service_role_key: None,
            apple_siwa: None,
            stripe_secret_key: None,
            stripe_webhook_secret: None,
            stripe_pro_annual_price_id: None,
            stripe_pro_monthly_price_id: None,
            stripe_founder_lifetime_price_id: None,
            postmark_server_token: None,
            postmark_from_email: None,
        };
        let state = AppState {
            pool: pool.clone(),
            config: config.into(),
            http: reqwest::Client::new(),
            jwks: crate::middleware::agent_auth::fixture::jwks().into(),
        };
        let user_auth = middleware::from_fn_with_state(state.clone(), require_auth);
        let consent_state = state.clone();
        let server = TestServer::new(
            router(state.clone())
                .route(
                    "/sync/pull",
                    get(crate::routes::sync::pull).route_layer(user_auth.clone()),
                )
                .route(
                    "/sync/epoch",
                    get(crate::routes::sync::get_epoch).route_layer(user_auth.clone()),
                )
                .route(
                    "/sync/push",
                    post(crate::routes::sync::push).route_layer(user_auth),
                )
                .with_state(state),
        );
        let mut users = Vec::new();
        for name in ["owner", "other"] {
            let id = Uuid::new_v4();
            sqlx::query("INSERT INTO \"user\" (id, name, email) VALUES ($1, $2, $3)")
                .bind(id)
                .bind(name)
                .bind(format!("{id}@example.invalid"))
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO subscription (id, user_id, plan, status) VALUES ($1, $2, $3, 'active')")
                .bind(Uuid::new_v4()).bind(id).bind(if name == "owner" { "free" } else { "pro" })
                .execute(&pool).await.unwrap();
            let jwt = encode(
                &Header::default(),
                &json!({"sub": id, "aud": "authenticated", "exp": Utc::now().timestamp() + 300}),
                &EncodingKey::from_secret(b"fixture-secret"),
            )
            .unwrap();
            users.push((id, format!("Bearer {jwt}")));
        }
        let (owner_id, owner) = &users[0];
        let (other_id, other) = &users[1];
        let oauth_token = encode(
            &Header::default(),
            &json!({"sub": owner_id, "aud": "authenticated", "client_id": "third-party", "exp": Utc::now().timestamp() + 300}),
            &EncodingKey::from_secret(b"fixture-secret"),
        ).unwrap();
        server
            .get("/agents")
            .add_header("authorization", format!("Bearer {oauth_token}"))
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        let id = Uuid::new_v4();
        let agent_path = format!("/agents/{id}");
        let start = server
            .post("/agents/pair")
            .json(&json!({"agent_id": id, "name": "CLI"}))
            .await;
        start.assert_status(StatusCode::CREATED);
        start.assert_header(CACHE_CONTROL, "no-store");
        let data = start.json::<serde_json::Value>();
        let pair_id = data["id"].as_str().unwrap();
        assert_ne!(pair_id, id.to_string());
        let pair_path = format!("/agents/pair/{pair_id}");
        let token_path = format!("{pair_path}/token");
        let poll_body = json!({"pair_secret": data["pair_secret"]});
        let approved = json!({"code": data["code"], "scopes": ["habits:read", "habits:write", "reports:read", "tasks:read", "tasks:write", "time:write"], "consent_to_sync": true});
        server
            .get(&pair_path)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        let preview = server
            .get(&pair_path)
            .add_header("authorization", owner)
            .await;
        preview.assert_status_ok();
        let preview = preview.json::<serde_json::Value>();
        assert_eq!(preview["name"], "CLI");
        assert!(preview.get("pair_secret").is_none());
        assert!(preview.get("code").is_none());
        server
            .post(&token_path)
            .json(&poll_body)
            .await
            .assert_status(StatusCode::ACCEPTED);
        server
            .post(&pair_path)
            .add_header("authorization", other)
            .json(
                &json!({"code": "000000000000", "scopes": ["tasks:read"], "consent_to_sync": true}),
            )
            .await
            .assert_status_not_found();
        server
            .post(&pair_path)
            .add_header("authorization", owner)
            .json(&json!({"code": data["code"], "scopes": ["tasks:read"]}))
            .await
            .assert_status(StatusCode::BAD_REQUEST);
        server
            .post(&pair_path)
            .add_header("authorization", owner)
            .json(&approved)
            .await
            .assert_status(StatusCode::NO_CONTENT);
        server
            .post(&pair_path)
            .add_header("authorization", other)
            .json(&approved)
            .await
            .assert_status_not_found();
        server
            .post(&token_path)
            .json(&json!({"pair_secret": "f".repeat(64)}))
            .await
            .assert_status_not_found();
        let (first, second) = tokio::join!(
            server.post(&token_path).json(&poll_body),
            server.post(&token_path).json(&poll_body),
        );
        let (success, missing) = if first.status_code() == StatusCode::OK {
            (first, second)
        } else {
            (second, first)
        };
        success.assert_status_ok();
        missing.assert_status_not_found();
        let response = success.json::<serde_json::Value>();
        let token = response["token"].as_str().unwrap();
        assert!(token.starts_with("pmd_"));
        let agent_bearer = format!("Bearer {token}");
        let connections = || async {
            let response = server
                .get("/agents")
                .add_header("authorization", owner)
                .await;
            response.assert_status_ok();
            response.json::<Vec<serde_json::Value>>()
        };
        let unused = connections().await;
        assert_eq!(unused[0]["id"], json!(id));
        assert!(unused[0]["last_used_at"].is_null());
        let identity = server
            .get("/agent/v1/whoami")
            .add_header("authorization", &agent_bearer)
            .await;
        identity.assert_status_ok();
        let mut identity = identity.json::<serde_json::Value>();
        let usage = identity.as_object_mut().unwrap().remove("usage").unwrap();
        assert_eq!(
            identity,
            json!({"agent_id": id, "user_id": owner_id, "scopes": ["habits:read", "habits:write", "reports:read", "tasks:read", "tasks:write", "time:write"], "uses_per_day": 20})
        );
        assert_eq!((&usage["used"], &usage["limit"]), (&json!(0), &json!(20)));
        assert!(usage["resets_at"].is_string() && usage["timezone"].is_string());
        // The signed-in user sees the same numbers in Settings → Agents.
        let settings = server
            .get("/agents/usage")
            .add_header("authorization", owner)
            .await;
        settings.assert_status_ok();
        assert_eq!(settings.json::<serde_json::Value>(), usage);
        server
            .get("/agents/usage")
            .add_header("authorization", &agent_bearer)
            .await
            .assert_status_unauthorized();
        let used = connections().await[0]["last_used_at"].clone();
        assert!(used.is_string());
        server
            .get("/agent/v1/whoami")
            .add_header("authorization", &agent_bearer)
            .await
            .assert_status_ok();
        assert_eq!(connections().await[0]["last_used_at"], used);
        server
            .get("/agent/v1/whoami")
            .add_header("authorization", owner)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        server
            .get("/agents")
            .add_header("authorization", &agent_bearer)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        let stored: Vec<u8> =
            sqlx::query_scalar("SELECT token_hash FROM agent WHERE id = $1 AND user_id = $2")
                .bind(id)
                .bind(owner_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(stored, hash(token));

        // The real sync handlers: Pro still needs no device header; the Free
        // account accepts exactly one of two simultaneous first pulls.
        server
            .get("/sync/pull")
            .add_header("authorization", other)
            .await
            .assert_status_ok();
        let pro_push = server
            .post("/sync/push")
            .add_header("authorization", other)
            .json(&json!({"entities":[]}))
            .await;
        pro_push.assert_status_ok();
        pro_push.assert_json(&json!({"accepted":0}));
        sqlx::query("INSERT INTO agent_sync (user_id, sync_epoch) VALUES ($1, 1)")
            .bind(other_id)
            .execute(&pool)
            .await
            .unwrap();
        server
            .get("/sync/epoch")
            .add_header("authorization", other)
            .await
            .assert_json(&json!({"sync_epoch": 1}));
        let stale = server.post("/sync/push").add_header("authorization", other)
            .json(&json!({"entities": [{"table": "user_setting", "id": Uuid::new_v4(), "data": {"key": "wrong_epoch", "value": true}}]}))
            .await;
        stale.assert_status(StatusCode::CONFLICT);
        stale.assert_json(&json!({"error": "sync_epoch_mismatch"}));
        let wrote: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM user_setting WHERE user_id = $1 AND key = 'wrong_epoch')",
        )
        .bind(other_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(!wrote);
        server
            .get("/sync/pull")
            .add_header("authorization", other)
            .add_header("x-pomodoso-sync-epoch", "1")
            .await
            .assert_status_ok();
        server
            .get("/sync/pull")
            .add_header("authorization", owner)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        server
            .get("/sync/pull")
            .add_header("authorization", &agent_bearer)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        let a = Uuid::new_v4().to_string();
        let b = Uuid::new_v4().to_string();
        let (ar, br) = tokio::join!(
            server
                .get("/sync/pull")
                .add_header("authorization", owner)
                .add_header("x-pomodoso-device", &a),
            server
                .get("/sync/pull")
                .add_header("authorization", owner)
                .add_header("x-pomodoso-device", &b),
        );
        let (old, device, rejected) = if ar.status_code() == StatusCode::OK {
            (a, b, br)
        } else {
            br.assert_status_ok();
            (b, a, ar)
        };
        rejected.assert_status(StatusCode::FORBIDDEN);
        rejected.assert_json(&json!({"error": "device_limit"}));
        server
            .post("/agents/sync/device")
            .add_header("authorization", owner)
            .json(&json!({"device_id": device}))
            .await
            .assert_status(StatusCode::NO_CONTENT);
        server
            .post("/agents/sync/device")
            .add_header("authorization", owner)
            .json(&json!({"device_id": old}))
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        server
            .get("/sync/pull")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &old)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        let settings = json!({"entities": [
            {"table": "user_setting", "id": Uuid::new_v4(), "data": {"key": "fixture", "value": "retained"}},
            {"table": "plugin_record", "id": Uuid::new_v4(), "data": {"plugin_id": Uuid::new_v4(), "collection": "missing", "data": {}}}
        ]});
        let push = server
            .post("/sync/push")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &device)
            .json(&settings)
            .await;
        push.assert_status_ok();
        push.assert_json(&json!({"accepted": 1}));
        let before_tasks = server
            .get("/sync/pull")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &device)
            .await;
        before_tasks.assert_status_ok();
        let before = before_tasks.json::<serde_json::Value>();
        check_task_tools(&server, &pool, *owner_id, *other_id, &agent_bearer).await;
        let since = before["server_time"].as_str().unwrap().replace('+', "%2B");
        let delta = server
            .get(&format!("/sync/pull?since={since}"))
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &device)
            .await;
        delta.assert_status_ok();
        assert_eq!(
            delta.json::<serde_json::Value>()["entities"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|entity| entity["table"] == "task")
                .count(),
            2
        );
        let since = delta.json::<serde_json::Value>()["server_time"]
            .as_str()
            .unwrap()
            .replace('+', "%2B");
        check_task_edits(&server, &pool, *owner_id, *other_id, &agent_bearer).await;
        let edits = server
            .get(&format!("/sync/pull?since={since}"))
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &device)
            .await;
        edits.assert_status_ok();
        let edits = edits.json::<serde_json::Value>();
        let task = edits["entities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entity| entity["table"] == "task")
            .unwrap();
        assert_eq!(task["data"]["title"], "Edited");
        assert_eq!(
            task["data"]["extra"],
            json!({"links":["https://example.com/"]})
        );
        let task_id = task["id"].as_str().unwrap().parse().unwrap();
        check_time_entries(&server, &pool, *owner_id, *other_id, task_id, &agent_bearer).await;
        let times = server
            .get(&format!("/sync/pull?since={since}"))
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &device)
            .await;
        times.assert_status_ok();
        let times = times.json::<serde_json::Value>();
        let mut durations: Vec<i64> = times["entities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|entity| entity["table"] == "pomodoro_session")
            .map(|entity| {
                assert_eq!(entity["data"]["task_id"], task["id"]);
                assert_eq!(entity["data"]["mode"], "stopwatch");
                assert_eq!(entity["data"]["kind"], "focus");
                assert_eq!(entity["data"]["status"], "completed");
                entity["data"]["duration_seconds"].as_i64().unwrap()
            })
            .collect();
        durations.sort_unstable();
        assert_eq!(durations, [300, 540]);
        let sessions: Vec<_> = times["entities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|entity| entity["table"] == "pomodoro_session")
            .cloned()
            .collect();
        check_time_deletion(
            &server,
            &pool,
            owner,
            *owner_id,
            &device,
            &agent_bearer,
            &times["server_time"],
            &sessions,
        )
        .await;
        check_task_notes(&server, &pool, *owner_id, task_id, &agent_bearer).await;
        check_task_status(&server, &pool, *owner_id, task_id, &agent_bearer).await;
        check_task_placement(&server, &pool, *owner_id, task_id, &agent_bearer).await;
        check_recurring_completion(&server, &pool, *owner_id, task_id, &agent_bearer).await;
        check_task_schedule(&server, &pool, *owner_id, task_id, &agent_bearer).await;
        check_task_deletion(
            &server,
            &pool,
            *owner_id,
            task_id,
            &agent_bearer,
            owner,
            &device,
        )
        .await;
        check_habit_tools(
            &server,
            &pool,
            *owner_id,
            *other_id,
            &agent_bearer,
            owner,
            &device,
        )
        .await;

        check_focus_history(
            &server,
            &pool,
            *owner_id,
            *other_id,
            task_id,
            id,
            &agent_bearer,
        )
        .await;
        check_app_discovery(&server, &pool, *owner_id, *other_id, id, &agent_bearer).await;
        check_meetings(&server, &pool, *owner_id, *other_id, id, &agent_bearer).await;
        check_app_mutations(&server, &pool, *owner_id, id, &agent_bearer).await;
        check_pull_write_clocks(&pool, *owner_id, task_id).await;
        check_oauth_binding(&server, &pool, *owner_id, *other_id, owner).await;
        let open_span = check_work_spans(
            &server,
            &pool,
            *owner_id,
            task_id,
            &agent_bearer,
            owner,
            &device,
        )
        .await;
        check_today_sections(&server, &pool, *owner_id, id, &agent_bearer).await;
        sqlx::query("UPDATE subscription SET feature_overrides = $2 WHERE user_id = $1")
            .bind(owner_id)
            .bind(json!({"agents": false}))
            .execute(&pool)
            .await
            .unwrap();
        server
            .get("/agent/v1/whoami")
            .add_header("authorization", &agent_bearer)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        server
            .get("/agents")
            .add_header("authorization", other)
            .await
            .assert_json(&json!([]));
        server
            .delete(&agent_path)
            .add_header("authorization", other)
            .await
            .assert_status_not_found();
        server
            .delete(&agent_path)
            .add_header("authorization", owner)
            .await
            .assert_status(StatusCode::NO_CONTENT);
        server
            .get("/agents")
            .add_header("authorization", owner)
            .await
            .assert_json(&json!([]));
        let stored: Option<Vec<u8>> =
            sqlx::query_scalar("SELECT token_hash FROM agent WHERE id = $1")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(stored.is_none());
        server
            .get("/agent/v1/whoami")
            .add_header("authorization", &agent_bearer)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        server
            .post("/sync/push")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &device)
            .json(&settings)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        server
            .get("/sync/pull")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &old)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        let drain = server
            .get("/sync/pull")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &device)
            .await;
        drain.assert_status_ok();
        let pulled = drain.json::<serde_json::Value>();
        assert!(pulled["entities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["table"] == "user_setting" && e["data"]["value"] == "retained"));
        assert_eq!(
            pulled["entities"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|entity| entity["table"] == "task")
                .count(),
            3
        );
        assert!(pulled["entities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == json!(open_span)
                && e["data"]["status"] == "completed"
                && e["data"]["duration_seconds"] == 180));
        let receipt = pulled["drain_receipt"].as_str().unwrap();
        server
            .post("/agents/sync/drain")
            .add_header("authorization", owner)
            .json(&json!({"device_id": old, "receipt": receipt}))
            .await
            .assert_status_not_found();
        let retry = server
            .get("/sync/pull")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &device)
            .await;
        retry.assert_status_ok();
        assert_eq!(retry.json::<serde_json::Value>()["drain_receipt"], receipt);
        server
            .post("/agents/sync/drain")
            .add_header("authorization", owner)
            .json(&json!({"device_id": device, "receipt": receipt, "recovery_epoch": 0}))
            .await
            .assert_status(StatusCode::NO_CONTENT);
        server
            .post("/agents/sync/drain")
            .add_header("authorization", owner)
            .json(&json!({"device_id":device,"receipt":receipt,"recovery_epoch":1}))
            .await
            .assert_status(StatusCode::NO_CONTENT);
        let proof: Option<i32> =
            sqlx::query_scalar("SELECT drain_recovery_epoch FROM agent_sync WHERE user_id=$1")
                .bind(owner_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(proof, Some(0));
        server
            .get("/sync/pull")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", &device)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        let still_there: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM user_setting WHERE user_id = $1 AND key = 'fixture' AND agent_mirror)",
        )
        .bind(owner_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(
            still_there,
            "limited push must stamp mirror provenance, and acknowledging the drain must not delete it"
        );
        // A legacy or mismatched first ACK still ends the download window,
        // but a later retry cannot manufacture retained epoch proof.
        for epoch in [None, Some(99)] {
            let new_receipt = Uuid::new_v4();
            sqlx::query("UPDATE agent_sync SET drained_at=NULL,drain_recovery_epoch=NULL,drain_until=clock_timestamp()+interval '1 day',drain_receipt=$2 WHERE user_id=$1")
                .bind(owner_id).bind(new_receipt).execute(&pool).await.unwrap();
            let mut first = json!({"device_id":device,"receipt":new_receipt});
            if let Some(epoch) = epoch {
                first["recovery_epoch"] = json!(epoch);
            }
            for body in [
                first,
                json!({"device_id":device,"receipt":new_receipt,"recovery_epoch":0}),
            ] {
                server
                    .post("/agents/sync/drain")
                    .add_header("authorization", owner)
                    .json(&body)
                    .await
                    .assert_status(StatusCode::NO_CONTENT);
            }
            let held: bool = sqlx::query_scalar("SELECT drained_at IS NOT NULL AND drain_recovery_epoch IS NULL FROM agent_sync WHERE user_id=$1")
                .bind(owner_id).fetch_one(&pool).await.unwrap();
            assert!(held);
        }
        // The anonymous create response must not reveal that the requested
        // client-generated agent id already belongs to an account.
        server
            .post("/agents/pair")
            .json(&json!({"agent_id": id, "name": "CLI"}))
            .await
            .assert_status(StatusCode::CREATED);
        check_oauth_consent(consent_state, *other_id, other, owner).await;
        check_task_write_receipts(&server, &pool, *other_id).await;
        check_local_day_allowance(&pool, *other_id).await;
        task_links_tests::check_task_links(&server, &pool, *other_id, other, task_id).await;
    }

    async fn learned_zone(conn: &mut sqlx::PgConnection, user: Uuid) -> Option<String> {
        sqlx::query_scalar("SELECT agent_timezone FROM \"user\" WHERE id = $1")
            .bind(user)
            .fetch_one(conn)
            .await
            .unwrap()
    }

    /// Calls counted in the current window, and whether it's still open.
    async fn usage_window(conn: &mut sqlx::PgConnection, user: Uuid) -> (i32, bool) {
        sqlx::query_as("SELECT used, resets_at > now() FROM agent_daily_usage WHERE user_id = $1")
            .bind(user)
            .fetch_one(conn)
            .await
            .unwrap()
    }

    /// The daily allowance follows the account's midnight, learns the
    /// timezone from the approving browser without touching synced settings,
    /// keeps each window's reset fixed whatever the timezone does, and never
    /// reopens a counted date. Charges and usage reads are pinned to the
    /// transaction's `now()` via `charge_at`/`usage_at`, so the test can't
    /// cross a midnight.
    async fn check_local_day_allowance(pool: &sqlx::PgPool, user: Uuid) {
        let mut tx = pool.begin().await.unwrap();
        let conn: &mut sqlx::PgConnection = &mut tx;
        // The instant every charge here is made at: the transaction's now().
        let at: chrono::DateTime<chrono::Utc> = sqlx::query_scalar("SELECT now()")
            .fetch_one(&mut *conn)
            .await
            .unwrap();
        for sql in [
            "DELETE FROM agent_daily_usage WHERE user_id = $1",
            "DELETE FROM user_setting WHERE user_id = $1 AND key = 'timezone'",
            "UPDATE \"user\" SET agent_timezone = NULL WHERE id = $1",
        ] {
            sqlx::query(sql)
                .bind(user)
                .execute(&mut *conn)
                .await
                .unwrap();
        }
        let run = |sql: &'static str| sqlx::query(sql).bind(user);
        let truth = |sql: &'static str| sqlx::query_scalar::<_, bool>(sql).bind(user);

        // Unknown names are ignored; a real one is kept on the account, and
        // nothing is written to the synced settings.
        agent_tools::remember_timezone(conn, user, Some("Not/AZone"))
            .await
            .unwrap();
        assert_eq!(learned_zone(conn, user).await, None);
        agent_tools::remember_timezone(conn, user, Some("Pacific/Pago_Pago"))
            .await
            .unwrap();
        assert_eq!(
            learned_zone(conn, user).await.as_deref(),
            Some("Pacific/Pago_Pago")
        );
        assert!(!truth(
            "SELECT EXISTS (SELECT 1 FROM user_setting WHERE user_id = $1 AND key = 'timezone')"
        )
        .fetch_one(&mut *conn)
        .await
        .unwrap());
        assert_eq!(
            agent_tools::timezone(conn, user).await.unwrap(),
            "Pacific/Pago_Pago"
        );
        // A synced setting, when there is one, comes first.
        run("INSERT INTO user_setting (user_id, key, value, updated_at) VALUES ($1, 'timezone', to_jsonb('Europe/Madrid'::text), now())")
            .execute(&mut *conn).await.unwrap();
        assert_eq!(
            agent_tools::timezone(conn, user).await.unwrap(),
            "Europe/Madrid"
        );
        run("DELETE FROM user_setting WHERE user_id = $1 AND key = 'timezone'")
            .execute(&mut *conn)
            .await
            .unwrap();

        // Before any charge, the reported window is empty and ends at the
        // next local midnight, the same instant a first charge fixes.
        let fresh = agent_tools::usage_at(conn, user, Some(2), at)
            .await
            .unwrap();
        assert_eq!(
            (fresh.used, fresh.limit, fresh.timezone.as_str()),
            (0, Some(2), "Pacific/Pago_Pago")
        );
        // A window ends at the next local midnight (UTC-11 here).
        agent_tools::charge_at(conn, user, Some(2), at)
            .await
            .unwrap();
        assert!(truth("SELECT resets_at = (((now() AT TIME ZONE 'Pacific/Pago_Pago')::date + 1)::timestamp AT TIME ZONE 'Pacific/Pago_Pago') FROM agent_daily_usage WHERE user_id = $1")
            .fetch_one(&mut *conn).await.unwrap());
        agent_tools::charge_at(conn, user, Some(2), at)
            .await
            .unwrap();
        let opened = agent_tools::usage_at(conn, user, Some(2), at)
            .await
            .unwrap();
        assert_eq!((opened.used, opened.resets_at), (2, fresh.resets_at));
        // The refusal carries the window, for the agent's message.
        match agent_tools::charge_at(conn, user, Some(2), at).await {
            Err(crate::error::AppError::DailyLimit(spent)) => assert_eq!(
                (spent.used, spent.limit, spent.resets_at),
                (2, Some(2), fresh.resets_at)
            ),
            other => panic!("expected the daily limit, got {other:?}"),
        }
        // Unlimited plans see no cap.
        assert_eq!(
            agent_tools::usage_at(conn, user, None, at)
                .await
                .unwrap()
                .limit,
            None
        );

        // Moving to a zone already in tomorrow (UTC+14), or back again, keeps
        // the window: no early reset.
        for zone in ["Pacific/Kiritimati", "Pacific/Pago_Pago"] {
            sqlx::query("UPDATE \"user\" SET agent_timezone = $2 WHERE id = $1")
                .bind(user)
                .bind(zone)
                .execute(&mut *conn)
                .await
                .unwrap();
            assert!(agent_tools::charge_at(conn, user, Some(2), at)
                .await
                .is_err());
        }
        assert_eq!(usage_window(conn, user).await, (2, true));

        // Once the reset passes, a new window opens with one call counted.
        run("UPDATE agent_daily_usage SET resets_at = now() - interval '1 second' WHERE user_id = $1")
            .execute(&mut *conn).await.unwrap();
        agent_tools::charge_at(conn, user, Some(2), at)
            .await
            .unwrap();
        assert_eq!(usage_window(conn, user).await, (1, true));

        // A window that closed on a date the zone hasn't left yet (a move to
        // a zone behind): the new one doesn't reopen that date, it runs to the
        // end of the next one.
        run("UPDATE agent_daily_usage SET day = (now() AT TIME ZONE 'Pacific/Pago_Pago')::date, resets_at = now() - interval '1 second' WHERE user_id = $1")
            .execute(&mut *conn).await.unwrap();
        agent_tools::charge_at(conn, user, Some(2), at)
            .await
            .unwrap();
        assert!(truth("SELECT day = (now() AT TIME ZONE 'Pacific/Pago_Pago')::date + 1
                         AND resets_at = (((now() AT TIME ZONE 'Pacific/Pago_Pago')::date + 2)::timestamp AT TIME ZONE 'Pacific/Pago_Pago')
                       FROM agent_daily_usage WHERE user_id = $1")
            .fetch_one(&mut *conn).await.unwrap());

        // A row the previous release wrote (no resets_at) is its UTC day.
        run("UPDATE agent_daily_usage SET day = (now() AT TIME ZONE 'UTC')::date, used = 2, resets_at = NULL WHERE user_id = $1")
            .execute(&mut *conn).await.unwrap();
        assert!(agent_tools::charge_at(conn, user, Some(2), at)
            .await
            .is_err());
        run("UPDATE agent_daily_usage SET day = (now() AT TIME ZONE 'UTC')::date - 1, resets_at = NULL WHERE user_id = $1")
            .execute(&mut *conn).await.unwrap();
        agent_tools::charge_at(conn, user, Some(2), at)
            .await
            .unwrap();
        assert_eq!(usage_window(conn, user).await, (1, true));

        tx.rollback().await.unwrap();
    }

    async fn check_oauth_consent(
        mut state: AppState,
        user: Uuid,
        authorization: &str,
        not_in_pilot: &str,
    ) {
        use crate::middleware::agent_auth::fixture::{claims, sign};
        use axum::{
            extract::{Path, Query},
            http::HeaderMap,
        };
        use serde_json::{json, Value};
        let client = Uuid::new_v4();
        let agent_id = Uuid::new_v4();
        let wrong_user = "wrong-user";
        let wrong_client_request = "wrong-client";
        let wrong_client = Uuid::new_v4();
        let bad_redirect = "bad-redirect";
        let provider_approvals = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let approvals = provider_approvals.clone();
        let provider_revocations = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let revocations = provider_revocations.clone();
        let callback = "http://127.0.0.1:8951/callback";
        let expected = authorization.to_owned();
        let provider = Router::new()
            .route("/auth/v1/oauth/authorizations/{id}", get(move |Path(id): Path<String>, headers: HeaderMap| {
                let expected = expected.clone();
                async move {
                    assert_eq!(headers["authorization"], expected);
                    assert_eq!(headers["apikey"], "fixture-key");
                    Json(json!({"authorization_id":id,"client":{"id":if id == wrong_client_request { wrong_client } else { client },"name":"Remote OAuth"},"user":{"id":if id == wrong_user { Uuid::nil() } else { user }},"redirect_uri":callback,"scope":"openid"}))
                }
            }))
            .route("/auth/v1/oauth/authorizations/{id}/consent", post(move |Path(id): Path<String>, Json(action): Json<Value>| {
                let approvals = approvals.clone();
                async move {
                    if action == json!({"action":"deny"}) {
                        return Json(json!({"redirect_url":format!("{callback}?error=access_denied&state=state")}));
                    }
                    assert_eq!(action, json!({"action":"approve"}));
                    approvals.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let redirect = if id == bad_redirect { "https://different.invalid/?code=fixture-code".into() } else { format!("{callback}?code=fixture-code&state=state") };
                    Json(json!({"redirect_url":redirect}))
                }
            }))
            .route("/auth/v1/user/oauth/grants", axum::routing::delete(move |Query(query): Query<std::collections::HashMap<String, Uuid>>| {
                let revocations = revocations.clone();
                async move {
                    assert_eq!(query.get("client_id"), Some(&client));
                    if revocations.fetch_add(1, std::sync::atomic::Ordering::Relaxed) == 0 {
                        StatusCode::SERVICE_UNAVAILABLE.into_response()
                    } else { (StatusCode::NOT_FOUND, Json(json!({"error_code":"oauth_consent_not_found"}))).into_response() }
                }
            }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut config = (*state.config).clone();
        config.supabase_url = format!("http://{}", listener.local_addr().unwrap());
        config.agents_oauth_anon_key = Some("fixture-key".into());
        config.agents_pilot_user_id = Some(user);
        config.agents_oauth_pilot_client_id = Some(client);
        state.config = config.into();
        let provider = tokio::spawn(async move { axum::serve(listener, provider).await });
        let api = axum_test::TestServer::new(router(state.clone()).with_state(state.clone()));
        let path = "/agents/oauth/e0Z_P4vt54-3FV1zGG3o4tLvpk_qMfJM".to_owned();
        let app_scopes = ["apps:read", "apps:records:read", "apps:write"];
        let request = json!({"agent_id":agent_id,"client_id":client,"scopes":app_scopes,"consent_to_sync":true});
        api.get(&path).await.assert_status(StatusCode::UNAUTHORIZED);
        api.get(&path)
            .add_header("authorization", not_in_pilot)
            .await
            .assert_status_not_found();
        api.get("/agents")
            .add_header("authorization", not_in_pilot)
            .await
            .assert_status_not_found();
        api.get(&format!("/agents/oauth/{wrong_client_request}"))
            .add_header("authorization", authorization)
            .await
            .assert_status_not_found();
        api.get(&format!("/agents/oauth/{wrong_user}"))
            .add_header("authorization", authorization)
            .await
            .assert_status_not_found();
        api.get("/agents/oauth/invalid%2Fidentifier")
            .add_header("authorization", authorization)
            .await
            .assert_status_not_found();
        let preview = api
            .get(&path)
            .add_header("authorization", authorization)
            .await;
        preview.assert_status_ok();
        preview.assert_header(CACHE_CONTROL, "no-store");
        preview.assert_json(&json!({"client_id":client,"client_name":"Remote OAuth","redirect_uri":callback,"identity_scope":"openid"}));
        let denied = api
            .post("/agents/oauth/0Z_P4vt54-3FV1zGG3o4tLvpk_qMfJMe/deny")
            .add_header("authorization", authorization)
            .await;
        denied.assert_status_ok();
        denied.assert_json(
            &json!({"redirect_url":format!("{callback}?error=access_denied&state=state")}),
        );
        assert!(!sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM agent WHERE user_id = $1 AND oauth_client_id = $2)"
        )
        .bind(user)
        .bind(client)
        .fetch_one(&state.pool)
        .await
        .unwrap());
        let mut no_consent = request.clone();
        no_consent["consent_to_sync"] = json!(false);
        api.post(&path)
            .add_header("authorization", authorization)
            .json(&no_consent)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
        api.post(&format!("/agents/oauth/{bad_redirect}"))
            .add_header("authorization", authorization)
            .json(&request)
            .await
            .assert_status(StatusCode::INTERNAL_SERVER_ERROR);
        let count = provider_approvals.load(std::sync::atomic::Ordering::Relaxed);
        assert_eq!(count, 1);
        let approved = api
            .post(&path)
            .add_header("authorization", authorization)
            .json(&request)
            .await;
        approved.assert_status_ok();
        approved.assert_header(CACHE_CONTROL, "no-store");
        approved.assert_json(
            &json!({"redirect_url":format!("{callback}?code=fixture-code&state=state")}),
        );
        api.post(&path)
            .add_header("authorization", authorization)
            .json(&request)
            .await
            .assert_status(StatusCode::CONFLICT);
        assert_eq!(
            provider_approvals.load(std::sync::atomic::Ordering::Relaxed),
            2
        );
        let linked = sqlx::query_as::<_, (Uuid, Vec<String>, Option<Vec<u8>>)>(
            "SELECT oauth_client_id, scopes, token_hash FROM agent WHERE id = $1 AND user_id = $2",
        )
        .bind(agent_id)
        .bind(user)
        .fetch_one(&state.pool)
        .await
        .unwrap();
        assert_eq!(
            linked,
            (client, app_scopes.map(String::from).to_vec(), None)
        );

        let mut old_claims = claims(user, client);
        old_claims["iss"] = json!(format!("{}/auth/v1", state.config.supabase_url));
        old_claims["iat"] = json!(Utc::now().timestamp() - 30);
        let old_token = format!("Bearer {}", sign(&old_claims));
        let whoami = "/agent/v1/whoami";
        let mut denied_claims = old_claims.clone();
        denied_claims["client_id"] = json!(wrong_client);
        // Even a previously created, active grant is excluded by the pilot.
        sqlx::query("INSERT INTO agent (id, user_id, oauth_client_id, name, scopes) VALUES ($1,$2,$3,'Not in the pilot',ARRAY['tasks:read'])")
            .bind(Uuid::new_v4()).bind(user).bind(wrong_client).execute(&state.pool).await.unwrap();
        api.get(whoami)
            .add_header("authorization", format!("Bearer {}", sign(&denied_claims)))
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        let identity = api
            .get(whoami)
            .add_header("authorization", &old_token)
            .await;
        identity.assert_status_ok();
        assert_eq!(identity.json::<Value>()["scopes"], json!(app_scopes));
        let installation = Uuid::new_v4();
        let manifest = json!({"schema_version":1,"id":"oauth-app","name":"OAuth App","version":"1.0.0",
            "collections":[{"key":"items","kind":"item","fields":[{"key":"title","type":"text"}]}],
            "views":[{"id":"main","blocks":[{"type":"text","text":"Hello"}]}]});
        sqlx::query("INSERT INTO plugin (id,user_id,slug,manifest,installed_on) VALUES ($1,$2,'oauth-app',$3,'2025-01-02')")
            .bind(installation).bind(user).bind(manifest).execute(&state.pool).await.unwrap();
        let records = format!("/agent/v1/apps/{installation}/records");
        let record = Uuid::new_v4();
        if state.config.agents_app_engine_path.is_some() {
            api.post(&records)
                .add_header("authorization", &old_token)
                .json(&json!({"action":"add","id":record,"collection":"items","data":{"title":"A card"}}))
                .await
                .assert_status(StatusCode::CREATED);
        }
        let read = api
            .get(&format!("{records}?collection=items"))
            .add_header("authorization", &old_token)
            .await;
        read.assert_status_ok();
        if state.config.agents_app_engine_path.is_some() {
            assert_eq!(read.json::<Value>()["records"][0]["id"], json!(record));
        }
        let old_grant = format!("/agents/{agent_id}");
        let mut unconfigured = state.clone();
        std::sync::Arc::make_mut(&mut unconfigured.config).agents_oauth_anon_key = None;
        let unconfigured_api =
            axum_test::TestServer::new(router(unconfigured.clone()).with_state(unconfigured));
        unconfigured_api
            .delete(&old_grant)
            .add_header("authorization", authorization)
            .await
            .assert_status(StatusCode::ACCEPTED);
        assert_eq!(
            provider_revocations.load(std::sync::atomic::Ordering::Relaxed),
            0
        );
        let pending = api
            .delete(&old_grant)
            .add_header("authorization", authorization)
            .await;
        pending.assert_status(StatusCode::ACCEPTED);
        pending.assert_json(&json!({"provider_revocation_pending":true}));
        let pending_url = "/agents?include_pending_revocations=true";
        let list = api
            .get(pending_url)
            .add_header("authorization", authorization)
            .await;
        list.assert_status_ok();
        let listed = list.json::<Vec<Value>>();
        assert!(listed
            .iter()
            .any(|entry| entry["id"] == json!(agent_id)
                && entry["provider_revocation_pending"] == true));
        api.get(whoami)
            .add_header("authorization", &old_token)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        let next_agent = Uuid::new_v4();
        let next_path = format!("/agents/oauth/{}", Uuid::new_v4());
        let next_request = json!({"agent_id":next_agent,"client_id":client,"scopes":["habits:read"],"consent_to_sync":true});
        api.post(&next_path)
            .add_header("authorization", authorization)
            .json(&next_request)
            .await
            .assert_status(StatusCode::CONFLICT);
        api.delete(&old_grant)
            .add_header("authorization", authorization)
            .await
            .assert_status(StatusCode::NO_CONTENT);
        let cooling = api
            .post(&next_path)
            .add_header("authorization", authorization)
            .json(&next_request)
            .await;
        cooling.assert_status(StatusCode::CONFLICT);
        cooling.assert_json(&json!({"error":"oauth_revocation_cooling_down"}));
        let listed = api
            .get(pending_url)
            .add_header("authorization", authorization)
            .await
            .json::<Vec<Value>>();
        assert!(!listed.iter().any(|entry| entry["id"] == json!(agent_id)));
        // Move the fixture clock past the short inter-provider skew window.
        sqlx::query("UPDATE agent SET revoked_at = clock_timestamp() - interval '20 seconds', oauth_provider_revoked_at = clock_timestamp() - interval '20 seconds' WHERE id = $1")
            .bind(agent_id).execute(&state.pool).await.unwrap();
        api.post(&next_path)
            .add_header("authorization", authorization)
            .json(&next_request)
            .await
            .assert_status_ok();
        api.get(whoami)
            .add_header("authorization", &old_token)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        let cutoff: i64 = sqlx::query_scalar("SELECT oauth_token_min_iat FROM agent WHERE id = $1")
            .bind(next_agent)
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert!(cutoff > old_claims["iat"].as_i64().unwrap());
        old_claims["iat"] = json!(cutoff);
        let fresh_token = format!("Bearer {}", sign(&old_claims));
        let connected = api
            .get(whoami)
            .add_header("authorization", &fresh_token)
            .await;
        connected.assert_status_ok();
        let identity = connected.json::<Value>();
        assert_eq!(identity["agent_id"], json!(next_agent));
        assert_eq!(identity["scopes"], json!(["habits:read"]));
        api.delete(&old_grant)
            .add_header("authorization", authorization)
            .await
            .assert_status(StatusCode::NO_CONTENT);
        assert_eq!(
            provider_revocations.load(std::sync::atomic::Ordering::Relaxed),
            2
        );
        api.get(whoami)
            .add_header("authorization", &fresh_token)
            .await
            .assert_status_ok();
        provider.abort();
    }

    async fn check_oauth_binding(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        other: Uuid,
        owner: &str,
    ) {
        use crate::middleware::agent_auth::fixture::{claims, sign};
        use serde_json::json;
        let client = Uuid::new_v4();
        let agent_id = Uuid::new_v4();
        let signed = claims(user, client);
        let token = format!("Bearer {}", sign(&signed));
        let who = "/agent/v1/whoami";
        server
            .get(who)
            .add_header("authorization", &token)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        sqlx::query!("INSERT INTO agent (id, user_id, oauth_client_id, name, scopes) VALUES ($1, $2, $3, 'Remote fixture', ARRAY['tasks:read'])", agent_id, user, client)
            .execute(pool).await.unwrap();
        let response = server.get(who).add_header("authorization", &token).await;
        response.assert_status_ok();
        let identity = response.json::<serde_json::Value>();
        assert_eq!(identity["agent_id"], json!(agent_id));
        assert_eq!(identity["scopes"], json!(["tasks:read"]));
        server
            .get("/agent/v1/workspaces")
            .add_header("authorization", &token)
            .await
            .assert_status_ok();
        server
            .get("/agent/v1/habits")
            .add_header("authorization", &token)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        let foreign = format!("Bearer {}", sign(&claims(other, client)));
        server
            .get(who)
            .add_header("authorization", &foreign)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        let mut general = signed;
        general["aud"] = json!("authenticated");
        let general = format!("Bearer {}", sign(&general));
        server
            .get(who)
            .add_header("authorization", &general)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        server
            .get("/agents")
            .add_header("authorization", &general)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        // The fixture has no provider key: local access is revoked, but the
        // provider revocation must still be shown as pending.
        server
            .delete(&format!("/agents/{agent_id}"))
            .add_header("authorization", owner)
            .await
            .assert_status(StatusCode::ACCEPTED);
        server
            .get(who)
            .add_header("authorization", &token)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
    }

    async fn check_meetings(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        other: Uuid,
        agent: Uuid,
        token: &str,
    ) {
        use serde_json::{json, Value};
        let own: Uuid = sqlx::query_scalar(
            "SELECT id FROM workspace WHERE owner_id=$1 AND deleted_at IS NULL LIMIT 1",
        )
        .bind(user)
        .fetch_one(pool)
        .await
        .unwrap();
        let foreign: Uuid = sqlx::query_scalar(
            "SELECT id FROM workspace WHERE owner_id=$1 AND deleted_at IS NULL LIMIT 1",
        )
        .bind(other)
        .fetch_one(pool)
        .await
        .unwrap();
        let mut ids = [Uuid::new_v4(), Uuid::new_v4()];
        ids.sort();
        let other_id = Uuid::new_v4();
        let deleted = Uuid::new_v4();
        for (id, ws, removed) in [
            (ids[0], own, false),
            (ids[1], own, false),
            (other_id, foreign, false),
            (deleted, own, true),
        ] {
            sqlx::query("INSERT INTO meeting (id,workspace_id,title,time,duration_minutes,google_event_id,extra,deleted_at)
                VALUES ($1,$2,'Fixture','2025-02-02T03:00:00Z',25,'private-identifier','{\"notes\":\"private-note\"}',CASE WHEN $3 THEN now() END)")
                .bind(id).bind(ws).bind(removed).execute(pool).await.unwrap();
        }
        let list = "/agent/v1/meetings?date=2025-02-01";
        server
            .get(list)
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        sqlx::query("UPDATE agent SET scopes = array_append(scopes, 'meetings:read') WHERE id=$1 AND user_id=$2")
            .bind(agent).bind(user).execute(pool).await.unwrap();
        let first = server
            .get(&format!("{list}&limit=1"))
            .add_header("authorization", token)
            .await;
        first.assert_status_ok();
        let first = first.json::<Value>();
        assert_eq!(first["timezone"], "America/Los_Angeles");
        assert_eq!(first["meetings"][0]["id"], json!(ids[0]));
        assert!(!first.to_string().contains("private-"));
        let next = server
            .get(&format!(
                "{list}&after_time=2025-02-02T03:00:00Z&after_id={}",
                ids[0]
            ))
            .add_header("authorization", token)
            .await;
        next.assert_status_ok();
        assert_eq!(next.json::<Value>()["meetings"][0]["id"], json!(ids[1]));
        let path = format!("/agent/v1/meetings/{}", ids[0]);
        let request =
            json!({"action":"log","expected_updated_at":first["meetings"][0]["updated_at"]});
        server
            .patch(&path)
            .add_header("authorization", token)
            .json(&request)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        sqlx::query("UPDATE agent SET scopes = array_append(scopes, 'meetings:write') WHERE id=$1 AND user_id=$2")
            .bind(agent).bind(user).execute(pool).await.unwrap();
        for id in [other_id, deleted] {
            server
                .patch(&format!("/agent/v1/meetings/{id}"))
                .add_header("authorization", token)
                .json(&request)
                .await
                .assert_status_not_found();
        }
        server
            .patch(&path)
            .add_header("authorization", token)
            .json(&request)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        sqlx::query("UPDATE subscription SET feature_overrides = jsonb_build_object('agent_uses_per_day',(SELECT used + 3 FROM agent_daily_usage WHERE user_id = $1)) WHERE user_id=$1")
            .bind(user).execute(pool).await.unwrap();
        let log = server
            .patch(&path)
            .add_header("authorization", token)
            .json(&request)
            .await;
        log.assert_status_ok();
        let log = log.json::<Value>();
        assert_eq!(log["meeting"]["logged_minutes"], 25);
        let stale = json!({"action":"set_tracking","mode":"off","expected_updated_at":first["meetings"][0]["updated_at"]});
        server
            .patch(&path)
            .add_header("authorization", token)
            .json(&stale)
            .await
            .assert_status(StatusCode::CONFLICT);
        let tracking = json!({"action":"set_tracking","mode":"off","expected_updated_at":log["meeting"]["updated_at"]});
        let tracked = server
            .patch(&path)
            .add_header("authorization", token)
            .json(&tracking)
            .await;
        tracked.assert_status_ok();
        let tracked = tracked.json::<Value>();
        assert_eq!(tracked["meeting"]["track_mode"], "off");
        assert_eq!(tracked["meeting"]["logged_minutes"], 25);
        server
            .patch(&path)
            .add_header("authorization", token)
            .json(&request)
            .await
            .assert_same_receipt(&tracked);

        sqlx::query("UPDATE agent SET scopes = array_remove(scopes, 'meetings:read') WHERE id=$1 AND user_id=$2")
            .bind(agent).bind(user).execute(pool).await.unwrap();
        let write_only_update = json!({"action":"set_tracking","mode":"once","expected_updated_at":tracked["meeting"]["updated_at"]});
        let changed = server
            .patch(&path)
            .add_header("authorization", token)
            .json(&write_only_update)
            .await;
        changed.assert_status_ok();
        let changed = changed.json::<Value>();
        assert!(changed["meeting"]["updated_at"].is_string());
        assert_eq!(
            sans_usage(changed.clone()),
            json!({"meeting":{"id":ids[0],"updated_at":changed["meeting"]["updated_at"]}})
        );
        server
            .patch(&path)
            .add_header("authorization", token)
            .json(&write_only_update)
            .await
            .assert_status(StatusCode::CONFLICT);
        sqlx::query("UPDATE agent SET scopes = array_append(scopes, 'meetings:read') WHERE id=$1 AND user_id=$2")
            .bind(agent).bind(user).execute(pool).await.unwrap();
    }

    async fn check_app_mutations(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        agent: Uuid,
        token: &str,
    ) {
        use serde_json::{json, Value};
        let installation = Uuid::new_v4();
        let parent = Uuid::new_v4();
        let child = Uuid::new_v4();
        let manifest = json!({"schema_version":1,"id":"writing-app","name":"Writing App","version":"1.0.0",
            "collections":[{"key":"books","kind":"item","fields":[{"key":"name","type":"text"},
                {"key":"read","type":"boolean","optional":true},{"key":"finished_on","type":"date","optional":true},
                {"key":"task","type":"task","optional":true}]},
                {"key":"notes","kind":"item","fields":[{"key":"book","type":"ref","collection":"books"}]},
                {"key":"daily","kind":"daily","fields":[{"key":"done","type":"boolean"}]}],
            "computed":{"book_count":{"count":"books"},"day_count":{"count":"daily","range":"today"},"week_count":{"count":"daily","range":"this_week"}},
            "hooks":[{"on":"daily_report","line":"Daily: {$day_count}"},{"on":"weekly_report","line":"Weekly: {$week_count}"}],
            "rules":[{"collection":"books","when":{"read":true},"set":{"finished_on":"$today_date"},"only_if_empty":true}],
            "views":[{"id":"main","blocks":[{"type":"text","text":"Hello"}]}]});
        sqlx::query("INSERT INTO plugin (id,user_id,slug,manifest,installed_on) VALUES ($1,$2,'writing-app',$3,'2025-01-02')")
            .bind(installation).bind(user).bind(manifest).execute(pool).await.unwrap();
        let path = format!("/agent/v1/apps/{installation}/records");
        let add = json!({"action":"add","id":parent,"collection":"books","data":{"name":"Dune","read":true}});
        let denied = server
            .post(&path)
            .add_header("authorization", token)
            .json(&add)
            .await;
        denied.assert_status(StatusCode::FORBIDDEN);
        denied.assert_json(&json!({"error":"insufficient_scope","required_scope":"apps:write"}));
        sqlx::query("UPDATE agent SET scopes = array_append(scopes, 'apps:write') WHERE id=$1 AND user_id=$2")
            .bind(agent).bind(user).execute(pool).await.unwrap();
        if std::env::var_os("AGENTS_APP_ENGINE_PATH").is_none() {
            server
                .post(&path)
                .add_header("authorization", token)
                .json(&add)
                .await
                .assert_status(StatusCode::SERVICE_UNAVAILABLE);
            return;
        }
        // The original flow makes 9 metered writes; the select-label block below
        // makes 2 more (by_label + by_value). Give exact margin: used + 11.
        sqlx::query("UPDATE subscription SET feature_overrides = jsonb_build_object('agent_uses_per_day',(SELECT used + 11 FROM agent_daily_usage WHERE user_id = $1)) WHERE user_id=$1")
            .bind(user).execute(pool).await.unwrap();
        let invalid = json!({"action":"add","id":parent,"collection":"books","data":{"name":123}});
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&invalid)
            .await
            .assert_status(StatusCode::BAD_REQUEST);

        // ── select label resolution ─────────────────────────────────────────
        // Install a minimal app with a user_editable select whose labels don't
        // match the values (the Kanban production scenario).
        let kanban_id = Uuid::new_v4();
        let card_id = Uuid::new_v4();
        let kanban_manifest = json!({
            "schema_version": 1, "id": "kanban-test", "name": "Kanban", "version": "1.0.0",
            "collections": [{"key":"card","kind":"item","fields":[
                {"key":"title","type":"text"},
                {"key":"status","type":"select","user_editable":true,
                 "options":[{"value":"todo","label":"To do"},{"value":"doing","label":"In progress"},{"value":"done","label":"Done"}],
                 "default":"todo"}
            ]}],
            "views":[{"id":"main","blocks":[{"type":"text","text":"x"}]}]
        });
        // User renamed labels: todo→Backlog, doing→To do, done→In progress, backlog→Done
        let kanban_settings = json!({
            "options:card.status": [
                {"value":"todo","label":"Backlog"},
                {"value":"doing","label":"To do"},
                {"value":"done","label":"In progress"},
                {"value":"backlog","label":"Done"},
                {"value":"paused","label":"Waiting"},
                {"value":"blocked","label":"WAITING"}
            ]
        });
        sqlx::query("INSERT INTO plugin (id,user_id,slug,manifest,settings,installed_on) VALUES ($1,$2,'kanban-test',$3,$4,'2026-01-01')")
            .bind(kanban_id).bind(user).bind(kanban_manifest).bind(kanban_settings)
            .execute(pool).await.unwrap();
        let kpath = format!("/agent/v1/apps/{kanban_id}/records");

        // Write by label: "Backlog" should map to value "todo".
        let by_label = json!({"action":"add","id":card_id,"collection":"card","data":{"title":"Task","status":"Backlog"}});
        let saved_label = server
            .post(&kpath)
            .add_header("authorization", token)
            .json(&by_label)
            .await;
        saved_label.assert_status(StatusCode::CREATED);
        let persisted_label: Value =
            sqlx::query_scalar("SELECT data FROM plugin_record WHERE user_id=$1 AND id=$2")
                .bind(user)
                .bind(card_id)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(
            persisted_label["status"],
            json!("todo"),
            "label 'Backlog' must store value 'todo'"
        );

        // Exact value wins over the label of backlog.
        let value_card_id = Uuid::new_v4();
        let by_value = json!({"action":"add","id":value_card_id,"collection":"card","data":{"title":"Task2","status":"done"}});
        server
            .post(&kpath)
            .add_header("authorization", token)
            .json(&by_value)
            .await
            .assert_status(StatusCode::CREATED);

        let persisted_value: Value =
            sqlx::query_scalar("SELECT data FROM plugin_record WHERE user_id=$1 AND id=$2")
                .bind(user)
                .bind(value_card_id)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(persisted_value["status"], json!("done"));

        // No exact value; two distinct labels match ignoring case.
        let ambiguous = json!({"action":"add","id":Uuid::new_v4(),"collection":"card","data":{"title":"X","status":"waiting"}});
        let amb_resp = server
            .post(&kpath)
            .add_header("authorization", token)
            .json(&ambiguous)
            .await;
        amb_resp.assert_status(StatusCode::BAD_REQUEST);
        let amb_body = amb_resp.json::<Value>();
        assert_eq!(
            amb_body["error"],
            json!("app_record_select_ambiguous"),
            "expected select ambiguous error"
        );
        assert_eq!(amb_body["field"], json!("status"));
        assert!(
            amb_body["options"]
                .as_array()
                .is_some_and(|v| !v.is_empty()),
            "expected options array in error body"
        );
        // ── end select label resolution ─────────────────────────────────────

        // Match a connection that approved discovery and writing, but not reading records.
        sqlx::query("UPDATE agent SET scopes=array_remove(scopes,'apps:records:read') WHERE id=$1")
            .bind(agent)
            .execute(pool)
            .await
            .unwrap();
        let denied = server
            .get(&format!("{path}?collection=books"))
            .add_header("authorization", token)
            .await;
        denied.assert_status(StatusCode::FORBIDDEN);
        denied.assert_json(
            &json!({"error":"insufficient_scope","required_scope":"apps:records:read"}),
        );
        let saved = server
            .post(&path)
            .add_header("authorization", token)
            .json(&add)
            .await;
        saved.assert_status(StatusCode::CREATED);
        let saved = saved.json::<Value>();
        sqlx::query("UPDATE agent SET scopes=array_append(scopes,'apps:records:read') WHERE id=$1")
            .bind(agent)
            .execute(pool)
            .await
            .unwrap();
        assert!(saved["record"].get("data").is_none());
        let persisted: Value =
            sqlx::query_scalar("SELECT data FROM plugin_record WHERE user_id=$1 AND id=$2")
                .bind(user)
                .bind(parent)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(persisted["name"], "Dune");
        assert!(persisted["finished_on"].as_str().is_some());
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&add)
            .await
            .assert_same_receipt(&saved);
        server.post(&path).add_header("authorization",token).json(&json!({"action":"add","id":child,"collection":"notes","data":{"book":Uuid::new_v4()}}))
            .await.assert_status(StatusCode::BAD_REQUEST);
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&json!({"action":"add","id":child,"collection":"notes","data":{"book":parent}}))
            .await
            .assert_status(StatusCode::CREATED);
        let day = json!({"action":"set_day","collection":"daily","day":"2026-03-05","expected_updated_at":null,"data":{"done":true}});
        let daily = server
            .post(&path)
            .add_header("authorization", token)
            .json(&day)
            .await;
        daily.assert_status(StatusCode::CREATED);
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&day)
            .await
            .assert_same_receipt(&daily.json::<Value>());
        let values = format!("/agent/v1/apps/{installation}/values?keys=book_count");
        let computed = server.get(&values).add_header("authorization", token).await;
        computed.assert_same_receipt(&json!({"app_id":installation,"values":{"book_count":1}}));
        // Metered: the evaluation reports the day's usage.
        assert!(computed.json::<Value>()["usage"]["used"].is_number());
        let daily_report = format!("/agent/v1/reports/daily?date=2026-03-05&app_id={installation}");
        let weekly_report =
            format!("/agent/v1/reports/weekly?date=2026-03-05&app_id={installation}");
        sqlx::query("UPDATE agent SET scopes=array_remove(scopes,'apps:records:read') WHERE id=$1")
            .bind(agent)
            .execute(pool)
            .await
            .unwrap();
        let denied = server
            .get(&daily_report)
            .add_header("authorization", token)
            .await;
        denied.assert_status(StatusCode::FORBIDDEN);
        denied.assert_json(
            &json!({"error":"insufficient_scope","required_scope":"apps:records:read"}),
        );
        sqlx::query("UPDATE agent SET scopes=array_append(scopes,'apps:records:read') WHERE id=$1")
            .bind(agent)
            .execute(pool)
            .await
            .unwrap();
        server
            .get(&format!("{daily_report}&workspace_id={}", Uuid::new_v4()))
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
        server
            .get(&format!(
                "/agent/v1/reports/daily?app_id={}",
                Uuid::new_v4()
            ))
            .add_header("authorization", token)
            .await
            .assert_status_not_found();
        for (report, line) in [(daily_report, "Daily: 1"), (weekly_report, "Weekly: 1")] {
            let response = server.get(&report).add_header("authorization", token).await;
            response.assert_status_ok();
            assert_eq!(
                response.json::<Value>()["app"],
                json!({"app_id":installation,"lines":[line]})
            );
        }
        let read = server
            .get(&format!("{path}?collection=books"))
            .add_header("authorization", token)
            .await;
        read.assert_status_ok();
        let record = &read.json::<Value>()["records"][0];
        assert_eq!(record["id"], json!(parent));
        let updated = server.post(&path).add_header("authorization", token)
            .json(&json!({"action":"update","id":parent,"expected_updated_at":record["updated_at"],"data":{"name":"Dune Messiah"}})).await;
        updated.assert_status_ok();
        let task: Uuid = sqlx::query_scalar("SELECT t.id FROM task t JOIN workspace w ON w.id=t.workspace_id WHERE w.owner_id=$1 AND w.deleted_at IS NULL AND t.deleted_at IS NULL ORDER BY t.id LIMIT 1")
            .bind(user).fetch_one(pool).await.unwrap();
        let linked = server.post(&path).add_header("authorization", token)
            .json(&json!({"action":"link_task","id":parent,"field":"task","task_id":task,"expected_updated_at":updated.json::<Value>()["record"]["updated_at"]})).await;
        linked.assert_status_ok();
        let remove = json!({"action":"delete","id":parent,"expected_updated_at":linked.json::<Value>()["record"]["updated_at"],"confirm":true});
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&remove)
            .await
            .assert_same_receipt(&json!({"deleted_count":2}));
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&remove)
            .await
            .assert_json(&json!({"deleted_count":0}));
        server
            .get(&values)
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        let live: i64 = sqlx::query_scalar("SELECT count(*) FROM plugin_record WHERE user_id=$1 AND plugin_id=$2 AND deleted_at IS NULL")
            .bind(user).bind(installation).fetch_one(pool).await.unwrap();
        assert_eq!(live, 1);
    }

    async fn check_app_discovery(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        other: Uuid,
        agent: Uuid,
        token: &str,
    ) {
        use serde_json::{json, Value};
        let list = "/agent/v1/apps";
        server
            .get(list)
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        sqlx::query("UPDATE agent SET scopes = array_append(scopes, 'apps:read') WHERE id = $1 AND user_id = $2")
            .bind(agent).bind(user).execute(pool).await.unwrap();
        let mut live = [Uuid::new_v4(), Uuid::new_v4()];
        live.sort();
        let disabled = Uuid::new_v4();
        let deleted = Uuid::new_v4();
        let foreign = Uuid::new_v4();
        for (id, owner, enabled, removed) in [
            (live[0], user, true, false),
            (live[1], user, true, false),
            (disabled, user, false, false),
            (deleted, user, true, true),
            (foreign, other, true, false),
        ] {
            sqlx::query("INSERT INTO plugin (id, user_id, slug, manifest, settings, enabled, deleted_at, installed_on)
                         VALUES ($1,$2,'test-app',$3,$4,$5,CASE WHEN $6 THEN now() END,'2026-03-05')")
                .bind(id).bind(owner).bind(json!({"id":"test-app", "name":"Test App", "version":"1.0.0",
                    "collections":[{"key":"items","kind":"daily","fields":[{"key":"label","type":"text"}]},
                    {"key":"other","kind":"item","fields":[{"key":"label","type":"text"}]}]}))
                .bind(json!({"options:items.label":[{"value":"custom","label":"Custom"}], "unrelated":"secret-placeholder"}))
                .bind(enabled).bind(removed).execute(pool).await.unwrap();
        }
        let first = server
            .get(&format!("{list}?limit=1"))
            .add_header("authorization", token)
            .await;
        first.assert_status_ok();
        first.assert_header(CACHE_CONTROL, "no-store");
        let first = first.json::<Value>();
        assert_eq!(first["apps"][0]["app_id"], json!(live[0]));
        assert_eq!(first["next_after_id"], json!(live[0]));
        assert!(first["apps"][0].get("manifest").is_none());
        let second = server
            .get(&format!("{list}?limit=1&after_id={}", live[0]))
            .add_header("authorization", token)
            .await;
        second.assert_status_ok();
        let second = second.json::<Value>();
        assert_eq!(second["apps"].as_array().unwrap().len(), 1);
        assert_eq!(second["apps"][0]["app_id"], json!(live[1]));
        assert!(second["next_after_id"].is_null());
        let describe = server
            .get(&format!("{list}/{}", live[0]))
            .add_header("authorization", token)
            .await;
        describe.assert_status_ok();
        let describe = describe.json::<Value>();
        assert_eq!(describe["manifest"]["id"], "test-app");
        assert!(describe.get("settings").is_none());
        assert_eq!(
            describe["option_overrides"],
            json!({"options:items.label":[{"value":"custom","label":"Custom"}]})
        );
        let denied = server
            .get(&format!("{list}/{}/records?collection=items", live[0]))
            .add_header("authorization", token)
            .await;
        denied.assert_status(StatusCode::FORBIDDEN);
        denied.assert_json(
            &json!({"error":"insufficient_scope","required_scope":"apps:records:read"}),
        );
        sqlx::query("UPDATE agent SET scopes = array_append(scopes, 'apps:records:read') WHERE id = $1 AND user_id = $2")
            .bind(agent).bind(user).execute(pool).await.unwrap();
        for unavailable in [disabled, deleted, foreign] {
            server
                .get(&format!("{list}/{unavailable}"))
                .add_header("authorization", token)
                .await
                .assert_status_not_found();
            server
                .get(&format!("{list}/{unavailable}/records?collection=items"))
                .add_header("authorization", token)
                .await
                .assert_status_not_found();
        }
        let mut records = [Uuid::new_v4(), Uuid::new_v4()];
        records.sort();
        for (rid, installation, owner, collection, day, removed) in [
            (records[0], live[0], user, "items", "2026-03-05", false),
            (records[1], live[0], user, "items", "2026-03-06", false),
            (Uuid::new_v4(), live[0], user, "items", "2026-03-05", true),
            (Uuid::new_v4(), live[0], user, "other", "2026-03-05", false),
            (Uuid::new_v4(), live[1], user, "items", "2026-03-05", false),
            (records[0], foreign, other, "items", "2026-03-05", false),
        ] {
            sqlx::query(
                "INSERT INTO plugin_record (id,user_id,plugin_id,collection,day,data,deleted_at)
                VALUES ($1,$2,$3,$4,$5::text::date,$6,CASE WHEN $7 THEN now() END)",
            )
            .bind(rid)
            .bind(owner)
            .bind(installation)
            .bind(collection)
            .bind(day)
            .bind(json!({"label":"Kept", "retired":"Ignore", "_position":5}))
            .bind(removed)
            .execute(pool)
            .await
            .unwrap();
        }
        let path = format!("{list}/{}/records", live[0]);
        let first = server
            .get(&format!("{path}?collection=items&limit=1"))
            .add_header("authorization", token)
            .await;
        first.assert_header(CACHE_CONTROL, "no-store");
        first.assert_status_ok();
        let first = first.json::<Value>();
        assert_eq!(first["next_after_id"], json!(records[0]));
        assert_eq!(first["records"].as_array().unwrap().len(), 1);
        assert_eq!(first["records"][0]["data"], json!({"label":"Kept"}));
        let next = server
            .get(&format!(
                "{path}?collection=items&limit=1&after_id={}",
                records[0]
            ))
            .add_header("authorization", token)
            .await;
        next.assert_status_ok();
        let next = next.json::<Value>();
        assert_eq!(next["records"][0]["id"], json!(records[1]));
        assert!(next["next_after_id"].is_null());
        let day = server
            .get(&format!("{path}?collection=items&day=2026-03-05"))
            .add_header("authorization", token)
            .await;
        day.assert_status_ok();
        assert_eq!(day.json::<Value>()["records"].as_array().unwrap().len(), 1);
        server
            .get(&format!("{path}?collection=unknown"))
            .add_header("authorization", token)
            .await
            .assert_status_not_found();
        server
            .get(&format!("{path}?collection=other&day=2026-03-05"))
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }

    async fn check_focus_history(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        other: Uuid,
        task: Uuid,
        agent: Uuid,
        token: &str,
    ) {
        use serde_json::json;
        let owned: Uuid = sqlx::query_scalar("SELECT workspace_id FROM task WHERE id = $1")
            .bind(task)
            .fetch_one(pool)
            .await
            .unwrap();
        let foreign: Uuid =
            sqlx::query_scalar("SELECT id FROM workspace WHERE owner_id = $1 LIMIT 1")
                .bind(other)
                .fetch_one(pool)
                .await
                .unwrap();
        sqlx::query("INSERT INTO user_setting (user_id, key, value) VALUES ($1,'timezone','\"America/Los_Angeles\"') ON CONFLICT (user_id,key) DO UPDATE SET value = EXCLUDED.value")
            .bind(user).execute(pool).await.unwrap();
        for (ws, mode, status, seconds, deleted) in [
            (owned, "stopwatch", "completed", 300, false),
            (owned, "pomodoro", "interrupted", 120, false),
            (owned, "pomodoro", "completed", 1500, false),
            (owned, "stopwatch", "completed", 700, true),
            (foreign, "stopwatch", "completed", 7200, false),
        ] {
            sqlx::query("INSERT INTO pomodoro_session (id,workspace_id,mode,kind,status,started_at,actual_duration_seconds,deleted_at) VALUES ($1,$2,$3,'focus',$4,'2025-01-03T02:00:00Z',$5,CASE WHEN $6 THEN now() END)")
                .bind(Uuid::new_v4()).bind(ws).bind(mode).bind(status).bind(seconds).bind(deleted).execute(pool).await.unwrap();
        }
        let url = "/agent/v1/focus-history?from=2025-01-02&to=2025-01-03";
        server
            .get(&format!("{url}&workspace_id={foreign}"))
            .add_header("authorization", token)
            .await
            .assert_status_not_found();
        server
            .get(url)
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 21}' WHERE user_id = $1").bind(user).execute(pool).await.unwrap();
        server.get(url).add_header("authorization", token).await.assert_same_receipt(&json!({
            "timezone":"America/Los_Angeles", "from":"2025-01-02", "to":"2025-01-03",
            "days":[{"date":"2025-01-02","focus_seconds":1920,"pomodoros":1}, {"date":"2025-01-03","focus_seconds":0,"pomodoros":0}]
        }));
        server
            .get(url)
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);

        let daily = "/agent/v1/reports/daily?date=2025-01-02";
        let weekly = "/agent/v1/reports/weekly?date=2025-01-03";
        server
            .get(daily)
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        sqlx::query("UPDATE agent SET scopes = array_append(scopes, 'reports:summary:read') WHERE id = $1 AND user_id = $2")
            .bind(agent).bind(user).execute(pool).await.unwrap();
        server
            .get(daily)
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\":23}' WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        sqlx::query("INSERT INTO user_setting (user_id,key,value) VALUES ($1,'week_start','6')")
            .bind(user)
            .execute(pool)
            .await
            .unwrap();
        for (ws, logged, removed) in [
            (owned, true, false),
            (owned, true, true),
            (owned, false, false),
            (foreign, true, false),
        ] {
            sqlx::query("INSERT INTO meeting (id,workspace_id,title,time,logged,logged_minutes,deleted_at) VALUES ($1,$2,'Do not expose titles','2025-01-03T02:05:00Z',$3,15,CASE WHEN $4 THEN now() END)")
                .bind(Uuid::new_v4()).bind(ws).bind(logged).bind(removed).execute(pool).await.unwrap();
        }
        sqlx::query("UPDATE task SET status = 'done', completed_at = '2025-01-03T02:00:00Z' WHERE workspace_id = $1 AND deleted_at IS NULL")
            .bind(owned).execute(pool).await.unwrap();
        server
            .get(&format!("{daily}&workspace_id={foreign}"))
            .add_header("authorization", token)
            .await
            .assert_status_not_found();
        for (path, from, to) in [
            (daily, "2025-01-02", "2025-01-02"),
            (weekly, "2024-12-29", "2025-01-04"),
        ] {
            let response = server.get(path).add_header("authorization", token).await;
            response.assert_status_ok();
            response.assert_header(CACHE_CONTROL, "no-store");
            let body = response.json::<serde_json::Value>();
            assert_eq!(body["from"], from);
            assert_eq!(body["to"], to);
            assert_eq!(body["summary"]["focus_seconds"], 1920);
            assert_eq!(body["summary"]["pomodoros"], 1);
            assert_eq!(body["summary"]["tasks_completed"], 1);
            assert_eq!(body["summary"]["meetings_logged"], 1);
            assert_eq!(body["summary"]["meeting_seconds"], 900);
            assert_eq!(body["summary"]["by_project"][0]["seconds"], 1920);
            assert!(!body.to_string().contains("Do not expose titles"));
        }
        server
            .get(daily)
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
    }

    async fn check_habit_tools(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        other: Uuid,
        token: &str,
        owner: &str,
        device: &str,
    ) {
        use serde_json::json;
        let habit = Uuid::from_u128(1);
        let foreign_habit = Uuid::new_v4();
        let archived = Uuid::new_v4();
        let deleted = Uuid::new_v4();
        for (id, owner, fields) in [
            (
                habit,
                user,
                json!({"unit":"pages", "endDate":"2020-01-03", "challengeLengthDays":21, "challengeStartedAt":"2019-12-30", "challengeSkippedDays":["2020-01-01"]}),
            ),
            (foreign_habit, other, json!({"endDate":"2020-01-03"})),
            (
                archived,
                user,
                json!({"archivedAt":"2020-01-01T00:00:00Z", "endDate":"2020-01-03"}),
            ),
            (deleted, user, json!({"endDate":"2020-01-03"})),
        ] {
            sqlx::query("INSERT INTO habit (id, user_id, name, kind, target_count, frequency, extra, deleted_at) VALUES ($1,$2,'Read','counter',4,'weekdays',$3,CASE WHEN $4 THEN now() END)")
                .bind(id).bind(owner).bind(fields).bind(id == deleted).execute(pool).await.unwrap();
        }
        let list = "/agent/v1/habits?date=2020-01-03";
        let read = server.get(list).add_header("authorization", token).await;
        read.assert_status_ok();
        let stored = read.json::<serde_json::Value>();
        assert_eq!(stored["habits"].as_array().unwrap().len(), 1);
        assert_eq!(stored["habits"][0]["id"], json!(habit));
        assert_eq!(stored["habits"][0]["due"], true);
        assert_eq!(stored["habits"][0]["unit"], "pages");
        assert!(stored["habits"][0]["log"]["updated_at"].is_null());
        assert!(stored["habits"][0].get("streak").is_none());
        sqlx::query("INSERT INTO habit_log (id, habit_id, user_id, date, value) VALUES ($1,$2,$3,'2020-01-02',4)")
            .bind(Uuid::new_v4()).bind(habit).bind(user).execute(pool).await.unwrap();
        server
            .get(&format!("{list}&include_progress=true&limit=21"))
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
        let progress = server
            .get(&format!("{list}&include_progress=true"))
            .add_header("authorization", token)
            .await;
        progress.assert_status_ok(); // Ordinary read, even at the metering limit below.
        let progress = progress.json::<serde_json::Value>();
        assert_eq!(progress["habits"].as_array().unwrap().len(), 1);
        assert_eq!(
            progress["habits"][0]["streak"],
            json!({"past_days":1,"including_date":1})
        );
        let challenge = &progress["habits"][0]["challenge"];
        assert_eq!(challenge["days_done"], 1);
        assert_eq!(challenge["missed_days_count"], 2);
        assert_eq!(challenge["first_missed_date"], "2019-12-30");
        assert_eq!(challenge["skips_left"], 2);
        let earlier = server
            .get("/agent/v1/habits?date=2020-01-02&include_progress=true")
            .add_header("authorization", token)
            .await;
        earlier.assert_status_ok();
        let earlier = earlier.json::<serde_json::Value>();
        assert_eq!(earlier["habits"].as_array().unwrap().len(), 1);
        let earlier = &earlier["habits"][0];
        assert_eq!(earlier["id"], json!(habit));
        assert_eq!(earlier["log"]["value"], 4);
        assert_eq!(earlier["done"], true);
        assert_eq!(earlier["challenge"]["missed_days_count"], 2);

        let after_end = "/agent/v1/habits?date=2020-01-06&limit=1";
        let active = Uuid::from_u128(u128::MAX - 2);
        let last = Uuid::from_u128(u128::MAX - 1);
        for (id, extra) in [
            (
                Uuid::from_u128(2),
                json!({"endDate":"2020-01-03T00:00:00Z"}),
            ),
            (active, json!({"endDate":""})),
            (last, json!({"endDate":null})),
        ] {
            sqlx::query("INSERT INTO habit (id,user_id,name,kind,frequency,extra) VALUES ($1,$2,'Another habit','boolean','daily',$3)")
                .bind(id).bind(user).bind(extra).execute(pool).await.unwrap();
        }
        for params in ["", "&include_progress=true"] {
            for (cursor, expected, next) in [
                (String::new(), active, Some(active)),
                (format!("&after_id={active}"), last, None),
            ] {
                let page = server
                    .get(&format!("{after_end}{params}{cursor}"))
                    .add_header("authorization", token)
                    .await;
                page.assert_status_ok();
                let page = page.json::<serde_json::Value>();
                assert_eq!(page["habits"].as_array().unwrap().len(), 1);
                assert_eq!(page["habits"][0]["id"], json!(expected));
                assert_eq!(page["next_after_id"], json!(next));
            }
        }

        let path = format!("/agent/v1/habits/{habit}/log");
        let first = json!({"date":"2020-01-03", "value":3, "expected_updated_at":null});
        let late = json!({"date":"2020-01-04", "value":4, "expected_updated_at":null});
        for hidden in [foreign_habit, archived, deleted, Uuid::new_v4()] {
            server
                .put(&format!("/agent/v1/habits/{hidden}/log"))
                .add_header("authorization", token)
                .json(&late)
                .await
                .assert_status_not_found();
        }
        server
            .put(&path)
            .add_header("authorization", token)
            .json(&first)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 20}' WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        let rejected = server
            .put(&path)
            .add_header("authorization", token)
            .json(&late)
            .await;
        rejected.assert_status(StatusCode::BAD_REQUEST);
        rejected.assert_json(
            &json!({"error":"habit has ended and cannot be logged after its end date"}),
        );
        let wrote_late: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM habit_log WHERE habit_id = $1 AND date = '2020-01-04')",
        )
        .bind(habit)
        .fetch_one(pool)
        .await
        .unwrap();
        assert!(!wrote_late);
        // Both valid writes below must still fit in the two remaining uses.
        let saved = server
            .put(&path)
            .add_header("authorization", token)
            .json(&first)
            .await;
        saved.assert_status_ok();
        let saved = saved.json::<serde_json::Value>();
        assert_eq!(saved["done"], false);
        let expected = &saved["log"]["updated_at"];
        let stale = json!({"date":"2020-01-03", "value":4, "expected_updated_at":null});
        server
            .put(&path)
            .add_header("authorization", token)
            .json(&stale)
            .await
            .assert_status(StatusCode::CONFLICT);
        let next = json!({"date":"2020-01-03", "value":4, "expected_updated_at":expected});
        let done = server
            .put(&path)
            .add_header("authorization", token)
            .json(&next)
            .await;
        done.assert_status_ok();
        let done = done.json::<serde_json::Value>();
        assert_eq!(done["done"], true);
        assert!(!done["log"]["completed_at"].is_null());
        server
            .put(&path)
            .add_header("authorization", token)
            .json(&next)
            .await
            .assert_same_receipt(&done);
        let revision = expected.as_str().unwrap().replace('+', "%2B");
        let delta = server
            .get(&format!("/sync/pull?since={revision}"))
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", device)
            .await;
        delta.assert_status_ok();
        let delta = delta.json::<serde_json::Value>();
        let log = delta["entities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["table"] == "habit_log")
            .unwrap();
        let derived =
            super::super::habits::habit_log_id(habit, "2020-01-03".parse().unwrap()).unwrap();
        assert_eq!(log["id"], json!(derived));
        assert_eq!(log["data"]["value"], 4);
        let used: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
            .bind(user)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(used, 20);
    }

    async fn check_task_deletion(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        task: Uuid,
        token: &str,
        owner: &str,
        device: &str,
    ) {
        use serde_json::json;
        let task_path = format!("/agent/v1/tasks/{task}");
        let item = server
            .get(&task_path)
            .add_header("authorization", token)
            .await
            .json::<serde_json::Value>();
        let ws: Uuid = item["workspace_id"].as_str().unwrap().parse().unwrap();
        let rev = item["updated_at"].as_str().unwrap().replace('+', "%2B");
        let path = format!("{task_path}?expected_updated_at={rev}");
        server
            .delete(&path)
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 18}' WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        let stale = server
            .delete(&format!(
                "{task_path}?expected_updated_at=2020-01-01T00:00:00Z"
            ))
            .add_header("authorization", token)
            .await;
        stale.assert_status(StatusCode::CONFLICT);
        stale.assert_json(&json!({"error":"task_changed"}));
        let session = Uuid::new_v4();
        sqlx::query("INSERT INTO pomodoro_session (id, workspace_id, task_id, mode, kind, status, started_at, ended_at, actual_duration_seconds) VALUES ($1,$2,$3,'stopwatch','focus','completed',now()-interval '5 minutes',now(),300)")
            .bind(session).bind(ws).bind(task).execute(pool).await.unwrap();
        let deleted = server
            .delete(&path)
            .add_header("authorization", token)
            .await;
        deleted.assert_status_ok();
        let deleted = deleted.json::<serde_json::Value>();
        assert_eq!(deleted["id"], json!(task));
        assert!(!deleted["deleted_at"].is_null());
        server
            .delete(&path)
            .add_header("authorization", token)
            .await
            .assert_same_receipt(&deleted);
        server
            .get(&task_path)
            .add_header("authorization", token)
            .await
            .assert_status_not_found();
        let history: i32 = sqlx::query_scalar("SELECT actual_duration_seconds FROM pomodoro_session WHERE id = $1 AND deleted_at IS NULL")
            .bind(session).fetch_one(pool).await.unwrap();
        assert_eq!(history, 300);
        let since = item["updated_at"].as_str().unwrap().replace('+', "%2B");
        server
            .post("/sync/push")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", device)
            .json(
                &json!({"entities":[{"table":"task", "id":task, "updated_at":item["updated_at"],
                "data":{"workspace_id":ws, "title":"Stale", "status":"todo"}}]}),
            )
            .await
            .assert_status_ok();
        let delta = server
            .get(&format!("/sync/pull?since={since}"))
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", device)
            .await;
        delta.assert_status_ok();
        let delta = delta.json::<serde_json::Value>();
        let tombstone = delta["entities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entity| entity["id"] == json!(task))
            .unwrap();
        assert_eq!(tombstone["deleted_at"], deleted["deleted_at"]);
        let order: serde_json::Value =
            sqlx::query_scalar("SELECT backlog_ids FROM task_order WHERE workspace_id = $1")
                .bind(ws)
                .fetch_one(pool)
                .await
                .unwrap();
        assert!(!order.as_array().unwrap().contains(&json!(task)));
        let used: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
            .bind(user)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(used, 18);
    }

    async fn check_task_schedule(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        task: Uuid,
        token: &str,
    ) {
        use serde_json::json;
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 17}' WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        let task_path = format!("/agent/v1/tasks/{task}");
        let path = format!("{task_path}/schedule");
        let old = server
            .get(&task_path)
            .add_header("authorization", token)
            .await
            .json::<serde_json::Value>();
        let ws: Uuid = old["workspace_id"].as_str().unwrap().parse().unwrap();
        let due = json!({"date": "2020-01-02", "expected_updated_at":old["updated_at"]});
        let moved = server
            .post(&path)
            .add_header("authorization", token)
            .json(&due)
            .await;
        moved.assert_status_ok();
        let moved = moved.json::<serde_json::Value>();
        assert!(moved["task"]["extra"]["scheduledFor"].is_null());
        let in_today: serde_json::Value =
            sqlx::query_scalar("SELECT today_ids FROM task_order WHERE workspace_id = $1")
                .bind(ws)
                .fetch_one(pool)
                .await
                .unwrap();
        assert!(in_today.as_array().unwrap().contains(&json!(task)));
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&due)
            .await
            .assert_same_receipt(&moved);
        let stale = json!({"date":"2099-12-01", "expected_updated_at":old["updated_at"]});
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&stale)
            .await
            .assert_status(StatusCode::CONFLICT);
        let future =
            json!({"date":"2099-12-01", "expected_updated_at":moved["task"]["updated_at"]});
        let scheduled = server
            .post(&path)
            .add_header("authorization", token)
            .json(&future)
            .await;
        scheduled.assert_status_ok();
        let scheduled = scheduled.json::<serde_json::Value>();
        assert_eq!(scheduled["task"]["extra"]["scheduledFor"], "2099-12-01");
        let clear = json!({"date":null, "expected_updated_at":scheduled["task"]["updated_at"]});
        let cleared = server
            .post(&path)
            .add_header("authorization", token)
            .json(&clear)
            .await;
        cleared.assert_status_ok();
        assert!(cleared.json::<serde_json::Value>()["task"]["extra"]["scheduledFor"].is_null());
        let out: serde_json::Value =
            sqlx::query_scalar("SELECT today_ids FROM task_order WHERE workspace_id = $1")
                .bind(ws)
                .fetch_one(pool)
                .await
                .unwrap();
        assert!(!out.as_array().unwrap().contains(&json!(task)));
        let used: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
            .bind(user)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(used, 17);
    }

    async fn check_recurring_completion(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        other_task: Uuid,
        token: &str,
    ) {
        use serde_json::json;
        let ws: Uuid = sqlx::query_scalar("SELECT workspace_id FROM task WHERE id = $1")
            .bind(other_task)
            .fetch_one(pool)
            .await
            .unwrap();
        let task: Uuid =
            sqlx::query_scalar("SELECT id FROM task WHERE workspace_id = $1 AND id <> $2")
                .bind(ws)
                .bind(other_task)
                .fetch_one(pool)
                .await
                .unwrap();
        let end = Utc::now().date_naive().pred_opt().unwrap();
        let start = end.pred_opt().unwrap();
        sqlx::query("UPDATE task SET status = 'in_progress', extra = extra || $2 WHERE id = $1")
            .bind(task).bind(json!({"recurrence":{"freq":"daily", "startDate":start, "endDate":end}, "completedDates":[start]}))
            .execute(pool).await.unwrap();
        sqlx::query("INSERT INTO user_setting (user_id, key, value) VALUES ($1,'auto_sort_by_status','false')")
            .bind(user).execute(pool).await.unwrap();
        let path = format!("/agent/v1/tasks/{task}");
        let raw = server
            .get(&path)
            .add_header("authorization", token)
            .await
            .json::<serde_json::Value>();
        let req = json!({"status":"done", "expected_updated_at":raw["updated_at"]});
        let set_path = format!("{path}/status");
        let result = server
            .post(&set_path)
            .add_header("authorization", token)
            .json(&req)
            .await;
        result.assert_status_ok();
        let result = result.json::<serde_json::Value>();
        assert_eq!(result["status"], "todo");
        assert_eq!(result["extra"]["completedDates"], json!([start, end]));
        server
            .post(&set_path)
            .add_header("authorization", token)
            .json(&req)
            .await
            .assert_same_receipt(&result);
        let order: serde_json::Value =
            sqlx::query_scalar("SELECT priority_ids FROM task_order WHERE workspace_id = $1")
                .bind(ws)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(order, json!([]));
        let used: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
            .bind(user)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(used, 14);
    }

    async fn check_task_placement(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        resolved: Uuid,
        token: &str,
    ) {
        use serde_json::json;
        let ws: Uuid = sqlx::query_scalar("SELECT workspace_id FROM task WHERE id = $1")
            .bind(resolved)
            .fetch_one(pool)
            .await
            .unwrap();
        let first = resolved;
        let second: Uuid =
            sqlx::query_scalar("SELECT id FROM task WHERE workspace_id = $1 AND id <> $2")
                .bind(ws)
                .bind(first)
                .fetch_one(pool)
                .await
                .unwrap();
        sqlx::query(
            "INSERT INTO user_setting (user_id, key, value) VALUES ($1, 'max_priorities', '1')",
        )
        .bind(user)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 14}' WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        let first_path = format!("/agent/v1/tasks/{first}/placement");
        let second_path = format!("/agent/v1/tasks/{second}/placement");
        let priority = json!({"to":"priority"});
        server
            .post(&format!("/agent/v1/tasks/{resolved}/placement"))
            .add_header("authorization", token)
            .json(&priority)
            .await
            .assert_status(StatusCode::CONFLICT);
        sqlx::query("UPDATE task SET status = 'todo', completed_at = NULL, extra = extra || $3 WHERE id IN ($1, $2)")
            .bind(first).bind(second).bind(json!({"scheduledFor":"2099-12-01"})).execute(pool).await.unwrap();
        let first_move = server
            .post(&first_path)
            .add_header("authorization", token)
            .json(&priority)
            .await;
        first_move.assert_status_ok();
        let placed = first_move.json::<serde_json::Value>();
        assert_eq!(placed["placement"], "priority");
        assert!(placed["task"]["extra"]["scheduledFor"].is_null());
        server
            .post(&first_path)
            .add_header("authorization", token)
            .json(&priority)
            .await
            .assert_same_receipt(&placed);
        let cap = server
            .post(&second_path)
            .add_header("authorization", token)
            .json(&priority)
            .await;
        cap.assert_status(StatusCode::CONFLICT);
        cap.assert_json(&json!({"error":"priority_limit_reached"}));
        server
            .post(&first_path)
            .add_header("authorization", token)
            .json(&json!({"to":"today", "position":0}))
            .await
            .assert_status_ok();
        server
            .post(&second_path)
            .add_header("authorization", token)
            .json(&priority)
            .await
            .assert_status_ok();
        let order: serde_json::Value =
            sqlx::query_scalar("SELECT today_ids FROM task_order WHERE workspace_id = $1")
                .bind(ws)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(order[0], json!(first));
        for view in ["today", "pending"] {
            let response = server
                .get(&format!("/agent/v1/{view}?workspace_id={ws}&limit=1"))
                .add_header("authorization", token)
                .await;
            response.assert_status_ok();
            response.assert_header(CACHE_CONTROL, "no-store");
            let body = response.json::<serde_json::Value>();
            assert_eq!(body["task_view"]["priorities"][0]["id"], json!(second));
            assert_eq!(body["task_view"]["tasks"][0]["id"], json!(first));
            assert!(body["task_view"]["truncated_sections"]
                .as_array()
                .unwrap()
                .is_empty());
            server
                .get(&format!("/agent/v1/{view}?workspace_id={}", Uuid::new_v4()))
                .add_header("authorization", token)
                .await
                .assert_status_not_found();
        }
        let past = server
            .get(&format!(
                "/agent/v1/today?workspace_id={ws}&date=2000-01-01"
            ))
            .add_header("authorization", token)
            .await;
        past.assert_status_ok();
        assert_eq!(
            past.json::<serde_json::Value>()["task_view"]["tasks"],
            json!([])
        );
        server
            .post(&first_path)
            .add_header("authorization", token)
            .json(&json!({"to":"backlog", "position":0}))
            .await
            .assert_status_ok();
        let (p, t, b): (serde_json::Value, serde_json::Value, serde_json::Value) = sqlx::query_as(
            "SELECT priority_ids, today_ids, backlog_ids FROM task_order WHERE workspace_id = $1",
        )
        .bind(ws)
        .fetch_one(pool)
        .await
        .unwrap();
        assert_eq!(p, json!([second]));
        assert!(t.as_array().unwrap().iter().all(|id| id != &json!(first)));
        assert_eq!(b, json!([first]));
        let used: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
            .bind(user)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(used, 13);
    }

    async fn check_task_status(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        task: Uuid,
        token: &str,
    ) {
        use serde_json::json;
        let ws: Uuid = sqlx::query_scalar("SELECT workspace_id FROM task WHERE id = $1")
            .bind(task)
            .fetch_one(pool)
            .await
            .unwrap();
        let neighbor = Uuid::new_v4();
        sqlx::query("INSERT INTO task_order (workspace_id, today_ids) VALUES ($1, $2)")
            .bind(ws)
            .bind(json!([neighbor, task]))
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO user_setting (user_id, key, value) VALUES ($1, 'task_statuses', $2)").bind(user)
            .bind(json!({"hidden": ["in_progress"], "custom": [{"id":"review","base":"in_progress","label":"In review"}]}))
            .execute(pool).await.unwrap();
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 12}' WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        let options = server
            .get("/agent/v1/task-statuses")
            .add_header("authorization", token)
            .await;
        options.assert_status_ok();
        assert_eq!(
            options.json::<serde_json::Value>()["statuses"][1],
            json!({"base":"in_progress", "label":"In review", "status_id":"review"})
        );
        let task_path = format!("/agent/v1/tasks/{task}");
        let path = format!("{task_path}/status");
        let raw = server
            .get(&task_path)
            .add_header("authorization", token)
            .await
            .json::<serde_json::Value>();
        let old_rev = &raw["updated_at"];
        let hidden = json!({"status":"in_progress", "expected_updated_at":old_rev});
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&hidden)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
        let review = json!({"status_id":"review", "expected_updated_at":old_rev});
        let changed = server
            .post(&path)
            .add_header("authorization", token)
            .json(&review)
            .await;
        changed.assert_status_ok();
        let change = changed.json::<serde_json::Value>();
        assert_eq!(change["status"], "in_progress");
        assert_eq!(change["extra"]["statusId"], "review");
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&review)
            .await
            .assert_same_receipt(&change);
        let order: serde_json::Value =
            sqlx::query_scalar("SELECT today_ids FROM task_order WHERE workspace_id = $1")
                .bind(ws)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(order, json!([task, neighbor]));
        let stale = json!({"status":"done", "expected_updated_at":old_rev});
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&stale)
            .await
            .assert_status(StatusCode::CONFLICT);
        let done = json!({"status":"done", "expected_updated_at":change["updated_at"]});
        let resolved = server
            .post(&path)
            .add_header("authorization", token)
            .json(&done)
            .await;
        resolved.assert_status_ok();
        assert!(resolved.json::<serde_json::Value>()["extra"]["statusId"].is_null());
        let finished: Option<DateTime<Utc>> =
            sqlx::query_scalar("SELECT completed_at FROM task WHERE id = $1")
                .bind(task)
                .fetch_one(pool)
                .await
                .unwrap();
        assert!(finished.is_some());
        let order: serde_json::Value =
            sqlx::query_scalar("SELECT today_ids FROM task_order WHERE workspace_id = $1")
                .bind(ws)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(order, json!([neighbor, task]));
        let used: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
            .bind(user)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(used, 9);
    }

    async fn check_task_notes(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        task: Uuid,
        token: &str,
    ) {
        use serde_json::json;
        let task_path = format!("/agent/v1/tasks/{task}");
        let path = format!("{task_path}/notes");
        sqlx::query("UPDATE task SET notes = 'Older note' WHERE id = $1")
            .bind(task)
            .execute(pool)
            .await
            .unwrap();
        let a = json!({"id": Uuid::new_v4(), "content": "First update"});
        let b = json!({"id": Uuid::new_v4(), "content": "Second update"});
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&a)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 7}' WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        let (first, second) = tokio::join!(
            server
                .post(&path)
                .add_header("authorization", token)
                .json(&a),
            server
                .post(&path)
                .add_header("authorization", token)
                .json(&b),
        );
        first.assert_status(StatusCode::CREATED);
        second.assert_status(StatusCode::CREATED);
        let replay = server
            .post(&path)
            .add_header("authorization", token)
            .json(&a)
            .await;
        replay.assert_status_ok();
        let replay = replay.json::<serde_json::Value>();
        let first = first.json::<serde_json::Value>();
        for field in ["id", "content", "createdAt"] {
            assert_eq!(replay[field], first[field]);
        }
        let changed = json!({"id": a["id"], "content": "Not the first update"});
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&changed)
            .await
            .assert_status(StatusCode::CONFLICT);
        let response = server
            .get(&task_path)
            .add_header("authorization", token)
            .await;
        response.assert_status_ok();
        let updated = response.json::<serde_json::Value>();
        assert_eq!(updated["notes"], "");
        assert_eq!(replay["task_updated_at"], updated["updated_at"]);
        assert_eq!(updated["extra"]["links"], json!(["https://example.com/"]));
        let entries = updated["extra"]["noteEntries"].as_array().unwrap();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0]["content"], "Older note");
        assert!(entries[1..].iter().any(|entry| entry["id"] == a["id"]));
        assert!(entries[1..].iter().any(|entry| entry["id"] == b["id"]));
    }

    #[allow(clippy::too_many_arguments)] // shared integration fixture
    async fn check_time_deletion(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        owner: &str,
        user: Uuid,
        device: &str,
        token: &str,
        cursor: &serde_json::Value,
        sessions: &[serde_json::Value],
    ) {
        use serde_json::json;
        let task = sessions[0]["data"]["task_id"].as_str().unwrap();
        let id = sessions[0]["id"].as_str().unwrap();
        let delete = format!("/agent/v1/tasks/{task}/time/{id}");
        server
            .delete(&delete)
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 5}' WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        let deleted = server
            .delete(&delete)
            .add_header("authorization", token)
            .await;
        deleted.assert_status_ok();
        let deleted = deleted.json::<serde_json::Value>();
        assert_eq!(deleted["id"], id);
        assert!(!deleted["deleted_at"].is_null());
        server
            .delete(&delete)
            .add_header("authorization", token)
            .await
            .assert_same_receipt(&deleted);
        let replay = json!({"id": id, "duration_seconds": sessions[0]["data"]["duration_seconds"]});
        server
            .post(&format!("/agent/v1/tasks/{task}/time"))
            .add_header("authorization", token)
            .json(&replay)
            .await
            .assert_status_not_found();

        let mut stale = sessions[0].clone();
        stale["updated_at"] = json!(Utc::now() + chrono::Duration::days(1));
        server
            .post("/sync/push")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", device)
            .json(&json!({"entities":[stale]}))
            .await
            .assert_status_ok();
        let old = server
            .get("/sync/pull")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", device)
            .await;
        old.assert_status_ok();
        assert!(old.json::<serde_json::Value>()["entities"]
            .as_array()
            .unwrap()
            .iter()
            .all(|entity| entity["id"] != id));

        let mut from_device = sessions[1].clone();
        from_device["deleted_at"] = json!(Utc::now());
        // A deletion still wins if the local device clock is behind.
        from_device["updated_at"] = json!("2000-01-01T00:00:00Z");
        server
            .post("/sync/push")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", device)
            .json(&json!({"entities":[from_device]}))
            .await
            .assert_status_ok();
        let since = cursor.as_str().unwrap().replace('+', "%2B");
        let delta = server
            .get(&format!("/sync/pull?since={since}&time_tombstones=true"))
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", device)
            .await;
        delta.assert_status_ok();
        let delta = delta.json::<serde_json::Value>();
        for original in sessions {
            let tombstone = delta["entities"]
                .as_array()
                .unwrap()
                .iter()
                .find(|entity| entity["id"] == original["id"])
                .unwrap();
            assert!(!tombstone["deleted_at"].is_null());
        }
        let used: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
            .bind(user)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(used, 5);
    }

    async fn check_today_sections(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        agent: Uuid,
        token: &str,
    ) {
        use serde_json::{json, Value};
        let habit = Uuid::from_u128(u128::MAX);
        sqlx::query("INSERT INTO habit (id,user_id,name,kind,frequency) VALUES ($1,$2,'Active habit','boolean','daily')")
            .bind(habit).bind(user).execute(pool).await.unwrap();
        // More than the scan cap sort before the active habit. Include legacy
        // endDate strings with a time to exercise the same rule as list/log.
        sqlx::query("INSERT INTO habit (id,user_id,name,kind,frequency,extra)
            SELECT lpad(to_hex(n),32,'0')::uuid,$1,'Ended habit','boolean','daily',
                jsonb_build_object('endDate', CASE WHEN n % 2 = 0 THEN '2001-01-01' ELSE '2001-01-01T00:00:00Z' END)
            FROM generate_series(100,600) n")
            .bind(user).execute(pool).await.unwrap();
        sqlx::query("INSERT INTO user_setting (user_id,key,value) VALUES ($1,'active_timer',$2) ON CONFLICT (user_id,key) DO UPDATE SET value=EXCLUDED.value")
            .bind(user).bind(json!({"mode":"stopwatch","started_at":chrono::Utc::now()-chrono::Duration::minutes(1),"device_id":"never-return-this"}))
            .execute(pool).await.unwrap();
        let before = server
            .get("/agent/v1/today")
            .add_header("authorization", token)
            .await;
        before.assert_status_ok();
        let before = before.json::<Value>();
        assert!(before.get("work_log").is_none());
        assert!(before.get("active_session").is_none());
        sqlx::query("UPDATE agent SET scopes=array_append(scopes,'time:read') WHERE id=$1")
            .bind(agent)
            .execute(pool)
            .await
            .unwrap();
        let limited = server
            .get("/agent/v1/today")
            .add_header("authorization", token)
            .await;
        limited.assert_status_ok();
        let limited = limited.json::<Value>();
        assert!(limited.get("active_session").is_none());
        assert!(limited["work_log"]["items"].is_array());
        sqlx::query("UPDATE subscription SET feature_overrides=feature_overrides || '{\"sync\":true}'::jsonb WHERE user_id=$1")
            .bind(user).execute(pool).await.unwrap();
        let today = server
            .get("/agent/v1/today")
            .add_header("authorization", token)
            .await;
        today.assert_status_ok();
        let today = today.json::<Value>();
        assert_eq!(today["active_session"]["mode"], "stopwatch");
        let past = server
            .get("/agent/v1/today?date=2001-01-02")
            .add_header("authorization", token)
            .await;
        past.assert_status_ok();
        let past = past.json::<Value>();
        for field in ["work_log", "stats", "active_session", "habits"] {
            assert!(
                past.get(field).is_none(),
                "historical Today must not include {field}"
            );
        }
        assert!(today["active_session"].get("device_id").is_none());
        assert!(today["work_log"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["duration_seconds"] == 72));
        assert!(today["meetings"]["meetings"].is_array());
        assert!(today["stats"]["focus_seconds"].as_i64().unwrap() >= 72);
        let pending = server
            .get("/agent/v1/pending")
            .add_header("authorization", token)
            .await;
        pending.assert_status_ok();
        let pending = pending.json::<Value>();
        assert!(pending.get("work_log").is_none());
        for view in [today, pending] {
            assert_eq!(view["habits"]["truncated"], false);
            let items = view["habits"]["items"].as_array().unwrap();
            assert!(items.iter().any(|e| e["id"] == json!(habit)));
            assert!(items.iter().all(|e| e["name"] != "Ended habit"));
        }
    }

    async fn check_pull_write_clocks(pool: &sqlx::PgPool, user: Uuid, task: Uuid) {
        let mut writer = pool.begin().await.unwrap();
        let started: chrono::DateTime<Utc> = sqlx::query_scalar("SELECT transaction_timestamp()")
            .fetch_one(&mut *writer)
            .await
            .unwrap();
        // Sample a pull's clock after the writer starts but before its writes.
        // NOW() in either trigger would stamp the rows before this cursor.
        let cursor: chrono::DateTime<Utc> = sqlx::query_scalar("SELECT transaction_timestamp()")
            .fetch_one(pool)
            .await
            .unwrap();
        assert!(cursor > started);
        super::super::agent_sync::lock_account(&mut writer, user)
            .await
            .unwrap();

        let session = Uuid::new_v4();
        sqlx::query("INSERT INTO pomodoro_session (id,workspace_id,mode,kind,status,started_at) SELECT $1,workspace_id,'stopwatch','focus','active',$3 FROM task WHERE id=$2")
            .bind(session).bind(task).bind(started).execute(&mut *writer).await.unwrap();
        let (_, updated_at): (Uuid, chrono::DateTime<Utc>) = sqlx::query_as(
            "UPDATE pomodoro_session SET status='completed' WHERE id=$1 RETURNING id,updated_at",
        )
        .bind(session)
        .fetch_one(&mut *writer)
        .await
        .unwrap();
        assert!(
            updated_at > cursor,
            "completed work must be visible after the pull cursor"
        );

        let app = Uuid::new_v4();
        let app_stamp: chrono::DateTime<Utc> = sqlx::query_scalar("INSERT INTO plugin (id,user_id,slug,manifest,installed_on) VALUES ($1,$2,'clock-test','{}',CURRENT_DATE) RETURNING server_updated_at")
            .bind(app).bind(user).fetch_one(&mut *writer).await.unwrap();
        assert!(app_stamp > cursor);
        let record = Uuid::new_v4();
        sqlx::query("INSERT INTO plugin_record (id,user_id,plugin_id,collection,updated_at) VALUES ($1,$2,$3,'clock',$4)")
            .bind(record).bind(user).bind(app).bind(started).execute(&mut *writer).await.unwrap();
        let (revision, record_stamp): (chrono::DateTime<Utc>, chrono::DateTime<Utc>) = sqlx::query_as("UPDATE plugin_record SET data='{\"saved\":true}' WHERE id=$1 AND user_id=$2 RETURNING updated_at,server_updated_at")
            .bind(record).bind(user).fetch_one(&mut *writer).await.unwrap();
        assert_eq!(revision, started, "client revision remains separate");
        assert!(record_stamp > cursor);
        writer.rollback().await.unwrap();
    }

    async fn check_work_spans(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        task: Uuid,
        bearer: &str,
        owner: &str,
        device: &str,
    ) -> Uuid {
        use serde_json::{json, Value};
        sqlx::query("UPDATE subscription SET feature_overrides = jsonb_build_object('agent_uses_per_day',(SELECT used + 4 FROM agent_daily_usage WHERE user_id=$1)) WHERE user_id=$1")
            .bind(user).execute(pool).await.unwrap();
        let work_task = Uuid::new_v4();
        let inserted = sqlx::query("INSERT INTO task (id,workspace_id,title) SELECT $1,workspace_id,'Work Span Fixture' FROM task WHERE id=$2")
            .bind(work_task).bind(task).execute(pool).await.unwrap();
        assert_eq!(inserted.rows_affected(), 1);
        let start = format!("/agent/v1/tasks/{work_task}/work");
        let id = Uuid::new_v4();
        let opened = server
            .post(&start)
            .add_header("authorization", bearer)
            .json(&json!({"id":id}))
            .await;
        opened.assert_status(StatusCode::CREATED);
        assert_eq!(opened.json::<Value>()["status"], "active");
        server
            .post(&start)
            .add_header("authorization", bearer)
            .json(&json!({"id":id}))
            .await
            .assert_same_receipt(&opened.json::<Value>());
        server
            .post(&start)
            .add_header("authorization", bearer)
            .json(&json!({"id":Uuid::new_v4()}))
            .await
            .assert_status(StatusCode::CONFLICT);
        let pull = server
            .get("/sync/pull")
            .add_header("authorization", owner)
            .add_header("x-pomodoso-device", device)
            .await;
        pull.assert_status_ok();
        assert!(!pull.json::<Value>()["entities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == json!(id)));
        server
            .post(&format!("/agent/v1/work/{id}/heartbeat"))
            .add_header("authorization", bearer)
            .await
            .assert_status_ok();
        let stop = format!("/agent/v1/work/{id}/stop");
        let closed = server
            .post(&stop)
            .add_header("authorization", bearer)
            .json(&json!({"duration_seconds":72}))
            .await;
        closed.assert_status_ok();
        let closed = closed.json::<Value>();
        assert_eq!(closed["status"], "completed");
        assert_eq!(closed["duration_seconds"], 72);
        server
            .post(&stop)
            .add_header("authorization", bearer)
            .json(&json!({"duration_seconds":72}))
            .await
            .assert_same_receipt(&closed);
        server
            .post(&stop)
            .add_header("authorization", bearer)
            .json(&json!({"duration_seconds":71}))
            .await
            .assert_status(StatusCode::CONFLICT);
        let old = Uuid::new_v4();
        server
            .post(&start)
            .add_header("authorization", bearer)
            .json(&json!({"id":old}))
            .await
            .assert_status(StatusCode::CREATED);
        sqlx::query("UPDATE pomodoro_session SET started_at=now()-interval '6 hours',work_heartbeat_at=now()-interval '5 hours' WHERE id=$1")
            .bind(old).execute(pool).await.unwrap();
        super::super::agent_time::work::expire_batch(pool)
            .await
            .unwrap();
        let closed_old = server
            .post(&format!("/agent/v1/work/{old}/stop"))
            .add_header("authorization", bearer)
            .json(&json!({}))
            .await;
        closed_old.assert_status_ok();
        assert_eq!(closed_old.json::<Value>()["duration_seconds"], 3600);
        let open_on_revoke = Uuid::new_v4();
        server
            .post(&start)
            .add_header("authorization", bearer)
            .json(&json!({"id":open_on_revoke}))
            .await
            .assert_status(StatusCode::CREATED);
        sqlx::query("UPDATE pomodoro_session SET started_at=work_heartbeat_at-interval '3 minutes' WHERE id=$1")
            .bind(open_on_revoke).execute(pool).await.unwrap();
        open_on_revoke
    }

    async fn check_time_entries(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        other: Uuid,
        task: Uuid,
        token: &str,
    ) {
        use serde_json::json;
        let path = format!("/agent/v1/tasks/{task}/time");
        let a = json!({"id": Uuid::new_v4(), "duration_seconds": 300});
        let b = json!({"id": Uuid::new_v4(), "duration_seconds": 540, "started_at": "2020-01-03T12:00:00.123456789Z"});
        let foreign: Uuid = sqlx::query_scalar("SELECT id FROM task WHERE title = 'Private' AND workspace_id IN (SELECT id FROM workspace WHERE owner_id = $1)")
            .bind(other).fetch_one(pool).await.unwrap();
        server
            .post(&format!("/agent/v1/tasks/{foreign}/time"))
            .add_header("authorization", token)
            .json(&a)
            .await
            .assert_status_not_found();
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&a)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 4}' WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        for invalid in [
            json!({"id": Uuid::new_v4(), "duration_seconds": 0}),
            json!({"id": Uuid::new_v4(), "duration_seconds": 300, "started_at": Utc::now() + chrono::Duration::days(1)}),
        ] {
            server
                .post(&path)
                .add_header("authorization", token)
                .json(&invalid)
                .await
                .assert_status(StatusCode::BAD_REQUEST);
        }
        for entry in [&a, &b] {
            let response = server
                .post(&path)
                .add_header("authorization", token)
                .json(entry)
                .await;
            response.assert_status(StatusCode::CREATED);
            let result = response.json::<serde_json::Value>();
            assert_eq!(result["duration_seconds"], entry["duration_seconds"]);
            assert_eq!(result["mode"], "stopwatch");
            let retry = server
                .post(&path)
                .add_header("authorization", token)
                .json(entry)
                .await;
            retry.assert_status_ok();
            retry.assert_same_receipt(&result);
        }
        let changed = json!({"id": a["id"], "duration_seconds": 301});
        server
            .post(&path)
            .add_header("authorization", token)
            .json(&changed)
            .await
            .assert_status(StatusCode::CONFLICT);
        let used: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
            .bind(user)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(used, 4);
    }

    async fn check_task_edits(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        other: Uuid,
        token: &str,
    ) {
        use serde_json::json;
        let id: Uuid = sqlx::query_scalar(
            "UPDATE task SET extra = '{\"description\":\"Before\",\"links\":[\"https://example.com/\"]}'
             WHERE title = 'First task' AND workspace_id IN (SELECT id FROM workspace WHERE owner_id = $1) RETURNING id",
        ).bind(user).fetch_one(pool).await.unwrap();
        let hidden: Uuid = sqlx::query_scalar(
            "INSERT INTO task (id, workspace_id, title) SELECT gen_random_uuid(), id, 'Private' FROM workspace WHERE owner_id = $1 RETURNING id",
        ).bind(other).fetch_one(pool).await.unwrap();
        let foreign = format!("/agent/v1/tasks/{hidden}");
        server
            .get(&foreign)
            .add_header("authorization", token)
            .await
            .assert_status_not_found();
        server
            .patch(&foreign)
            .add_header("authorization", token)
            .json(&json!({"title":"Edit", "expected_updated_at":Utc::now()}))
            .await
            .assert_status_not_found();
        let path = format!("/agent/v1/tasks/{id}");
        let original = server.get(&path).add_header("authorization", token).await;
        original.assert_status_ok();
        let original = original.json::<serde_json::Value>();
        let request = json!({"title":"Edited", "description":"", "expected_updated_at":original["updated_at"]});
        server
            .patch(&path)
            .add_header("authorization", token)
            .json(&request)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 2}' WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        let (first, retry) = tokio::join!(
            server
                .patch(&path)
                .add_header("authorization", token)
                .json(&request),
            server
                .patch(&path)
                .add_header("authorization", token)
                .json(&request),
        );
        first.assert_status_ok();
        retry.assert_status_ok();
        let edited = sans_usage(first.json::<serde_json::Value>());
        assert_eq!(sans_usage(retry.json::<serde_json::Value>()), edited);
        assert_eq!(edited["title"], "Edited");
        assert_eq!(edited["extra"], json!({"links":["https://example.com/"]}));
        let old_rev = original["updated_at"]
            .as_str()
            .unwrap()
            .parse::<DateTime<Utc>>()
            .unwrap();
        let new_rev = edited["updated_at"]
            .as_str()
            .unwrap()
            .parse::<DateTime<Utc>>()
            .unwrap();
        assert!(new_rev > old_rev);
        let stale = json!({"title":"Stale", "expected_updated_at":original["updated_at"]});
        let response = server
            .patch(&path)
            .add_header("authorization", token)
            .json(&stale)
            .await;
        response.assert_status(StatusCode::CONFLICT);
        response.assert_json(&json!({"error":"task_changed"}));
        let used: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
            .bind(user)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(used, 2);
    }

    async fn check_work_context(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        ws: Uuid,
        foreign: Uuid,
        token: &str,
    ) {
        use serde_json::json;
        let archived = Uuid::new_v4();
        sqlx::query("INSERT INTO workspace (id, owner_id, name, archived_at) VALUES ($1, $2, 'Archived', now())")
            .bind(archived).bind(user).execute(pool).await.unwrap();
        sqlx::query("INSERT INTO workspace_member (workspace_id, user_id) VALUES ($1, $2)")
            .bind(archived)
            .bind(user)
            .execute(pool)
            .await
            .unwrap();
        let workspaces = server
            .get("/agent/v1/workspaces")
            .add_header("authorization", token)
            .await;
        workspaces.assert_status_ok();
        let workspaces = workspaces.json::<serde_json::Value>();
        assert_eq!(workspaces["workspaces"].as_array().unwrap().len(), 1);
        assert_eq!(workspaces["workspaces"][0]["id"], json!(ws));
        let archived_list = server
            .get("/agent/v1/workspaces?include_archived=true")
            .add_header("authorization", token)
            .await;
        archived_list.assert_status_ok();
        assert_eq!(
            archived_list.json::<serde_json::Value>()["workspaces"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        for (workspace, name) in [(ws, "One"), (ws, "Two"), (foreign, "Private")] {
            sqlx::query("INSERT INTO project (id, workspace_id, name) VALUES ($1, $2, $3)")
                .bind(Uuid::new_v4())
                .bind(workspace)
                .bind(name)
                .execute(pool)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO project (id, workspace_id, name, deleted_at) VALUES ($1, $2, 'Deleted', now())")
            .bind(Uuid::new_v4()).bind(ws).execute(pool).await.unwrap();
        let projects = server
            .get("/agent/v1/projects?limit=1")
            .add_header("authorization", token)
            .await;
        projects.assert_status_ok();
        let first = projects.json::<serde_json::Value>();
        let cursor = first["next_after_id"].as_str().unwrap();
        assert_eq!(first["projects"][0]["id"], cursor);
        let next = server
            .get(&format!("/agent/v1/projects?limit=1&after_id={cursor}"))
            .add_header("authorization", token)
            .await;
        next.assert_status_ok();
        let next = next.json::<serde_json::Value>();
        assert_eq!(next["projects"][0]["workspace_id"], json!(ws));
        assert_ne!(next["projects"][0]["id"], cursor);
        assert!(next["next_after_id"].is_null());
        server
            .get(&format!("/agent/v1/projects?workspace_id={foreign}"))
            .add_header("authorization", token)
            .await
            .assert_json(&json!({"projects": [], "next_after_id": null}));
        server
            .get("/agent/v1/workspaces?limit=101")
            .add_header("authorization", token)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }

    async fn check_task_tools(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
        other: Uuid,
        token: &str,
    ) {
        use serde_json::json;
        let ws = Uuid::new_v4();
        let foreign_ws = Uuid::new_v4();
        for (workspace, owner) in [(ws, user), (foreign_ws, other)] {
            sqlx::query("INSERT INTO workspace (id, owner_id, name) VALUES ($1, $2, 'Fixture')")
                .bind(workspace)
                .bind(owner)
                .execute(pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO workspace_member (workspace_id, user_id) VALUES ($1, $2)")
                .bind(workspace)
                .bind(owner)
                .execute(pool)
                .await
                .unwrap();
        }
        check_work_context(server, pool, user, ws, foreign_ws, token).await;
        let second = format!("pmd_{}", secret());
        sqlx::query("INSERT INTO agent (id, user_id, name, token_hash, scopes) VALUES ($1, $2, 'Write only', $3, ARRAY['tasks:write'])")
            .bind(Uuid::new_v4()).bind(user).bind(hash(&second)).execute(pool).await.unwrap();
        let second = format!("Bearer {second}");
        let path = "/agent/v1/tasks";
        let a = json!({"id": Uuid::new_v4(), "workspace_id": ws, "title": "First task"});
        let b = json!({"id": Uuid::new_v4(), "workspace_id": ws, "title": "Second task"});
        sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\": 1}'::jsonb WHERE user_id = $1")
            .bind(user).execute(pool).await.unwrap();
        server
            .get(path)
            .add_header("authorization", &second)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        server
            .post(path)
            .add_header("authorization", token)
            .json(&json!({"id": Uuid::new_v4(), "workspace_id": foreign_ws, "title": "Not mine"}))
            .await
            .assert_status_not_found();
        let (one, two) = tokio::join!(
            server
                .post(path)
                .add_header("authorization", token)
                .json(&a),
            server
                .post(path)
                .add_header("authorization", &second)
                .json(&b),
        );
        let (created, blocked, replay) = if one.status_code() == StatusCode::CREATED {
            (one, two, &a)
        } else {
            (two, one, &b)
        };
        created.assert_status(StatusCode::CREATED);
        blocked.assert_status(StatusCode::TOO_MANY_REQUESTS);
        // The write that took the last change reports it; the one that
        // didn't gets the same window with its code, and nothing else.
        let receipt = created.json::<serde_json::Value>()["usage"].clone();
        assert_eq!(receipt["used"], receipt["limit"]);
        assert_eq!(
            blocked.json::<serde_json::Value>(),
            json!({"error": "agent_daily_limit", "usage": receipt})
        );
        server
            .post(path)
            .add_header("authorization", token)
            .json(replay)
            .await
            .assert_status_ok();
        let read = server.get(path).add_header("authorization", token).await;
        read.assert_status_ok();
        assert_eq!(
            read.json::<serde_json::Value>()["tasks"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let read_foreign = server
            .get(&format!("{path}?workspace_id={foreign_ws}"))
            .add_header("authorization", token)
            .await;
        read_foreign.assert_json(&json!({"tasks": [], "next": null}));
        let usage: i32 =
            sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
                .bind(user)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(usage, 1);
        sqlx::query("UPDATE agent_daily_usage SET day = day - 1, resets_at = clock_timestamp() - interval '1 second' WHERE user_id = $1")
            .bind(user)
            .execute(pool)
            .await
            .unwrap();
        let next = if replay == &a { &b } else { &a };
        let write_only_create = server
            .post(path)
            .add_header("authorization", &second)
            .json(next)
            .await;
        write_only_create.assert_status(StatusCode::CREATED);
        let receipt = write_only_create.json::<serde_json::Value>();
        assert!(receipt["updated_at"].is_string());
        // A new window opened: this write is its first change.
        assert_eq!(
            (&receipt["usage"]["used"], &receipt["usage"]["limit"]),
            (&json!(1), &json!(1))
        );
        assert_eq!(
            receipt,
            json!({"id": next["id"], "updated_at": receipt["updated_at"], "usage": receipt["usage"]})
        );
        let first = server
            .get(&format!("{path}?limit=1"))
            .add_header("authorization", token)
            .await;
        first.assert_status_ok();
        let page = first.json::<serde_json::Value>();
        let cursor = &page["next"];
        let qs = format!(
            "{path}?limit=1&before_updated_at={}&before_id={}",
            cursor["before_updated_at"]
                .as_str()
                .unwrap()
                .replace('+', "%2B"),
            cursor["before_id"].as_str().unwrap()
        );
        let more = server.get(&qs).add_header("authorization", token).await;
        more.assert_status_ok();
        let second_page = more.json::<serde_json::Value>();
        assert_ne!(page["tasks"][0]["id"], second_page["tasks"][0]["id"]);
        assert!(second_page["next"].is_null());
        sqlx::query("UPDATE agent SET revoked_at = now(), token_hash = NULL WHERE user_id = $1 AND name = 'Write only'")
            .bind(user).execute(pool).await.unwrap();
    }

    async fn check_task_write_receipts(
        server: &axum_test::TestServer,
        pool: &sqlx::PgPool,
        user: Uuid,
    ) {
        use serde_json::{json, Value};

        // Separate Pro fixture: these legitimate writes must not affect
        // the Free account's shared quota or its later task fixtures.
        let ws = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO workspace (id, name, owner_id) VALUES ($1,'Write receipt fixture',$2)",
        )
        .bind(ws)
        .bind(user)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO workspace_member (workspace_id, user_id) VALUES ($1,$2)")
            .bind(ws)
            .bind(user)
            .execute(pool)
            .await
            .unwrap();
        let token = format!("pmd_{}", secret());
        sqlx::query("INSERT INTO agent (id, user_id, name, token_hash, scopes) VALUES ($1,$2,'Receipt fixture',$3,ARRAY['tasks:write'])")
            .bind(Uuid::new_v4()).bind(user).bind(hash(&token)).execute(pool).await.unwrap();
        let bearer = format!("Bearer {token}");
        let id = Uuid::new_v4();
        let create = json!({"id":id,"workspace_id":ws,"title":"Receipt fixture"});
        let created = server
            .post("/agent/v1/tasks")
            .add_header("authorization", &bearer)
            .json(&create)
            .await;
        created.assert_status(StatusCode::CREATED);
        let created = created.json::<Value>();
        server
            .post("/agent/v1/tasks")
            .add_header("authorization", &bearer)
            .json(&create)
            .await
            .assert_same_receipt(&created);
        let task_path = format!("/agent/v1/tasks/{id}");
        let notes_path = format!("{task_path}/notes");
        let note_id = Uuid::new_v4();
        let mut note = json!({"id":note_id,"content":"Handoff"});
        server
            .post(&notes_path)
            .add_header("authorization", &bearer)
            .json(&note)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
        note["expected_updated_at"] = created["updated_at"].clone();
        let saved = server
            .post(&notes_path)
            .add_header("authorization", &bearer)
            .json(&note)
            .await;
        saved.assert_status(StatusCode::CREATED);
        let saved = saved.json::<Value>();
        let mut revision = saved["task_updated_at"].clone();
        assert!(revision.is_string());
        assert_ne!(revision, created["updated_at"]);
        server
            .post(&notes_path)
            .add_header("authorization", &bearer)
            .json(&note)
            .await
            .assert_status(StatusCode::CONFLICT);
        note["expected_updated_at"] = revision.clone();
        let replay = server
            .post(&notes_path)
            .add_header("authorization", &bearer)
            .json(&note)
            .await;
        replay.assert_status_ok();
        replay.assert_same_receipt(&saved);
        server
            .post(&format!("{task_path}/placement"))
            .add_header("authorization", &bearer)
            .json(&json!({"to":"today"}))
            .await
            .assert_status(StatusCode::BAD_REQUEST);
        for (suffix, mut body, wrapped) in [
            ("", json!({"title":"Revised task"}), false),
            ("/status", json!({"status":"in_progress"}), false),
            ("/placement", json!({"to":"today"}), true),
            ("/schedule", json!({"date":"2099-12-01"}), true),
        ] {
            body["expected_updated_at"] = revision.clone();
            let url = format!("{task_path}{suffix}");
            let request = || {
                (if suffix.is_empty() {
                    server.patch(&url)
                } else {
                    server.post(&url)
                })
                .add_header("authorization", &bearer)
                .json(&body)
            };
            let response = request().await;
            response.assert_status_ok();
            let response = response.json::<Value>();
            let payload = if wrapped {
                &response["task"]
            } else {
                &response
            };
            assert_ne!(revision, payload["updated_at"], "{suffix} changed the task");
            revision = payload["updated_at"].clone();
            assert!(revision.is_string());
            assert_eq!(payload, &json!({"id":id,"updated_at":revision}));
            request().await.assert_status(StatusCode::CONFLICT);
        }
        // A retry after later writes cannot return their revision as a
        // creation receipt, even to the connection that created the task.
        server
            .post("/agent/v1/tasks")
            .add_header("authorization", &bearer)
            .json(&create)
            .await
            .assert_status(StatusCode::CONFLICT);
    }

    #[test]
    fn scopes_are_explicit_and_from_the_catalog() {
        assert!(valid_scopes(&["tasks:read".into(), "reports:read".into()]));
        assert!(!valid_scopes(&[]));
        assert!(!valid_scopes(&["tasks:*".into()]));
        assert!(!valid_scopes(&["tasks:read".into(), "tasks:read".into()]));
    }

    #[test]
    fn public_rate_limit_drops_requests_after_the_budget() {
        let window = Mutex::new(None);
        assert!(limit(&window, 1).is_ok());
        assert!(matches!(
            limit(&window, 1),
            Err(AppError::TooManyRequests(_))
        ));
    }
}
