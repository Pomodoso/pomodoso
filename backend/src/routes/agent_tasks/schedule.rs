use axum::{
    extract::{Path, State},
    http::header::CACHE_CONTROL,
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

use super::{
    agent_tools, lock_task,
    placement::{lock_order, write_order, Placement},
    update_task_details,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ScheduleTask {
    expected_updated_at: DateTime<Utc>,
    // Required even when clearing: omitting the field is not a request to
    // erase a date. Option<NaiveDate> would deserialize omission as null.
    date: Value,
}

fn parse_date(value: &Value) -> Result<Option<NaiveDate>> {
    if value.is_null() {
        return Ok(None);
    }
    let bad_date = || AppError::BadRequest("date must be YYYY-MM-DD or null".into());
    let input = value.as_str().ok_or_else(bad_date)?;
    let day = input.parse::<NaiveDate>().map_err(|_| bad_date())?;
    if day.to_string() != input || !(1..=9999).contains(&day.year()) {
        return Err(bad_date());
    }
    Ok(Some(day))
}

pub(super) async fn schedule_task(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(body): Json<ScheduleTask>,
) -> Result<Response> {
    let date = parse_date(&body.date)?;
    let (mut tx, features) = agent_tools::begin(&state, &agent, "tasks:write").await?;
    let task = lock_task(&mut tx, agent.user_id, id).await?;
    let can_read = agent_tools::optional_scope(&mut tx, &agent, "tasks:read").await?;
    if !can_read {
        super::require_write_revision(body.expected_updated_at, task.updated_at)?;
    }
    let (before, order_revision) = lock_order(&mut tx, task.workspace_id).await?;
    let mut order = before.clone();
    let mut scheduled = date;
    if let Some(day) = date {
        let today = agent_tools::local_now(&mut tx, agent.user_id).await?.date();
        let wire_id = id.to_string();
        if day > today {
            order.move_task(&wire_id, Placement::Backlog, None);
        } else {
            // Like both clients, bring a due task into Today without changing
            // its priority if it is already there. Don't reopen a resolved task.
            scheduled = None;
            if !matches!(task.status.as_str(), "done" | "cancelled")
                && !order.contains_in_today(&wire_id)
            {
                order.move_task(&wire_id, Placement::Today, None);
            }
        }
    }
    let date_value = json!(scheduled);
    let date_changed = task.extra["scheduledFor"] != date_value;
    let order_changed = order != before;
    if date_changed || order_changed {
        super::require_write_revision(body.expected_updated_at, task.updated_at)?;
        agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    }
    let revision = if order_changed {
        Some(write_order(&mut tx, task.workspace_id, &order).await?)
    } else {
        order_revision
    };
    let task = if date_changed || order_changed {
        // Bump the task revision even when only order changed so a stale
        // schedule retry cannot advance the task after another scheduling edit.
        let mut extra = task.extra;
        let fields = extra
            .as_object_mut()
            .ok_or_else(|| AppError::Conflict("task metadata is not editable".into()))?;
        fields.insert("scheduledFor".into(), date_value);
        update_task_details(&mut tx, id, &task.title, &extra, &task.notes).await?
    } else {
        task
    };
    let payload = super::task_write_payload(can_read, task);
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"task": payload, "order_updated_at": revision})),
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schedule_requires_a_real_canonical_day_or_explicit_null() {
        assert_eq!(parse_date(&Value::Null).unwrap(), None);
        assert!(parse_date(&json!("2028-02-29")).unwrap().is_some());
        for invalid in [
            json!("2027-02-29"),
            json!("2028-2-29"),
            json!("2028-02-29T00:00:00Z"),
            json!(42),
        ] {
            assert!(parse_date(&invalid).is_err());
        }
        assert!(serde_json::from_value::<ScheduleTask>(
            json!({"expected_updated_at":"2028-01-01T00:00:00Z"})
        )
        .is_err());
    }
}
