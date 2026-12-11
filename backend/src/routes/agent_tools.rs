//! Authorization and quota for data-bearing agent tools. Use one transaction
//! for the account lock, grant recheck, and mutation/usage charge. In particular
//! no write can slip through after the last-agent revoke starts its final drain.
use chrono::NaiveDateTime;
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
        r#"SELECT COALESCE((SELECT zone.name FROM user_setting u
                 JOIN pg_timezone_names zone ON zone.name = u.value #>> '{}'
                 WHERE u.user_id = $1 AND u.key = 'timezone' AND u.deleted_at IS NULL), 'UTC') AS "timezone!""#,
        user,
    ).fetch_one(conn).await?)
}

pub(super) async fn local_now(conn: &mut PgConnection, user: Uuid) -> Result<NaiveDateTime> {
    Ok(sqlx::query_scalar!(
        r#"SELECT (clock_timestamp() AT TIME ZONE COALESCE((
                 SELECT zone.name FROM user_setting u
                 JOIN pg_timezone_names zone ON zone.name = u.value #>> '{}'
                 WHERE u.user_id = $1 AND u.key = 'timezone' AND u.deleted_at IS NULL
               ), 'UTC')) AS "local_now!""#,
        user,
    )
    .fetch_one(conn)
    .await?)
}

/// The browser's timezone, saved as the account's when it has none yet, so
/// an agent's "today" and its daily allowance follow the user's midnight
/// instead of UTC's. Clients that sync set the real value; this one is dated
/// at the epoch so any of theirs wins (LWW), and only names Postgres knows
/// are kept. Called when the user approves an agent in the browser.
pub(super) async fn remember_timezone(
    conn: &mut PgConnection,
    user: Uuid,
    zone: Option<&str>,
) -> Result<()> {
    let Some(zone) = zone.filter(|z| !z.is_empty() && z.len() <= 64) else {
        return Ok(());
    };
    sqlx::query!(
        r#"INSERT INTO user_setting (user_id, key, value, updated_at)
           SELECT $1, 'timezone', to_jsonb(zone.name), 'epoch'::timestamptz
           FROM pg_timezone_names zone WHERE zone.name = $2
           ON CONFLICT (user_id, key) DO NOTHING"#,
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
/// The day is the account's own (its `timezone` setting, else UTC), so the
/// allowance renews at the user's midnight, like habits. It never moves
/// backwards: if the timezone changes to one behind, the calls keep counting
/// against the later day until the clock reaches it, so switching zones can't
/// reset the count.
pub(super) async fn charge(
    conn: &mut PgConnection,
    user: Uuid,
    daily_limit: Option<i32>,
) -> Result<()> {
    let Some(limit) = daily_limit else {
        return Ok(());
    };
    if limit <= 0 {
        return Err(AppError::TooManyRequests("agent_daily_limit".into()));
    }
    let today = local_now(&mut *conn, user).await?.date();
    let result = sqlx::query!(
        "INSERT INTO agent_daily_usage (user_id, day, used)
         VALUES ($1, $3, 1)
         ON CONFLICT (user_id) DO UPDATE SET
            day = GREATEST(agent_daily_usage.day, EXCLUDED.day),
            used = CASE WHEN agent_daily_usage.day < EXCLUDED.day THEN 1 ELSE agent_daily_usage.used + 1 END
         WHERE agent_daily_usage.day < EXCLUDED.day OR agent_daily_usage.used < $2",
        user,
        limit,
        today,
    )
    .execute(conn)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::TooManyRequests("agent_daily_limit".into()));
    }
    Ok(())
}
