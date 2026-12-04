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

use super::agent_tools;

pub(super) fn router() -> Router<AppState> {
    Router::new().route("/agent/v1/focus-history", get(focus_history))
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
    if let Some(id) = q.workspace_id {
        sqlx::query_scalar!(
            "SELECT w.id FROM workspace w JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
             WHERE w.owner_id = $1 AND w.id = $2 AND w.deleted_at IS NULL FOR SHARE OF w",
            agent.user_id, id,
        ).fetch_optional(&mut *tx).await?.ok_or(AppError::NotFound)?;
    }
    agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    let timezone = sqlx::query_scalar!(
        r#"SELECT COALESCE((SELECT zone.name FROM user_setting u
                 JOIN pg_timezone_names zone ON zone.name = u.value #>> '{}'
                 WHERE u.user_id = $1 AND u.key = 'timezone' AND u.deleted_at IS NULL), 'UTC') AS "timezone!""#,
        agent.user_id,
    ).fetch_one(&mut *tx).await?;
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
