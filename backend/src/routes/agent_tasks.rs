use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{header::CACHE_CONTROL, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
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

use super::agent_tools;

mod delete;
mod links;
mod placement;
mod recurrence;
mod schedule;
mod status;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/agent/v1/tasks", get(list).post(create))
        .route(
            "/agent/v1/tasks/{id}",
            get(get_task).patch(update_task).delete(delete::delete_task),
        )
        .route("/agent/v1/tasks/{id}/notes", post(append_note))
        .route(
            "/agent/v1/tasks/{id}/links",
            post(links::append_link).delete(links::remove_link),
        )
        .route("/agent/v1/tasks/{id}/status", post(status::set_status))
        .route("/agent/v1/tasks/{id}/placement", post(placement::move_task))
        .route(
            "/agent/v1/tasks/{id}/schedule",
            post(schedule::schedule_task),
        )
        .route("/agent/v1/task-statuses", get(status::list_statuses))
        .layer(DefaultBodyLimit::max(32 * 1024))
}

#[derive(Serialize)]
struct TaskRow {
    id: Uuid,
    workspace_id: Uuid,
    title: String,
    status: String,
    notes: String,
    project_id: Option<Uuid>,
    parent_id: Option<Uuid>,
    ticket_id: Option<String>,
    extra: Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TaskRow {
    fn with_links(&self) -> Value {
        let mut payload = json!(self);
        payload["links"] = self.extra["links"]
            .as_array()
            .map_or_else(|| json!([]), |links| json!(links));
        payload
    }
}

/// Writes never grant a task read. The receipt is enough to address the task
/// and chain another revision-guarded write without returning saved content.
fn task_write_payload(can_read: bool, task: TaskRow) -> Value {
    if can_read {
        json!(task)
    } else {
        json!({"id": task.id, "updated_at": task.updated_at})
    }
}

/// Don't compare proposed values against stored fields for a write-only
/// grant unless it already has a current revision from a legitimate write.
fn require_write_revision(expected: DateTime<Utc>, current: DateTime<Utc>) -> Result<()> {
    if expected != current {
        return Err(AppError::Conflict("task_changed".into()));
    }
    Ok(())
}

/// Routes that historically accepted no revision can keep that contract
/// for read-authorized grants, but write-only grants must have a receipt.
fn require_optional_write_revision(
    expected: Option<DateTime<Utc>>,
    current: DateTime<Utc>,
    can_read: bool,
) -> Result<()> {
    match expected {
        Some(expected) => require_write_revision(expected, current),
        None if !can_read => Err(AppError::BadRequest("expected_updated_at_required".into())),
        None => Ok(()),
    }
}

#[derive(Deserialize)]
struct TaskQuery {
    workspace_id: Option<Uuid>,
    project_id: Option<Uuid>,
    status: Option<String>,
    query: Option<String>,
    limit: Option<i64>,
    before_updated_at: Option<DateTime<Utc>>,
    before_id: Option<Uuid>,
}

async fn list(
    State(state): State<AppState>,
    agent: AgentAuth,
    Query(q): Query<TaskQuery>,
) -> Result<Response> {
    if q.status
        .as_deref()
        .is_some_and(|s| !matches!(s, "todo" | "in_progress" | "done" | "delayed" | "cancelled"))
    {
        return Err(AppError::BadRequest("unknown task status".into()));
    }
    let query = q.query.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if query.is_some_and(|s| s.chars().count() > 200 || s.contains('\0')) {
        return Err(AppError::BadRequest(
            "task query must contain at most 200 characters and no NUL".into(),
        ));
    }
    if q.before_id.is_some() != q.before_updated_at.is_some() {
        return Err(AppError::BadRequest(
            "both pagination cursor fields are required".into(),
        ));
    }
    let limit = q.limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err(AppError::BadRequest("limit must be from 1 to 100".into()));
    }
    let (mut tx, _) = agent_tools::begin(&state, &agent, "tasks:read").await?;
    let mut tasks = sqlx::query_as!(
        TaskRow,
        "SELECT t.id, t.workspace_id, t.title, t.status, t.notes, t.project_id, t.parent_id,
                t.ticket_id, t.extra, t.created_at, t.updated_at
         FROM task t JOIN workspace w ON w.id = t.workspace_id
         JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
         WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND t.deleted_at IS NULL
           AND ($2::uuid IS NULL OR w.id = $2)
           AND ($3::uuid IS NULL OR t.project_id = $3)
           AND ($4::text IS NULL OR t.status = $4)
           AND ($5::text IS NULL OR strpos(lower(t.title), lower($5)) > 0
                OR strpos(lower(COALESCE(t.ticket_id, '')), lower($5)) > 0)
           AND ($6::timestamptz IS NULL OR (t.updated_at, t.id) < ($6, $7::uuid))
         ORDER BY t.updated_at DESC, t.id DESC LIMIT $8",
        agent.user_id,
        q.workspace_id,
        q.project_id,
        q.status.as_deref(),
        query,
        q.before_updated_at,
        q.before_id,
        limit + 1,
    )
    .fetch_all(&mut *tx)
    .await?;
    let more = tasks.len() > limit as usize;
    if more {
        tasks.pop();
    }
    let next = tasks.last().filter(|_| more).map(|row| {
        json!({
            "before_updated_at": row.updated_at,
            "before_id": row.id,
        })
    });
    let tasks: Vec<_> = tasks.iter().map(TaskRow::with_links).collect();
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({ "tasks": tasks, "next": next })),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateTask {
    id: Uuid,
    workspace_id: Uuid,
    title: String,
    description: Option<String>,
    project_id: Option<Uuid>,
    ticket_id: Option<String>,
}

async fn create(
    State(state): State<AppState>,
    agent: AgentAuth,
    Json(body): Json<CreateTask>,
) -> Result<Response> {
    if body.id.is_nil() {
        return Err(AppError::BadRequest("a task id is required".into()));
    }
    let title = task_title(&body.title)?;
    let ticket_id = task_ticket_id(body.ticket_id.as_deref())?;
    let description = body
        .description
        .as_deref()
        .map(task_description)
        .transpose()?;
    let extra = description
        .filter(|text| !text.is_empty())
        .map_or_else(|| json!({}), |text| json!({"description": text}));
    let (mut tx, features) = agent_tools::begin(&state, &agent, "tasks:write").await?;
    // Lock the workspace against archive/delete while this write is running.
    let workspace = sqlx::query_scalar!(
        "SELECT w.id FROM workspace w JOIN workspace_member m ON m.workspace_id = w.id
         WHERE w.id = $1 AND w.owner_id = $2 AND m.user_id = $2
           AND w.deleted_at IS NULL AND w.archived_at IS NULL FOR SHARE OF w",
        body.workspace_id,
        agent.user_id,
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let can_read = agent_tools::optional_scope(&mut tx, &agent, "tasks:read").await?;
    // A replay doesn't assign a project. Check it before validating the
    // requested project, which may have been deleted since the original write.
    let (status, task) = if let Some(task) = find_create_replay(&mut tx, body.id, workspace).await?
    {
        (StatusCode::OK, task)
    } else {
        validate_project(&mut tx, workspace, body.project_id).await?;
        let inserted = sqlx::query_as!(TaskRow,
            "WITH stamp AS (SELECT clock_timestamp() AS ts)
             INSERT INTO task (id, workspace_id, title, extra, project_id, ticket_id, created_at, updated_at, synced_at)
             SELECT $1, $2, $3, $4, $5, $6, ts, ts, ts FROM stamp
             ON CONFLICT (id) DO NOTHING
             RETURNING id, workspace_id, title, status, notes, project_id, parent_id, ticket_id, extra, created_at, updated_at",
            body.id, workspace, title, extra, body.project_id, ticket_id,
        ).fetch_optional(&mut *tx).await?;
        match inserted {
            Some(task) => {
                agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
                (StatusCode::CREATED, task)
            }
            // A concurrent insert can take the UUID, but another workspace
            // or a tombstone must never be treated as a replay.
            None => (
                StatusCode::OK,
                find_create_replay(&mut tx, body.id, workspace)
                    .await?
                    .ok_or(AppError::NotFound)?,
            ),
        }
    };
    // Write-only retries cannot get a new revision after someone edits the task.
    if status == StatusCode::OK && !can_read {
        require_write_revision(task.created_at, task.updated_at)?;
    }
    let payload = task_write_payload(can_read, task);
    tx.commit().await?;
    Ok((status, [(CACHE_CONTROL, "no-store")], Json(payload)).into_response())
}

async fn find_create_replay(
    conn: &mut PgConnection,
    id: Uuid,
    workspace: Uuid,
) -> Result<Option<TaskRow>> {
    Ok(sqlx::query_as!(
        TaskRow,
        "SELECT id, workspace_id, title, status, notes, project_id, parent_id,
                        ticket_id, extra, created_at, updated_at
                 FROM task WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL",
        id,
        workspace,
    )
    .fetch_optional(conn)
    .await?)
}

async fn validate_project(
    conn: &mut PgConnection,
    workspace: Uuid,
    project: Option<Uuid>,
) -> Result<()> {
    if let Some(id) = project {
        // Only a live project in the already-authorized workspace can be assigned.
        // Hold the row against concurrent workspace changes or soft deletion.
        sqlx::query_scalar!(
            "SELECT id FROM project WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL FOR SHARE",
            id, workspace,
        )
        .fetch_optional(conn)
        .await?
        .ok_or(AppError::NotFound)?;
    }
    Ok(())
}

fn task_title(title: &str) -> Result<&str> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 240 || title.contains('\0') {
        return Err(AppError::BadRequest(
            "title must contain 1 to 240 characters and no NUL".into(),
        ));
    }
    Ok(title)
}

fn task_description(description: &str) -> Result<&str> {
    let description = description.trim();
    if description.chars().count() > 6000 || description.contains('\0') {
        return Err(AppError::BadRequest(
            "description must contain at most 6000 characters and no NUL".into(),
        ));
    }
    Ok(description)
}

fn task_ticket_id(text: Option<&str>) -> Result<Option<&str>> {
    if text.is_some_and(|text| text.contains('\0')) {
        return Err(AppError::BadRequest(
            "ticket_id must not contain NUL".into(),
        ));
    }
    // Like the task editor, store trimmed free text and treat blank as unset.
    Ok(text.map(str::trim).filter(|text| !text.is_empty()))
}

async fn get_task(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
) -> Result<Response> {
    let (mut tx, _) = agent_tools::begin(&state, &agent, "tasks:read").await?;
    let task = sqlx::query_as!(
        TaskRow,
        "SELECT t.id, t.workspace_id, t.title, t.status, t.notes, t.project_id, t.parent_id,
                t.ticket_id, t.extra, t.created_at, t.updated_at
         FROM task t JOIN workspace w ON w.id = t.workspace_id
         JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
         WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND t.id = $2 AND t.deleted_at IS NULL",
        agent.user_id,
        id,
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    tx.commit().await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(task.with_links())).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditTask {
    expected_updated_at: DateTime<Utc>,
    title: Option<String>,
    // Omit to keep the current value; an empty string clears it.
    description: Option<String>,
    // Omission keeps the current project; an explicit null clears it.
    #[serde(default, deserialize_with = "present_nullable")]
    project_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "present_nullable")]
    ticket_id: Option<Option<String>>,
}

fn present_nullable<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> std::result::Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

async fn update_task(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(body): Json<EditTask>,
) -> Result<Response> {
    if body.title.is_none()
        && body.description.is_none()
        && body.project_id.is_none()
        && body.ticket_id.is_none()
    {
        return Err(AppError::BadRequest(
            "specify a title, description, project_id or ticket_id to edit".into(),
        ));
    }
    let ticket_id = body
        .ticket_id
        .as_ref()
        .map(|text| task_ticket_id(text.as_deref()))
        .transpose()?;
    let title = body.title.as_deref().map(task_title).transpose()?;
    let description = body
        .description
        .as_deref()
        .map(task_description)
        .transpose()?;
    let (mut tx, features) = agent_tools::begin(&state, &agent, "tasks:write").await?;
    let current = lock_task(&mut tx, agent.user_id, id).await?;
    let can_read = agent_tools::optional_scope(&mut tx, &agent, "tasks:read").await?;
    if !can_read {
        require_write_revision(body.expected_updated_at, current.updated_at)?;
    }
    let mut extra = current.extra.clone();
    if let Some(text) = description {
        // Sync stores other independently edited task fields in this object.
        let fields = extra
            .as_object_mut()
            .ok_or_else(|| AppError::Conflict("task metadata is not editable".into()))?;
        if text.is_empty() {
            fields.remove("description");
        } else {
            fields.insert("description".into(), json!(text));
        }
    }
    let title = title.unwrap_or(&current.title);
    let project = body.project_id.unwrap_or(current.project_id);
    // A grant with read access may retry a no-op with the old revision.
    let unchanged = title == current.title
        && extra == current.extra
        && project == current.project_id
        && ticket_id.unwrap_or(current.ticket_id.as_deref()) == current.ticket_id.as_deref();
    if !unchanged {
        require_write_revision(body.expected_updated_at, current.updated_at)?;
    }
    if let Some(project) = body.project_id {
        validate_project(&mut tx, current.workspace_id, project).await?;
    }
    if unchanged {
        let payload = task_write_payload(can_read, current);
        tx.commit().await?;
        return Ok(([(CACHE_CONTROL, "no-store")], Json(payload)).into_response());
    }
    agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    let task = write_task_details(
        &mut tx,
        id,
        title,
        &extra,
        &current.notes,
        body.project_id,
        ticket_id,
    )
    .await?;
    let payload = task_write_payload(can_read, task);
    tx.commit().await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(payload)).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AddTaskNote {
    id: Uuid,
    content: String,
    expected_updated_at: Option<DateTime<Utc>>,
}

async fn append_note(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(body): Json<AddTaskNote>,
) -> Result<Response> {
    let content = body.content.trim();
    if body.id.is_nil()
        || body.id == id
        || content.is_empty()
        || content.chars().count() > 6000
        || content.contains('\0')
    {
        return Err(AppError::BadRequest(
            "a unique note id and 1 to 6000 characters without NUL are required".into(),
        ));
    }
    let (mut tx, features) = agent_tools::begin(&state, &agent, "tasks:write").await?;
    let task = lock_task(&mut tx, agent.user_id, id).await?;
    let can_read = agent_tools::optional_scope(&mut tx, &agent, "tasks:read").await?;
    require_optional_write_revision(body.expected_updated_at, task.updated_at, can_read)?;
    let mut extra = task.extra;
    let fields = extra
        .as_object_mut()
        .ok_or_else(|| AppError::Conflict("task metadata is not editable".into()))?;
    let notes = fields.entry("noteEntries").or_insert_with(|| json!([]));
    if notes.is_null() {
        *notes = json!([]);
    }
    let notes = notes
        .as_array_mut()
        .ok_or_else(|| AppError::Conflict("task notes are not editable".into()))?;
    let note_id = body.id.to_string();
    if let Some(existing) = notes
        .iter()
        .find(|note| note["id"].as_str() == Some(&note_id))
    {
        if existing["content"].as_str() != Some(content) {
            return Err(AppError::Conflict("note_id_already_used".into()));
        }
        // Echo only the submitted fields and timestamps, never arbitrary
        // data from a saved note entry. A write-only grant already proved
        // it has this task revision, so the retry cannot refresh it.
        let created = existing["createdAt"]
            .as_str()
            .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
            .map(|stamp| stamp.to_utc());
        let note = json!({"id": body.id, "createdAt": created, "content": content, "task_updated_at": task.updated_at});
        tx.commit().await?;
        return Ok(([(CACHE_CONTROL, "no-store")], Json(note)).into_response());
    }
    // The extension's older free-text note is visible only until the first
    // structured note exists. Convert it before appending, just as the client
    // does. The task UUID is reserved in this note list for that legacy entry.
    let legacy = if notes.is_empty() && !task.notes.is_empty() {
        notes.push(json!({"id": id, "createdAt": task.updated_at, "content": task.notes}));
        ""
    } else {
        &task.notes
    };
    let created = sqlx::query_scalar!(r#"SELECT clock_timestamp() AS "now!""#)
        .fetch_one(&mut *tx)
        .await?;
    let mut note = json!({"id": body.id, "createdAt": created, "content": content});
    notes.push(note.clone());
    agent_tools::charge(&mut tx, agent.user_id, features.agent_uses_per_day).await?;
    let updated = update_task_details(&mut tx, id, &task.title, &extra, legacy).await?;
    // Receipt metadata is not part of the synced note.
    note["task_updated_at"] = json!(updated.updated_at);
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        [(CACHE_CONTROL, "no-store")],
        Json(note),
    )
        .into_response())
}

async fn lock_task(conn: &mut PgConnection, user: Uuid, id: Uuid) -> Result<TaskRow> {
    sqlx::query_as!(
        TaskRow,
        "SELECT t.id, t.workspace_id, t.title, t.status, t.notes, t.project_id, t.parent_id,
                t.ticket_id, t.extra, t.created_at, t.updated_at
         FROM task t JOIN workspace w ON w.id = t.workspace_id
         JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
         WHERE w.owner_id = $1 AND w.deleted_at IS NULL AND w.archived_at IS NULL
           AND t.id = $2 AND t.deleted_at IS NULL FOR UPDATE OF t FOR SHARE OF w",
        user,
        id,
    )
    .fetch_optional(conn)
    .await?
    .ok_or(AppError::NotFound)
}

async fn update_task_details(
    conn: &mut PgConnection,
    id: Uuid,
    title: &str,
    extra: &Value,
    notes: &str,
) -> Result<TaskRow> {
    write_task_details(conn, id, title, extra, notes, None, None).await
}

async fn write_task_details(
    conn: &mut PgConnection,
    id: Uuid,
    title: &str,
    extra: &Value,
    notes: &str,
    project: Option<Option<Uuid>>,
    ticket_id: Option<Option<&str>>,
) -> Result<TaskRow> {
    Ok(sqlx::query_as!(TaskRow,
        "UPDATE task SET title = $2, extra = $3, notes = $4, synced_at = clock_timestamp(),
                         project_id = CASE WHEN $5 THEN $6::uuid ELSE project_id END,
                         ticket_id = CASE WHEN $7 THEN $8::text ELSE ticket_id END
         WHERE id = $1
         RETURNING id, workspace_id, title, status, notes, project_id, parent_id, ticket_id, extra, created_at, updated_at",
        id, title, extra, notes, project.is_some(), project.flatten(), ticket_id.is_some(), ticket_id.flatten(),
    ).fetch_one(conn).await?)
}
