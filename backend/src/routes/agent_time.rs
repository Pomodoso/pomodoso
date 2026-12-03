use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::{header::CACHE_CONTROL, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

use super::agent_tools;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/agent/v1/tasks/{id}/time", post(log_time))
        .layer(DefaultBodyLimit::max(4096))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LogTime {
    id: Uuid,
    duration_seconds: i32,
    started_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
struct TimeEntry {
    id: Uuid,
    task_id: Uuid,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
    duration_seconds: i32,
    mode: String,
}

async fn log_time(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(task_id): Path<Uuid>,
    Json(body): Json<LogTime>,
) -> Result<Response> {
    if body.id.is_nil() || !(1..=86400).contains(&body.duration_seconds) {
        return Err(AppError::BadRequest(
            "a time entry id and duration of 1 to 86400 seconds are required".into(),
        ));
    }
    let (mut tx, features) = agent_tools::begin(&state, &agent, "time:write").await?;
    let task = sqlx::query!(
        "SELECT t.workspace_id, t.ticket_id
         FROM task t JOIN workspace w ON w.id = t.workspace_id
         JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
         WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND w.archived_at IS NULL
           AND t.id = $2 AND t.deleted_at IS NULL FOR SHARE OF t, w",
        agent.user_id,
        task_id,
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let now = sqlx::query_scalar!(r#"SELECT clock_timestamp() AS "now!""#)
        .fetch_one(&mut *tx)
        .await?;
    let duration = chrono::Duration::seconds(i64::from(body.duration_seconds));
    let started_at = match body.started_at {
        // PostgreSQL stores microseconds. Normalize the explicit input so
        // retries with higher precision still match the persisted timestamp.
        Some(value) => DateTime::from_timestamp_micros(value.timestamp_micros())
            .ok_or_else(|| AppError::BadRequest("invalid start time".into()))?,
        None => now - duration,
    };
    let ended_at = started_at
        .checked_add_signed(duration)
        .filter(|end| *end <= now)
        .ok_or_else(|| {
            AppError::BadRequest("the completed time entry cannot end in the future".into())
        })?;
    let inserted = sqlx::query_as!(
        TimeEntry,
        r#"INSERT INTO pomodoro_session (id, workspace_id, task_id, ticket_id, started_at, ended_at,
            actual_duration_seconds, mode, kind, status, created_at, updated_at, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'stopwatch', 'focus', 'completed', $8, $8, $8)
         ON CONFLICT (id) DO NOTHING
         RETURNING id, task_id AS "task_id!", started_at, ended_at AS "ended_at!",
            actual_duration_seconds AS duration_seconds, mode"#,
        body.id,
        task.workspace_id,
        task_id,
        task.ticket_id,
        started_at,
        ended_at,
        body.duration_seconds,
        now,
    )
    .fetch_optional(&mut *tx)
    .await?;
    let (status, entry) = match inserted {
        Some(entry) => {
            agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
            (StatusCode::CREATED, entry)
        }
        None => {
            let entry = sqlx::query_as!(TimeEntry,
                r#"SELECT id, task_id AS "task_id!", started_at, ended_at AS "ended_at!",
                    actual_duration_seconds AS duration_seconds, mode
                 FROM pomodoro_session WHERE id = $1 AND workspace_id = $2 AND task_id = $3
                   AND mode = 'stopwatch' AND kind = 'focus' AND status = 'completed' AND ended_at IS NOT NULL"#,
                body.id, task.workspace_id, task_id,
            ).fetch_optional(&mut *tx).await?.ok_or(AppError::NotFound)?;
            if entry.duration_seconds != body.duration_seconds
                || (body.started_at.is_some() && entry.started_at != started_at)
            {
                return Err(AppError::Conflict("time_entry_id_already_used".into()));
            }
            (StatusCode::OK, entry)
        }
    };
    tx.commit().await?;
    Ok((status, [(CACHE_CONTROL, "no-store")], Json(entry)).into_response())
}
