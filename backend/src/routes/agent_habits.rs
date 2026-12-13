use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    http::header::CACHE_CONTROL,
    response::{IntoResponse, Response},
    routing::{get, put},
    Json, Router,
};
use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    habit_streak::{
        challenge_progress, challenge_run, challenge_skips_left, compute_streak, is_archived,
        is_ended, scheduled_days, MAX_LOOKBACK_DAYS,
    },
    middleware::agent_auth::AgentAuth,
    AppState,
};

use super::{agent_tools, habits::habit_log_id};

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/agent/v1/habits", get(list_habits))
        .route("/agent/v1/habits/{id}/log", put(set_log))
        .layer(DefaultBodyLimit::max(4096))
}

#[derive(Deserialize)]
struct HabitQuery {
    date: Option<NaiveDate>,
    after_id: Option<Uuid>,
    limit: Option<i64>,
    #[serde(default)]
    include_progress: bool,
}

async fn list_habits(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<HabitQuery>,
) -> Result<Response> {
    // Reading ten years of daily logs is only needed for progress and stays
    // limited to an explicitly requested small page, not the whole account.
    let (default_limit, max_limit) = if q.include_progress {
        (20, 20)
    } else {
        (50, 100)
    };
    let limit = q.limit.unwrap_or(default_limit);
    if !(1..=max_limit).contains(&limit) {
        return Err(AppError::BadRequest(format!(
            "limit must be from 1 to {max_limit}"
        )));
    }
    let (mut tx, _) = agent_tools::begin(&state, &agent, "habits:read").await?;
    let date = match q.date {
        Some(day) if (1..=9999).contains(&day.year()) => day,
        Some(_) => {
            return Err(AppError::BadRequest(
                "date must be a four-digit calendar year".into(),
            ))
        }
        None => agent_tools::local_now(&mut tx, agent.user_id).await?.date(),
    };
    // Match habitClosed (see is_ended) before the UUID page and progress lookup.
    let mut rows = sqlx::query!(
        r#"SELECT h.id, h.name, h.kind, h.icon, h.target_count, h.frequency, h.frequency_days,
                  h.extra, h.extra ->> 'unit' AS "unit?", hl.value AS "value?",
                  hl.completed_at AS "completed_at?", hl.updated_at AS "log_revision?"
           FROM habit h LEFT JOIN habit_log hl ON hl.habit_id = h.id AND hl.user_id = h.user_id AND hl.date = $2
           WHERE h.user_id = $1 AND h.deleted_at IS NULL
             AND CASE WHEN jsonb_typeof(h.extra -> 'archivedAt') = 'string' THEN h.extra ->> 'archivedAt' = '' ELSE true END
             AND (jsonb_typeof(h.extra -> 'endDate') IS DISTINCT FROM 'string'
                  OR h.extra ->> 'endDate' = ''
                  OR (h.extra ->> 'endDate') COLLATE "C" >= to_char($2::date, 'YYYY-MM-DD'))
             AND ($3::uuid IS NULL OR h.id > $3)
           ORDER BY h.id LIMIT $4"#,
        agent.user_id, date, q.after_id, limit + 1,
    ).fetch_all(&mut *tx).await?;
    let next = if rows.len() > limit as usize {
        rows.pop();
        rows.last().map(|row| row.id)
    } else {
        None
    };
    let mut progress_logs: HashMap<Uuid, HashMap<NaiveDate, i32>> = HashMap::new();
    if q.include_progress && !rows.is_empty() {
        let ids = rows.iter().map(|row| row.id).collect::<Vec<_>>();
        let since = date - Duration::days(MAX_LOOKBACK_DAYS);
        for entry in sqlx::query!(
            "SELECT hl.habit_id, hl.date, hl.value FROM habit_log hl JOIN habit h ON h.id = hl.habit_id
             WHERE h.user_id = $1 AND hl.user_id = h.user_id AND h.id = ANY($2) AND hl.date BETWEEN $3 AND $4",
            agent.user_id, &ids, since, date,
        ).fetch_all(&mut *tx).await? {
            progress_logs.entry(entry.habit_id).or_default().insert(entry.date, entry.value);
        }
    }
    let empty = HashMap::new();
    let habits = rows.into_iter().map(|row| {
        let days = scheduled_days(&row.frequency, row.frequency_days.as_deref());
        let log = Log { value: row.value.unwrap_or(0), completed_at: row.completed_at, updated_at: row.log_revision };
        let mut info = json!({"id": row.id, "name": row.name, "kind": row.kind, "icon": row.icon,
            "target_count": row.target_count, "unit": row.unit, "frequency": row.frequency,
            "frequency_days": days, "due": days.is_empty() || days.contains(&i64::from(date.weekday().num_days_from_monday())),
            "log": log, "done": done(&row.kind, row.target_count, log.value, log.completed_at.is_some())});
        if q.include_progress {
            let logs = progress_logs.get(&row.id).unwrap_or(&empty);
            let streak = compute_streak(&row.kind, row.target_count, &days, logs, date);
            info["streak"] = json!({"past_days": streak.past_streak, "including_date": streak.days_done});
            info["challenge"] = json!(challenge_run(&row.extra).map(|run| {
                let progress = challenge_progress(&run, &row.kind, row.target_count, &days, logs, date);
                json!({"length_days": run.length_days, "started_at": run.started_at,
                    "days_done": progress.days_done, "complete": progress.complete, "completed_at": progress.completed_at,
                    "missed_days_count": progress.missed_days.len(), "first_missed_date": progress.missed_days.first(),
                    "skips_left": challenge_skips_left(&run)})
            }));
        }
        info
    }).collect::<Vec<_>>();
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"date": date, "habits": habits, "next_after_id": next})),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetLog {
    date: NaiveDate,
    value: i32,
    // JSON null explicitly denotes a day without a log. The key is required.
    expected_updated_at: Value,
}

#[derive(Serialize)]
struct Log {
    value: i32,
    completed_at: Option<DateTime<Utc>>,
    updated_at: Option<DateTime<Utc>>,
}

pub(super) fn done(kind: &str, target: Option<i32>, value: i32, completed: bool) -> bool {
    if kind == "counter" {
        value >= target.unwrap_or(1)
    } else {
        completed
    }
}

async fn set_log(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(body): Json<SetLog>,
) -> Result<Response> {
    let expected = serde_json::from_value::<Option<DateTime<Utc>>>(body.expected_updated_at)
        .map_err(|_| {
            AppError::BadRequest("expected_updated_at must be a timestamp or null".into())
        })?;
    let log_id = habit_log_id(id, body.date)
        .ok_or_else(|| AppError::BadRequest("date must be a four-digit calendar year".into()))?;
    if body.value < 0 {
        return Err(AppError::BadRequest(
            "habit value must be non-negative".into(),
        ));
    }
    let (mut tx, features) = agent_tools::begin(&state, &agent, "habits:write").await?;
    let habit = sqlx::query!(
        "SELECT kind, target_count, extra FROM habit WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR SHARE",
        id, agent.user_id,
    ).fetch_optional(&mut *tx).await?
        .filter(|habit| !is_archived(&habit.extra))
        .ok_or(AppError::NotFound)?;
    if is_ended(&habit.extra, body.date) {
        return Err(AppError::BadRequest(
            "habit has ended and cannot be logged after its end date".into(),
        ));
    }
    if habit.kind == "boolean" && body.value > 1 {
        return Err(AppError::BadRequest("a checkbox habit takes 0 or 1".into()));
    }
    if body.date > agent_tools::local_now(&mut tx, agent.user_id).await?.date() {
        return Err(AppError::BadRequest("cannot log a future day".into()));
    }
    let existing = sqlx::query!(
        "SELECT value, completed_at, updated_at FROM habit_log WHERE habit_id = $1 AND date = $2 FOR UPDATE",
        id, body.date,
    ).fetch_optional(&mut *tx).await?;
    let current = existing.map_or(
        Log {
            value: 0,
            completed_at: None,
            updated_at: None,
        },
        |row| Log {
            value: row.value,
            completed_at: row.completed_at,
            updated_at: Some(row.updated_at),
        },
    );
    let complete = done(&habit.kind, habit.target_count, body.value, body.value == 1);
    let log = if current.value == body.value && current.completed_at.is_some() == complete {
        current
    } else {
        if expected != current.updated_at {
            return Err(AppError::Conflict("habit_log_changed".into()));
        }
        agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
        let row = sqlx::query!(
            "INSERT INTO habit_log (id, habit_id, user_id, date, value, completed_at, updated_at, synced_at)
             VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::boolean THEN clock_timestamp() END, clock_timestamp(), clock_timestamp())
             ON CONFLICT (habit_id, date) DO UPDATE SET value = EXCLUDED.value, user_id = EXCLUDED.user_id,
                completed_at = CASE WHEN $6 THEN COALESCE(habit_log.completed_at, EXCLUDED.completed_at) END,
                synced_at = clock_timestamp()
             WHERE habit_log.updated_at = $7::timestamptz
             RETURNING value, completed_at, updated_at",
            log_id, id, agent.user_id, body.date, body.value, complete, expected,
        ).fetch_optional(&mut *tx).await?.ok_or_else(|| AppError::Conflict("habit_log_changed".into()))?;
        Log {
            value: row.value,
            completed_at: row.completed_at,
            updated_at: Some(row.updated_at),
        }
    };
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"habit_id": id, "date": body.date, "log": log, "done": complete})),
    )
        .into_response())
}
