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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RemoveTaskLink {
    url: String,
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
    change_link(
        &state,
        &agent,
        id,
        &body.url,
        Some(body.label.as_deref()),
        body.expected_updated_at,
    )
    .await
}

pub(super) async fn remove_link(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(body): Json<RemoveTaskLink>,
) -> Result<Response> {
    change_link(
        &state,
        &agent,
        id,
        &body.url,
        None,
        body.expected_updated_at,
    )
    .await
}

async fn change_link(
    state: &AppState,
    agent: &AgentAuth,
    id: Uuid,
    raw_url: &str,
    // Outer Some appends, inner None uses the URL as the label.
    append: Option<Option<&str>>,
    expected: DateTime<Utc>,
) -> Result<Response> {
    let (mut tx, features) = agent_tools::begin(state, agent, "tasks:write").await?;
    // Only new links must satisfy the HTTP(S) policy. Removal matches the
    // exact stored text, including legacy values we would not append today.
    let url = if append.is_some() {
        link_url(raw_url)?
    } else {
        raw_url
    };
    let label = append.map(|label| {
        label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(url)
    });
    if label.is_some_and(|s| s.contains('\0')) {
        return Err(AppError::BadRequest(
            "link label must not contain NUL".into(),
        ));
    }
    let task = lock_task(&mut tx, agent.user_id, id).await?;
    let can_read = agent_tools::optional_scope(&mut tx, agent, "tasks:read").await?;
    // Only read-authorized grants can recognize an already-applied no-op
    // with an old revision and get a newer receipt.
    if !can_read {
        require_write_revision(expected, task.updated_at)?;
    }
    let matches_url = |link: &Value| link["url"].as_str() == Some(url);
    let saved = &task.extra["links"];
    let exists = saved
        .as_array()
        .is_some_and(|links| links.iter().any(matches_url));
    let unchanged = match label {
        Some(_) => exists,
        None => !exists && task.extra.is_object() && (saved.is_array() || saved.is_null()),
    };
    if unchanged {
        tx.commit().await?;
        return Ok(receipt(StatusCode::OK, id, task.updated_at));
    }
    require_write_revision(expected, task.updated_at)?;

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
    let status = if let Some(label) = label {
        links.push(json!({"url": url, "label": label}));
        StatusCode::CREATED
    } else {
        links.retain(|link| !matches_url(link));
        StatusCode::OK
    };
    agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    let updated = update_task_details(&mut tx, id, &task.title, &extra, &task.notes).await?;
    tx.commit().await?;
    Ok(receipt(status, id, updated.updated_at))
}

fn receipt(status: StatusCode, id: Uuid, updated_at: DateTime<Utc>) -> Response {
    (
        status,
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"id": id, "updated_at": updated_at})),
    )
        .into_response()
}
