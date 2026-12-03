use axum::{
    extract::{DefaultBodyLimit, Query, State},
    http::{header::CACHE_CONTROL, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

use super::agent_tools;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/agent/v1/tasks", get(list).post(create))
        .layer(DefaultBodyLimit::max(32 * 1024))
}

#[derive(Serialize)]
struct TaskRow {
    id: Uuid,
    workspace_id: Uuid,
    title: String,
    status: String,
    notes: String,
    project_id: Option<Uuid>,
    parent_id: Option<Uuid>,
    ticket_id: Option<String>,
    extra: Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Deserialize)]
struct TaskQuery {
    workspace_id: Option<Uuid>,
    project_id: Option<Uuid>,
    status: Option<String>,
    query: Option<String>,
    limit: Option<i64>,
    before_updated_at: Option<DateTime<Utc>>,
    before_id: Option<Uuid>,
}

async fn list(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<TaskQuery>,
) -> Result<Response> {
    if q.status
        .as_deref()
        .is_some_and(|s| !matches!(s, "todo" | "in_progress" | "done" | "delayed" | "cancelled"))
    {
        return Err(AppError::BadRequest("unknown task status".into()));
    }
    let query = q.query.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if query.is_some_and(|s| s.chars().count() > 200) {
        return Err(AppError::BadRequest("task query is too long".into()));
    }
    if q.before_id.is_some() != q.before_updated_at.is_some() {
        return Err(AppError::BadRequest(
            "both pagination cursor fields are required".into(),
        ));
    }
    let limit = q.limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err(AppError::BadRequest("limit must be from 1 to 100".into()));
    }
    let (mut tx, _) = agent_tools::begin(&state, &agent, "tasks:read").await?;
    let mut tasks = sqlx::query_as!(
        TaskRow,
        "SELECT t.id, t.workspace_id, t.title, t.status, t.notes, t.project_id, t.parent_id,
                t.ticket_id, t.extra, t.created_at, t.updated_at
         FROM task t JOIN workspace w ON w.id = t.workspace_id
         JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
         WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND t.deleted_at IS NULL
           AND ($2::uuid IS NULL OR w.id = $2)
           AND ($3::uuid IS NULL OR t.project_id = $3)
           AND ($4::text IS NULL OR t.status = $4)
           AND ($5::text IS NULL OR strpos(lower(t.title), lower($5)) > 0
                OR strpos(lower(COALESCE(t.ticket_id, '')), lower($5)) > 0)
           AND ($6::timestamptz IS NULL OR (t.updated_at, t.id) < ($6, $7::uuid))
         ORDER BY t.updated_at DESC, t.id DESC LIMIT $8",
        agent.user_id,
        q.workspace_id,
        q.project_id,
        q.status.as_deref(),
        query,
        q.before_updated_at,
        q.before_id,
        limit + 1,
    )
    .fetch_all(&mut *tx)
    .await?;
    let more = tasks.len() > limit as usize;
    if more {
        tasks.pop();
    }
    let next = tasks.last().filter(|_| more).map(|row| {
        json!({
            "before_updated_at": row.updated_at,
            "before_id": row.id,
        })
    });
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({ "tasks": tasks, "next": next })),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateTask {
    id: Uuid,
    workspace_id: Uuid,
    title: String,
    description: Option<String>,
}

async fn create(
    State(state): State<AppState>,
    agent: AgentAuth,
    Json(body): Json<CreateTask>,
) -> Result<Response> {
    let title = body.title.trim();
    if body.id.is_nil() || title.is_empty() || title.chars().count() > 240 {
        return Err(AppError::BadRequest(
            "a non-empty title (up to 240 characters) and task id are required".into(),
        ));
    }
    let description = body
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if description.is_some_and(|s| s.chars().count() > 6000) {
        return Err(AppError::BadRequest("description is too long".into()));
    }
    let extra = description.map_or_else(|| json!({}), |text| json!({"description": text}));
    let (mut tx, features) = agent_tools::begin(&state, &agent, "tasks:write").await?;
    // Lock the workspace against archive/delete while this write is running.
    let workspace = sqlx::query_scalar!(
        "SELECT w.id FROM workspace w JOIN workspace_member m ON m.workspace_id = w.id
         WHERE w.id = $1 AND w.owner_id = $2 AND m.user_id = $2
           AND w.deleted_at IS NULL AND w.archived_at IS NULL FOR SHARE OF w",
        body.workspace_id,
        agent.user_id,
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let inserted = sqlx::query_as!(TaskRow,
        "INSERT INTO task (id, workspace_id, title, extra, created_at, updated_at, synced_at)
         VALUES ($1, $2, $3, $4, clock_timestamp(), clock_timestamp(), clock_timestamp())
         ON CONFLICT (id) DO NOTHING
         RETURNING id, workspace_id, title, status, notes, project_id, parent_id, ticket_id, extra, created_at, updated_at",
        body.id, workspace, title, extra,
    ).fetch_optional(&mut *tx).await?;
    let (status, task) = match inserted {
        Some(task) => {
            agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
            (StatusCode::CREATED, task)
        }
        None => {
            // A retry is free and does not undo a user's edit. An id from a
            // different workspace or a deleted record is not a replay.
            let existing = sqlx::query_as!(
                TaskRow,
                "SELECT id, workspace_id, title, status, notes, project_id, parent_id,
                        ticket_id, extra, created_at, updated_at
                 FROM task WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL",
                body.id,
                workspace,
            )
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(AppError::NotFound)?;
            (StatusCode::OK, existing)
        }
    };
    tx.commit().await?;
    Ok((status, [(CACHE_CONTROL, "no-store")], Json(task)).into_response())
}
