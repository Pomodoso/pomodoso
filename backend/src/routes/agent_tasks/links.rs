use axum::{
    extract::{Path, State},
    http::{header::CACHE_CONTROL, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

use super::{agent_tools, lock_task, require_write_revision, update_task_details};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AddTaskLink {
    url: String,
    label: Option<String>,
    expected_updated_at: DateTime<Utc>,
}

fn link_url(raw: &str) -> Result<&str> {
    let url = raw.trim();
    let invalid = || {
        AppError::BadRequest("link URL must be an absolute HTTP(S) URL without credentials".into())
    };
    let (_, rest) = url.split_once("://").ok_or_else(invalid)?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    // Reject ambiguous browser URL spellings. Validate without fetching or
    // rewriting the URL: the clients store (and key links by) the trimmed text.
    if authority.is_empty()
        || authority.contains('@')
        || url.contains('\\')
        || url.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(invalid());
    }
    let parsed = reqwest::Url::parse(url).map_err(|_| invalid())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host().is_none() {
        return Err(invalid());
    }
    Ok(url)
}

pub(super) async fn append_link(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(body): Json<AddTaskLink>,
) -> Result<Response> {
    let (mut tx, features) = agent_tools::begin(&state, &agent, "tasks:write").await?;
    let url = link_url(&body.url)?;
    let label = body
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(url);
    if label.contains('\0') {
        return Err(AppError::BadRequest(
            "link label must not contain NUL".into(),
        ));
    }
    let task = lock_task(&mut tx, agent.user_id, id).await?;
    let can_read = agent_tools::optional_scope(&mut tx, &agent, "tasks:read").await?;
    // Like other task writes, only a read-authorized grant may use a stale
    // revision to recognize an already-applied no-op and get a newer receipt.
    if !can_read {
        require_write_revision(body.expected_updated_at, task.updated_at)?;
    }
    let existing = task.extra["links"]
        .as_array()
        .and_then(|links| links.iter().find(|link| link["url"].as_str() == Some(url)));
    if existing.is_some_and(|link| link["label"].as_str() == Some(label)) {
        tx.commit().await?;
        return Ok(receipt(StatusCode::OK, id, task.updated_at));
    }
    require_write_revision(body.expected_updated_at, task.updated_at)?;
    if existing.is_some() {
        return Err(AppError::Conflict("task_link_url_already_used".into()));
    }

    let mut extra = task.extra;
    let fields = extra
        .as_object_mut()
        .ok_or_else(|| AppError::Conflict("task metadata is not editable".into()))?;
    let links = fields.entry("links").or_insert(Value::Null);
    if links.is_null() {
        *links = json!([]);
    }
    let links = links
        .as_array_mut()
        .ok_or_else(|| AppError::Conflict("task links are not editable".into()))?;
    links.push(json!({"url": url, "label": label}));
    agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    let updated = update_task_details(&mut tx, id, &task.title, &extra, &task.notes).await?;
    tx.commit().await?;
    Ok(receipt(StatusCode::CREATED, id, updated.updated_at))
}

fn receipt(status: StatusCode, id: Uuid, updated_at: DateTime<Utc>) -> Response {
    (
        status,
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"id": id, "updated_at": updated_at})),
    )
        .into_response()
}
