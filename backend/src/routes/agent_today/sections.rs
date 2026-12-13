use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde_json::{json, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::agent_habits;
use crate::{error::Result, habit_streak::scheduled_days};

// Bound the scan as well as the response. A legacy account may contain a
// large inventory of habits that are no longer due.
const HABIT_SCAN_LIMIT: usize = 500;

pub(super) async fn habits(
    conn: &mut PgConnection,
    user: Uuid,
    date: NaiveDate,
    limit: i64,
    pending: bool,
) -> Result<Value> {
    // Match habitClosed before the scan cap, as in list_habits.
    let rows = sqlx::query!(r#"SELECT h.id,h.name,h.kind,h.target_count,h.frequency,h.frequency_days,
          h.extra ->> 'unit' AS "unit?",
          hl.value AS "value?",hl.completed_at AS "completed_at?"
        FROM habit h LEFT JOIN habit_log hl ON hl.habit_id=h.id AND hl.user_id=h.user_id AND hl.date=$2
        WHERE h.user_id=$1 AND h.deleted_at IS NULL
          AND (jsonb_typeof(h.extra -> 'archivedAt') IS DISTINCT FROM 'string' OR h.extra ->> 'archivedAt' = '')
          AND (jsonb_typeof(h.extra -> 'endDate') IS DISTINCT FROM 'string'
               OR h.extra ->> 'endDate' = ''
               OR (h.extra ->> 'endDate') COLLATE "C" >= to_char($2::date, 'YYYY-MM-DD'))
        ORDER BY h.id LIMIT $3"#, user, date, HABIT_SCAN_LIMIT as i64 + 1).fetch_all(conn).await?;
    let may_have_more = rows.len() > HABIT_SCAN_LIMIT;
    let dow = i64::from(date.weekday().num_days_from_monday());
    let mut due = rows
        .into_iter()
        .take(HABIT_SCAN_LIMIT)
        .filter_map(|row| {
            let days = scheduled_days(&row.frequency, row.frequency_days.as_deref());
            if !days.is_empty() && !days.contains(&dow) {
                return None;
            }
            let value = row.value.unwrap_or(0);
            let done = agent_habits::done(
                &row.kind,
                row.target_count,
                value,
                row.completed_at.is_some(),
            );
            if pending && done {
                return None;
            }
            Some(
                json!({"id":row.id,"name":row.name,"kind":row.kind,"target_count":row.target_count,
            "unit":row.unit,"value":value,"done":done}),
            )
        })
        .take(limit as usize + 1)
        .collect::<Vec<_>>();
    let truncated = may_have_more || due.len() > limit as usize;
    due.truncate(limit as usize);
    Ok(json!({"items":due,"truncated":truncated}))
}

pub(super) async fn work_log(
    conn: &mut PgConnection,
    user: Uuid,
    workspace: Option<Uuid>,
    day: NaiveDate,
    zone: &str,
    limit: i64,
) -> Result<Value> {
    Ok(sqlx::query_scalar!(r#"WITH lines AS (
        SELECT s.id,s.workspace_id,s.started_at,s.ended_at,s.mode,s.status,
               GREATEST(s.actual_duration_seconds,0) AS duration_seconds,t.id AS task_id,t.title AS task_title
        FROM pomodoro_session s JOIN workspace w ON w.id=s.workspace_id
        JOIN workspace_member m ON m.workspace_id=w.id AND m.user_id=$1
        LEFT JOIN task t ON t.id=s.task_id AND t.workspace_id=w.id AND t.deleted_at IS NULL
        WHERE w.owner_id=$1 AND w.deleted_at IS NULL AND ($2::uuid IS NULL OR w.id=$2)
          AND s.kind='focus' AND s.status IN ('completed','interrupted') AND s.deleted_at IS NULL
          AND s.started_at >= (($3::date-1)::timestamp AT TIME ZONE 'UTC')
          AND s.started_at < (($3::date+2)::timestamp AT TIME ZONE 'UTC')
          AND DATE(s.started_at AT TIME ZONE $4)=$3
        ORDER BY s.started_at DESC,s.id LIMIT $5::bigint+1
    ), page AS (SELECT * FROM lines ORDER BY started_at DESC,id LIMIT $5)
    SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY started_at DESC,id) FROM page p),'[]'::jsonb),
        'truncated',(SELECT count(*)>$5 FROM lines)) AS "payload!""#, user, workspace, day, zone, limit)
        .fetch_one(conn).await?)
}

pub(super) async fn stats(
    conn: &mut PgConnection,
    user: Uuid,
    workspace: Option<Uuid>,
    day: NaiveDate,
    zone: &str,
) -> Result<Value> {
    Ok(sqlx::query_scalar!(
        r#"SELECT jsonb_build_object(
        'focus_seconds',COALESCE(sum(GREATEST(s.actual_duration_seconds,0)),0),
        'pomodoros',count(*) FILTER(WHERE s.mode='pomodoro' AND s.status='completed')) AS "payload!"
        FROM pomodoro_session s JOIN workspace w ON w.id=s.workspace_id
        JOIN workspace_member m ON m.workspace_id=w.id AND m.user_id=$1
        WHERE w.owner_id=$1 AND w.deleted_at IS NULL AND ($2::uuid IS NULL OR w.id=$2)
          AND s.kind='focus' AND s.status IN ('completed','interrupted') AND s.deleted_at IS NULL
          AND s.started_at >= (($3::date-1)::timestamp AT TIME ZONE 'UTC')
          AND s.started_at < (($3::date+2)::timestamp AT TIME ZONE 'UTC')
          AND DATE(s.started_at AT TIME ZONE $4)=$3"#,
        user,
        workspace,
        day,
        zone
    )
    .fetch_one(conn)
    .await?)
}

pub(super) async fn active_session(
    conn: &mut PgConnection,
    user: Uuid,
    workspace: Option<Uuid>,
) -> Result<Value> {
    let Some(beacon) = sqlx::query_scalar!("SELECT value FROM user_setting WHERE user_id=$1 AND key='active_timer' AND deleted_at IS NULL", user)
        .fetch_optional(&mut *conn).await? else { return Ok(Value::Null) };
    let Some(started) = beacon["started_at"]
        .as_str()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
    else {
        return Ok(Value::Null);
    };
    let mode = beacon["mode"].as_str().unwrap_or("pomodoro");
    if !matches!(mode, "pomodoro" | "stopwatch" | "manual") {
        return Ok(Value::Null);
    }
    let planned = beacon["duration_seconds"]
        .as_i64()
        .filter(|n| (1..=86400).contains(n));
    let elapsed = Utc::now().signed_duration_since(started).num_seconds();
    if !(0..43200).contains(&elapsed)
        || (mode != "stopwatch" && elapsed > planned.unwrap_or(1500) + 300)
    {
        return Ok(Value::Null);
    }
    let task = if let Some(task) = beacon["task_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
    {
        sqlx::query_scalar!("SELECT t.id FROM task t JOIN workspace w ON w.id=t.workspace_id
            JOIN workspace_member m ON m.workspace_id=w.id AND m.user_id=$1
            WHERE w.owner_id=$1 AND w.deleted_at IS NULL AND ($2::uuid IS NULL OR w.id=$2) AND t.id=$3 AND t.deleted_at IS NULL",
            user, workspace, task).fetch_optional(conn).await?
    } else {
        None
    };
    if workspace.is_some() && task.is_none() {
        return Ok(Value::Null);
    }
    Ok(
        json!({"mode":mode,"started_at":started,"planned_duration_seconds":planned,"elapsed_seconds":elapsed,"task_id":task}),
    )
}
