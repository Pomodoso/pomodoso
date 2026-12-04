use axum::{
    extract::{Query, State},
    http::header::CACHE_CONTROL,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

use super::agent_tools;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/agent/v1/workspaces", get(list_workspaces))
        .route("/agent/v1/projects", get(list_projects))
}

#[derive(Deserialize)]
struct WorkspaceQuery {
    #[serde(default)]
    include_archived: bool,
    after_id: Option<Uuid>,
    limit: Option<i64>,
}

#[derive(Serialize)]
struct WorkspaceRow {
    id: Uuid,
    name: String,
    color: String,
    archived_at: Option<DateTime<Utc>>,
}

async fn list_workspaces(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Response> {
    let limit = page_size(q.limit)?;
    let (mut tx, _) = agent_tools::begin(&state, &agent, "tasks:read").await?;
    let mut rows = sqlx::query_as!(
        WorkspaceRow,
        "SELECT w.id, w.name, w.color, w.archived_at
         FROM workspace w JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
         WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND ($2::boolean OR w.archived_at IS NULL)
           AND ($3::uuid IS NULL OR w.id > $3)
         ORDER BY w.id LIMIT $4",
        agent.user_id,
        q.include_archived,
        q.after_id,
        limit + 1,
    )
    .fetch_all(&mut *tx)
    .await?;
    let next = next_page(&mut rows, limit, |row| row.id);
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"workspaces": rows,"next_after_id": next})),
    )
        .into_response())
}

#[derive(Deserialize)]
struct ProjectQuery {
    workspace_id: Option<Uuid>,
    after_id: Option<Uuid>,
    limit: Option<i64>,
}

#[derive(Serialize)]
struct ProjectRow {
    id: Uuid,
    workspace_id: Uuid,
    name: String,
    color: String,
    end_date: Option<NaiveDate>,
}

async fn list_projects(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<ProjectQuery>,
) -> Result<Response> {
    let limit = page_size(q.limit)?;
    let (mut tx, _) = agent_tools::begin(&state, &agent, "tasks:read").await?;
    let mut rows = sqlx::query_as!(
        ProjectRow,
        "SELECT p.id, p.workspace_id, p.name, p.color, p.end_date
         FROM project p JOIN workspace w ON w.id = p.workspace_id
         JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
         WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND p.deleted_at IS NULL
           AND ($2::uuid IS NULL OR p.workspace_id = $2)
           AND ($3::uuid IS NULL OR p.id > $3)
         ORDER BY p.id LIMIT $4",
        agent.user_id,
        q.workspace_id,
        q.after_id,
        limit + 1,
    )
    .fetch_all(&mut *tx)
    .await?;
    let next = next_page(&mut rows, limit, |row| row.id);
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"projects": rows,"next_after_id": next})),
    )
        .into_response())
}

fn page_size(requested: Option<i64>) -> Result<i64> {
    match requested.unwrap_or(50) {
        limit @ 1..=100 => Ok(limit),
        _ => Err(AppError::BadRequest("limit must be from 1 to 100".into())),
    }
}

fn next_page<T>(rows: &mut Vec<T>, limit: i64, id: impl Fn(&T) -> Uuid) -> Option<Uuid> {
    if rows.len() <= limit as usize {
        return None;
    }
    rows.pop();
    rows.last().map(id)
}
