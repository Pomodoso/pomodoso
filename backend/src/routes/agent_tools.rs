//! Authorization and quota for data-bearing agent tools. Use one transaction
//! for the account lock, grant recheck, and mutation/usage charge. In particular
//! no write can slip through after the last-agent revoke starts its final drain.
use std::cell::RefCell;

use axum::{
    body::{Body, HttpBody as _},
    extract::Request,
    http::header::CONTENT_LENGTH,
    middleware::Next,
    response::{IntoResponse, Response},
};
use chrono::{DateTime, NaiveDateTime, Utc};
use serde::Serialize;
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    models::EntitlementFeatures,
    AppState,
};

use super::agent_sync::{self, Phase};

fn check_scope(auth: &AgentAuth, scope: &'static str) -> Result<()> {
    if auth.scopes.iter().any(|granted| granted == scope) {
        Ok(())
    } else {
        Err(AppError::InsufficientScope(scope))
    }
}

/// Recheck a scope under the account lock (also used by composite reads).
pub(super) async fn require_scope(
    conn: &mut PgConnection,
    auth: &AgentAuth,
    scope: &'static str,
) -> Result<()> {
    check_scope(auth, scope)?;
    let found = sqlx::query_scalar!(
        "SELECT id FROM agent WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND $3 = ANY(scopes)",
        auth.id, auth.user_id, scope,
    ).fetch_optional(conn).await?;
    if found.is_none() {
        return Err(AppError::Unauthorized);
    }
    Ok(())
}

/// Optional read access on a write route still needs a live scope check
/// under the account lock before it can affect the response or semantics.
pub(super) async fn optional_scope(
    conn: &mut PgConnection,
    auth: &AgentAuth,
    scope: &'static str,
) -> Result<bool> {
    if !auth.scopes.iter().any(|granted| granted == scope) {
        return Ok(false);
    }
    require_scope(conn, auth, scope).await?;
    Ok(true)
}

pub(super) async fn begin(
    state: &AppState,
    auth: &AgentAuth,
    scope: &'static str,
) -> Result<(Transaction<'static, Postgres>, EntitlementFeatures)> {
    check_scope(auth, scope)?;
    let mut tx = state.pool.begin().await?;
    agent_sync::lock_account(&mut tx, auth.user_id).await?;
    require_scope(&mut tx, auth, scope).await?;
    let (features, _) = agent_sync::sync_features(&mut tx, auth.user_id).await?;
    if !features.agents {
        return Err(AppError::Forbidden);
    }
    if !features.sync {
        if agent_sync::state(&mut tx, auth.user_id).await?.phase != Phase::Active {
            return Err(AppError::ForbiddenBecause("agent_sync_required".into()));
        }
        if !features.dashboard {
            agent_sync::mark_mirror_writer(&mut tx, auth.user_id).await?;
        }
    }
    Ok((tx, features))
}

pub(super) async fn owned_workspace(
    conn: &mut PgConnection,
    user: Uuid,
    workspace: Option<Uuid>,
) -> Result<()> {
    if let Some(id) = workspace {
        sqlx::query_scalar!(
            "SELECT w.id FROM workspace w JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
             WHERE w.owner_id = $1 AND w.id = $2 AND w.deleted_at IS NULL FOR SHARE OF w",
            user, id,
        ).fetch_optional(conn).await?.ok_or(AppError::NotFound)?;
    }
    Ok(())
}

pub(super) async fn timezone(conn: &mut PgConnection, user: Uuid) -> Result<String> {
    Ok(sqlx::query_scalar!(
        r#"SELECT COALESCE(
                 (SELECT zone.name FROM user_setting u
                  JOIN pg_timezone_names zone ON zone.name = u.value #>> '{}'
                  WHERE u.user_id = $1 AND u.key = 'timezone' AND u.deleted_at IS NULL),
                 (SELECT zone.name FROM "user" a
                  JOIN pg_timezone_names zone ON zone.name = a.agent_timezone
                  WHERE a.id = $1),
                 'UTC') AS "timezone!""#,
        user,
    )
    .fetch_one(conn)
    .await?)
}

/// Now in the account's timezone: its synced `timezone` setting, else the
/// one learned when an agent was approved, else UTC.
pub(super) async fn local_now(conn: &mut PgConnection, user: Uuid) -> Result<NaiveDateTime> {
    let zone = timezone(&mut *conn, user).await?;
    Ok(sqlx::query_scalar!(
        r#"SELECT (clock_timestamp() AT TIME ZONE $1) AS "local_now!""#,
        zone,
    )
    .fetch_one(conn)
    .await?)
}

/// The approving browser's timezone, kept on the account as the fallback
/// for its "today" and its daily allowance (most accounts never sync a
/// `timezone` setting). Not a synced setting: device sync never carries it
/// and it isn't part of the agent mirror. It is reported as the zone of the
/// account's day (Today, meetings, and agent usage in `whoami`, metered
/// receipts and Settings). Only names Postgres knows are kept; the latest
/// approval wins.
pub(super) async fn remember_timezone(
    conn: &mut PgConnection,
    user: Uuid,
    zone: Option<&str>,
) -> Result<()> {
    let Some(zone) = zone.filter(|z| !z.is_empty() && z.len() <= 64) else {
        return Ok(());
    };
    sqlx::query!(
        r#"UPDATE "user" SET agent_timezone = zone.name
           FROM pg_timezone_names zone
           WHERE "user".id = $1 AND zone.name = $2"#,
        user,
        zone,
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// The account's agent changes in the current window. `limit` is None on
/// plans without a daily cap; `resets_at` is the window's end (the next
/// local midnight when no window is open yet).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AgentUsage {
    pub used: i32,
    pub limit: Option<i32>,
    pub resets_at: DateTime<Utc>,
    pub timezone: String,
}

tokio::task_local! {
    /// Set by `charge` during an agent request; `attach_usage` adds it to a
    /// successful response so the agent sees it without another call.
    static CHARGED: RefCell<Option<AgentUsage>>;
}

pub async fn attach_usage(request: Request, next: Next) -> Response {
    let (usage, response) = CHARGED
        .scope(RefCell::new(None), async {
            let response = next.run(request).await;
            (CHARGED.with(|cell| cell.borrow_mut().take()), response)
        })
        .await;
    let Some(usage) = usage else { return response };
    if !response.status().is_success() {
        return response;
    }
    // The write is already committed: never turn its response into an
    // error. A body of unknown or large size passes through as it is.
    let known = response.body().size_hint().upper();
    if known.is_none_or(|size| size > 16 << 20) {
        return response;
    }
    let (mut parts, body) = response.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, usize::MAX).await else {
        return AppError::Internal(anyhow::anyhow!("agent response body failed")).into_response();
    };
    let Ok(serde_json::Value::Object(mut map)) = serde_json::from_slice(&bytes) else {
        return Response::from_parts(parts, Body::from(bytes));
    };
    map.insert("usage".into(), serde_json::json!(usage));
    let bytes = serde_json::to_vec(&map).unwrap_or_default();
    parts.headers.remove(CONTENT_LENGTH);
    Response::from_parts(parts, Body::from(bytes))
}

/// Read-only: the open window, or the empty one a charge would open now
/// (it ends at the next local midnight after the last counted date). Uses
/// the same rules as `charge_at`, including legacy rows without `resets_at`.
pub(super) async fn usage(
    conn: &mut PgConnection,
    user: Uuid,
    daily_limit: Option<i32>,
) -> Result<AgentUsage> {
    let at: DateTime<Utc> = sqlx::query_scalar!(r#"SELECT clock_timestamp() AS "now!""#)
        .fetch_one(&mut *conn)
        .await?;
    usage_at(conn, user, daily_limit, at).await
}

pub(super) async fn usage_at(
    conn: &mut PgConnection,
    user: Uuid,
    daily_limit: Option<i32>,
    at: DateTime<Utc>,
) -> Result<AgentUsage> {
    let zone = timezone(&mut *conn, user).await?;
    let row = sqlx::query!(
        r#"SELECT COALESCE(CASE WHEN w.ends > $3 THEN u.used END, 0) AS "used!",
                  CASE WHEN w.ends > $3 THEN w.ends
                       ELSE (GREATEST(t.today, COALESCE(u.day + 1, t.today)) + 1)::timestamp AT TIME ZONE $2
                  END AS "resets_at!"
           FROM (SELECT ($3::timestamptz AT TIME ZONE $2)::date AS today) t
           LEFT JOIN agent_daily_usage u ON u.user_id = $1
           LEFT JOIN LATERAL (SELECT COALESCE(u.resets_at, (u.day + 1)::timestamp AT TIME ZONE 'UTC') AS ends) w ON true"#,
        user,
        zone,
        at,
    )
    .fetch_one(conn)
    .await?;
    Ok(AgentUsage {
        used: row.used,
        limit: daily_limit,
        resets_at: row.resets_at,
        timezone: zone,
    })
}

/// Count successful writes/reports only. In the same transaction, an error
/// rolls back both the data change and any charge. Reads don't call this.
///
/// Each window ends at a local midnight of the account, fixed when the window
/// opens (`resets_at`), so the allowance renews at the user's midnight like
/// habits and a later timezone change can't move the reset. A new window
/// never reopens a date already counted: after a move to a zone behind, it
/// runs to the end of the next date instead of closing within the hour.
/// One instant decides everything: the clock read here, once, after the
/// caller's account lock (charges run at the end of the write), and the
/// upsert's row lock serializes concurrent charges.
///
/// Known edge: where DST repeats midnight (e.g. Atlantic/Azores in October),
/// Postgres resolves that local midnight to the later one, so that night the
/// allowance renews an hour late.
pub(super) async fn charge(
    conn: &mut PgConnection,
    user: Uuid,
    daily_limit: Option<i32>,
) -> Result<()> {
    // No limit (Pro) or none left: decided without the clock.
    match daily_limit {
        None => return Ok(()),
        Some(limit) if limit <= 0 => {
            return Err(AppError::DailyLimit(usage(conn, user, daily_limit).await?))
        }
        Some(_) => {}
    }
    let at: DateTime<Utc> = sqlx::query_scalar!(r#"SELECT clock_timestamp() AS "now!""#)
        .fetch_one(&mut *conn)
        .await?;
    charge_at(conn, user, daily_limit, at).await
}

/// `charge` at a given instant (tests pin it).
pub(super) async fn charge_at(
    conn: &mut PgConnection,
    user: Uuid,
    daily_limit: Option<i32>,
    at: DateTime<Utc>,
) -> Result<()> {
    let Some(limit) = daily_limit else {
        return Ok(());
    };
    if limit <= 0 {
        return Err(AppError::DailyLimit(
            usage_at(conn, user, daily_limit, at).await?,
        ));
    }
    let zone = timezone(&mut *conn, user).await?;
    // A NULL resets_at is a row from the previous release: its UTC day ends
    // at the next UTC midnight.
    let charged = sqlx::query!(
        r#"INSERT INTO agent_daily_usage AS u (user_id, day, used, resets_at)
           SELECT $1, today, 1, ((today + 1)::timestamp AT TIME ZONE $3)
           FROM (SELECT ($4::timestamptz AT TIME ZONE $3)::date AS today) t
           ON CONFLICT (user_id) DO UPDATE SET
              used = CASE WHEN $4 >= COALESCE(u.resets_at, (u.day + 1)::timestamp AT TIME ZONE 'UTC')
                          THEN 1 ELSE u.used + 1 END,
              day = CASE WHEN $4 >= COALESCE(u.resets_at, (u.day + 1)::timestamp AT TIME ZONE 'UTC')
                         THEN GREATEST(EXCLUDED.day, u.day + 1) ELSE u.day END,
              resets_at = CASE WHEN $4 >= COALESCE(u.resets_at, (u.day + 1)::timestamp AT TIME ZONE 'UTC')
                               THEN (GREATEST(EXCLUDED.day, u.day + 1) + 1)::timestamp AT TIME ZONE $3
                               ELSE COALESCE(u.resets_at, (u.day + 1)::timestamp AT TIME ZONE 'UTC') END
           WHERE $4 >= COALESCE(u.resets_at, (u.day + 1)::timestamp AT TIME ZONE 'UTC') OR u.used < $2
           RETURNING u.used, u.resets_at AS "resets_at!""#,
        user,
        limit,
        zone,
        at,
    )
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = charged else {
        return Err(AppError::DailyLimit(
            usage_at(conn, user, daily_limit, at).await?,
        ));
    };
    let charged = AgentUsage {
        used: row.used,
        limit: daily_limit,
        resets_at: row.resets_at,
        timezone: zone,
    };
    // Outside an agent request (direct tests) there is no response to
    // attach it to.
    let _ = CHARGED.try_with(|cell| *cell.borrow_mut() = Some(charged));
    Ok(())
}
