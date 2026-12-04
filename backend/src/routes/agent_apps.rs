use axum::{
    extract::{Path, Query, State},
    http::header::CACHE_CONTROL,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use super::agent_tools;
use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/agent/v1/apps", get(list))
        .route("/agent/v1/apps/{id}", get(describe))
}

#[derive(Deserialize)]
struct Page {
    after_id: Option<Uuid>,
    limit: Option<i64>,
}

async fn list(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(page): Query<Page>,
) -> Result<Response> {
    let limit = page.limit.unwrap_or(30);
    if !(1..=100).contains(&limit) {
        return Err(AppError::BadRequest("limit must be from 1 to 100".into()));
    }
    let (mut tx, _) = agent_tools::begin(&state, &agent, "apps:read").await?;
    let mut rows = sqlx::query!(
        r#"SELECT id, slug, source,
                  LEFT(manifest ->> 'name', 80) AS "name?",
                  LEFT(manifest ->> 'description', 300) AS "description?",
                  LEFT(manifest ->> 'version', 64) AS "version?"
           FROM plugin WHERE user_id = $1 AND enabled AND deleted_at IS NULL
             AND ($2::uuid IS NULL OR id > $2) ORDER BY id LIMIT $3"#,
        agent.user_id,
        page.after_id,
        limit + 1,
    )
    .fetch_all(&mut *tx)
    .await?;
    let next = if rows.len() > limit as usize {
        rows.pop();
        rows.last().map(|row| row.id)
    } else {
        None
    };
    let apps = rows
        .into_iter()
        .map(|r| {
            json!({"app_id": r.id, "slug": r.slug, "name": r.name,
        "description": r.description, "version": r.version, "source": r.source})
        })
        .collect::<Vec<_>>();
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"apps": apps, "next_after_id": next})),
    )
        .into_response())
}

async fn describe(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
) -> Result<Response> {
    let (mut tx, _) = agent_tools::begin(&state, &agent, "apps:read").await?;
    let row = sqlx::query!(
        r#"SELECT slug, manifest,
                  COALESCE((SELECT jsonb_object_agg(option.key, option.value)
                            FROM jsonb_each(CASE WHEN jsonb_typeof(settings) = 'object'
                                                 THEN settings ELSE '{}'::jsonb END) option
                            WHERE option.key LIKE 'options:%'), '{}'::jsonb) AS "option_overrides!"
           FROM plugin WHERE user_id = $1 AND id = $2 AND enabled AND deleted_at IS NULL"#,
        agent.user_id,
        id,
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"app_id": id, "slug": row.slug,
        "manifest": row.manifest, "option_overrides": row.option_overrides})),
    )
        .into_response())
}
