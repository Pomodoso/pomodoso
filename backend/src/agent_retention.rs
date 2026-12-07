//! Retiring a Free account's agent-sync server copy (mcp/ops/mirror-retention.md).
//!
//! The one place outside account deletion that hard-deletes content
//! (AGENTS.md rule 4). Operator-run: nothing schedules it. Each call handles
//! one account in one transaction and rolls back unless every check passes.

use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

#[derive(Debug, PartialEq, Eq)]
pub enum RetireOutcome {
    /// The first reason the copy must be kept (see agent_mirror_retention_hold).
    Held(String),
    /// Another request holds the account (sync, agent, pairing, deletion), or
    /// a lock wait timed out or deadlocked. Try again later.
    Busy,
    /// A check or delete ran past the statement timeout; nothing changed.
    TimedOut,
    /// Every check passed; nothing was deleted (dry run).
    Eligible {
        rows: i64,
    },
    Erased {
        rows: i64,
        sync_epoch: i32,
    },
}

/// Children before parents, so no CASCADE deletes a row we haven't counted.
/// Table names are compile-time constants, so these statements are built with
/// `format!` rather than `query!`; the ignored integration test (run in CI)
/// executes every one of them against the real schema.
/// Every statement also requires `agent_mirror`, so a row a first-party writer
/// touched after the check can't be deleted (the count check then rolls back).
const USER_SCOPED: &[&str] = &[
    "plugin_record",
    "plugin",
    "achievement",
    "habit_log",
    "habit",
    "user_setting",
    "detection_rule",
    "device",
];
const WORKSPACE_SCOPED: &[&str] = &[
    "pomodoro_session",
    "meeting",
    "task_order",
    "task",
    "project",
    "workspace_member",
];

pub async fn retire_free_agent_mirror(
    pool: &PgPool,
    user: Uuid,
    execute: bool,
) -> anyhow::Result<RetireOutcome> {
    retire(pool, user, execute, || async {}).await
}

/// A lock wait that timed out or a deadlock means "someone else is using this
/// account right now": give up cleanly and try another time.
fn busy(error: &sqlx::Error) -> bool {
    matches!(error, sqlx::Error::Database(e)
        if matches!(e.code().as_deref(), Some("55P03" | "40P01")))
}

fn timed_out(error: &sqlx::Error) -> bool {
    matches!(error, sqlx::Error::Database(e) if e.code().as_deref() == Some("57014"))
}

/// `before_delete` lets tests run another session between the final check and
/// the deletes; production passes a no-op.
async fn retire<F, Fut>(
    pool: &PgPool,
    user: Uuid,
    execute: bool,
    before_delete: F,
) -> anyhow::Result<RetireOutcome>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    match retire_in_tx(pool, user, execute, before_delete).await {
        Err(e) if e.downcast_ref::<sqlx::Error>().is_some_and(busy) => Ok(RetireOutcome::Busy),
        Err(e) if e.downcast_ref::<sqlx::Error>().is_some_and(timed_out) => {
            Ok(RetireOutcome::TimedOut)
        }
        other => other,
    }
}

async fn retire_in_tx<F, Fut>(
    pool: &PgPool,
    user: Uuid,
    execute: bool,
    before_delete: F,
) -> anyhow::Result<RetireOutcome>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let mut tx = pool.begin().await?;
    // Freshness depends on each statement seeing commits made while we waited.
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        .execute(&mut *tx)
        .await?;
    // While this holds the account, the user's own requests queue behind it:
    // never wait long for anything else, and bound the checks themselves.
    sqlx::query("SET LOCAL lock_timeout = '2s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout = '30s'")
        .execute(&mut *tx)
        .await?;
    // FOR UPDATE conflicts with lock_account (FOR NO KEY UPDATE: sync, agent
    // tools, pairing/OAuth, drain ACK) and with every new row that references
    // the user (KEY SHARE). NOWAIT: never queue behind account deletion.
    let locked = sqlx::query("SELECT 1 FROM \"user\" WHERE id = $1 FOR UPDATE NOWAIT")
        .bind(user)
        .fetch_optional(&mut *tx)
        .await;
    match locked {
        Err(e) if busy(&e) => return Ok(RetireOutcome::Busy),
        Err(e) => return Err(e.into()),
        Ok(None) => return Ok(RetireOutcome::Held("no_account".into())),
        Ok(Some(_)) => {}
    }
    // Billing/IAP/override can't change the plan, nor a re-pair the drain
    // state, until this commits or rolls back.
    sqlx::query("SELECT 1 FROM subscription WHERE user_id = $1 FOR SHARE")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT 1 FROM agent_sync WHERE user_id = $1 FOR UPDATE")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    // Rows another account could point at with a FK: lock them so no new FK
    // reference can appear after the check below. References without a FK
    // (other accounts' order lists, pomodoro_session.task_id,
    // meeting.project_id) aren't blocked by locks; one written after the
    // check just names an id that no longer exists. Nothing of theirs is
    // changed or deleted.
    sqlx::query("SELECT 1 FROM workspace w WHERE w.owner_id = $1 FOR UPDATE;")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    for table in ["task", "project"] {
        sqlx::query(&format!(
            "SELECT 1 FROM {table} WHERE workspace_id IN (SELECT id FROM workspace WHERE owner_id = $1) FOR UPDATE"
        )).bind(user).execute(&mut *tx).await?;
    }
    sqlx::query("SELECT 1 FROM habit WHERE user_id = $1 FOR UPDATE")
        .bind(user)
        .execute(&mut *tx)
        .await?;

    let hold: String = sqlx::query_scalar("SELECT agent_mirror_retention_hold($1)")
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
    if hold != "provenance_confirmed" {
        return Ok(RetireOutcome::Held(hold));
    }
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM agent_mirror_rows WHERE user_id = $1")
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
    if !execute {
        return Ok(RetireOutcome::Eligible { rows });
    }

    before_delete().await;
    // Any FK action fired by these deletes is attributed to this account's
    // mirror, so provenance triggers don't strip it mid-erasure.
    sqlx::query("SELECT set_config('pomodoso.agent_mirror_owner', $1, true)")
        .bind(user.to_string())
        .execute(&mut *tx)
        .await?;
    let deleted = erase(&mut tx, user).await?;
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM agent_mirror_rows WHERE user_id = $1")
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
    if deleted != rows || left != 0 {
        // Something changed between the check and the delete: keep everything.
        tx.rollback().await?;
        return Ok(RetireOutcome::Held("changed_during_erasure".into()));
    }
    // Same transaction: a device that reconnects sees the new epoch, clears
    // its sync metadata and re-uploads its local copy instead of trusting
    // cursors into rows that no longer exist.
    let sync_epoch: i32 = sqlx::query_scalar(
        "UPDATE agent_sync SET sync_epoch = sync_epoch + 1 WHERE user_id = $1 RETURNING sync_epoch",
    )
    .bind(user)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(RetireOutcome::Erased { rows, sync_epoch })
}

async fn erase(tx: &mut Transaction<'_, Postgres>, user: Uuid) -> anyhow::Result<i64> {
    let mut deleted = 0i64;
    for table in USER_SCOPED {
        deleted += sqlx::query(&format!(
            "DELETE FROM {table} WHERE user_id = $1 AND agent_mirror"
        ))
        .bind(user)
        .execute(&mut **tx)
        .await?
        .rows_affected() as i64;
    }
    for table in WORKSPACE_SCOPED {
        deleted += sqlx::query(&format!(
            "DELETE FROM {table} WHERE agent_mirror AND workspace_id IN (SELECT id FROM workspace WHERE owner_id = $1)"
        ))
        .bind(user)
        .execute(&mut **tx)
        .await?
        .rows_affected() as i64;
    }
    deleted += sqlx::query("DELETE FROM workspace WHERE owner_id = $1 AND agent_mirror")
        .bind(user)
        .execute(&mut **tx)
        .await?
        .rows_affected() as i64;
    Ok(deleted)
}

#[cfg(test)]
#[path = "agent_retention_tests.rs"]
mod tests;

#[cfg(test)]
mod outcome_tests {
    use super::*;

    #[derive(Debug)]
    struct Code(&'static str);
    impl std::fmt::Display for Code {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str(self.0)
        }
    }
    impl std::error::Error for Code {}
    impl sqlx::error::DatabaseError for Code {
        fn message(&self) -> &str {
            self.0
        }
        fn code(&self) -> Option<std::borrow::Cow<'_, str>> {
            Some(self.0.into())
        }
        fn as_error(&self) -> &(dyn std::error::Error + Send + Sync + 'static) {
            self
        }
        fn as_error_mut(&mut self) -> &mut (dyn std::error::Error + Send + Sync + 'static) {
            self
        }
        fn into_error(self: Box<Self>) -> Box<dyn std::error::Error + Send + Sync + 'static> {
            self
        }
        fn kind(&self) -> sqlx::error::ErrorKind {
            sqlx::error::ErrorKind::Other
        }
    }

    #[test]
    fn lock_waits_are_busy_and_statement_timeouts_are_reported() {
        let error = |code| sqlx::Error::Database(Box::new(Code(code)));
        assert!(busy(&error("55P03")) && busy(&error("40P01")));
        assert!(!busy(&error("57014")) && timed_out(&error("57014")));
        assert!(!busy(&error("23505")) && !timed_out(&error("23505")));
    }
}
