//! Authorization and quota for data-bearing agent tools. Use one transaction
//! for the account lock, grant recheck, and mutation/usage charge. In particular
//! no write can slip through after the last-agent revoke starts its final drain.
use chrono::{DateTime, NaiveDateTime, Utc};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::agent_auth::AgentAuth,
    models::EntitlementFeatures,
    AppState,
};

use super::agent_sync::{self, Phase};

/// Recheck a scope under the account lock (also used by composite reads).
pub(super) async fn require_scope(
    conn: &mut PgConnection,
    auth: &AgentAuth,
    scope: &str,
) -> Result<()> {
    if !auth.scopes.iter().any(|granted| granted == scope) {
        return Err(AppError::ForbiddenBecause("insufficient_scope".into()));
    }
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
    scope: &str,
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
    scope: &str,
) -> Result<(Transaction<'static, Postgres>, EntitlementFeatures)> {
    if !auth.scopes.iter().any(|granted| granted == scope) {
        return Err(AppError::ForbiddenBecause("insufficient_scope".into()));
    }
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
/// `timezone` setting). Not a synced setting: it never reaches clients and
/// isn't part of the agent mirror. Only names Postgres knows are kept; the
/// latest approval wins.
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
            return Err(AppError::TooManyRequests("agent_daily_limit".into()))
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
        return Err(AppError::TooManyRequests("agent_daily_limit".into()));
    }
    let zone = timezone(&mut *conn, user).await?;
    // A NULL resets_at is a row from the previous release: its UTC day ends
    // at the next UTC midnight.
    let result = sqlx::query!(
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
           WHERE $4 >= COALESCE(u.resets_at, (u.day + 1)::timestamp AT TIME ZONE 'UTC') OR u.used < $2"#,
        user,
        limit,
        zone,
        at,
    )
    .execute(conn)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::TooManyRequests("agent_daily_limit".into()));
    }
    Ok(())
}
