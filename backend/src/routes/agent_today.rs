use axum::{
    extract::{Query, State},
    http::header::CACHE_CONTROL,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use chrono::{Datelike, NaiveDate};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use super::{agent_meetings, agent_tools};
mod sections;
use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/agent/v1/today", get(today))
        .route("/agent/v1/pending", get(pending))
}

#[derive(Deserialize)]
struct OverviewQuery {
    workspace_id: Option<Uuid>,
    limit: Option<i64>,
    date: Option<NaiveDate>,
}

async fn today(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<OverviewQuery>,
) -> Result<Response> {
    overview(state, agent, q, false).await
}

async fn pending(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<OverviewQuery>,
) -> Result<Response> {
    if q.date.is_some() {
        return Err(AppError::BadRequest(
            "pending uses the current account-local date".into(),
        ));
    }
    overview(state, agent, q, true).await
}

async fn overview(
    state: AppState,
    agent: AgentAuth,
    q: OverviewQuery,
    pending_only: bool,
) -> Result<Response> {
    let limit = q.limit.unwrap_or(30);
    if !(1..=100).contains(&limit) || q.date.is_some_and(|d| !(1..=9999).contains(&d.year())) {
        return Err(AppError::BadRequest(
            "expected an ISO date and limit from 1 to 100".into(),
        ));
    }
    let user = agent.user_id;
    let (mut tx, features) = agent_tools::begin(&state, &agent, "tasks:read").await?;
    agent_tools::owned_workspace(&mut tx, user, q.workspace_id).await?;
    let zone = agent_tools::timezone(&mut tx, user).await?;
    let today = agent_tools::local_now(&mut tx, user).await?.date();
    let day = q.date.unwrap_or(today);
    let key = day.to_string();
    // Keep ordinality on the owning workspace's order row. Joining on both
    // workspace and task ID prevents a stale/corrupt order from moving other
    // workspaces' rows into this workspace's Today list.
    let result = sqlx::query_scalar!(
        r#"WITH workspaces AS MATERIALIZED (
            SELECT w.id FROM workspace w JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
            WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND ($2::uuid IS NULL OR w.id = $2)
        ), positions AS (
            SELECT o.workspace_id, ranked.id, min(ranked.pos) FILTER (WHERE ranked.priority) AS priority_pos,
                   min(ranked.pos) FILTER (WHERE NOT ranked.priority) AS today_pos
            FROM task_order o JOIN workspaces w ON w.id = o.workspace_id
            CROSS JOIN LATERAL (
                SELECT id, pos, true AS priority FROM jsonb_array_elements_text(
                    CASE WHEN jsonb_typeof(o.priority_ids) = 'array' THEN o.priority_ids ELSE '[]'::jsonb END
                ) WITH ORDINALITY AS p(id, pos)
                UNION ALL
                SELECT id, pos, false FROM jsonb_array_elements_text(
                    CASE WHEN jsonb_typeof(o.today_ids) = 'array' THEN o.today_ids ELSE '[]'::jsonb END
                ) WITH ORDINALITY AS d(id, pos)
            ) ranked
            GROUP BY o.workspace_id, ranked.id
        ), task_view AS MATERIALIZED (
            SELECT t.id, t.workspace_id, t.title, t.status, t.extra ->> 'statusId' AS status_id, t.project_id,
                   t.ticket_id, t.parent_id, t.updated_at, t.completed_at, p.priority_pos, p.today_pos,
                   CASE WHEN jsonb_typeof(t.extra -> 'links') = 'array' THEN t.extra -> 'links' ELSE '[]'::jsonb END AS links,
                   COALESCE(t.extra -> 'recurrence' <> 'null'::jsonb, false) AS recurring,
                   COALESCE((t.extra -> 'completedDates') ? $3, false)
                    OR COALESCE(t.status IN ('done','cancelled') AND DATE(t.completed_at AT TIME ZONE $4) = $5, false) AS resolved,
                   t.status NOT IN ('done','cancelled') AND NOT COALESCE((t.extra -> 'completedDates') ? $3, false) AS open,
                   CASE WHEN t.extra ->> 'scheduledFor' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN t.extra ->> 'scheduledFor' END AS scheduled_for
            FROM task t JOIN workspaces w ON w.id = t.workspace_id
            LEFT JOIN positions p ON p.workspace_id = t.workspace_id AND p.id = t.id::text
            WHERE t.deleted_at IS NULL
        ), groups AS (
            SELECT *, CASE WHEN priority_pos IS NOT NULL AND ($8 OR resolved OR ($5 = $7 AND open)) THEN 'priorities'
                           WHEN today_pos IS NOT NULL AND ($8 OR resolved OR ($5 = $7 AND open)) THEN 'tasks'
                           WHEN NOT $8 AND resolved THEN 'resolved'
                           WHEN $8 AND NOT recurring AND scheduled_for <= $3 THEN 'due' END AS bucket
            FROM task_view WHERE NOT $8 OR open
        ), ranked AS (
            SELECT *, row_number() OVER (PARTITION BY bucket ORDER BY
                CASE WHEN bucket = 'due' THEN scheduled_for END, workspace_id,
                COALESCE(priority_pos, today_pos), completed_at DESC NULLS LAST, id) AS rn
            FROM groups WHERE bucket IS NOT NULL
        ), lists AS (
            SELECT bucket, jsonb_agg(jsonb_build_object(
                'id', id, 'workspace_id', workspace_id, 'title', title, 'status', status, 'status_id', status_id,
                'project_id', project_id, 'ticket_id', ticket_id, 'links', links, 'parent_id', parent_id, 'updated_at', updated_at,
                'scheduled_for', scheduled_for, 'resolved_on_date', resolved, 'recurring', recurring
            ) ORDER BY rn) FILTER (WHERE rn <= $6) AS items, count(*) AS total
            FROM ranked GROUP BY bucket
        ) SELECT jsonb_build_object('priorities', COALESCE(p.items, '[]'::jsonb), 'tasks', COALESCE(t.items, '[]'::jsonb),
              'resolved', COALESCE(r.items, '[]'::jsonb), 'due', COALESCE(d.items, '[]'::jsonb),
              'truncated_sections', (SELECT COALESCE(jsonb_agg(bucket ORDER BY bucket), '[]'::jsonb) FROM lists WHERE total > $6),
              'backlog_count', CASE WHEN $8 THEN (SELECT count(*) FROM task_view WHERE open AND NOT recurring
                                                                 AND priority_pos IS NULL AND today_pos IS NULL) END
          ) AS "view!"
          FROM (SELECT 1) anchor LEFT JOIN lists p ON p.bucket = 'priorities' LEFT JOIN lists t ON t.bucket = 'tasks'
          LEFT JOIN lists r ON r.bucket = 'resolved' LEFT JOIN lists d ON d.bucket = 'due'"#,
        user, q.workspace_id, key, zone, day, limit, today, pending_only,
    ).fetch_one(&mut *tx).await?;
    let mut payload =
        json!({"date":day,"timezone":zone,"workspace_id":q.workspace_id,"task_view":result});
    if day == today && agent.scopes.iter().any(|s| s == "habits:read") {
        agent_tools::require_scope(&mut tx, &agent, "habits:read").await?;
        payload["habits"] = sections::habits(&mut tx, user, day, limit, pending_only).await?;
    }
    if !pending_only {
        if agent.scopes.iter().any(|s| s == "meetings:read") {
            agent_tools::require_scope(&mut tx, &agent, "meetings:read").await?;
            payload["meetings"] =
                agent_meetings::day_view(&mut tx, user, q.workspace_id, day, &zone, limit, None)
                    .await?;
        }
        // Arbitrary-date focus totals belong to metered reports/history, not
        // to the unmetered current snapshot. Only full sync emits a beacon.
        if day == today && agent.scopes.iter().any(|s| s == "time:read") {
            agent_tools::require_scope(&mut tx, &agent, "time:read").await?;
            payload["work_log"] =
                sections::work_log(&mut tx, user, q.workspace_id, day, &zone, limit).await?;
            if features.sync {
                payload["active_session"] =
                    sections::active_session(&mut tx, user, q.workspace_id).await?;
            }
        }
        if day == today && agent.scopes.iter().any(|s| s == "reports:summary:read") {
            agent_tools::require_scope(&mut tx, &agent, "reports:summary:read").await?;
            payload["stats"] = sections::stats(&mut tx, user, q.workspace_id, day, &zone).await?;
        }
    }
    tx.commit().await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(payload)).into_response())
}
