use axum::{
    extract::{Query, State},
    http::{header::CACHE_CONTROL, HeaderMap},
    response::{IntoResponse, Response},
    Extension, Json,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Acquire, PgConnection};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

use super::agent_sync::{self, Phase};

#[cfg(test)]
mod owned_references_tests;

use crate::{
    error::{AppError, Result},
    middleware::auth::AuthUser,
    AppState,
};

#[derive(Deserialize)]
pub struct PullQuery {
    pub since: Option<DateTime<Utc>>,
    // Older extensions would add a tombstone to their visible time strings.
    #[serde(default)]
    pub time_tombstones: bool,
    // Legacy — sync is user-global now; old clients still send it.
    #[allow(dead_code)]
    pub workspace_id: Option<uuid::Uuid>,
}

#[derive(Deserialize)]
pub struct PushBody {
    // Legacy fallback for entities that don't carry data.workspace_id.
    workspace_id: Option<uuid::Uuid>,
    entities: Vec<SyncEntity>,
}

fn default_ts() -> DateTime<Utc> {
    Utc::now()
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SyncEntity {
    pub table: String,
    pub id: String, // accept any string; parse to UUID per-function
    pub data: Value,
    #[serde(default = "default_ts")] // tolerate missing field from old client builds
    pub updated_at: DateTime<Utc>,
    #[serde(default)] // tolerate missing field (same as null)
    pub deleted_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
pub struct PullResponse {
    pub entities: Vec<SyncEntity>,
    pub server_time: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drain_receipt: Option<Uuid>,
}

// ─── Push ─────────────────────────────────────────────────────────────────────

pub async fn push(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    headers: HeaderMap,
    Json(body): Json<PushBody>,
) -> Result<Json<Value>> {
    let mut conn = state.pool.acquire().await?;
    let (features, epoch) = agent_sync::sync_features(&mut conn, auth.id).await?;
    let deletes_time = body
        .entities
        .iter()
        .any(|e| e.table == "pomodoro_session" && e.deleted_at.is_some());
    // While agent writes are enabled, share their account lock: a device
    // must not write an order between the agent reading and updating it.
    if features.sync && !deletes_time && !state.config.agents_available_for(auth.id) {
        require_current_epoch(&headers, epoch)?;
        return push_inner(&mut conn, auth, body, &features, false).await;
    }
    let mut tx = conn.begin().await?;
    agent_sync::lock_account(&mut tx, auth.id).await?;
    let (features, epoch) = agent_sync::sync_features(&mut tx, auth.id).await?;
    require_current_epoch(&headers, epoch)?;
    if !features.sync {
        let device = limited_device(&state, auth.id, &headers)?;
        if !features.agents {
            return Err(AppError::Forbidden);
        }
        agent_sync::authorize_device(&mut tx, auth.id, device, false).await?;
        if !features.dashboard {
            agent_sync::mark_mirror_writer(&mut tx, auth.id).await?;
        }
    }
    let response = push_inner(&mut tx, auth, body, &features, true).await?;
    tx.commit().await?;
    Ok(response)
}

async fn push_inner(
    conn: &mut PgConnection,
    auth: AuthUser,
    body: PushBody,
    features: &crate::models::EntitlementFeatures,
    savepoints: bool,
) -> Result<Json<Value>> {
    // Legacy pushes skip a bad entity and keep processing. In a locked
    // transaction a failed SQL statement would otherwise poison the entire
    // batch, so isolate that same per-entity behavior with a savepoint.
    macro_rules! attempt {
        ($writer:ident, $($arg:expr),+ $(,)?) => {{
            if savepoints {
                let mut sp = conn.begin().await?;
                match $writer(&mut sp, $($arg),+).await {
                    Ok(()) => { sp.commit().await?; true }
                    Err(_) => { sp.rollback().await?; false }
                }
            } else {
                $writer(conn, $($arg),+).await.is_ok()
            }
        }};
    }
    let mut accepted = 0usize;

    // Pass 1: workspaces first — bootstraps membership so later access checks work
    for entity in body.entities.iter().filter(|e| e.table == "workspace") {
        push_workspace(conn, auth.id, entity, features).await?;
        accepted += 1;
    }

    // User-scoped entities (settings, devices) — not tied to a workspace
    for entity in body.entities.iter().filter(|e| e.table == "user_setting") {
        if attempt!(push_user_setting, auth.id, entity) {
            accepted += 1;
        }
    }
    for entity in body.entities.iter().filter(|e| e.table == "device") {
        if attempt!(push_device, auth.id, entity) {
            accepted += 1;
        }
    }
    for entity in body.entities.iter().filter(|e| e.table == "detection_rule") {
        if attempt!(push_detection_rule, auth.id, entity) {
            accepted += 1;
        }
    }
    // Habits are user-global (not workspace-scoped) — handled here, never in the
    // workspace loop below.
    for entity in body.entities.iter().filter(|e| e.table == "habit") {
        if attempt!(push_habit, auth.id, entity) {
            accepted += 1;
        }
    }
    // After habits, not before: an achievement names the habit whose run earned
    // it, so a first sync carrying a new habit and its award together would hit
    // the foreign key and drop the award silently if this ran first.
    for entity in body.entities.iter().filter(|e| e.table == "achievement") {
        if attempt!(push_achievement, auth.id, entity) {
            accepted += 1;
        }
    }
    for entity in body.entities.iter().filter(|e| e.table == "habit_log") {
        if attempt!(push_habit_log, auth.id, entity) {
            accepted += 1;
        }
    }
    // Plugins before their records: a record references its plugin, so a
    // first sync carrying both would otherwise hit the foreign key.
    for entity in body.entities.iter().filter(|e| e.table == "plugin") {
        if attempt!(push_plugin, auth.id, entity) {
            accepted += 1;
        }
    }
    for entity in body.entities.iter().filter(|e| e.table == "plugin_record") {
        if attempt!(push_plugin_record, auth.id, entity) {
            accepted += 1;
        }
    }

    // Pass 2: workspace-scoped entities. Each entity syncs into the workspace it
    // carries in data.workspace_id (falling back to the legacy body field); the
    // user must be a member of that workspace.
    let allowed = user_workspace_ids(conn, auth.id).await?;
    // Passed to each upsert so a `DO UPDATE` can only ever touch a row that
    // already lives in one of the user's workspaces (ids are global PKs, so a
    // known foreign id would otherwise let an attacker re-home another user's
    // task/project/habit into their own workspace).
    let allowed_vec: Vec<uuid::Uuid> = allowed.iter().copied().collect();

    for entity in body.entities.iter().filter(|e| {
        !matches!(
            e.table.as_str(),
            "workspace"
                | "user_setting"
                | "device"
                | "detection_rule"
                | "achievement"
                | "habit"
                | "habit_log"
                | "plugin"
                | "plugin_record"
        )
    }) {
        let ws = entity_workspace_id(entity, body.workspace_id);
        let ws = match ws {
            Some(ws) if allowed.contains(&ws) => ws,
            _ => continue, // unknown or foreign workspace — skip entity
        };
        let ok = match entity.table.as_str() {
            "project" => attempt!(push_project, ws, &allowed_vec, entity),
            "task" => attempt!(push_task, ws, &allowed_vec, entity),
            "pomodoro_session" => attempt!(push_pomodoro_session, ws, &allowed_vec, entity),
            "task_order" => attempt!(push_task_order, ws, entity),
            // Deliberately NOT gated on features.calendar (nor is pull's
            // meeting query — see the "Meetings" block in pull() for the
            // full reasoning, a structural cursor problem on the read side
            // as well as this one on the write side: the client stamps
            // synced_at on every entity it just pushed unconditionally, with
            // no per-entity ack from `accepted` — rejecting a meeting write
            // here would make the client believe it synced when it never
            // reached the server, silently and permanently losing that
            // update/deletion with no retry path (Greptile P1, first version
            // of this change).
            "meeting" => attempt!(push_meeting, ws, &allowed_vec, entity),
            _ => false,
        };
        if ok {
            accepted += 1;
        }
    }

    // Counts per table, and which install sent them.
    //
    // Every sync question this session took hours to answer — did the phone's
    // sessions ever arrive, is this device pushing at all, which client wrote
    // this row — was unanswerable because the sync path logged nothing. A
    // client can only report what it *believes* it sent; this is the only
    // place that knows what actually landed.
    //
    // Deliberately counts and identifiers only. Titles, notes and settings
    // values are the user's content and have no business in a log line that
    // ships to Railway and Sentry.
    let device = body
        .entities
        .iter()
        .find_map(|e| e.data.get("device_id").and_then(|v| v.as_str()))
        .unwrap_or("unknown");
    let mut per_table: BTreeMap<&str, usize> = BTreeMap::new();
    for e in &body.entities {
        *per_table.entry(e.table.as_str()).or_default() += 1;
    }
    tracing::info!(
        user_id = %auth.id,
        device_id = %device,
        received = body.entities.len(),
        accepted,
        tables = ?per_table,
        "sync push",
    );

    Ok(Json(serde_json::json!({ "accepted": accepted })))
}

fn parse_entity_id(e: &SyncEntity) -> Option<uuid::Uuid> {
    uuid::Uuid::parse_str(&e.id).ok()
}

fn entity_workspace_id(e: &SyncEntity, fallback: Option<uuid::Uuid>) -> Option<uuid::Uuid> {
    parse_uuid_field(&e.data, "workspace_id").or(fallback)
}

async fn user_workspace_ids(
    conn: &mut PgConnection,
    user_id: uuid::Uuid,
) -> Result<HashSet<uuid::Uuid>> {
    let rows = sqlx::query_scalar!(
        "SELECT workspace_id FROM workspace_member WHERE user_id = $1",
        user_id,
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows.into_iter().collect())
}

async fn push_workspace(
    conn: &mut PgConnection,
    user_id: uuid::Uuid,
    e: &SyncEntity,
    features: &crate::models::EntitlementFeatures,
) -> Result<()> {
    let id = match parse_entity_id(e) {
        Some(v) => v,
        None => return Ok(()),
    };
    let name = e.data["name"].as_str().unwrap_or("Workspace").to_owned();
    let color = e.data["color"].as_str().unwrap_or("#6366f1").to_owned();

    let mut tx = conn.begin().await?;

    // Serializes the whole check-then-write section below across concurrent
    // pushes for the same user (e.g. two devices creating a workspace at
    // nearly the same time) — without this, two overlapping requests could
    // each read a count under max_workspaces before either INSERT lands,
    // letting both through and exceeding the cap (Greptile P1, security:
    // count and insert were separate unlocked queries). hashtext() maps the
    // user id to the bigint key pg_advisory_xact_lock wants; the lock is
    // scoped to this transaction and releases automatically on commit or
    // rollback, so an early return below never leaks it. Plain runtime
    // `query` (not the `query!` macro) — a `SELECT void_fn()` result isn't a
    // type sqlx's compile-time check needs to care about here.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(user_id.to_string())
        .execute(&mut *tx)
        .await?;

    // Never adopt a workspace that already belongs to someone else. Without this,
    // pushing a workspace entity with a known foreign id would self-grant an
    // 'owner' membership row below and expose that account's data via pull.
    let existing = sqlx::query!(
        "SELECT owner_id, deleted_at FROM workspace WHERE id = $1",
        id,
    )
    .fetch_optional(&mut *tx)
    .await?;
    if matches!(&existing, Some(row) if row.owner_id != user_id) {
        return Ok(()); // tx drops here — rolls back (nothing was written) and releases the lock
    }

    // max_workspaces gates any push that makes a workspace LIVE when it
    // wasn't already — not just brand new ids. Originally this only checked
    // existing.is_none(), which missed restoring a soft-deleted workspace
    // (a real row, but not currently live) back to live by clearing
    // deleted_at — that path skipped the cap entirely (Greptile P1).
    // Editing/renaming an already-live workspace, or soft-deleting one,
    // never hits this: the live count doesn't increase either way.
    let was_live = existing
        .as_ref()
        .is_some_and(|row| row.deleted_at.is_none());
    let will_be_live = e.deleted_at.is_none();
    if !was_live && will_be_live {
        let count = sqlx::query_scalar!(
            "SELECT COUNT(*) FROM workspace WHERE owner_id = $1 AND deleted_at IS NULL",
            user_id,
        )
        .fetch_one(&mut *tx)
        .await?
        .unwrap_or(0);
        if count >= features.max_workspaces as i64 {
            return Ok(());
        }
    }

    sqlx::query!(
        r#"
        INSERT INTO workspace (id, owner_id, name, color, updated_at, deleted_at, synced_at)
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (id) DO UPDATE SET
          name       = EXCLUDED.name,
          color      = EXCLUDED.color,
          updated_at = EXCLUDED.updated_at,
          deleted_at = EXCLUDED.deleted_at,
          synced_at  = NOW()
        WHERE EXCLUDED.updated_at >= workspace.updated_at
        "#,
        id,
        user_id,
        name,
        color,
        e.updated_at,
        e.deleted_at,
    )
    .execute(&mut *tx)
    .await?;

    sqlx::query!(
        r#"
        INSERT INTO workspace_member (workspace_id, user_id, role)
        VALUES ($1, $2, 'owner')
        ON CONFLICT (workspace_id, user_id) DO NOTHING
        "#,
        id,
        user_id,
    )
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(())
}

async fn push_project(
    conn: &mut PgConnection,
    workspace_id: uuid::Uuid,
    allowed: &[uuid::Uuid],
    e: &SyncEntity,
) -> Result<()> {
    let id = match parse_entity_id(e) {
        Some(v) => v,
        None => return Ok(()),
    };
    let name = e.data["name"].as_str().unwrap_or("").to_owned();
    let color = e.data["color"].as_str().unwrap_or("#6366f1").to_owned();
    let end_date = parse_date_field(&e.data, "end_date");

    sqlx::query!(
        r#"
        INSERT INTO project (id, workspace_id, name, color, end_date, updated_at, deleted_at, synced_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
        ON CONFLICT (id) DO UPDATE SET
          name         = EXCLUDED.name,
          color        = EXCLUDED.color,
          end_date     = EXCLUDED.end_date,
          workspace_id = EXCLUDED.workspace_id,
          updated_at   = EXCLUDED.updated_at,
          deleted_at   = EXCLUDED.deleted_at,
          synced_at    = NOW()
        WHERE EXCLUDED.updated_at >= project.updated_at
          AND project.workspace_id = ANY($8)
        "#,
        id,
        workspace_id,
        name,
        color,
        end_date,
        e.updated_at,
        e.deleted_at,
        allowed,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn push_task(
    conn: &mut PgConnection,
    workspace_id: uuid::Uuid,
    allowed: &[uuid::Uuid],
    e: &SyncEntity,
) -> Result<()> {
    let id = match parse_entity_id(e) {
        Some(v) => v,
        None => return Ok(()),
    };
    let title = e.data["title"].as_str().unwrap_or("").to_owned();
    let status = e.data["status"].as_str().unwrap_or("todo").to_owned();
    let notes = e.data["notes"].as_str().unwrap_or("").to_owned();
    let project_id = parse_uuid_field(&e.data, "project_id");
    let parent_id = parse_uuid_field(&e.data, "parent_id");
    let ticket_id = e.data["ticket_id"].as_str().map(|s| s.to_owned());
    let completed_at = parse_ts_field(&e.data, "completed_at");
    let extra = if e.data["extra"].is_object() {
        e.data["extra"].clone()
    } else {
        serde_json::json!({})
    };

    sqlx::query!(
        r#"
        INSERT INTO task (
          id, workspace_id, title, status, notes,
          project_id, parent_id, ticket_id, completed_at, extra,
          updated_at, deleted_at, synced_at
        ) SELECT
          $1,$2,$3,$4,$5,$6,$7,$8,
          -- Same rule as the conflict branch below, for a task arriving
          -- already resolved that has never been seen here: nothing stored
          -- to fall back to, so the push's own timestamp is the best
          -- available answer for when it was finished. Casts are explicit
          -- because reusing $11 in a second position otherwise leaves
          -- Postgres inferring both parameters as text.
          COALESCE($9::timestamptz, CASE WHEN $4 IN ('done', 'cancelled') THEN $11::timestamptz END),
          $10,$11,$12,NOW()
        -- Treat missing and inaccessible references alike. Never replace a
        -- client's valid relation with NULL just because it arrived too early.
        WHERE ($6::uuid IS NULL OR EXISTS (SELECT 1 FROM project WHERE id=$6 AND workspace_id=ANY($13)))
          AND ($7::uuid IS NULL OR EXISTS (SELECT 1 FROM task WHERE id=$7 AND workspace_id=ANY($13)))
        ON CONFLICT (id) DO UPDATE SET
          title        = EXCLUDED.title,
          status       = EXCLUDED.status,
          notes        = EXCLUDED.notes,
          workspace_id = EXCLUDED.workspace_id,
          project_id   = EXCLUDED.project_id,
          parent_id    = EXCLUDED.parent_id,
          ticket_id    = EXCLUDED.ticket_id,
          -- COALESCE, not a plain overwrite: a client that doesn't carry
          -- completed_at sends null for it, and a plain assignment lets that
          -- null erase a real completion date another client recorded.
          -- Mobile did exactly this (it had no such column and hardcoded
          -- null), which wiped the column account-wide and made every done
          -- task look finished on whatever day mobile last synced.
          -- Clearing a completion date is not a thing any client asks for;
          -- reopening a task changes `status`, and that still travels.
          --
          -- The third fallback exists because the extension's task model has
          -- no completedAt field at all — it never sends one, so without this
          -- every task finished there reaches the server null, and the web's
          -- Today/History, which group by completed_at, have nothing to place
          -- it by. Stamping the push's own updated_at is accurate rather than
          -- a guess: at the moment of transition that IS when it was
          -- finished. Guarded on the stored status not already being
          -- resolved, so a later edit to an already-done task can't move the
          -- date. Covers any future client that skips the field too.
          completed_at = COALESCE(
            EXCLUDED.completed_at,
            task.completed_at,
            CASE WHEN EXCLUDED.status IN ('done', 'cancelled')
                  AND task.status NOT IN ('done', 'cancelled')
                 THEN EXCLUDED.updated_at END
          ),
          extra        = EXCLUDED.extra,
          updated_at   = EXCLUDED.updated_at,
          deleted_at   = EXCLUDED.deleted_at,
          synced_at    = NOW()
        WHERE EXCLUDED.updated_at >= task.updated_at
          AND task.workspace_id = ANY($13)
        "#,
        id,
        workspace_id,
        title,
        status,
        notes,
        project_id,
        parent_id,
        ticket_id,
        completed_at,
        extra,
        e.updated_at,
        e.deleted_at,
        allowed,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

// Habits are user-global. workspace_id is kept nullable for back-compat but is
// no longer used for scoping; the owner guard is `habit.user_id = $user`.
async fn push_habit(conn: &mut PgConnection, user_id: uuid::Uuid, e: &SyncEntity) -> Result<()> {
    let id = match parse_entity_id(e) {
        Some(v) => v,
        None => return Ok(()),
    };
    let name = e.data["name"].as_str().unwrap_or("").to_owned();
    let icon = e.data["icon"].as_str().unwrap_or("✓").to_owned();
    let kind = e.data["kind"].as_str().unwrap_or("boolean").to_owned();
    let target_count = e.data["target_count"].as_i64().map(|v| v as i32);
    let frequency = e.data["frequency"].as_str().unwrap_or("daily").to_owned();
    let freq_days = e.data["frequency_days"].as_str().map(|s| s.to_owned());
    let workspace_id = parse_uuid_field(&e.data, "workspace_id");
    let extra = if e.data["extra"].is_object() {
        e.data["extra"].clone()
    } else {
        serde_json::json!({})
    };

    sqlx::query!(
        r#"
        INSERT INTO habit (
          id, user_id, workspace_id, name, icon, kind, target_count,
          frequency, frequency_days, extra, updated_at, deleted_at, synced_at
        ) VALUES ($1,$2,(SELECT w.id FROM workspace w WHERE w.id=$3 AND w.owner_id=$2),$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
        ON CONFLICT (id) DO UPDATE SET
          name           = EXCLUDED.name,
          icon           = EXCLUDED.icon,
          kind           = EXCLUDED.kind,
          target_count   = EXCLUDED.target_count,
          frequency      = EXCLUDED.frequency,
          frequency_days = EXCLUDED.frequency_days,
          extra          = EXCLUDED.extra,
          workspace_id   = EXCLUDED.workspace_id,
          updated_at     = EXCLUDED.updated_at,
          deleted_at     = EXCLUDED.deleted_at,
          synced_at      = NOW()
        WHERE EXCLUDED.updated_at >= habit.updated_at
          AND habit.user_id = $2
        "#,
        id,
        user_id,
        workspace_id,
        name,
        icon,
        kind,
        target_count,
        frequency,
        freq_days,
        extra,
        e.updated_at,
        e.deleted_at,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn push_habit_log(
    conn: &mut PgConnection,
    user_id: uuid::Uuid,
    e: &SyncEntity,
) -> Result<()> {
    let id = match parse_entity_id(e) {
        Some(v) => v,
        None => return Ok(()),
    };
    let habit_id = match parse_uuid_field(&e.data, "habit_id") {
        Some(id) => id,
        None => return Ok(()),
    };
    let date_str = match e.data["date"].as_str() {
        Some(d) => d.to_owned(),
        None => return Ok(()),
    };
    let date = NaiveDate::parse_from_str(&date_str, "%Y-%m-%d")
        .map_err(|_| AppError::BadRequest(format!("invalid date: {date_str}")))?;
    let value = e.data["value"].as_i64().unwrap_or(0) as i32;
    let completed_at = parse_ts_field(&e.data, "completed_at");

    sqlx::query!(
        r#"
        INSERT INTO habit_log (
          id, habit_id, user_id, date, value, completed_at, updated_at, synced_at
        ) SELECT $1,$2,$3,$4,$5,$6,$7,NOW()
          FROM habit WHERE id = $2 AND user_id = $3
        ON CONFLICT (habit_id, date) DO UPDATE SET
          value        = EXCLUDED.value,
          -- Same reasoning as task.completed_at above.
          completed_at = COALESCE(EXCLUDED.completed_at, habit_log.completed_at),
          updated_at   = EXCLUDED.updated_at,
          synced_at    = NOW()
        WHERE EXCLUDED.updated_at >= habit_log.updated_at
          AND habit_log.user_id = $3
        "#,
        id,
        habit_id,
        user_id,
        date,
        value,
        completed_at,
        e.updated_at,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn push_pomodoro_session(
    conn: &mut PgConnection,
    workspace_id: uuid::Uuid,
    allowed: &[uuid::Uuid],
    e: &SyncEntity,
) -> Result<()> {
    let id = match parse_entity_id(e) {
        Some(v) => v,
        None => return Ok(()),
    };
    let task_id = parse_uuid_field(&e.data, "task_id");
    let ticket_id = e.data["ticket_id"].as_str().map(|s| s.to_owned());
    let mode = e.data["mode"].as_str().unwrap_or("pomodoro").to_owned();
    let mode = if matches!(mode.as_str(), "pomodoro" | "stopwatch" | "manual") {
        mode
    } else {
        "manual".to_owned()
    };
    let started_at = match parse_ts_field(&e.data, "started_at") {
        Some(ts) => ts,
        None => return Ok(()),
    };
    let duration = e.data["duration_seconds"].as_i64().unwrap_or(0) as i32;
    let kind = e.data["kind"].as_str().unwrap_or("focus").to_owned();
    let kind = if matches!(kind.as_str(), "focus" | "break_short" | "break_long") {
        kind
    } else {
        "focus".to_owned()
    };
    let status = e.data["status"].as_str().unwrap_or("completed").to_owned();
    let status = if matches!(
        status.as_str(),
        "active" | "completed" | "interrupted" | "cancelled"
    ) {
        status
    } else {
        "completed".to_owned()
    };
    let device_id = e.data["device_id"].as_str().unwrap_or("").to_owned();
    let ended_at = parse_ts_field(&e.data, "ended_at");

    sqlx::query!(
        r#"
        INSERT INTO pomodoro_session (
          id, workspace_id, task_id, ticket_id, mode, started_at, ended_at,
          actual_duration_seconds, kind, status, device_id, updated_at, deleted_at, synced_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
                  CASE WHEN $13::timestamptz IS NULL THEN $12 ELSE clock_timestamp() END,$13,NOW())
        ON CONFLICT (id) DO UPDATE SET
          workspace_id            = CASE WHEN EXCLUDED.deleted_at IS NULL THEN EXCLUDED.workspace_id ELSE pomodoro_session.workspace_id END,
          task_id                 = CASE WHEN EXCLUDED.deleted_at IS NULL THEN EXCLUDED.task_id ELSE pomodoro_session.task_id END,
          actual_duration_seconds = CASE WHEN EXCLUDED.deleted_at IS NULL THEN EXCLUDED.actual_duration_seconds ELSE pomodoro_session.actual_duration_seconds END,
          status                  = CASE WHEN EXCLUDED.deleted_at IS NULL THEN EXCLUDED.status ELSE pomodoro_session.status END,
          ended_at                = CASE WHEN EXCLUDED.deleted_at IS NULL THEN EXCLUDED.ended_at ELSE pomodoro_session.ended_at END,
          updated_at              = EXCLUDED.updated_at,
          deleted_at              = EXCLUDED.deleted_at,
          synced_at               = NOW()
        WHERE pomodoro_session.deleted_at IS NULL
          AND (pomodoro_session.work_agent_id IS NULL OR
               (EXCLUDED.deleted_at IS NOT NULL AND pomodoro_session.status = 'completed'))
          AND (EXCLUDED.deleted_at IS NOT NULL OR EXCLUDED.updated_at >= pomodoro_session.updated_at)
          AND pomodoro_session.workspace_id = ANY($14)
        "#,
        id,
        workspace_id,
        task_id,
        ticket_id,
        mode,
        started_at,
        ended_at,
        duration,
        kind,
        status,
        device_id,
        e.updated_at,
        e.deleted_at,
        allowed,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn push_task_order(
    conn: &mut PgConnection,
    workspace_id: uuid::Uuid,
    e: &SyncEntity,
) -> Result<()> {
    let priority_ids = if e.data["priority_ids"].is_array() {
        e.data["priority_ids"].clone()
    } else {
        serde_json::json!([])
    };
    let today_ids = if e.data["today_ids"].is_array() {
        e.data["today_ids"].clone()
    } else {
        serde_json::json!([])
    };
    let backlog_ids = if e.data["backlog_ids"].is_array() {
        e.data["backlog_ids"].clone()
    } else {
        serde_json::json!([])
    };

    sqlx::query!(
        r#"
        INSERT INTO task_order (workspace_id, priority_ids, today_ids, backlog_ids, updated_at, synced_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        ON CONFLICT (workspace_id) DO UPDATE SET
          priority_ids = EXCLUDED.priority_ids,
          today_ids    = EXCLUDED.today_ids,
          backlog_ids  = EXCLUDED.backlog_ids,
          updated_at   = EXCLUDED.updated_at,
          synced_at    = NOW()
        WHERE EXCLUDED.updated_at >= task_order.updated_at
        "#,
        workspace_id,
        priority_ids,
        today_ids,
        backlog_ids,
        e.updated_at,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn push_meeting(
    conn: &mut PgConnection,
    workspace_id: uuid::Uuid,
    allowed: &[uuid::Uuid],
    e: &SyncEntity,
) -> Result<()> {
    let id = match parse_entity_id(e) {
        Some(v) => v,
        None => return Ok(()),
    };
    let title = e.data["title"].as_str().unwrap_or("").to_owned();
    let time = match parse_ts_field(&e.data, "time") {
        Some(ts) => ts,
        None => return Ok(()),
    };
    let duration = e.data["duration_minutes"].as_i64().unwrap_or(0) as i32;
    let logged_minutes = e.data["logged_minutes"].as_i64().map(|v| v as i32);
    let logged = e.data["logged"].as_bool().unwrap_or(false);
    let track_mode = e.data["track_mode"].as_str().unwrap_or("once").to_owned();
    let project_id = parse_uuid_field(&e.data, "project_id");
    let google_event_id = e.data["google_event_id"].as_str().map(|s| s.to_owned());
    let extra = if e.data["extra"].is_object() {
        e.data["extra"].clone()
    } else {
        serde_json::json!({})
    };

    sqlx::query!(
        r#"
        INSERT INTO meeting (
          id, workspace_id, title, time, duration_minutes, logged_minutes, logged,
          track_mode, project_id, google_event_id, extra, updated_at, deleted_at, synced_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
        ON CONFLICT (id) DO UPDATE SET
          workspace_id     = EXCLUDED.workspace_id,
          title            = EXCLUDED.title,
          time             = EXCLUDED.time,
          duration_minutes = EXCLUDED.duration_minutes,
          logged_minutes   = EXCLUDED.logged_minutes,
          logged           = EXCLUDED.logged,
          track_mode       = EXCLUDED.track_mode,
          project_id       = EXCLUDED.project_id,
          google_event_id  = EXCLUDED.google_event_id,
          extra            = EXCLUDED.extra,
          updated_at       = EXCLUDED.updated_at,
          deleted_at       = EXCLUDED.deleted_at,
          synced_at        = NOW()
        WHERE EXCLUDED.updated_at >= meeting.updated_at
          AND meeting.workspace_id = ANY($14)
        "#,
        id,
        workspace_id,
        title,
        time,
        duration,
        logged_minutes,
        logged,
        track_mode,
        project_id,
        google_event_id,
        extra,
        e.updated_at,
        e.deleted_at,
        allowed,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn push_device(conn: &mut PgConnection, user_id: uuid::Uuid, e: &SyncEntity) -> Result<()> {
    let id = match parse_entity_id(e) {
        Some(v) => v,
        None => return Ok(()),
    };
    let kind = e.data["kind"].as_str().unwrap_or("extension").to_owned();
    let kind = if matches!(kind.as_str(), "extension" | "web" | "mobile") {
        kind
    } else {
        "extension".to_owned()
    };
    let name = e.data["name"].as_str().unwrap_or("").to_owned();
    let browser = e.data["browser"].as_str().unwrap_or("").to_owned();
    let version = e.data["version"].as_str().unwrap_or("").to_owned();
    let synced = e.data["synced"].as_bool().unwrap_or(false);

    sqlx::query!(
        r#"
        INSERT INTO device (id, user_id, kind, name, browser, version, last_seen_at, last_sync_at)
        VALUES ($1, $2, $3, $4, $5, $6, NOW(), CASE WHEN $7 THEN NOW() ELSE NULL END)
        ON CONFLICT (id) DO UPDATE SET
          kind         = EXCLUDED.kind,
          name         = EXCLUDED.name,
          browser      = EXCLUDED.browser,
          version      = EXCLUDED.version,
          last_seen_at = NOW(),
          last_sync_at = CASE WHEN $7 THEN NOW() ELSE device.last_sync_at END
        "#,
        id,
        user_id,
        kind,
        name,
        browser,
        version,
        synced,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Achievements are append-only history: an award happened, and nothing later
/// un-happens it. The upsert exists only so the same row arriving from two
/// devices converges instead of duplicating.
async fn push_achievement(
    conn: &mut PgConnection,
    user_id: uuid::Uuid,
    e: &SyncEntity,
) -> Result<()> {
    let Ok(id) = e.id.parse::<uuid::Uuid>() else {
        return Ok(());
    };
    let kind = e.data["kind"].as_str().unwrap_or("").to_owned();
    if kind.is_empty() {
        return Ok(());
    }
    let Some(earned_on) = e.data["earned_on"]
        .as_str()
        .and_then(|s| s.parse::<chrono::NaiveDate>().ok())
    else {
        return Ok(());
    };
    // A habit deleted on another device leaves the award standing, so a missing
    // or unknown habit id is recorded as NULL rather than rejecting the row.
    let habit_id = e.data["habit_id"]
        .as_str()
        .and_then(|s| s.parse::<uuid::Uuid>().ok());

    sqlx::query!(
        r#"
        INSERT INTO achievement (id, user_id, kind, earned_on, habit_id, updated_at, deleted_at, synced_at)
        VALUES ($1,$2,$3,$4,(SELECT id FROM habit WHERE id=$5 AND user_id=$2),$6,$7,NOW())
        ON CONFLICT (user_id, id) DO UPDATE SET
          kind       = EXCLUDED.kind,
          earned_on  = EXCLUDED.earned_on,
          habit_id   = EXCLUDED.habit_id,
          updated_at = EXCLUDED.updated_at,
          deleted_at = EXCLUDED.deleted_at,
          synced_at  = NOW()
        -- The key is (user_id, id), so a conflict can only ever be this user's
        -- own row: one account cannot reach another's, and cannot strand it by
        -- claiming the id first either.
        WHERE EXCLUDED.updated_at >= achievement.updated_at
        "#,
        id,
        user_id,
        kind,
        earned_on,
        habit_id,
        e.updated_at,
        e.deleted_at,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Largest manifest the server stores, in serialized bytes: the client's own
/// file limit (PLUGIN_FILE_MAX_BYTES), so anything a client accepted fits.
const PLUGIN_MANIFEST_MAX_BYTES: usize = 256 * 1024;
/// Settings and a record's data are small maps of the user's values. The
/// client refuses to save past the same limit (PLUGIN_VALUES_MAX_BYTES in
/// @pomodoso/types), so a client never stores what the server would drop.
const PLUGIN_VALUES_MAX_BYTES: usize = 64 * 1024;

/// When the client created the row. It matters for plugins: lists sort by it
/// and items don't carry another date, so it can't be the server's arrival
/// time. Kept on first insert only (the upserts don't update it); a missing or
/// future value falls back to the row's updated_at.
fn client_created_at(e: &SyncEntity) -> DateTime<Utc> {
    e.data["created_at"]
        .as_str()
        .and_then(|s| s.parse::<DateTime<Utc>>().ok())
        .filter(|t| *t <= e.updated_at)
        .unwrap_or(e.updated_at)
}

/// A JSON object no larger than `max` bytes, or None.
fn bounded_object(v: &Value, max: usize) -> Option<Value> {
    if !v.is_object() {
        return None;
    }
    let size = serde_json::to_vec(v).map(|b| b.len()).unwrap_or(usize::MAX);
    (size <= max).then(|| v.clone())
}

/// An installed plugin. The manifest is stored as the client validated it;
/// the server only bounds its size and never interprets it.
async fn push_plugin(conn: &mut PgConnection, user_id: uuid::Uuid, e: &SyncEntity) -> Result<()> {
    let Ok(id) = e.id.parse::<uuid::Uuid>() else {
        return Ok(());
    };
    let slug = e.data["slug"].as_str().unwrap_or("").to_owned();
    if slug.is_empty() || slug.len() > 50 {
        return Ok(());
    }
    let source = match e.data["source"].as_str() {
        Some("directory") => "directory",
        _ => "file",
    };
    let Some(manifest) = bounded_object(&e.data["manifest"], PLUGIN_MANIFEST_MAX_BYTES) else {
        return Ok(());
    };
    // Oversized settings reject the row rather than becoming `{}`: the client
    // enforces the same limit, so this only stops a misbehaving one, and
    // must never wipe a user's values.
    let Some(settings) = bounded_object(&e.data["settings"], PLUGIN_VALUES_MAX_BYTES) else {
        return Ok(());
    };
    let Some(installed_on) = e.data["installed_on"]
        .as_str()
        .and_then(|s| s.parse::<NaiveDate>().ok())
    else {
        return Ok(());
    };
    let directory_version_id = e.data["directory_version_id"]
        .as_str()
        .and_then(|s| s.parse::<uuid::Uuid>().ok());
    let enabled = e.data["enabled"].as_bool().unwrap_or(true);
    let auto_update = e.data["auto_update"].as_bool().unwrap_or(false);
    let created_at = client_created_at(e);

    sqlx::query!(
        r#"
        INSERT INTO plugin (id, user_id, slug, source, directory_version_id, manifest, settings,
                            enabled, auto_update, installed_on, created_at, updated_at, deleted_at, synced_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
        ON CONFLICT (user_id, id) DO UPDATE SET
          slug                 = EXCLUDED.slug,
          source               = EXCLUDED.source,
          directory_version_id = EXCLUDED.directory_version_id,
          manifest             = EXCLUDED.manifest,
          settings             = EXCLUDED.settings,
          enabled              = EXCLUDED.enabled,
          auto_update          = EXCLUDED.auto_update,
          installed_on         = EXCLUDED.installed_on,
          updated_at           = EXCLUDED.updated_at,
          deleted_at           = EXCLUDED.deleted_at,
          synced_at            = NOW()
        -- Keyed by (user_id, id): a conflict is always this user's own row.
        WHERE EXCLUDED.updated_at >= plugin.updated_at
        "#,
        id,
        user_id,
        slug,
        source,
        directory_version_id,
        manifest,
        settings,
        enabled,
        auto_update,
        installed_on,
        created_at,
        e.updated_at,
        e.deleted_at,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// One record of a plugin's collection. The (user_id, plugin_id) foreign key
/// rejects a record whose plugin isn't this user's.
async fn push_plugin_record(
    conn: &mut PgConnection,
    user_id: uuid::Uuid,
    e: &SyncEntity,
) -> Result<()> {
    let Ok(id) = e.id.parse::<uuid::Uuid>() else {
        return Ok(());
    };
    let Some(plugin_id) = e.data["plugin_id"]
        .as_str()
        .and_then(|s| s.parse::<uuid::Uuid>().ok())
    else {
        return Ok(());
    };
    let collection = e.data["collection"].as_str().unwrap_or("").to_owned();
    if collection.is_empty() || collection.len() > 40 {
        return Ok(());
    }
    let day = e.data["day"]
        .as_str()
        .and_then(|s| s.parse::<NaiveDate>().ok());
    let occurred_at = e.data["occurred_at"]
        .as_str()
        .and_then(|s| s.parse::<DateTime<Utc>>().ok());
    let Some(data) = bounded_object(&e.data["data"], PLUGIN_VALUES_MAX_BYTES) else {
        return Ok(());
    };
    let created_at = client_created_at(e);

    sqlx::query!(
        r#"
        INSERT INTO plugin_record (id, user_id, plugin_id, collection, day, occurred_at, data,
                                   created_at, updated_at, deleted_at, synced_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
        ON CONFLICT (user_id, id) DO UPDATE SET
          plugin_id   = EXCLUDED.plugin_id,
          collection  = EXCLUDED.collection,
          day         = EXCLUDED.day,
          occurred_at = EXCLUDED.occurred_at,
          data        = EXCLUDED.data,
          updated_at  = EXCLUDED.updated_at,
          deleted_at  = EXCLUDED.deleted_at,
          synced_at   = NOW()
        WHERE EXCLUDED.updated_at >= plugin_record.updated_at
        "#,
        id,
        user_id,
        plugin_id,
        collection,
        day,
        occurred_at,
        data,
        created_at,
        e.updated_at,
        e.deleted_at,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn push_detection_rule(
    conn: &mut PgConnection,
    user_id: uuid::Uuid,
    e: &SyncEntity,
) -> Result<()> {
    // Detection-rule ids are stable string keys (e.g. "r-linear"), not UUIDs, so
    // identical presets seeded on every install converge to one row.
    if e.id.is_empty() {
        return Ok(());
    }
    let name = e.data["name"].as_str().unwrap_or("").to_owned();
    let url_pattern = e.data["url_pattern"].as_str().unwrap_or("").to_owned();
    let active = e.data["active"].as_bool().unwrap_or(true);
    let kind = e.data["kind"].as_str().unwrap_or("custom").to_owned();
    let kind = if matches!(kind.as_str(), "preset" | "custom") {
        kind
    } else {
        "custom".to_owned()
    };
    let preset_id = e.data["preset_id"].as_str().map(|s| s.to_owned());

    sqlx::query!(
        r#"
        INSERT INTO detection_rule (
          id, user_id, name, url_pattern, active, kind, preset_id,
          updated_at, deleted_at, synced_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
        ON CONFLICT (user_id, id) DO UPDATE SET
          name        = EXCLUDED.name,
          url_pattern = EXCLUDED.url_pattern,
          active      = EXCLUDED.active,
          kind        = EXCLUDED.kind,
          preset_id   = EXCLUDED.preset_id,
          updated_at  = EXCLUDED.updated_at,
          deleted_at  = EXCLUDED.deleted_at,
          synced_at   = NOW()
        WHERE EXCLUDED.updated_at >= detection_rule.updated_at
        "#,
        e.id,
        user_id,
        name,
        url_pattern,
        active,
        kind,
        preset_id,
        e.updated_at,
        e.deleted_at,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Settings that hold a device's credentials (Google Calendar's tokens). No
/// client syncs them; if one ever tried, they'd still never be stored here.
const DEVICE_ONLY_SETTINGS: &[&str] = &["calendar_connections", "auth_session"];

async fn push_user_setting(
    conn: &mut PgConnection,
    user_id: uuid::Uuid,
    e: &SyncEntity,
) -> Result<()> {
    let key = e.data["key"].as_str().unwrap_or("").to_owned();
    if key.is_empty() || DEVICE_ONLY_SETTINGS.contains(&key.as_str()) {
        return Ok(());
    }

    sqlx::query!(
        r#"
        INSERT INTO user_setting (user_id, key, value, updated_at, deleted_at)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (user_id, key) DO UPDATE SET
          value      = EXCLUDED.value,
          updated_at = EXCLUDED.updated_at,
          deleted_at = EXCLUDED.deleted_at
        WHERE EXCLUDED.updated_at >= user_setting.updated_at
        "#,
        user_id,
        key,
        e.data["value"],
        e.updated_at,
        e.deleted_at,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

// ─── Pull ─────────────────────────────────────────────────────────────────────

pub async fn pull(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    headers: HeaderMap,
    Query(q): Query<PullQuery>,
) -> Result<Response> {
    let mut conn = state.pool.acquire().await?;
    if !state.config.agents_available_for(auth.id) && !q.time_tombstones {
        let (features, epoch) = agent_sync::sync_features(&mut conn, auth.id).await?;
        if !features.sync {
            return Err(AppError::Forbidden);
        }
        require_current_epoch(&headers, epoch)?;
        return Ok((
            [(CACHE_CONTROL, "no-store")],
            pull_inner(&mut conn, auth, q).await?,
        )
            .into_response());
    }
    // Serialize Pro pulls with agent writes and time deletions. Otherwise
    // a mutation can receive a timestamp before the cursor but commit after
    // the relevant SELECT.
    let mut tx = conn.begin().await?;
    agent_sync::lock_account(&mut tx, auth.id).await?;
    let (features, epoch) = agent_sync::sync_features(&mut tx, auth.id).await?;
    require_current_epoch(&headers, epoch)?;
    let draining = if features.sync {
        false
    } else {
        let device = limited_device(&state, auth.id, &headers)?;
        let phase = agent_sync::authorize_device(&mut tx, auth.id, device, true).await?;
        if phase != Phase::Draining && !features.agents {
            return Err(AppError::Forbidden);
        }
        phase == Phase::Draining
    };
    let user = auth.id;
    let mut response = pull_inner(&mut tx, auth, q).await?;
    if draining {
        response.drain_receipt = Some(agent_sync::drain_receipt(&mut tx, user).await?);
    }
    tx.commit().await?;
    Ok(([(CACHE_CONTROL, "no-store")], response).into_response())
}

async fn pull_inner(
    conn: &mut PgConnection,
    auth: AuthUser,
    q: PullQuery,
) -> Result<Json<PullResponse>> {
    let mut entities: Vec<SyncEntity> = Vec::new();
    // The cursor comes from the database's clock, not this process's: the
    // rows it's compared against are stamped by the database (NOW() in the
    // updated_at / server_updated_at triggers). An app server running ahead
    // of the database would otherwise hand out a cursor past rows written a
    // moment earlier, and the next pull would skip them.
    let server_time: DateTime<Utc> = sqlx::query_scalar!(r#"SELECT NOW() AS "now!""#)
        .fetch_one(&mut *conn)
        .await?;

    // Workspaces — everything the user is a member of (changed since `since`)
    let workspaces = sqlx::query!(
        r#"
        SELECT w.id, w.name, w.color, w.created_at, w.updated_at, w.deleted_at
        FROM workspace w
        JOIN workspace_member m ON m.workspace_id = w.id
        WHERE m.user_id = $1
          AND ($2::timestamptz IS NULL OR w.updated_at > $2)
        "#,
        auth.id,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?;

    for row in workspaces {
        entities.push(SyncEntity {
            table: "workspace".into(),
            id: row.id.to_string(),
            // created_at travels because a client that has never seen this
            // workspace has nothing to fall back on but `updated_at`, which
            // makes every synced workspace look newly created. Mobile picks
            // the *oldest* workspace when no active one is stored, so that
            // made a device permanently prefer its own locally-seeded
            // workspace over the account's real ones.
            data: serde_json::json!({
                "name": row.name,
                "color": row.color,
                "created_at": row.created_at,
            }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    // User settings (timer prefs, active timer beacon)
    for row in sqlx::query!(
        r#"SELECT key, value, updated_at, deleted_at FROM user_setting
           WHERE user_id = $1 AND ($2::timestamptz IS NULL OR updated_at > $2)"#,
        auth.id,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        let fake_id = uuid::Uuid::new_v5(
            &uuid::Uuid::NAMESPACE_OID,
            format!("{}:{}", auth.id, row.key).as_bytes(),
        );
        entities.push(SyncEntity {
            table: "user_setting".into(),
            id: fake_id.to_string(),
            data: serde_json::json!({ "key": row.key, "value": row.value }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    // Detection rules (user-global task-detection config — not workspace-scoped)
    for row in sqlx::query!(
        r#"SELECT id, name, url_pattern, active, kind, preset_id, updated_at, deleted_at
           FROM detection_rule
           WHERE user_id = $1 AND ($2::timestamptz IS NULL OR updated_at > $2)"#,
        auth.id,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "detection_rule".into(),
            id: row.id,
            data: serde_json::json!({
                "name": row.name, "url_pattern": row.url_pattern,
                "active": row.active, "kind": row.kind, "preset_id": row.preset_id,
            }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    // Achievements (user-global history)
    for row in sqlx::query!(
        r#"SELECT id, kind, earned_on, habit_id, updated_at, deleted_at
           FROM achievement
           WHERE user_id = $1 AND ($2::timestamptz IS NULL OR updated_at > $2)"#,
        auth.id,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "achievement".into(),
            id: row.id.to_string(),
            data: serde_json::json!({
                "kind": row.kind,
                "earned_on": row.earned_on,
                "habit_id": row.habit_id,
            }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    // Plugins and their records (user-global)
    for row in sqlx::query!(
        r#"SELECT id, slug, source, directory_version_id, manifest, settings, enabled,
                  auto_update, installed_on, created_at, updated_at, deleted_at
           FROM plugin
           WHERE user_id = $1 AND ($2::timestamptz IS NULL OR server_updated_at > $2)"#,
        auth.id,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "plugin".into(),
            id: row.id.to_string(),
            data: serde_json::json!({
                "slug": row.slug,
                "source": row.source,
                "directory_version_id": row.directory_version_id,
                "manifest": row.manifest,
                "settings": row.settings,
                "enabled": row.enabled,
                "auto_update": row.auto_update,
                "installed_on": row.installed_on,
                "created_at": row.created_at,
            }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }
    for row in sqlx::query!(
        r#"SELECT id, plugin_id, collection, day, occurred_at, data, created_at, updated_at, deleted_at
           FROM plugin_record
           WHERE user_id = $1 AND ($2::timestamptz IS NULL OR server_updated_at > $2)"#,
        auth.id,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "plugin_record".into(),
            id: row.id.to_string(),
            data: serde_json::json!({
                "plugin_id": row.plugin_id,
                "collection": row.collection,
                "day": row.day,
                "occurred_at": row.occurred_at,
                "data": row.data,
                "created_at": row.created_at,
            }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    // Habits (user-global — not workspace-scoped)
    for row in sqlx::query!(
        r#"SELECT id, workspace_id, name, icon, kind, target_count, frequency, frequency_days,
                  extra, updated_at, deleted_at
           FROM habit
           WHERE user_id = $1 AND ($2::timestamptz IS NULL OR updated_at > $2)"#,
        auth.id,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "habit".into(),
            id: row.id.to_string(),
            data: serde_json::json!({
                "name": row.name, "icon": row.icon, "kind": row.kind,
                "target_count": row.target_count,
                "frequency": row.frequency, "frequency_days": row.frequency_days,
                "extra": row.extra,
                "workspace_id": row.workspace_id,
            }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    // Habit logs (user-global)
    for row in sqlx::query!(
        r#"SELECT id, habit_id, date::text as "date!", value, completed_at, updated_at
           FROM habit_log
           WHERE user_id = $1 AND ($2::timestamptz IS NULL OR updated_at > $2)"#,
        auth.id,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "habit_log".into(),
            id: row.id.to_string(),
            data: serde_json::json!({
                "habit_id": row.habit_id, "date": row.date,
                "value": row.value, "completed_at": row.completed_at,
            }),
            updated_at: row.updated_at,
            deleted_at: None,
        });
    }

    // Workspace-scoped entities across ALL of the user's workspaces
    let ws_ids: Vec<uuid::Uuid> = user_workspace_ids(conn, auth.id)
        .await?
        .into_iter()
        .collect();
    if ws_ids.is_empty() {
        return Ok(Json(PullResponse {
            entities,
            server_time,
            drain_receipt: None,
        }));
    }

    // Projects
    for row in sqlx::query!(
        r#"SELECT id, workspace_id, name, color, end_date, updated_at, deleted_at FROM project
           WHERE workspace_id = ANY($1) AND ($2::timestamptz IS NULL OR updated_at > $2)"#,
        &ws_ids,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "project".into(),
            id: row.id.to_string(),
            data: serde_json::json!({
                "name": row.name, "color": row.color,
                "end_date": row.end_date,
                "workspace_id": row.workspace_id,
            }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    // Tasks
    for row in sqlx::query!(
        r#"SELECT id, workspace_id, title, status, notes, project_id, parent_id, ticket_id,
                  completed_at, extra, updated_at, deleted_at
           FROM task
           WHERE workspace_id = ANY($1) AND ($2::timestamptz IS NULL OR updated_at > $2)"#,
        &ws_ids,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "task".into(),
            id: row.id.to_string(),
            data: serde_json::json!({
                "title": row.title, "status": row.status, "notes": row.notes,
                "workspace_id": row.workspace_id,
                "project_id": row.project_id, "parent_id": row.parent_id,
                "ticket_id": row.ticket_id,
                "completed_at": row.completed_at,
                "extra": row.extra,
            }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    // Meetings — NOT gated on entitlements.features.calendar, deliberately
    // (reverted after Greptile caught a second, structural problem with
    // trying to). pull's cursor is a single server_time covering every
    // table in one response; the client unconditionally advances its stored
    // `since` to that value regardless of what was actually included. Omit
    // a meeting here for a non-calendar account and it's gone from every
    // future pull too — `since` has already moved past its updated_at — even
    // after the account gains calendar access. Push isn't gated for the
    // same class of reason (see push()'s "meeting" arm). Properly enforcing
    // calendar at the sync layer needs per-table cursors or an equivalent
    // protocol change (touches the wire format and extension's syncEngine.ts
    // too) — real scope beyond hardening what already exists, not done here.
    // Calendar access itself still isn't exposed anywhere without a paid
    // OAuth connect flow the client has to build (none exists yet, extension
    // or mobile), so this isn't a live hole today, just not newly closed.
    for row in sqlx::query!(
        r#"SELECT id, workspace_id, title, time, duration_minutes, logged_minutes, logged,
                  track_mode, project_id, google_event_id, extra, updated_at, deleted_at
           FROM meeting
           WHERE workspace_id = ANY($1) AND ($2::timestamptz IS NULL OR updated_at > $2)"#,
        &ws_ids,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "meeting".into(),
            id: row.id.to_string(),
            data: serde_json::json!({
                "workspace_id": row.workspace_id,
                "title": row.title, "time": row.time,
                "duration_minutes": row.duration_minutes,
                "logged_minutes": row.logged_minutes, "logged": row.logged,
                "track_mode": row.track_mode, "project_id": row.project_id,
                "google_event_id": row.google_event_id,
                "extra": row.extra,
            }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    // Pomodoro sessions
    for row in sqlx::query!(
        r#"SELECT id, workspace_id, task_id, ticket_id, mode, started_at, ended_at,
                  actual_duration_seconds, kind, status, device_id, updated_at, deleted_at
           FROM pomodoro_session
           WHERE workspace_id = ANY($1) AND ($2::timestamptz IS NULL OR updated_at > $2)
             AND (work_agent_id IS NULL OR status NOT IN ('active', 'cancelled'))
             AND ($3::boolean OR deleted_at IS NULL)"#,
        &ws_ids,
        q.since,
        q.time_tombstones,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "pomodoro_session".into(),
            id: row.id.to_string(),
            data: serde_json::json!({
                "workspace_id": row.workspace_id,
                "task_id": row.task_id, "ticket_id": row.ticket_id,
                "mode": row.mode, "started_at": row.started_at, "ended_at": row.ended_at,
                "duration_seconds": row.actual_duration_seconds,
                "kind": row.kind, "status": row.status, "device_id": row.device_id,
            }),
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    // Task orders (Today/Priorities membership per workspace)
    for row in sqlx::query!(
        r#"SELECT workspace_id, priority_ids, today_ids, backlog_ids, updated_at
           FROM task_order
           WHERE workspace_id = ANY($1) AND ($2::timestamptz IS NULL OR updated_at > $2)"#,
        &ws_ids,
        q.since,
    )
    .fetch_all(&mut *conn)
    .await?
    {
        entities.push(SyncEntity {
            table: "task_order".into(),
            id: row.workspace_id.to_string(),
            data: serde_json::json!({
                "workspace_id": row.workspace_id,
                "priority_ids": row.priority_ids,
                "today_ids": row.today_ids,
                "backlog_ids": row.backlog_ids,
            }),
            updated_at: row.updated_at,
            deleted_at: None,
        });
    }

    // The other half of the push log above. `since` matters most: an empty
    // delta and a genuinely-nothing-changed delta look identical from the
    // client, and telling them apart is exactly what #94's stale-cursor bug
    // needed — a device asking for everything since a timestamp another
    // server issued is obvious here and invisible anywhere else.
    let mut per_table: BTreeMap<&str, usize> = BTreeMap::new();
    for e in &entities {
        *per_table.entry(e.table.as_str()).or_default() += 1;
    }
    tracing::info!(
        user_id = %auth.id,
        since = ?q.since,
        returned = entities.len(),
        tables = ?per_table,
        "sync pull",
    );

    Ok(Json(PullResponse {
        entities,
        server_time,
        drain_receipt: None,
    }))
}

// ─── Guards ───────────────────────────────────────────────────────────────────

/// The default is the original mirror, so existing clients still work at
/// epoch zero. Once the mirror changes, a stale device must rebaseline before
/// any write or cursor-bearing pull; accepting an old cursor could skip data.
fn require_current_epoch(headers: &HeaderMap, epoch: i32) -> Result<()> {
    let mut values = headers.get_all("x-pomodoso-sync-epoch").iter();
    let reported = match values.next() {
        None => Some(0),
        Some(value) => value.to_str().ok().and_then(|v| v.parse::<i32>().ok()),
    };
    if reported != Some(epoch) || values.next().is_some() {
        return Err(AppError::Conflict("sync_epoch_mismatch".into()));
    }
    Ok(())
}

pub async fn get_epoch(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthUser>,
) -> Result<Response> {
    let (_, epoch) = agent_sync::sync_features(&mut *state.pool.acquire().await?, auth.id).await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({"sync_epoch": epoch})),
    )
        .into_response())
}

fn limited_device(state: &AppState, user: Uuid, headers: &HeaderMap) -> Result<Uuid> {
    if !state.config.agents_available_for(user) {
        return Err(AppError::Forbidden);
    }
    let mut values = headers.get_all("x-pomodoso-device").iter();
    let device = values
        .next()
        .and_then(|v| v.to_str().ok())
        .and_then(|v| Uuid::parse_str(v).ok());
    if values.next().is_some() {
        return Err(AppError::ForbiddenBecause("device_required".into()));
    }
    device
        .filter(|id| !id.is_nil())
        .ok_or_else(|| AppError::ForbiddenBecause("device_required".into()))
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn parse_uuid_field(data: &Value, key: &str) -> Option<uuid::Uuid> {
    data[key]
        .as_str()
        .and_then(|s| uuid::Uuid::parse_str(s).ok())
}

fn parse_ts_field(data: &Value, key: &str) -> Option<DateTime<Utc>> {
    data[key]
        .as_str()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.with_timezone(&Utc))
}

fn parse_date_field(data: &Value, key: &str) -> Option<NaiveDate> {
    data[key]
        .as_str()
        // Accept both "YYYY-MM-DD" and full ISO timestamps (take the date part).
        // str::get avoids a byte-boundary panic on multi-byte input (e.g. emoji).
        .and_then(|s| NaiveDate::parse_from_str(s.get(..10).unwrap_or(s), "%Y-%m-%d").ok())
}
