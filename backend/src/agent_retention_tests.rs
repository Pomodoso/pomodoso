use super::*;
use sqlx::PgPool;

async fn pool() -> PgPool {
    let url = std::env::var("DATABASE_URL").expect("disposable test database");
    let pool = PgPool::connect(&url).await.unwrap();
    let db: String = sqlx::query_scalar("SELECT current_database()")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        db.starts_with("pomodoso_mcp_e2e_"),
        "refusing to run against {db}"
    );
    sqlx::migrate!("./migrations").run(&pool).await.unwrap();
    pool
}

/// A Free account whose final download was confirmed 8 days ago (epoch-aware),
/// with a small limited-sync mirror: workspace, member, project, task, order,
/// habit, log and a setting, all written under the mirror marker.
async fn mirror_account(pool: &PgPool) -> (Uuid, Uuid) {
    let user = Uuid::new_v4();
    let ws = Uuid::new_v4();
    let task = Uuid::new_v4();
    let habit = Uuid::new_v4();
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("INSERT INTO \"user\" (id, email, name) VALUES ($1, $2, 'Fixture')")
        .bind(user)
        .bind(format!("{user}@example.test"))
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("INSERT INTO subscription (user_id, plan, status) VALUES ($1, 'free', 'active')")
        .bind(user)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO agent_sync (user_id, agent_sync_device_id, drain_until, drained_at, drain_receipt, drain_recovery_epoch)
         VALUES ($1, $1, now() + interval '22 days', now() - interval '8 days', $1, 0)",
    ).bind(user).execute(&mut *tx).await.unwrap();
    sqlx::query("SELECT set_config('pomodoso.agent_mirror_owner', $1, true)")
        .bind(user.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("INSERT INTO workspace (id, owner_id, name) VALUES ($1, $2, 'Mirror')")
        .bind(ws)
        .bind(user)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("INSERT INTO workspace_member (workspace_id, user_id) VALUES ($1, $2)")
        .bind(ws)
        .bind(user)
        .execute(&mut *tx)
        .await
        .unwrap();
    let project = Uuid::new_v4();
    sqlx::query("INSERT INTO project (id, workspace_id, name) VALUES ($1, $2, 'P')")
        .bind(project)
        .bind(ws)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("INSERT INTO task (id, workspace_id, title, project_id) VALUES ($1, $2, 'T', $3)")
        .bind(task)
        .bind(ws)
        .bind(project)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO task_order (workspace_id, today_ids) VALUES ($1, jsonb_build_array($2::text))",
    )
    .bind(ws)
    .bind(task.to_string())
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("INSERT INTO habit (id, user_id, name) VALUES ($1, $2, 'H')")
        .bind(habit)
        .bind(user)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("INSERT INTO habit_log (id, habit_id, user_id, date, value) VALUES ($1, $2, $3, CURRENT_DATE, 1)")
        .bind(Uuid::new_v4()).bind(habit).bind(user).execute(&mut *tx).await.unwrap();
    sqlx::query("INSERT INTO user_setting (user_id, key, value) VALUES ($1, 'fixture', '1')")
        .bind(user)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    (user, ws)
}

async fn mirror_rows(pool: &PgPool, user: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM agent_mirror_rows WHERE user_id = $1")
        .bind(user)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn epoch(pool: &PgPool, user: Uuid) -> i32 {
    sqlx::query_scalar("SELECT sync_epoch FROM agent_sync WHERE user_id = $1")
        .bind(user)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires a migrated disposable PostgreSQL database"]
async fn retire_free_agent_mirror_guards_and_erases() {
    let pool = pool().await;

    // Dry run: eligible, nothing changes.
    let (user, _) = mirror_account(&pool).await;
    assert_eq!(mirror_rows(&pool, user).await, 8);
    assert_eq!(
        retire_free_agent_mirror(&pool, user, false).await.unwrap(),
        RetireOutcome::Eligible { rows: 8 }
    );
    assert_eq!(mirror_rows(&pool, user).await, 8);
    assert_eq!(epoch(&pool, user).await, 0);

    // Execute: the mirror is gone and the epoch moved, in one transaction.
    // The account, subscription and agent_sync rows stay.
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Erased {
            rows: 8,
            sync_epoch: 1
        }
    );
    assert_eq!(mirror_rows(&pool, user).await, 0);
    let kept: (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM \"user\" WHERE id = $1), (SELECT count(*) FROM subscription WHERE user_id = $1)",
    ).bind(user).fetch_one(&pool).await.unwrap();
    assert_eq!(kept, (1, 1));
    // Idempotent: the old proof no longer matches the new epoch.
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Held("epoch_recovery_unproven".into())
    );

    // Within the 7-day window after confirmation: kept.
    let (user, _) = mirror_account(&pool).await;
    sqlx::query("UPDATE agent_sync SET drained_at = now() - interval '6 days' WHERE user_id = $1")
        .bind(user)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Held("retention_open".into())
    );
    assert_eq!(mirror_rows(&pool, user).await, 8);

    // A first-party write (no mirror marker) clears provenance: kept.
    let (user, _) = mirror_account(&pool).await;
    sqlx::query("UPDATE habit SET name = 'Edited on the web' WHERE user_id = $1")
        .bind(user)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Held("ownership_unproven".into())
    );
    assert_eq!(mirror_rows(&pool, user).await, 8);

    // Another account's Today list points at this account's task: kept.
    let (user, _) = mirror_account(&pool).await;
    let (other, other_ws) = mirror_account(&pool).await;
    let task: Uuid = sqlx::query_scalar(
        "SELECT t.id FROM task t JOIN workspace w ON w.id = t.workspace_id WHERE w.owner_id = $1",
    )
    .bind(user)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE task_order SET today_ids = jsonb_build_array($2::text) WHERE workspace_id = $1",
    )
    .bind(other_ws)
    .bind(task.to_string())
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Held("foreign_reference".into())
    );
    assert_eq!(mirror_rows(&pool, user).await, 8);
    let _ = other;

    // An agent that is still connected: kept.
    let (user, _) = mirror_account(&pool).await;
    sqlx::query("INSERT INTO agent (id, user_id, name, token_hash, scopes) VALUES ($1, $2, 'Still connected', $3, ARRAY['tasks:read'])")
        .bind(Uuid::new_v4())
        .bind(user)
        .bind(Uuid::new_v4().as_bytes().repeat(2))
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Held("active_grant".into())
    );
    assert_eq!(mirror_rows(&pool, user).await, 8);

    // A paid plan: kept.
    let (user, _) = mirror_account(&pool).await;
    sqlx::query("UPDATE subscription SET plan = 'pro' WHERE user_id = $1")
        .bind(user)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Held("full_sync_or_dashboard".into())
    );

    // A sync or agent request holding the account lock: give up, don't wait.
    let (user, _) = mirror_account(&pool).await;
    let mut held = pool.begin().await.unwrap();
    sqlx::query("SELECT 1 FROM \"user\" WHERE id = $1 FOR NO KEY UPDATE")
        .bind(user)
        .execute(&mut *held)
        .await
        .unwrap();
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Busy
    );
    held.rollback().await.unwrap();
    assert_eq!(mirror_rows(&pool, user).await, 8);

    // A lock held on a later row (here agent_sync) times out after 2 s and
    // also reports Busy, with nothing changed.
    let (user, _) = mirror_account(&pool).await;
    let mut held = pool.begin().await.unwrap();
    sqlx::query("SELECT 1 FROM agent_sync WHERE user_id = $1 FOR UPDATE")
        .bind(user)
        .execute(&mut *held)
        .await
        .unwrap();
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Busy
    );
    held.rollback().await.unwrap();
    assert_eq!(mirror_rows(&pool, user).await, 8);
    assert_eq!(epoch(&pool, user).await, 0);

    // Shared workspace (another member in this account's workspace): kept.
    let (user, ws) = mirror_account(&pool).await;
    let (stranger, _) = mirror_account(&pool).await;
    sqlx::query("INSERT INTO workspace_member (workspace_id, user_id) VALUES ($1, $2)")
        .bind(ws)
        .bind(stranger)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Held("shared_workspace".into())
    );

    // A legacy habit with no owner inside this account's workspace: kept
    // (deleting the workspace would cascade into a row we can't attribute).
    let (user, ws) = mirror_account(&pool).await;
    sqlx::query("INSERT INTO habit (id, workspace_id, name) VALUES ($1, $2, 'Legacy')")
        .bind(Uuid::new_v4())
        .bind(ws)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Held("foreign_reference".into())
    );

    // Erasing one account leaves every other account's rows exactly as they were.
    let (user, _) = mirror_account(&pool).await;
    let (neighbour, _) = mirror_account(&pool).await;
    let everyone_else = || async {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM agent_mirror_rows WHERE user_id <> $1")
            .bind(user)
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    let before = everyone_else().await;
    assert!(matches!(
        retire_free_agent_mirror(&pool, user, true).await.unwrap(),
        RetireOutcome::Erased { rows: 8, .. }
    ));
    assert_eq!(everyone_else().await, before);
    assert_eq!(mirror_rows(&pool, neighbour).await, 8);

    // A first-party write that lands between the final check and the deletes
    // (on a row the erasure doesn't lock) makes the counts disagree: roll back.
    let (user, _) = mirror_account(&pool).await;
    let writer = pool.clone();
    let outcome = retire(&pool, user, true, || async move {
        sqlx::query("UPDATE user_setting SET value = '2' WHERE user_id = $1")
            .bind(user)
            .execute(&writer)
            .await
            .unwrap();
    })
    .await
    .unwrap();
    assert_eq!(
        outcome,
        RetireOutcome::Held("changed_during_erasure".into())
    );
    assert_eq!(mirror_rows(&pool, user).await, 8);
    assert_eq!(epoch(&pool, user).await, 0);

    // A new row for the account written during the erasure waits for it
    // (KEY SHARE on the user vs FOR UPDATE), then lands as a first-party row
    // after the commit, outside the erased mirror.
    let (user, _) = mirror_account(&pool).await;
    let inserter = pool.clone();
    let watcher = pool.clone();
    let late = Uuid::new_v4();
    let insert = std::sync::Arc::new(tokio::sync::Mutex::new(None));
    let slot = insert.clone();
    let outcome = retire(&pool, user, true, || async move {
        let handle = tokio::spawn(async move {
            sqlx::query("INSERT INTO habit (id, user_id, name) VALUES ($1, $2, 'Late')")
                .bind(late).bind(user).execute(&inserter).await.unwrap();
        });
        *slot.lock().await = Some(handle);
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let waiting: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'INSERT INTO habit%')",
                ).fetch_one(&watcher).await.unwrap();
                if waiting { break; }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }).await.expect("a new row for the account must wait for the erasure");
    }).await.unwrap();
    assert!(matches!(
        outcome,
        RetireOutcome::Erased {
            rows: 8,
            sync_epoch: 1
        }
    ));
    insert.lock().await.take().unwrap().await.unwrap();
    let mirrored: bool = sqlx::query_scalar("SELECT agent_mirror FROM habit WHERE id = $1")
        .bind(late)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(!mirrored);
}
