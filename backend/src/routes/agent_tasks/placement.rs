use axum::{
    extract::{Path, State},
    http::header::CACHE_CONTROL,
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

use super::{agent_tools, lock_task, update_task_details};

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Placement {
    Priority,
    Today,
    Backlog,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct MoveTask {
    to: Placement,
    position: Option<u32>,
    expected_updated_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Default, PartialEq, Eq)]
pub(super) struct Order {
    priority: Vec<String>,
    today: Vec<String>,
    backlog: Vec<String>,
}

impl Order {
    pub(super) fn contains_in_today(&self, id: &str) -> bool {
        self.today
            .iter()
            .chain(&self.priority)
            .any(|entry| entry == id)
    }

    pub(super) fn forget_task(&mut self, id: &str) -> bool {
        let mut removed = false;
        for section in [&mut self.priority, &mut self.today, &mut self.backlog] {
            let before = section.len();
            section.retain(|entry| entry != id);
            removed |= before != section.len();
        }
        removed
    }

    pub(super) fn move_task(&mut self, id: &str, to: Placement, position: Option<u32>) {
        match to {
            Placement::Priority => {
                self.today.retain(|item| item != id);
                place_in(&mut self.priority, id, position);
            }
            Placement::Today => {
                self.priority.retain(|item| item != id);
                place_in(&mut self.today, id, position);
            }
            Placement::Backlog => {
                self.priority.retain(|item| item != id);
                self.today.retain(|item| item != id);
                // Backlog membership is implicit; without a new position,
                // retain the user's existing manual order for this task.
                if position.is_some() {
                    place_in(&mut self.backlog, id, position);
                }
            }
        }
    }
}

fn place_in(ids: &mut Vec<String>, id: &str, position: Option<u32>) {
    let previous = ids.iter().position(|item| item == id);
    ids.retain(|item| item != id);
    let position = position
        .map(|pos| pos as usize)
        .or(previous)
        .unwrap_or(ids.len())
        .min(ids.len());
    ids.insert(position, id.to_owned());
}

fn decode_order(value: Value) -> Result<Vec<String>> {
    serde_json::from_value(value).map_err(|_| AppError::Conflict("task_order_invalid".into()))
}

pub(super) async fn move_task(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(body): Json<MoveTask>,
) -> Result<Response> {
    let (mut tx, features) = agent_tools::begin(&state, &agent, "tasks:write").await?;
    let task = lock_task(&mut tx, agent.user_id, id).await?;
    let can_read = agent_tools::optional_scope(&mut tx, &agent, "tasks:read").await?;
    match body.expected_updated_at {
        Some(expected) => super::require_write_revision(expected, task.updated_at)?,
        None if !can_read => {
            return Err(AppError::BadRequest("expected_updated_at_required".into()))
        }
        None => {}
    }
    if body.to != Placement::Backlog && matches!(task.status.as_str(), "done" | "cancelled") {
        let reason = if can_read {
            "task_already_resolved"
        } else {
            "task_changed"
        };
        return Err(AppError::Conflict(reason.into()));
    }
    let (previous, previous_revision) = lock_order(&mut tx, task.workspace_id).await?;
    let wire_id = id.to_string();
    if body.to == Placement::Priority && !previous.priority.contains(&wire_id) {
        verify_capacity(
            &mut tx,
            agent.user_id,
            task.workspace_id,
            &previous.priority,
        )
        .await?;
    }
    let mut next = previous.clone();
    next.move_task(&wire_id, body.to, body.position);
    let changed = next != previous;
    let clear_schedule = body.to != Placement::Backlog && !task.extra["scheduledFor"].is_null();
    if changed || clear_schedule {
        agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    }
    let revision: Option<DateTime<Utc>> = if changed {
        Some(write_order(&mut tx, task.workspace_id, &next).await?)
    } else {
        previous_revision
    };
    let task = if changed || clear_schedule {
        // A placement-only write must also advance the task revision so a
        // subsequent revision-guarded move cannot use the older receipt.
        let mut extra = task.extra;
        if clear_schedule {
            let fields = extra
                .as_object_mut()
                .ok_or_else(|| AppError::Conflict("task metadata is not editable".into()))?;
            // Both existing clients treat an explicit null as a cleared schedule.
            fields.insert("scheduledFor".into(), Value::Null);
        }
        update_task_details(&mut tx, id, &task.title, &extra, &task.notes).await?
    } else {
        task
    };
    let payload = super::task_write_payload(can_read, task);
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"task": payload, "placement": body.to, "order_updated_at": revision})),
    )
        .into_response())
}

pub(super) async fn lock_order(
    conn: &mut PgConnection,
    workspace: Uuid,
) -> Result<(Order, Option<DateTime<Utc>>)> {
    let row = sqlx::query!(
        "SELECT priority_ids, today_ids, backlog_ids, updated_at FROM task_order WHERE workspace_id = $1 FOR UPDATE",
        workspace,
    ).fetch_optional(conn).await?;
    match row {
        Some(row) => Ok((
            Order {
                priority: decode_order(row.priority_ids)?,
                today: decode_order(row.today_ids)?,
                backlog: decode_order(row.backlog_ids)?,
            },
            Some(row.updated_at),
        )),
        None => Ok((Order::default(), None)),
    }
}

pub(super) async fn write_order(
    conn: &mut PgConnection,
    workspace: Uuid,
    order: &Order,
) -> Result<DateTime<Utc>> {
    Ok(sqlx::query_scalar!(
        "INSERT INTO task_order (workspace_id, priority_ids, today_ids, backlog_ids, updated_at, synced_at)
         VALUES ($1, $2, $3, $4, clock_timestamp(), clock_timestamp())
         ON CONFLICT (workspace_id) DO UPDATE SET priority_ids = EXCLUDED.priority_ids,
            today_ids = EXCLUDED.today_ids, backlog_ids = EXCLUDED.backlog_ids, synced_at = clock_timestamp()
         RETURNING updated_at",
        workspace, json!(order.priority), json!(order.today), json!(order.backlog),
    ).fetch_one(conn).await?)
}

async fn verify_capacity(
    conn: &mut PgConnection,
    user: Uuid,
    workspace: Uuid,
    priorities: &[String],
) -> Result<()> {
    let settings = sqlx::query!(
        "SELECT key, value FROM user_setting WHERE user_id = $1
           AND key IN ('max_priorities', 'timezone') AND deleted_at IS NULL",
        user,
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut limit = 3;
    let mut zone = "UTC";
    for row in &settings {
        match row.key.as_str() {
            "max_priorities" => {
                limit = row
                    .value
                    .as_i64()
                    .filter(|n| (1..=5).contains(n))
                    .unwrap_or(3)
            }
            "timezone" => zone = row.value.as_str().unwrap_or("UTC"),
            _ => {}
        }
    }
    let ids = priorities
        .iter()
        .filter_map(|id| Uuid::parse_str(id).ok())
        .collect::<Vec<_>>();
    let count = sqlx::query_scalar!(
        r#"WITH zone AS (SELECT COALESCE((SELECT name FROM pg_timezone_names WHERE name = $3), 'UTC') AS tz)
           SELECT COUNT(*) AS "count!" FROM task t CROSS JOIN zone
           WHERE t.workspace_id = $1 AND t.id = ANY($2) AND t.deleted_at IS NULL
             AND (t.status NOT IN ('done','cancelled') OR
                DATE(COALESCE(t.completed_at, t.updated_at) AT TIME ZONE zone.tz) = DATE(clock_timestamp() AT TIME ZONE zone.tz))"#,
        workspace, &ids, zone,
    ).fetch_one(conn).await?;
    if count >= limit {
        return Err(AppError::Conflict("priority_limit_reached".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placement_is_exclusive_in_today_but_remembers_backlog_order() {
        let mut order = Order {
            today: vec!["a".into(), "b".into()],
            backlog: vec!["a".into(), "c".into()],
            ..Order::default()
        };
        order.move_task("a", Placement::Priority, None);
        assert_eq!(order.today, ["b"]);
        assert_eq!(order.priority, ["a"]);
        order.move_task("a", Placement::Backlog, None);
        assert!(order.priority.is_empty());
        assert_eq!(order.backlog, ["a", "c"]);
        order.move_task("a", Placement::Backlog, Some(99));
        assert_eq!(order.backlog, ["c", "a"]);
    }
}
