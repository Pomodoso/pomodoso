use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    http::header::CACHE_CONTROL,
    response::{IntoResponse, Response},
    routing::{get, patch},
    Json, Router,
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use super::agent_tools;
use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/agent/v1/meetings", get(list))
        .route("/agent/v1/meetings/{id}", patch(update))
        .layer(DefaultBodyLimit::max(4096))
}

#[derive(Serialize)]
struct Meeting {
    id: Uuid,
    workspace_id: Uuid,
    title: String,
    time: DateTime<Utc>,
    duration_minutes: i32,
    logged_minutes: Option<i32>,
    logged: bool,
    track_mode: String,
    project_id: Option<Uuid>,
    updated_at: DateTime<Utc>,
}

#[derive(Deserialize)]
struct ListQuery {
    date: Option<NaiveDate>,
    workspace_id: Option<Uuid>,
    limit: Option<i64>,
    after_time: Option<DateTime<Utc>>,
    after_id: Option<Uuid>,
}

async fn list(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<ListQuery>,
) -> Result<Response> {
    let limit = q.limit.unwrap_or(30);
    if !(1..=100).contains(&limit)
        || q.date
            .is_some_and(|date| !(1..=9999).contains(&date.year()))
        || q.after_time.is_some() != q.after_id.is_some()
    {
        return Err(AppError::BadRequest(
            "expected an ISO date, limit from 1 to 100 and both cursor fields if paginating".into(),
        ));
    }
    let user = agent.user_id;
    let (mut tx, _) = agent_tools::begin(&state, &agent, "meetings:read").await?;
    agent_tools::owned_workspace(&mut tx, user, q.workspace_id).await?;
    let zone = agent_tools::timezone(&mut tx, user).await?;
    let day = match q.date {
        Some(day) => day,
        None => agent_tools::local_now(&mut tx, user).await?.date(),
    };
    let payload = day_view(
        &mut tx,
        user,
        q.workspace_id,
        day,
        &zone,
        limit,
        q.after_time.zip(q.after_id),
    )
    .await?;
    tx.commit().await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(payload)).into_response())
}

pub(super) async fn day_view(
    conn: &mut sqlx::PgConnection,
    user: Uuid,
    workspace: Option<Uuid>,
    day: NaiveDate,
    zone: &str,
    limit: i64,
    cursor: Option<(DateTime<Utc>, Uuid)>,
) -> Result<serde_json::Value> {
    let mut rows = sqlx::query_as!(
        Meeting,
        r#"SELECT me.id, me.workspace_id, me.title, me.time, me.duration_minutes, me.logged_minutes,
                  me.logged, me.track_mode, me.project_id, me.updated_at
           FROM meeting me JOIN workspace w ON w.id = me.workspace_id
           JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
           WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND me.deleted_at IS NULL
             AND ($2::uuid IS NULL OR w.id = $2)
             AND me.time >= (($3::date - 1)::timestamp AT TIME ZONE 'UTC')
             AND me.time < (($3::date + 2)::timestamp AT TIME ZONE 'UTC')
             AND DATE(me.time AT TIME ZONE $4) = $3
             AND ($5::timestamptz IS NULL OR (me.time, me.id) > ($5, $6::uuid))
           ORDER BY me.time, me.id LIMIT $7"#,
        user,
        workspace,
        day,
        zone,
        cursor.map(|c| c.0),
        cursor.map(|c| c.1),
        limit + 1,
    )
    .fetch_all(conn)
    .await?;
    let next = if rows.len() > limit as usize {
        rows.pop();
        rows.last()
            .map(|r| json!({"after_time":r.time,"after_id":r.id}))
    } else {
        None
    };
    Ok(json!({"date":day,"timezone":zone,"meetings":rows,"next":next}))
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum TrackMode {
    Once,
    Always,
    Off,
}

impl TrackMode {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Once => "once",
            Self::Always => "always",
            Self::Off => "off",
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    Log {
        minutes: Option<i32>,
        expected_updated_at: DateTime<Utc>,
    },
    SetTracking {
        mode: TrackMode,
        expected_updated_at: DateTime<Utc>,
    },
}

async fn update(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(change): Json<Change>,
) -> Result<Response> {
    let user = agent.user_id;
    let (mut tx, features) = agent_tools::begin(&state, &agent, "meetings:write").await?;
    let mut meeting = sqlx::query_as!(Meeting,
        r#"SELECT me.id, me.workspace_id, me.title, me.time, me.duration_minutes, me.logged_minutes,
                  me.logged, me.track_mode, me.project_id, me.updated_at
           FROM meeting me JOIN workspace w ON w.id = me.workspace_id
           JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
           WHERE me.id=$2 AND w.owner_id = $1 AND w.deleted_at IS NULL AND me.deleted_at IS NULL FOR UPDATE OF me"#,
        user, id,
    ).fetch_optional(&mut *tx).await?.ok_or(AppError::NotFound)?;
    let can_read = agent_tools::optional_scope(&mut tx, &agent, "meetings:read").await?;
    let expected = match &change {
        Change::Log {
            expected_updated_at,
            ..
        }
        | Change::SetTracking {
            expected_updated_at,
            ..
        } => *expected_updated_at,
    };
    if !can_read && expected != meeting.updated_at {
        return Err(AppError::Conflict("meeting_changed".into()));
    }
    let (logged, minutes, mode) = match change {
        Change::Log { minutes, .. } => {
            let value = minutes
                .or(meeting.logged_minutes)
                .unwrap_or(meeting.duration_minutes);
            if !(1..=1440).contains(&value) {
                return Err(AppError::BadRequest(
                    "minutes must be from 1 to 1440".into(),
                ));
            }
            (true, Some(value), meeting.track_mode.as_str())
        }
        Change::SetTracking { mode, .. } => (meeting.logged, meeting.logged_minutes, mode.as_str()),
    };
    if logged != meeting.logged || minutes != meeting.logged_minutes || mode != meeting.track_mode {
        if expected != meeting.updated_at {
            return Err(AppError::Conflict("meeting_changed".into()));
        }
        if logged && !meeting.logged && meeting.time > Utc::now() {
            return Err(AppError::Conflict("meeting_has_not_started".into()));
        }
        agent_tools::charge(&mut tx, user, features.agent_uses_per_day).await?;
        meeting = sqlx::query_as!(Meeting,
            r#"UPDATE meeting SET logged = $2, logged_minutes = $3, track_mode = $4,
               updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 millisecond'), synced_at = clock_timestamp()
               WHERE id = $1 RETURNING id, workspace_id, title, time, duration_minutes, logged_minutes, logged, track_mode, project_id, updated_at"#,
            id, logged, minutes, mode,
        ).fetch_one(&mut *tx).await?;
    }
    let payload = if can_read {
        json!(meeting)
    } else {
        json!({"id": meeting.id, "updated_at": meeting.updated_at})
    };
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"meeting": payload})),
    )
        .into_response())
}
