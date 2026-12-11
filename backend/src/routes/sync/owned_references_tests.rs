use super::*;
use chrono::Utc;
use serde_json::json;
use uuid::Uuid;

fn entity(id: Uuid, table: &str, data: Value) -> SyncEntity {
    SyncEntity {
        id: id.to_string(),
        table: table.into(),
        data,
        updated_at: Utc::now(),
        deleted_at: None,
    }
}

#[tokio::test]
#[ignore = "requires a migrated disposable PostgreSQL database"]
async fn sync_owned_references() {
    let url = std::env::var("DATABASE_URL").expect("disposable test database");
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let db: String = sqlx::query_scalar("SELECT current_database()")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(db.starts_with("pomodoso_mcp_e2e_"));
    let mut tx = pool.begin().await.unwrap();
    let (a, b, aw, bw, ah, bh, ap, bp, at, bt) = (
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
    );
    for (user, ws, habit, project, task) in [(a, aw, ah, ap, at), (b, bw, bh, bp, bt)] {
        sqlx::query("INSERT INTO \"user\" (id,email,name) VALUES ($1,$2,'Fixture')")
            .bind(user)
            .bind(format!("{user}@example.test"))
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspace (id,owner_id,name) VALUES ($1,$2,'Fixture')")
            .bind(ws)
            .bind(user)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("INSERT INTO project (id,workspace_id,name) VALUES ($1,$2,'Fixture')")
            .bind(project)
            .bind(ws)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("INSERT INTO task (id,workspace_id,title) VALUES ($1,$2,'Fixture')")
            .bind(task)
            .bind(ws)
            .execute(&mut *tx)
            .await
            .unwrap();
        // Legacy workspace link is preserved only when it belongs to the habit owner.
        push_habit(
            &mut tx,
            user,
            &entity(habit, "habit", json!({"name":"Fixture","workspace_id":aw})),
        )
        .await
        .unwrap();
    }
    let links: Vec<Option<Uuid>> = sqlx::query_scalar(
        "SELECT workspace_id FROM habit WHERE id IN ($1,$2) ORDER BY (id = $1) DESC",
    )
    .bind(ah)
    .bind(bh)
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(links, [Some(aw), None]);
    for (id, habit) in [(Uuid::new_v4(), ah), (Uuid::new_v4(), bh)] {
        push_habit_log(
            &mut tx,
            a,
            &entity(
                id,
                "habit_log",
                json!({"habit_id":habit,"date":"2025-01-02","value":1}),
            ),
        )
        .await
        .unwrap();
    }
    let logs: Vec<Uuid> = sqlx::query_scalar("SELECT habit_id FROM habit_log WHERE user_id = $1")
        .bind(a)
        .fetch_all(&mut *tx)
        .await
        .unwrap();
    assert_eq!(logs, [ah]);
    let award = Uuid::new_v4();
    push_achievement(
        &mut tx,
        a,
        &entity(
            award,
            "achievement",
            json!({"habit_id":bh,"earned_on":"2025-01-02","kind":"streak_7"}),
        ),
    )
    .await
    .unwrap();
    let target: Option<Uuid> =
        sqlx::query_scalar("SELECT habit_id FROM achievement WHERE user_id=$1 AND id=$2")
            .bind(a)
            .bind(award)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert!(target.is_none());
    let child = Uuid::new_v4();
    for (project, parent) in [
        (bp, at),
        (ap, bt),
        (Uuid::new_v4(), at),
        (ap, Uuid::new_v4()),
    ] {
        push_task(
            &mut tx,
            aw,
            &[aw],
            &entity(
                child,
                "task",
                json!({"title":"Inaccessible relation","project_id":project,"parent_id":parent}),
            ),
        )
        .await
        .unwrap();
        let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM task WHERE id=$1)")
            .bind(child)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert!(!exists);
    }
    push_task(
        &mut tx,
        aw,
        &[aw],
        &entity(
            child,
            "task",
            json!({"title":"Owned relation","project_id":ap,"parent_id":at}),
        ),
    )
    .await
    .unwrap();
    let saved: (Option<Uuid>, Option<Uuid>) =
        sqlx::query_as("SELECT project_id,parent_id FROM task WHERE id=$1")
            .bind(child)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(saved, (Some(ap), Some(at)));
    tx.rollback().await.unwrap();
}
