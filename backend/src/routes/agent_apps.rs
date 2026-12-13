use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    http::header::CACHE_CONTROL,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use super::agent_tools;
mod engine;
mod write;
use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};
pub(super) use write::report_lines;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/agent/v1/apps", get(list))
        .route("/agent/v1/apps/{id}", get(describe))
        .route(
            "/agent/v1/apps/{id}/records",
            get(list_records).post(write::mutate),
        )
        .route("/agent/v1/apps/{id}/values", get(write::values))
        .layer(DefaultBodyLimit::max(80 * 1024))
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

#[derive(Deserialize)]
struct RecordPage {
    collection: String,
    after_id: Option<Uuid>,
    day: Option<chrono::NaiveDate>,
    limit: Option<i64>,
}

async fn list_records(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Query(page): Query<RecordPage>,
) -> Result<Response> {
    let limit = page.limit.unwrap_or(10);
    let mut key = page.collection.bytes();
    let valid_key = page.collection.len() <= 40
        && key.next().is_some_and(|c| c.is_ascii_lowercase())
        && key.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_');
    if !(1..=20).contains(&limit) || !valid_key {
        return Err(AppError::BadRequest(
            "Expected a collection key and a limit from 1 to 20".into(),
        ));
    }
    let (mut tx, _) = agent_tools::begin(&state, &agent, "apps:records:read").await?;
    let app = sqlx::query!(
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
    let collection = app.manifest["collections"]
        .as_array()
        .and_then(|cs| {
            cs.iter()
                .find(|c| c["key"].as_str() == Some(page.collection.as_str()))
        })
        .ok_or(AppError::NotFound)?;
    if page.day.is_some() && collection["kind"] != "daily" {
        return Err(AppError::BadRequest(
            "day can only filter a daily collection".into(),
        ));
    }
    let fields = collection["fields"].as_array().ok_or(AppError::NotFound)?;
    let mut rows = sqlx::query!(
        r#"SELECT id, day, occurred_at, data, created_at, updated_at
           FROM plugin_record WHERE user_id = $1 AND plugin_id = $2 AND collection = $3
             AND deleted_at IS NULL AND ($4::uuid IS NULL OR id > $4)
             AND ($5::date IS NULL OR day = $5) ORDER BY id LIMIT $6"#,
        agent.user_id,
        id,
        page.collection,
        page.after_id,
        page.day,
        limit + 1,
    )
    .fetch_all(&mut *tx)
    .await?;
    let next = if rows.len() > limit as usize {
        rows.pop();
        rows.last().map(|r| r.id)
    } else {
        None
    };
    tx.commit().await?;
    let records = rows
        .into_iter()
        .map(|r| {
            // Omit retired data keys and reserved bookkeeping, including _position.
            let data = fields
                .iter()
                .filter_map(|f| {
                    let key = f["key"].as_str()?;
                    if key.starts_with('_') {
                        return None;
                    }
                    r.data.get(key).map(|value| (key.to_owned(), value.clone()))
                })
                .collect::<serde_json::Map<_, _>>();
            json!({"id": r.id, "day": r.day, "occurred_at": r.occurred_at, "data": data,
            "created_at": r.created_at, "updated_at": r.updated_at})
        })
        .collect::<Vec<_>>();
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"app_id": id, "slug": app.slug,
        "collection": page.collection, "manifest": app.manifest,
        "option_overrides": app.option_overrides, "records": records,
        "next_after_id": next})),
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
