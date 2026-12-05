use axum::{
    extract::{Path, Query, State},
    http::{header::CACHE_CONTROL, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{agent_tools, engine};
use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    AppState,
};

const DAY_NAMESPACE: Uuid = Uuid::from_u128(0x754053fe_8e5b_4093_8c09_fafa56f7e936);
const MAX_ROWS: i32 = 10_000;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Change {
    Add {
        id: Uuid,
        collection: String,
        data: Map<String, Value>,
        occurred_at: Option<DateTime<Utc>>,
    },
    SetDay {
        collection: String,
        day: NaiveDate,
        data: Map<String, Value>,
        expected_updated_at: Option<DateTime<Utc>>,
    },
    Update {
        id: Uuid,
        data: Map<String, Value>,
        expected_updated_at: DateTime<Utc>,
    },
    LinkTask {
        id: Uuid,
        field: String,
        task_id: Uuid,
        expected_updated_at: DateTime<Utc>,
    },
    Delete {
        id: Uuid,
        expected_updated_at: DateTime<Utc>,
        confirm: bool,
    },
}

struct App {
    slug: String,
    manifest: Value,
    settings: Value,
    installed_on: NaiveDate,
}

#[derive(Serialize)]
struct Record {
    id: Uuid,
    collection: String,
    day: Option<NaiveDate>,
    occurred_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    data: Value,
}

// A write grant does not imply access to saved fields (including legacy data).
fn receipt(record: &Record) -> Value {
    json!({"record": {"id": record.id, "collection": record.collection, "day": record.day,
        "occurred_at": record.occurred_at, "created_at": record.created_at, "updated_at": record.updated_at}})
}

async fn load_app(conn: &mut PgConnection, user: Uuid, app: Uuid) -> Result<App> {
    sqlx::query_as!(
        App,
        "SELECT slug, manifest, settings, installed_on FROM plugin
        WHERE user_id = $1 AND id = $2 AND enabled AND deleted_at IS NULL FOR SHARE",
        user,
        app
    )
    .fetch_optional(conn)
    .await?
    .ok_or(AppError::NotFound)
}

async fn load_record(
    conn: &mut PgConnection,
    user: Uuid,
    app: Uuid,
    id: Uuid,
) -> Result<Option<Record>> {
    Ok(sqlx::query_as!(
        Record,
        "SELECT id, collection, day, occurred_at, created_at, updated_at, data FROM plugin_record
        WHERE user_id = $1 AND plugin_id = $2 AND id = $3 AND deleted_at IS NULL FOR UPDATE",
        user,
        app,
        id
    )
    .fetch_optional(conn)
    .await?)
}

fn collection<'a>(app: &'a App, key: &str) -> Result<&'a Value> {
    let mut chars = key.bytes();
    if key.len() > 40
        || !chars.next().is_some_and(|c| c.is_ascii_lowercase())
        || !chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
    {
        return Err(AppError::BadRequest("invalid_app_collection".into()));
    }
    app.manifest["collections"]
        .as_array()
        .and_then(|cs| cs.iter().find(|c| c["key"] == key))
        .ok_or(AppError::NotFound)
}

async fn context(
    conn: &mut PgConnection,
    user: Uuid,
    app_id: Uuid,
    app: &App,
    include_rows: bool,
) -> Result<Value> {
    let rows = if include_rows {
        let within_budget = sqlx::query_scalar!(
            r#"SELECT (count(*) <= $3 AND coalesce(sum(bytes), 0) <= 6291456) AS "within_budget!"
                FROM (SELECT octet_length(data::text)::bigint + 512 AS bytes FROM plugin_record
                      WHERE user_id=$1 AND plugin_id=$2 AND deleted_at IS NULL LIMIT $3 + 1) sample"#,
            user, app_id, MAX_ROWS,
        ).fetch_one(&mut *conn).await?;
        if !within_budget {
            return Err(AppError::Conflict("app_snapshot_too_large".into()));
        }
        sqlx::query_as!(Record, "SELECT id, collection, day, occurred_at, created_at, updated_at, data FROM plugin_record
            WHERE user_id=$1 AND plugin_id=$2 AND deleted_at IS NULL ORDER BY created_at, id", user, app_id)
            .fetch_all(&mut *conn).await?
    } else {
        Vec::new()
    };
    let now = sqlx::query_scalar!(r#"SELECT clock_timestamp() AS "now!""#)
        .fetch_one(&mut *conn)
        .await?;
    let local_now = agent_tools::local_now(&mut *conn, user).await?;
    let zone = agent_tools::timezone(&mut *conn, user).await?;
    let week = sqlx::query_scalar!("SELECT value #>> '{}' AS value FROM user_setting WHERE user_id = $1 AND key = 'week_start' AND deleted_at IS NULL", user)
        .fetch_optional(&mut *conn).await?.flatten().and_then(|s| s.parse::<u32>().ok()).filter(|n| *n <= 6).unwrap_or(0);
    Ok(
        json!({"today":local_now.date(),"now":now,"timeZone":zone,"weekStart":week,
        "installedOn":app.installed_on,"settings":app.settings,"records":rows}),
    )
}

async fn check_links(conn: &mut PgConnection, user: Uuid, app: Uuid, result: &Value) -> Result<()> {
    let invalid = || AppError::BadRequest("app_record_link_unavailable".into());
    let links = result["links"]
        .as_array()
        .ok_or_else(|| AppError::Unavailable("apps_engine_unavailable".into()))?;
    for link in links {
        let id = link["id"]
            .as_str()
            .and_then(|v| Uuid::parse_str(v).ok())
            .ok_or_else(invalid)?;
        let exists = if let Some(c) = link["collection"].as_str() {
            sqlx::query_scalar!("SELECT id FROM plugin_record WHERE user_id=$1 AND plugin_id=$2 AND id=$3 AND collection=$4 AND deleted_at IS NULL FOR SHARE",
                user, app, id, c).fetch_optional(&mut *conn).await?
        } else {
            sqlx::query_scalar!("SELECT t.id FROM task t JOIN workspace w ON w.id=t.workspace_id
                JOIN workspace_member m ON m.workspace_id=w.id AND m.user_id=$1
                WHERE w.owner_id=$1 AND t.id=$2 AND w.deleted_at IS NULL AND t.deleted_at IS NULL FOR SHARE OF t,w", user, id)
                .fetch_optional(&mut *conn).await?
        };
        if exists.is_none() {
            return Err(invalid());
        }
    }
    Ok(())
}

pub(super) async fn mutate(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Json(change): Json<Change>,
) -> Result<Response> {
    let user = agent.user_id;
    let (mut tx, features) = agent_tools::begin(&state, &agent, "apps:write").await?;
    let app = load_app(&mut tx, user, id).await?;
    let worker = state.config.agents_app_engine_path.as_deref();
    if let Change::Delete {
        id: rid,
        expected_updated_at,
        confirm,
    } = change
    {
        if !confirm {
            return Err(AppError::BadRequest("confirm_cascade_required".into()));
        }
        let Some(previous) = load_record(&mut tx, user, id, rid).await? else {
            let tombstone = sqlx::query_scalar!("SELECT id FROM plugin_record WHERE user_id=$1 AND plugin_id=$2 AND id=$3 AND deleted_at IS NOT NULL", user,id,rid).fetch_optional(&mut *tx).await?;
            if tombstone.is_none() {
                return Err(AppError::NotFound);
            }
            tx.commit().await?;
            return Ok((
                [(CACHE_CONTROL, "no-store")],
                Json(json!({"deleted_count":0})),
            )
                .into_response());
        };
        if previous.updated_at != expected_updated_at {
            return Err(AppError::Conflict("app_record_changed".into()));
        }
        let ctx = context(&mut tx, user, id, &app, true).await?;
        let result = engine::invoke(
            worker,
            &json!({"app_id":id,"slug":app.slug,"manifest":app.manifest,"context":ctx,
            "operation":{"type":"delete","id":rid}}),
        )
        .await?;
        let ids: Vec<Uuid> = serde_json::from_value(result["ids"].clone())
            .map_err(|_| AppError::Unavailable("apps_engine_unavailable".into()))?;
        if !ids.contains(&rid) {
            return Err(AppError::Unavailable("apps_engine_unavailable".into()));
        }
        agent_tools::charge(&mut tx, user, features.agent_uses_per_day).await?;
        let touched = sqlx::query!("UPDATE plugin_record SET deleted_at=clock_timestamp(),
            updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond'), synced_at=clock_timestamp()
            WHERE user_id=$1 AND plugin_id=$2 AND id=ANY($3) AND deleted_at IS NULL", user, id, &ids)
            .execute(&mut *tx).await?.rows_affected();
        tx.commit().await?;
        return Ok((
            [(CACHE_CONTROL, "no-store")],
            Json(json!({"deleted_count":touched})),
        )
            .into_response());
    }

    let now = sqlx::query_scalar!(r#"SELECT clock_timestamp() AS "now!""#)
        .fetch_one(&mut *tx)
        .await?;
    let (mut identity, patch, revision, create_only, explicit_event_time, previous) = match change {
        Change::Add {
            id: rid,
            collection: key,
            data,
            occurred_at,
        } => {
            if rid.is_nil() {
                return Err(AppError::BadRequest("invalid_record_id".into()));
            }
            let c = collection(&app, &key)?;
            if c["kind"] == "daily" {
                return Err(AppError::BadRequest("use_set_day".into()));
            }
            let explicit_event_time = occurred_at.is_some();
            let occurs = if c["kind"] == "event" {
                Some(occurred_at.unwrap_or(now))
            } else {
                occurred_at
            }
            .map(|t| {
                DateTime::from_timestamp_micros(t.timestamp_micros())
                    .ok_or_else(|| AppError::BadRequest("invalid_event_time".into()))
            })
            .transpose()?;
            let prev = load_record(&mut tx, user, id, rid).await?;
            (
                Record {
                    id: rid,
                    collection: key,
                    created_at: now,
                    updated_at: now,
                    day: None,
                    occurred_at: occurs,
                    data: Value::Null,
                },
                data,
                None,
                true,
                explicit_event_time,
                prev,
            )
        }
        Change::SetDay {
            collection: key,
            day,
            data,
            expected_updated_at,
        } => {
            if !(1..=9999).contains(&day.year()) || collection(&app, &key)?["kind"] != "daily" {
                return Err(AppError::BadRequest(
                    "expected_a_daily_collection_and_date".into(),
                ));
            }
            let rid = Uuid::new_v5(&DAY_NAMESPACE, format!("{id}:{key}:{day}").as_bytes());
            let prev = load_record(&mut tx, user, id, rid).await?;
            (
                Record {
                    id: rid,
                    collection: key,
                    created_at: now,
                    updated_at: now,
                    day: Some(day),
                    occurred_at: None,
                    data: Value::Null,
                },
                data,
                expected_updated_at,
                false,
                false,
                prev,
            )
        }
        Change::Update {
            id: rid,
            data,
            expected_updated_at,
        } => {
            let prev = load_record(&mut tx, user, id, rid)
                .await?
                .ok_or(AppError::NotFound)?;
            (
                Record {
                    data: Value::Null,
                    collection: prev.collection.clone(),
                    ..prev
                },
                data,
                Some(expected_updated_at),
                false,
                false,
                Some(prev),
            )
        }
        Change::LinkTask {
            id: rid,
            field,
            task_id,
            expected_updated_at,
        } => {
            let prev = load_record(&mut tx, user, id, rid)
                .await?
                .ok_or(AppError::NotFound)?;
            let c = collection(&app, &prev.collection)?;
            if !c["fields"]
                .as_array()
                .is_some_and(|fs| fs.iter().any(|f| f["key"] == field && f["type"] == "task"))
            {
                return Err(AppError::BadRequest("expected_a_task_field".into()));
            }
            (
                Record {
                    data: Value::Null,
                    collection: prev.collection.clone(),
                    ..prev
                },
                Map::from_iter([(field, json!(task_id))]),
                Some(expected_updated_at),
                false,
                false,
                Some(prev),
            )
        }
        Change::Delete { .. } => unreachable!(),
    };
    if let Some(prev) = &previous {
        if prev.collection != identity.collection
            || prev.day != identity.day
            || (explicit_event_time && prev.occurred_at != identity.occurred_at)
        {
            return Err(AppError::Conflict("app_record_id_already_used".into()));
        }
        identity.created_at = prev.created_at;
        identity.occurred_at = prev.occurred_at;
    }
    let with_rules = app.manifest["rules"]
        .as_array()
        .is_some_and(|rs| rs.iter().any(|r| r["collection"] == identity.collection));
    let ctx = context(&mut tx, user, id, &app, with_rules).await?;
    let mut operation = json!({"type":"write","identity":identity,"patch":patch});
    if let Some(record) = &previous {
        operation["previous"] = json!(record);
    }
    let result = engine::invoke(worker, &json!({"app_id":id,"slug":app.slug,"manifest":app.manifest,"context":ctx,"operation":operation})).await?;
    let data = result
        .get("data")
        .filter(|d| d.is_object())
        .ok_or_else(|| AppError::Unavailable("apps_engine_unavailable".into()))?;
    check_links(&mut tx, user, id, &result).await?;
    if let Some(prev) = &previous {
        if prev.data == *data {
            tx.commit().await?;
            return Ok(([(CACHE_CONTROL, "no-store")], Json(receipt(prev))).into_response());
        }
        if create_only || revision != Some(prev.updated_at) {
            return Err(AppError::Conflict("app_record_changed".into()));
        }
    } else if revision.is_some() {
        return Err(AppError::Conflict("app_record_changed".into()));
    }
    agent_tools::charge(&mut tx, user, features.agent_uses_per_day).await?;
    let record = sqlx::query_as!(Record, r#"INSERT INTO plugin_record (id,user_id,plugin_id,collection,day,occurred_at,data,created_at,updated_at,synced_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,clock_timestamp()) ON CONFLICT (user_id,id) DO UPDATE SET data=EXCLUDED.data,
            updated_at=GREATEST(clock_timestamp(),plugin_record.updated_at+interval '1 millisecond'),synced_at=clock_timestamp()
        WHERE plugin_record.plugin_id=$3 AND plugin_record.collection=$4 AND plugin_record.deleted_at IS NULL
          AND plugin_record.updated_at=$9
        RETURNING id,collection,day,occurred_at,created_at,updated_at,data"#,
        identity.id,user,id,identity.collection,identity.day,identity.occurred_at,data,identity.created_at,previous.as_ref().map(|r| r.updated_at),
    ).fetch_optional(&mut *tx).await?.ok_or_else(|| AppError::Conflict("app_record_id_already_used".into()))?;
    let status = if previous.is_some() {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    tx.commit().await?;
    Ok((
        status,
        [(CACHE_CONTROL, "no-store")],
        Json(receipt(&record)),
    )
        .into_response())
}

/// Evaluate only the requested owned installation and only its declared hook.
/// The snapshot contains current records; changing the date changes the range
/// anchor, not the stored revisions or each hook's own range semantics.
pub(in crate::routes) async fn report_lines(
    conn: &mut PgConnection,
    state: &AppState,
    user: Uuid,
    id: Uuid,
    from: NaiveDate,
    to: NaiveDate,
    weekly: bool,
) -> Result<Vec<String>> {
    let app = load_app(conn, user, id).await?;
    let hook = if weekly {
        "weekly_report"
    } else {
        "daily_report"
    };
    if !app.manifest["hooks"]
        .as_array()
        .is_some_and(|hooks| hooks.iter().any(|h| h["on"] == hook))
    {
        return Ok(Vec::new());
    }
    let mut ctx = context(conn, user, id, &app, true).await?;
    let today = ctx["today"]
        .as_str()
        .and_then(|s| s.parse::<NaiveDate>().ok())
        .ok_or_else(|| AppError::Unavailable("apps_engine_unavailable".into()))?;
    let anchor = today.clamp(from, to);
    if anchor != today {
        let zone = ctx["timeZone"]
            .as_str()
            .ok_or_else(|| AppError::Unavailable("apps_engine_unavailable".into()))?;
        let now = sqlx::query_scalar!(
            r#"SELECT (($1::date + time '12:00') AT TIME ZONE $2) AS "now!""#,
            anchor,
            zone
        )
        .fetch_one(conn)
        .await?;
        ctx["today"] = json!(anchor);
        ctx["now"] = json!(now);
    }
    let result = engine::invoke(
        state.config.agents_app_engine_path.as_deref(),
        &json!({"app_id":id,"slug":app.slug,
        "manifest":app.manifest,"context":ctx,"operation":{"type":"report","hook":hook}}),
    )
    .await?;
    serde_json::from_value(result["lines"].clone())
        .map_err(|_| AppError::Unavailable("apps_engine_unavailable".into()))
}

#[derive(Deserialize)]
pub(super) struct ValuesQuery {
    keys: String,
}

pub(super) async fn values(
    State(state): State<AppState>,
    agent: AgentAuth,
    Path(id): Path<Uuid>,
    Query(q): Query<ValuesQuery>,
) -> Result<Response> {
    if q.keys.len() > 2049 {
        return Err(AppError::BadRequest("invalid_computed_keys".into()));
    }
    let keys = q.keys.split(',').collect::<Vec<_>>();
    if keys.len() > 50 || keys.iter().any(|k| k.is_empty() || k.len() > 40) {
        return Err(AppError::BadRequest("invalid_computed_keys".into()));
    }
    let user = agent.user_id;
    let (mut tx, features) = agent_tools::begin(&state, &agent, "apps:records:read").await?;
    let app = load_app(&mut tx, user, id).await?;
    agent_tools::charge(&mut tx, user, features.agent_uses_per_day).await?;
    let ctx = context(&mut tx, user, id, &app, true).await?;
    let result = engine::invoke(
        state.config.agents_app_engine_path.as_deref(),
        &json!({"app_id":id,"slug":app.slug,"manifest":app.manifest,
        "context":ctx,"operation":{"type":"values","keys":keys}}),
    )
    .await?;
    tx.commit().await?;
    Ok((
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"app_id":id,"values":result["values"]})),
    )
        .into_response())
}
