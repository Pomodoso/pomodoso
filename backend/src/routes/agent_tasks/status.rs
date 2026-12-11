use std::collections::HashSet;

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

use super::{agent_tools, lock_task, recurrence, TaskRow};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum BaseStatus {
    Todo,
    InProgress,
    Done,
    Delayed,
    Cancelled,
}

impl BaseStatus {
    const ALL: [Self; 5] = [
        Self::Todo,
        Self::InProgress,
        Self::Done,
        Self::Delayed,
        Self::Cancelled,
    ];

    fn wire(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::InProgress => "in_progress",
            Self::Done => "done",
            Self::Delayed => "delayed",
            Self::Cancelled => "cancelled",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Todo => "Todo",
            Self::InProgress => "In progress",
            Self::Done => "Done",
            Self::Delayed => "Delayed",
            Self::Cancelled => "Cancelled",
        }
    }

    fn resolved(self) -> bool {
        matches!(self, Self::Done | Self::Cancelled)
    }
}

#[derive(Serialize)]
struct StatusOption {
    base: BaseStatus,
    status_id: Option<String>,
    label: String,
}

// Keep picker order and repair rules aligned with parseTaskStatusConfig in
// @pomodoso/types. A malformed setting is not a reason to block all statuses.
fn status_options(value: &Value) -> Vec<StatusOption> {
    let mut hidden: HashSet<BaseStatus> = value["hidden"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| serde_json::from_value(v.clone()).ok())
        .collect();
    let mut seen = HashSet::new();
    let mut custom: Vec<StatusOption> = value["custom"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| {
            let id = v["id"].as_str().filter(|s| !s.is_empty())?;
            let label = v["label"].as_str()?.trim();
            let base = serde_json::from_value(v["base"].clone()).ok()?;
            if label.is_empty() || !seen.insert(id) {
                return None;
            }
            Some(StatusOption {
                base,
                status_id: Some(id.to_owned()),
                label: label.to_owned(),
            })
        })
        .collect();
    for base in [BaseStatus::Todo, BaseStatus::InProgress, BaseStatus::Done] {
        if !custom.iter().any(|status| status.base == base) {
            hidden.remove(&base);
        }
    }
    let mut options = Vec::new();
    for base in BaseStatus::ALL {
        if !hidden.contains(&base) {
            options.push(StatusOption {
                base,
                status_id: None,
                label: base.label().into(),
            });
        }
        let (matching, rest) = custom
            .into_iter()
            .partition::<Vec<_>, _>(|status| status.base == base);
        options.extend(matching);
        custom = rest;
    }
    options
}

async fn load_options(conn: &mut PgConnection, user: Uuid) -> Result<Vec<StatusOption>> {
    let value = sqlx::query_scalar!(
        "SELECT value FROM user_setting WHERE user_id = $1 AND key = 'task_statuses' AND deleted_at IS NULL", user,
    ).fetch_optional(conn).await?.unwrap_or(Value::Null);
    Ok(status_options(&value))
}

pub(super) async fn list_statuses(
    State(state): State<AppState>,
    agent: AgentAuth,
) -> Result<Response> {
    let (mut tx, _) = agent_tools::begin(&state, &agent, "tasks:read").await?;
    let statuses = load_options(&mut tx, agent.user_id).await?;
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"statuses": statuses})),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ChangeStatus {
    expected_updated_at: DateTime<Utc>,
    status: Option<BaseStatus>,
    status_id: Option<String>,
}

pub(super) async fn set_status(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(body): Json<ChangeStatus>,
) -> Result<Response> {
    if body.status.is_some() == body.status_id.is_some() {
        return Err(AppError::BadRequest(
            "specify either status or status_id".into(),
        ));
    }
    let (mut tx, features) = agent_tools::begin(&state, &agent, "tasks:write").await?;
    let task = lock_task(&mut tx, agent.user_id, id).await?;
    let can_read = agent_tools::optional_scope(&mut tx, &agent, "tasks:read").await?;
    if !can_read {
        super::require_write_revision(body.expected_updated_at, task.updated_at)?;
    }
    let options = load_options(&mut tx, agent.user_id).await?;
    let next = options
        .iter()
        .find(|status| match (body.status, body.status_id.as_deref()) {
            (Some(base), None) => status.base == base && status.status_id.is_none(),
            (None, Some(id)) => status.status_id.as_deref() == Some(id),
            _ => false,
        })
        .ok_or_else(|| {
            AppError::BadRequest("status is not available; list current task statuses".into())
        })?;
    let occurrence = if next.base.resolved() && !task.extra["recurrence"].is_null() {
        Some(
            recurrence::occurrence(&mut tx, agent.user_id, &task.extra["recurrence"])
                .await?
                .to_string(),
        )
    } else {
        None
    };
    if let Some(date) = &occurrence {
        if task.extra["completedDates"]
            .as_array()
            .is_some_and(|dates| dates.iter().any(|entry| entry.as_str() == Some(date)))
        {
            let payload = super::task_write_payload(can_read, task);
            tx.commit().await?;
            return Ok(([(CACHE_CONTROL, "no-store")], Json(payload)).into_response());
        }
    }
    let base_changed = task.status != next.base.wire();
    if occurrence.is_none()
        && !base_changed
        && task.extra["statusId"].as_str() == next.status_id.as_deref()
    {
        let payload = super::task_write_payload(can_read, task);
        tx.commit().await?;
        return Ok(([(CACHE_CONTROL, "no-store")], Json(payload)).into_response());
    }
    super::require_write_revision(body.expected_updated_at, task.updated_at)?;
    // A resolved recurring instance records its occurrence but returns the
    // template to the visible Todo choice, preserving a matching custom Todo.
    let selected = if occurrence.is_some() {
        let current = task.extra["statusId"].as_str();
        options
            .iter()
            .find(|status| {
                status.base == BaseStatus::Todo && status.status_id.as_deref() == current
            })
            .or_else(|| {
                options
                    .iter()
                    .find(|status| status.base == BaseStatus::Todo)
            })
            .ok_or_else(|| AppError::Conflict("todo_status_unavailable".into()))?
    } else {
        next
    };
    let mut extra = task.extra;
    let fields = extra
        .as_object_mut()
        .ok_or_else(|| AppError::Conflict("task metadata is not editable".into()))?;
    if let Some(date) = &occurrence {
        let entry = fields.entry("completedDates").or_insert_with(|| json!([]));
        if entry.is_null() {
            *entry = json!([]);
        }
        entry
            .as_array_mut()
            .ok_or_else(|| AppError::Conflict("task_completed_dates_invalid".into()))?
            .push(Value::String(date.clone()));
    }
    fields.insert("statusId".into(), json!(selected.status_id));
    agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    let updated = sqlx::query_as!(TaskRow,
        "UPDATE task SET status = $2, extra = $3,
            completed_at = CASE WHEN $4::boolean THEN
               CASE WHEN task.status IN ('done', 'cancelled') THEN COALESCE(task.completed_at, clock_timestamp())
                    ELSE clock_timestamp() END ELSE NULL END,
            synced_at = clock_timestamp()
         WHERE id = $1
         RETURNING id, workspace_id, title, status, notes, project_id, parent_id, ticket_id, extra, created_at, updated_at",
        id, selected.base.wire(), extra, selected.base.resolved(),
    ).fetch_one(&mut *tx).await?;
    if base_changed || occurrence.is_some() {
        reorder_for_status(
            &mut tx,
            agent.user_id,
            task.workspace_id,
            id,
            selected.base,
            occurrence.is_some(),
        )
        .await?;
    }
    let payload = super::task_write_payload(can_read, updated);
    tx.commit().await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(payload)).into_response())
}

async fn reorder_for_status(
    conn: &mut PgConnection,
    user: Uuid,
    workspace: Uuid,
    id: Uuid,
    status: BaseStatus,
    remove: bool,
) -> Result<()> {
    if !remove {
        if !status.resolved() && status != BaseStatus::InProgress {
            return Ok(());
        }
        let enabled = sqlx::query_scalar!(
            "SELECT value FROM user_setting WHERE user_id = $1 AND key = 'auto_sort_by_status' AND deleted_at IS NULL", user,
        ).fetch_optional(&mut *conn).await?;
        if enabled == Some(Value::Bool(false)) {
            return Ok(());
        }
    }
    let Some(mut order) = sqlx::query!(
        "SELECT priority_ids, today_ids FROM task_order WHERE workspace_id = $1 FOR UPDATE",
        workspace,
    )
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(());
    };
    let id = Value::String(id.to_string());
    let change = |section: &mut Value| {
        if remove {
            let Some(ids) = section.as_array_mut() else {
                return false;
            };
            let before = ids.len();
            ids.retain(|entry| entry != &id);
            ids.len() != before
        } else {
            move_in_section(section, &id, status == BaseStatus::InProgress)
        }
    };
    let priority_changed = change(&mut order.priority_ids);
    let today_changed = change(&mut order.today_ids);
    if priority_changed || today_changed {
        sqlx::query!(
            "UPDATE task_order SET priority_ids = $2, today_ids = $3, synced_at = clock_timestamp() WHERE workspace_id = $1",
            workspace, order.priority_ids, order.today_ids,
        ).execute(conn).await?;
    }
    Ok(())
}

fn move_in_section(section: &mut Value, id: &Value, at_front: bool) -> bool {
    let Some(ids) = section.as_array_mut() else {
        return false;
    };
    if !ids.contains(id) {
        return false;
    }
    let count = ids.iter().filter(|item| *item == id).count();
    let edge = if at_front { ids.first() } else { ids.last() };
    if count == 1 && edge == Some(id) {
        return false;
    }
    ids.retain(|item| item != id);
    if at_front {
        ids.insert(0, id.clone());
    } else {
        ids.push(id.clone());
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_options_match_the_picker_order_and_repair_required_defaults() {
        let value = json!({"hidden": ["todo", "in_progress", "delayed"], "custom": [
            {"base": "in_progress", "id": "review", "label": " In review "},
            {"base": "done", "id": "review", "label": "Duplicate id"},
            {"base": "done", "id": "shipped", "label": "Shipped"}
        ]});
        let options = status_options(&value);
        assert_eq!(
            options
                .iter()
                .map(|status| (status.base.wire(), status.status_id.as_deref()))
                .collect::<Vec<_>>(),
            vec![
                ("todo", None),
                ("in_progress", Some("review")),
                ("done", None),
                ("done", Some("shipped")),
                ("cancelled", None)
            ]
        );
        assert_eq!(options[1].label, "In review");
    }

    #[test]
    fn ordering_does_not_move_a_task_between_sections() {
        let mut section = json!(["a", "b", "c"]);
        assert!(!move_in_section(&mut section, &json!("other"), false));
        assert!(move_in_section(&mut section, &json!("b"), true));
        assert_eq!(section, json!(["b", "a", "c"]));
        assert!(!move_in_section(&mut section, &json!("b"), true));
        assert!(move_in_section(&mut section, &json!("b"), false));
        assert_eq!(section, json!(["a", "c", "b"]));
    }
}
