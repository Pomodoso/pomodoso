use axum::{
    extract::{Query, State},
    http::header::CACHE_CONTROL,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

use super::{agent_apps, agent_tools};

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/agent/v1/focus-history", get(focus_history))
        .route("/agent/v1/reports/daily", get(daily_report))
        .route("/agent/v1/reports/weekly", get(weekly_report))
}

#[derive(Deserialize)]
struct HistoryQuery {
    from: NaiveDate,
    to: NaiveDate,
    workspace_id: Option<Uuid>,
}

#[derive(Serialize)]
struct FocusDay {
    date: NaiveDate,
    focus_seconds: i64,
    pomodoros: i64,
}

#[derive(Serialize)]
struct FocusHistory {
    from: NaiveDate,
    to: NaiveDate,
    timezone: String,
    days: Vec<FocusDay>,
}

fn date_range(from: NaiveDate, to: NaiveDate) -> Result<i64> {
    let span = (to - from).num_days();
    if !(1..=9999).contains(&from.year())
        || !(1..=9999).contains(&to.year())
        || !(0..31).contains(&span)
    {
        return Err(AppError::BadRequest(
            "choose a range of 1–31 calendar days".into(),
        ));
    }
    Ok(span)
}

async fn focus_history(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<HistoryQuery>,
) -> Result<Response> {
    let span = date_range(q.from, q.to)?;
    let (mut tx, features) = agent_tools::begin(&state, &agent, "reports:read").await?;
    agent_tools::owned_workspace(&mut tx, agent.user_id, q.workspace_id).await?;
    agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    let timezone = agent_tools::timezone(&mut tx, agent.user_id).await?;
    // The widened UTC bounds allow the existing workspace/start index to trim
    // candidates. The local date predicate handles DST transitions exactly.
    let rows = sqlx::query!(
        r#"SELECT DATE(s.started_at AT TIME ZONE $5) AS "day!",
                  SUM(GREATEST(s.actual_duration_seconds, 0)) AS "focus_seconds!",
                  COUNT(*) FILTER (WHERE s.mode = 'pomodoro' AND s.status = 'completed') AS "pomodoros!"
           FROM pomodoro_session s JOIN workspace w ON w.id = s.workspace_id
           JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
           WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND ($2::uuid IS NULL OR w.id = $2)
             AND s.kind = 'focus' AND s.deleted_at IS NULL AND s.status IN ('completed', 'interrupted')
             AND s.started_at >= (($3::date - 1)::timestamp AT TIME ZONE 'UTC')
             AND s.started_at < (($4::date + 2)::timestamp AT TIME ZONE 'UTC')
             AND DATE(s.started_at AT TIME ZONE $5) BETWEEN $3 AND $4
           GROUP BY 1"#,
        agent.user_id, q.workspace_id, q.from, q.to, timezone,
    ).fetch_all(&mut *tx).await?;
    let mut days = (0..=span)
        .map(|offset| FocusDay {
            date: q.from + chrono::Duration::days(offset),
            focus_seconds: 0,
            pomodoros: 0,
        })
        .collect::<Vec<_>>();
    for row in rows {
        let day = &mut days[(row.day - q.from).num_days() as usize];
        day.focus_seconds = row.focus_seconds;
        day.pomodoros = row.pomodoros;
    }
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(FocusHistory {
            from: q.from,
            to: q.to,
            timezone,
            days,
        }),
    )
        .into_response())
}

#[derive(Deserialize)]
struct ReportQuery {
    workspace_id: Option<Uuid>,
    date: Option<NaiveDate>,
    limit: Option<i64>,
    app_id: Option<Uuid>,
}

async fn daily_report(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<ReportQuery>,
) -> Result<Response> {
    report(state, agent, q, false).await
}

async fn weekly_report(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<ReportQuery>,
) -> Result<Response> {
    report(state, agent, q, true).await
}

fn week_bounds(date: NaiveDate, start: u32) -> Result<(NaiveDate, NaiveDate)> {
    let distance = (date.weekday().num_days_from_monday() + 7 - start) % 7;
    let bad_date = || AppError::BadRequest("week is outside the supported calendar".into());
    let from = date
        .checked_sub_days(chrono::Days::new(u64::from(distance)))
        .ok_or_else(bad_date)?;
    let to = from
        .checked_add_days(chrono::Days::new(6))
        .ok_or_else(bad_date)?;
    date_range(from, to)?;
    Ok((from, to))
}

async fn report(
    state: AppState,
    agent: AgentAuth,
    q: ReportQuery,
    weekly: bool,
) -> Result<Response> {
    let limit = q.limit.unwrap_or(30);
    if !(1..=100).contains(&limit)
        || q.date
            .is_some_and(|date| !(1..=9999).contains(&date.year()))
    {
        return Err(AppError::BadRequest(
            "expected an ISO date and limit from 1 to 100".into(),
        ));
    }
    if q.app_id.is_some() && q.workspace_id.is_some() {
        return Err(AppError::BadRequest(
            "app_report_requires_account_scope".into(),
        ));
    }
    let user = agent.user_id;
    let (mut tx, features) = agent_tools::begin(&state, &agent, "reports:summary:read").await?;
    if q.app_id.is_some() {
        agent_tools::require_scope(&mut tx, &agent, "apps:records:read").await?;
    }
    agent_tools::owned_workspace(&mut tx, user, q.workspace_id).await?;
    let zone = agent_tools::timezone(&mut tx, user).await?;
    let day = match q.date {
        Some(date) => date,
        None => agent_tools::local_now(&mut tx, user).await?.date(),
    };
    let (from, to, week_start) = if weekly {
        let setting = sqlx::query_scalar!(
            "SELECT value #>> '{}' AS value FROM user_setting WHERE user_id = $1 AND key = 'week_start' AND deleted_at IS NULL", user,
        ).fetch_optional(&mut *tx).await?.flatten();
        let start = setting
            .and_then(|s| s.parse().ok())
            .filter(|n| (0..=6).contains(n))
            .unwrap_or(0);
        let (from, to) = week_bounds(day, start)?;
        (from, to, Some(start))
    } else {
        (day, day, None)
    };
    agent_tools::charge(&mut tx, user, features.agent_uses_per_day).await?;
    let summary = sqlx::query_scalar!(
        r#"WITH ws AS MATERIALIZED (
            SELECT w.id FROM workspace w JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
            WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND ($2::uuid IS NULL OR w.id = $2)
        ), sessions AS (
            SELECT s.workspace_id, t.id AS task_id, t.title, t.status, t.ticket_id, p.id AS project_id,
                   p.name AS project_name, p.color AS project_color, sum(GREATEST(s.actual_duration_seconds,0)) AS seconds,
                   count(*) FILTER (WHERE s.status = 'completed' AND s.mode = 'pomodoro') AS pomos
            FROM pomodoro_session s JOIN ws ON ws.id = s.workspace_id
            LEFT JOIN task t ON t.id = s.task_id AND t.workspace_id = s.workspace_id AND t.deleted_at IS NULL
            LEFT JOIN project p ON p.id = t.project_id AND p.workspace_id = s.workspace_id AND p.deleted_at IS NULL
            WHERE s.kind = 'focus' AND s.status IN ('completed','interrupted') AND s.deleted_at IS NULL
              AND s.started_at >= (($3::date - 1)::timestamp AT TIME ZONE 'UTC')
              AND s.started_at < (($4::date + 2)::timestamp AT TIME ZONE 'UTC')
              AND DATE(s.started_at AT TIME ZONE $5) BETWEEN $3 AND $4
            GROUP BY s.workspace_id, t.id, p.id
        ), projects AS (
            SELECT project_id, project_name, project_color, sum(seconds) AS seconds, sum(pomos) AS pomos
            FROM sessions GROUP BY project_id, project_name, project_color
        ), top_projects AS (
            SELECT * FROM projects ORDER BY seconds DESC, project_id LIMIT $6
        ), top_tasks AS (
            SELECT * FROM sessions ORDER BY seconds DESC, workspace_id, task_id LIMIT $6
        ), resolved AS (
            SELECT count(*) FILTER (WHERE t.status = 'done' AND DATE(t.completed_at AT TIME ZONE $5) BETWEEN $3 AND $4) AS completed
            FROM task t JOIN ws ON ws.id = t.workspace_id WHERE t.deleted_at IS NULL
        ), recurring_days AS (
            SELECT to_char(day, 'YYYY-MM-DD') AS day
            FROM generate_series($3::timestamp, $4::timestamp, interval '1 day') AS days(day)
        ), recurring AS (
            SELECT count(*) AS resolved FROM task t JOIN ws ON ws.id=t.workspace_id
            CROSS JOIN recurring_days WHERE t.deleted_at IS NULL AND t.extra -> 'recurrence' <> 'null'::jsonb
              AND (t.extra -> 'completedDates') ? recurring_days.day
        ), meetings AS (
            SELECT count(*) AS count, COALESCE(sum(GREATEST(COALESCE(me.logged_minutes, 0), 0)::bigint * 60), 0) AS seconds
            FROM meeting me JOIN ws ON ws.id = me.workspace_id
            WHERE me.deleted_at IS NULL AND me.logged
              AND me.time >= (($3::date - 1)::timestamp AT TIME ZONE 'UTC')
              AND me.time < (($4::date + 2)::timestamp AT TIME ZONE 'UTC')
              AND DATE(me.time AT TIME ZONE $5) BETWEEN $3 AND $4
        ) SELECT jsonb_build_object(
            'focus_seconds', (SELECT COALESCE(sum(seconds), 0) FROM sessions),
            'pomodoros', (SELECT COALESCE(sum(pomos), 0) FROM sessions),
            'tasks_completed', resolved.completed, 'recurring_occurrences_resolved', recurring.resolved,
            'meetings_logged', meetings.count, 'meeting_seconds', meetings.seconds,
            'by_project', (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY seconds DESC, project_id), '[]'::jsonb) FROM top_projects p),
            'focus_lines', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY seconds DESC, workspace_id, task_id), '[]'::jsonb) FROM top_tasks t),
            'projects_truncated', (SELECT count(*) > $6 FROM projects),
            'focus_lines_truncated', (SELECT count(*) > $6 FROM sessions)
        ) AS "summary!" FROM resolved CROSS JOIN recurring CROSS JOIN meetings"#,
        user, q.workspace_id, from, to, zone, limit,
    ).fetch_one(&mut *tx).await?;
    let mut body = serde_json::json!({"range": if weekly {"weekly"} else {"daily"},
        "from":from,"to":to,"week_start":week_start,"timezone":zone,"workspace_id":q.workspace_id,"summary":summary});
    if let Some(app_id) = q.app_id {
        let lines =
            agent_apps::report_lines(&mut tx, &state, user, app_id, from, to, weekly).await?;
        body["app"] = serde_json::json!({"app_id":app_id,"lines":lines});
    }
    tx.commit().await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(body)).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_calendar_ranges() {
        let from = "2025-01-01".parse().unwrap();
        assert_eq!(date_range(from, "2025-01-31".parse().unwrap()).unwrap(), 30);
        assert!(date_range(from, "2025-02-01".parse().unwrap()).is_err());
        assert!(date_range(from, "2024-12-31".parse().unwrap()).is_err());
    }
}
