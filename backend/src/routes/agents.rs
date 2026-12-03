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

const SCOPES: &[&str] = &[
    "tasks:read",
    "tasks:write",
    "time:write",
    "habits:read",
    "habits:write",
    "meetings:read",
    "meetings:write",
    "reports:read",
    "apps:read",
    "apps:write",
];

pub fn router(state: AppState) -> Router<AppState> {
    let auth = middleware::from_fn_with_state(state, require_auth);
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
        .route("/agents", get(list_agents).route_layer(auth.clone()))
        .route(
            "/agents/{id}",
            axum::routing::delete(revoke_agent).route_layer(auth),
        )
        .layer(DefaultBodyLimit::max(4096))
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

async fn whoami(auth: AgentAuth) -> Response {
    private_json(
        StatusCode::OK,
        serde_json::json!({
            "agent_id": auth.id,
            "user_id": auth.user_id,
            "scopes": auth.scopes,
            "uses_per_day": auth.uses_per_day,
        }),
    )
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
    if !valid_scopes(&body.scopes) {
        return Err(AppError::BadRequest("invalid scopes".into()));
    }
    let code = body.code.trim().to_ascii_lowercase();
    if code.len() != 12 || !code.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::NotFound);
    }
    let sub = sqlx::query!(
        r#"SELECT COALESCE(s.plan, 'free') AS "plan!", s.feature_overrides
           FROM "user" u LEFT JOIN subscription s ON s.user_id = u.id WHERE u.id = $1"#,
        auth.id,
    )
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    if !EntitlementFeatures::resolve(&sub.plan, sub.feature_overrides.as_ref()).agents {
        return Err(AppError::Forbidden);
    }
    // No implicit account provisioning. Only an existing Pomodoso account
    // (created via /me after sign-in) can link an agent.
    let result = sqlx::query!(
        "UPDATE agent_pairing SET user_id = $1, scopes = $2
         WHERE id = $3 AND code_hash = $4 AND user_id IS NULL AND expires_at > now()
           AND EXISTS (SELECT 1 FROM \"user\" WHERE id = $1)",
        auth.id,
        &body.scopes,
        id,
        &hash(&code),
    )
    .execute(&state.pool)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::NotFound);
    }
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
    let token = format!("pmd_{}", secret());
    // One atomic statement: concurrent polls cannot both consume a grant; a
    // failed insert rolls the delete back. The raw token never goes into SQL.
    let redeemed = sqlx::query!(
        "WITH consumed AS (
            DELETE FROM agent_pairing
            WHERE id = $1 AND secret_hash = $2 AND expires_at > now() AND user_id IS NOT NULL
            RETURNING agent_id, user_id, name, scopes
         )
         INSERT INTO agent (id, user_id, name, scopes, token_hash)
         SELECT agent_id, user_id, name, scopes, $3 FROM consumed
         ON CONFLICT (id) DO NOTHING",
        id,
        &secret_hash,
        &hash(&token),
    )
    .execute(&state.pool)
    .await?
    .rows_affected()
        == 1;
    if redeemed {
        return Ok(private_json(StatusCode::OK, Redeemed { token }));
    }
    // Approval may commit between the consume and this check. A valid grant
    // that still exists should be polled again, even if it just got approved.
    let pending = sqlx::query!(
        "SELECT id FROM agent_pairing
         WHERE id = $1 AND secret_hash = $2 AND expires_at > now()",
        id,
        &secret_hash,
    )
    .fetch_optional(&state.pool)
    .await?;
    if pending.is_some() {
        return Ok((StatusCode::ACCEPTED, [(CACHE_CONTROL, "no-store")]).into_response());
    }
    Err(AppError::NotFound)
}

#[derive(Serialize)]
struct AgentInfo {
    id: Uuid,
    name: String,
    scopes: Vec<String>,
    created_at: DateTime<Utc>,
}

async fn list_agents(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
) -> Result<Response> {
    let agents = sqlx::query_as!(
        AgentInfo,
        "SELECT id, name, scopes, created_at FROM agent
         WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC, id",
        auth.id,
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(private_json(StatusCode::OK, agents))
}

async fn revoke_agent(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode> {
    let result = sqlx::query!(
        "UPDATE agent SET revoked_at = COALESCE(revoked_at, now()), token_hash = NULL
         WHERE id = $1 AND user_id = $2",
        id,
        auth.id,
    )
    .execute(&state.pool)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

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
            supabase_jwt_secret: Some("fixture-secret".into()),
            supabase_service_role_key: None,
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
            jwks: jsonwebtoken::jwk::JwkSet { keys: vec![] }.into(),
        };
        let server = TestServer::new(router(state.clone()).with_state(state));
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
            let jwt = encode(
                &Header::default(),
                &json!({"sub": id, "aud": "authenticated", "exp": Utc::now().timestamp() + 300}),
                &EncodingKey::from_secret(b"fixture-secret"),
            )
            .unwrap();
            users.push((id, format!("Bearer {jwt}")));
        }
        let (owner_id, owner) = &users[0];
        let (_, other) = &users[1];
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
        let approved = json!({"code": data["code"], "scopes": ["tasks:read"]});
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
            .json(&json!({"code": "000000000000", "scopes": ["tasks:read"]}))
            .await
            .assert_status_not_found();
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
        let identity = server
            .get("/agent/v1/whoami")
            .add_header("authorization", &agent_bearer)
            .await;
        identity.assert_status_ok();
        identity.assert_json(&json!({"agent_id": id, "user_id": owner_id, "scopes": ["tasks:read"], "uses_per_day": 10}));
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
        sqlx::query("INSERT INTO subscription (id, user_id, plan, status, feature_overrides) VALUES ($1, $2, 'free', 'active', $3)")
            .bind(Uuid::new_v4()).bind(owner_id).bind(json!({"agents": false}))
            .execute(&pool).await.unwrap();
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
        // The anonymous create response must not reveal that the requested
        // client-generated agent id already belongs to an account.
        server
            .post("/agents/pair")
            .json(&json!({"agent_id": id, "name": "CLI"}))
            .await
            .assert_status(StatusCode::CREATED);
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
