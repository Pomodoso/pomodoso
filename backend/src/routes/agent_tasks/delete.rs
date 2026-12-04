use axum::{
    extract::{Path, Query, State},
    http::header::CACHE_CONTROL,
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

use super::{
    agent_tools,
    placement::{lock_order, write_order},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct DeleteTask {
    expected_updated_at: DateTime<Utc>,
}

pub(super) async fn delete_task(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Query(query): Query<DeleteTask>,
) -> Result<Response> {
    let (mut tx, features) = agent_tools::begin(&state, &agent, "tasks:write").await?;
    let task = sqlx::query!(
        "SELECT t.workspace_id, t.updated_at, t.deleted_at
         FROM task t JOIN workspace w ON w.id = t.workspace_id
         JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
         WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND w.archived_at IS NULL AND t.id = $2
         FOR UPDATE OF t FOR SHARE OF w",
        agent.user_id,
        id,
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let deleted_at = if let Some(stamp) = task.deleted_at {
        // Retry after a lost response: the tombstone is already committed.
        stamp
    } else {
        if query.expected_updated_at != task.updated_at {
            return Err(AppError::Conflict("task_changed".into()));
        }
        agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
        let (mut order, _) = lock_order(&mut tx, task.workspace_id).await?;
        if order.forget_task(&id.to_string()) {
            write_order(&mut tx, task.workspace_id, &order).await?;
        }
        // Only the requested task is deleted. Logged time and child tasks
        // are separate user records, not implicit side effects of this tool.
        sqlx::query_scalar!(
            r#"UPDATE task SET deleted_at = clock_timestamp(), synced_at = clock_timestamp()
               WHERE id = $1 RETURNING deleted_at AS "deleted_at!""#,
            id,
        )
        .fetch_one(&mut *tx)
        .await?
    };
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"id": id, "deleted_at": deleted_at})),
    )
        .into_response())
}
