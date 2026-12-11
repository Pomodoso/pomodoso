use std::time::Duration;

use axum::{
    extract::{Path, State},
    http::{header::CACHE_CONTROL, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::agent_tools;
use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    routes::agent_sync,
    AppState,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Start {
    id: Uuid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Stop {
    duration_seconds: Option<i32>,
}

#[derive(Serialize)]
struct Span {
    id: Uuid,
    task_id: Option<Uuid>,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    duration_seconds: i32,
    status: String,
}

fn response(status: StatusCode, span: Span) -> Response {
    (status, [(CACHE_CONTROL, "no-store")], Json(span)).into_response()
}

async fn load_span(conn: &mut PgConnection, agent: &AgentAuth, id: Uuid) -> Result<Option<Span>> {
    Ok(sqlx::query_as!(Span, "SELECT s.id,s.task_id,s.started_at,s.ended_at,s.actual_duration_seconds AS duration_seconds,s.status
        FROM pomodoro_session s JOIN workspace w ON w.id=s.workspace_id
        JOIN workspace_member m ON m.workspace_id=w.id AND m.user_id=$1
        WHERE w.owner_id=$1 AND s.work_agent_id=$2 AND s.id=$3 AND s.deleted_at IS NULL AND w.deleted_at IS NULL
        FOR UPDATE OF s FOR SHARE OF w", agent.user_id, agent.id, id).fetch_optional(conn).await?)
}

pub(super) async fn start(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(task_id): Path<Uuid>,
    Json(body): Json<Start>,
) -> Result<Response> {
    if body.id.is_nil() {
        return Err(AppError::BadRequest("invalid_work_span_id".into()));
    }
    let (mut tx, features) = agent_tools::begin(&state, &agent, "time:write").await?;
    if let Some(span) = load_span(&mut tx, &agent, body.id).await? {
        if span.task_id != Some(task_id) {
            return Err(AppError::Conflict("work_span_id_already_used".into()));
        }
        tx.commit().await?;
        return Ok(response(StatusCode::OK, span));
    }
    let task = sqlx::query!("SELECT t.workspace_id,t.ticket_id FROM task t JOIN workspace w ON w.id=t.workspace_id
        JOIN workspace_member m ON m.workspace_id=w.id AND m.user_id=$1
        WHERE w.owner_id=$1 AND t.id=$2 AND t.deleted_at IS NULL AND w.deleted_at IS NULL AND w.archived_at IS NULL
        FOR SHARE OF t,w", agent.user_id, task_id).fetch_optional(&mut *tx).await?.ok_or(AppError::NotFound)?;
    let open = sqlx::query_scalar!("SELECT id FROM pomodoro_session WHERE work_agent_id=$1 AND status='active' AND deleted_at IS NULL", agent.id)
        .fetch_optional(&mut *tx).await?;
    if open.is_some() {
        return Err(AppError::Conflict("agent_work_already_open".into()));
    }
    let stamp = sqlx::query_scalar!(r#"SELECT clock_timestamp() AS "time!""#)
        .fetch_one(&mut *tx)
        .await?;
    let span = sqlx::query_as!(Span,"INSERT INTO pomodoro_session (id,workspace_id,task_id,ticket_id,started_at,mode,kind,status,created_at,updated_at,synced_at,work_agent_id,work_heartbeat_at)
        VALUES ($1,$2,$3,$4,$5,'stopwatch','focus','active',$5,$5,$5,$6,$5) ON CONFLICT (id) DO NOTHING
        RETURNING id,task_id,started_at,ended_at,actual_duration_seconds AS duration_seconds,status",
        body.id, task.workspace_id, task_id, task.ticket_id, stamp, agent.id).fetch_optional(&mut *tx).await?.ok_or(AppError::NotFound)?;
    agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    tx.commit().await?;
    Ok(response(StatusCode::CREATED, span))
}

pub(super) async fn stop(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(body): Json<Stop>,
) -> Result<Response> {
    if body
        .duration_seconds
        .is_some_and(|s| !(1..=86400).contains(&s))
    {
        return Err(AppError::BadRequest("invalid_work_duration".into()));
    }
    let (mut tx, features) = agent_tools::begin(&state, &agent, "time:write").await?;
    let current = load_span(&mut tx, &agent, id)
        .await?
        .ok_or(AppError::NotFound)?;
    if current.status != "active" {
        if body
            .duration_seconds
            .is_some_and(|s| s != current.duration_seconds)
        {
            return Err(AppError::Conflict("work_span_already_closed".into()));
        }
        tx.commit().await?;
        return Ok(response(StatusCode::OK, current));
    }
    let span = sqlx::query_as!(Span, r#"WITH t AS (SELECT clock_timestamp() AS now)
        UPDATE pomodoro_session s SET ended_at=t.now,status='completed',
        actual_duration_seconds=COALESCE($2,GREATEST(1, floor(EXTRACT(EPOCH FROM (t.now-s.started_at)))::integer)),
        updated_at=t.now,synced_at=t.now FROM t
        WHERE s.id=$1 AND s.work_heartbeat_at > t.now - interval '4 hours' AND s.started_at > t.now - interval '24 hours'
        RETURNING s.id,s.task_id,s.started_at,s.ended_at,s.actual_duration_seconds AS duration_seconds,s.status"#,
        id, body.duration_seconds).fetch_optional(&mut *tx).await?.ok_or_else(|| AppError::Conflict("work_span_expired".into()))?;
    agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    tx.commit().await?;
    Ok(response(StatusCode::OK, span))
}

pub(super) async fn heartbeat(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
) -> Result<Response> {
    let (mut tx, _) = agent_tools::begin(&state, &agent, "time:write").await?;
    let span = load_span(&mut tx, &agent, id)
        .await?
        .ok_or(AppError::NotFound)?;
    let updated = sqlx::query!("WITH t AS (SELECT clock_timestamp() AS now) UPDATE pomodoro_session s SET work_heartbeat_at=t.now FROM t
        WHERE s.id=$1 AND s.status='active' AND s.work_heartbeat_at > t.now - interval '4 hours' AND s.started_at > t.now - interval '24 hours'", id)
        .execute(&mut *tx).await?.rows_affected();
    if updated == 0 {
        return Err(AppError::Conflict("work_span_not_open".into()));
    }
    tx.commit().await?;
    Ok(response(StatusCode::OK, span))
}

// Called under the account lock, including on revoke before a drain can be
// downloaded. Never invent work between the last heartbeat and expiry.
pub(in crate::routes) async fn close_abandoned(
    conn: &mut PgConnection,
    user: Uuid,
    revoked_agent: Option<Uuid>,
) -> Result<()> {
    // Preserve existing mirror provenance for server bookkeeping only; no
    // previously unproven row can become proven on UPDATE.
    agent_sync::mark_mirror_writer(&mut *conn, user).await?;
    sqlx::query!("WITH t AS (SELECT clock_timestamp() AS now) UPDATE pomodoro_session s
        SET status=CASE WHEN s.work_heartbeat_at >= s.started_at + interval '1 second' THEN 'completed' ELSE 'cancelled' END,
            ended_at=s.work_heartbeat_at,actual_duration_seconds=GREATEST(0, floor(EXTRACT(EPOCH FROM (s.work_heartbeat_at-s.started_at)))::integer),
            synced_at=t.now,updated_at=t.now
        FROM workspace w,t WHERE s.workspace_id=w.id AND w.owner_id=$1 AND s.status='active' AND s.deleted_at IS NULL
          AND s.work_agent_id IS NOT NULL AND (($2::uuid IS NOT NULL AND s.work_agent_id=$2)
             OR ($2 IS NULL AND (s.work_heartbeat_at <= t.now - interval '4 hours' OR s.started_at <= t.now - interval '24 hours')))", user, revoked_agent)
        .execute(conn).await?;
    Ok(())
}

pub(in crate::routes) async fn expire_batch(pool: &PgPool) -> Result<()> {
    let users = sqlx::query_scalar!("SELECT DISTINCT w.owner_id FROM pomodoro_session s JOIN workspace w ON w.id=s.workspace_id
        WHERE s.work_agent_id IS NOT NULL AND s.status='active' AND s.deleted_at IS NULL
          AND (s.work_heartbeat_at <= statement_timestamp() - interval '4 hours' OR s.started_at <= statement_timestamp() - interval '24 hours')
        LIMIT 50").fetch_all(pool).await?;
    for user in users {
        let mut tx = pool.begin().await?;
        // Skip accounts in use rather than delaying their active requests or
        // blocking the entire expiry batch.
        let held = sqlx::query_scalar!(
            r#"SELECT id FROM "user" WHERE id=$1 FOR NO KEY UPDATE SKIP LOCKED"#,
            user
        )
        .fetch_optional(&mut *tx)
        .await?;
        if held.is_some() {
            close_abandoned(&mut tx, user, None).await?;
        }
        tx.commit().await?;
    }
    Ok(())
}

pub(crate) async fn run_expiry(pool: PgPool) {
    let mut timer = tokio::time::interval(Duration::from_secs(60));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        timer.tick().await;
        if expire_batch(&pool).await.is_err() {
            tracing::warn!("could not expire agent work spans");
        }
    }
}
