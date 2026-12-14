use axum_test::TestServer;
use serde_json::{json, Value};

use super::*;

pub(super) async fn check_task_links(
    server: &TestServer,
    pool: &sqlx::PgPool,
    user: Uuid,
    human: &str,
    foreign_task: Uuid,
) {
    // Give the Pro fixture a finite allowance so we can detect a double charge.
    sqlx::query("UPDATE subscription SET feature_overrides = '{\"agent_uses_per_day\":100}' WHERE user_id = $1")
        .bind(user).execute(pool).await.unwrap();
    let mut grants = Vec::new();
    for scopes in [
        vec!["tasks:read", "tasks:write"],
        vec!["tasks:read"],
        vec!["tasks:write"],
    ] {
        let token = format!("pmd_{}", secret());
        sqlx::query("INSERT INTO agent (id, user_id, name, token_hash, scopes) VALUES ($1,$2,'Link fixture',$3,$4)")
            .bind(Uuid::new_v4()).bind(user).bind(hash(&token)).bind(scopes).execute(pool).await.unwrap();
        grants.push(format!("Bearer {token}"));
    }
    let (both, read, write) = (&grants[0], &grants[1], &grants[2]);
    let ws = Uuid::new_v4();
    let task = Uuid::new_v4();
    let path = format!("/agent/v1/tasks/{task}");
    let links = format!("{path}/links");
    let legacy_url = " mailto:intake@example.com ";
    let original = json!({
        "table": "task", "id": task, "updated_at": Utc::now() - chrono::Duration::minutes(1),
        "data": {"workspace_id": ws, "title": "Review intake form", "ticket_id": "Old reference", "notes": "Legacy context", "extra": {
            "links": [{"url": "https://example.com/doc", "label": "Document"}, {"url": legacy_url, "label": "Email"}],
            "noteEntries": [{"id": Uuid::new_v4(), "content": "Waiting for approval", "createdAt": Utc::now()}],
            "description": "Check required fields", "unknownClientField": {"preserve": true}
        }}
    });
    let epoch = server
        .get("/sync/epoch")
        .add_header("authorization", human)
        .await;
    epoch.assert_status_ok();
    let epoch = epoch.json::<Value>()["sync_epoch"].to_string();
    let push = |body: Value| {
        server
            .post("/sync/push")
            .add_header("authorization", human)
            .add_header("x-pomodoso-sync-epoch", &epoch)
            .json(&body)
    };
    let initial_push = push(json!({"entities":[
        {"table":"workspace","id":ws,"data":{"name":"Link fixture"}}, original
    ]}))
    .await;
    initial_push.assert_status_ok();
    initial_push.assert_json(&json!({"accepted":2}));
    let before_pull = server
        .get("/sync/pull")
        .add_header("authorization", human)
        .add_header("x-pomodoso-sync-epoch", &epoch)
        .await;
    before_pull.assert_status_ok();
    let cursor = before_pull.json::<Value>()["server_time"]
        .as_str()
        .unwrap()
        .replace('+', "%2B");
    let get = || server.get(&path).add_header("authorization", read);
    let before = get().await;
    before.assert_status_ok();
    let before = before.json::<Value>();
    assert_eq!(before["extra"], original["data"]["extra"]);
    server
        .get(&path)
        .add_header("authorization", write)
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let url = "https://example.com/tickets/EMP-3543";
    let input = json!({"url":format!(" {url} "),"label":" Ticket ","expected_updated_at":before["updated_at"]});
    let add = |token: &str, body: &Value| {
        server
            .post(&links)
            .add_header("authorization", token)
            .json(body)
    };
    let remove = |token: &str, body: &Value| {
        server
            .delete(&links)
            .add_header("authorization", token)
            .json(body)
    };
    for denied in [
        add(read, &input).await,
        remove(
            read,
            &json!({"url": url, "expected_updated_at": before["updated_at"]}),
        )
        .await,
    ] {
        denied.assert_status(StatusCode::FORBIDDEN);
        denied.assert_json(&json!({"error":"insufficient_scope","required_scope":"tasks:write"}));
    }
    for inaccessible in [foreign_task, Uuid::new_v4()] {
        let path = format!("/agent/v1/tasks/{inaccessible}/links");
        server
            .post(&path)
            .add_header("authorization", both)
            .json(&input)
            .await
            .assert_status_not_found();
        server
            .delete(&path)
            .add_header("authorization", both)
            .json(&json!({"url": url, "expected_updated_at": before["updated_at"]}))
            .await
            .assert_status_not_found();
    }
    for invalid in [
        "javascript:alert(1)",
        "data:text/html,test",
        "mailto:intake@example.com",
        "//example.com/doc",
        "https:///example.com",
        "https://user:pass@example.com/doc",
        "https://example.com/a\nb",
        "https://example.com\\doc",
    ] {
        let mut bad = input.clone();
        bad["url"] = json!(invalid);
        add(both, &bad).await.assert_status(StatusCode::BAD_REQUEST);
    }
    for missing in [
        add(both, &json!({"url":url})).await,
        remove(both, &json!({"url":url})).await,
    ] {
        missing.assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    }
    let other_link =
        json!({"url":"http://example.org/repo/pull/42","expected_updated_at":before["updated_at"]});
    let (a, b) = tokio::join!(add(both, &input), add(both, &input));
    let (written, retry) = if a.status_code() == StatusCode::CREATED {
        (a, b)
    } else {
        (b, a)
    };
    written.assert_status(StatusCode::CREATED);
    written.assert_header(CACHE_CONTROL, "no-store");
    let written = written.json::<Value>();
    assert_ne!(written["updated_at"], before["updated_at"]);
    retry.assert_status_ok();
    retry.assert_json(&json!({"id":task,"updated_at":written["updated_at"]}));
    for result in [add(write, &input).await, add(both, &other_link).await] {
        result.assert_status(StatusCode::CONFLICT);
        result.assert_json(&json!({"error":"task_changed"}));
    }
    let duplicate = add(
        both,
        &json!({"url":url,"label":"New label","expected_updated_at":before["updated_at"]}),
    )
    .await;
    duplicate.assert_status_ok();
    duplicate.assert_json(&json!({"id":task,"updated_at":written["updated_at"]}));
    let mut other_link = other_link;
    other_link["expected_updated_at"] = written["updated_at"].clone();
    let appended = add(write, &other_link).await;
    appended.assert_status(StatusCode::CREATED);
    let appended = appended.json::<Value>();
    assert_eq!(
        appended["usage"]["used"].as_i64().unwrap(),
        written["usage"]["used"].as_i64().unwrap() + 1
    );
    assert_eq!(
        appended,
        json!({"id":task,"updated_at":appended["updated_at"],"usage":appended["usage"]})
    );

    let second_pr = "https://example.org/repo/pull/43";
    let appended = {
        let response = add(
            write,
            &json!({"url":second_pr,"expected_updated_at":appended["updated_at"]}),
        )
        .await;
        response.assert_status(StatusCode::CREATED);
        response.json::<Value>()
    };
    let after_append = get().await.json::<Value>();
    assert_eq!(after_append["ticket_id"], "Old reference");
    assert_eq!(
        after_append["links"],
        json!([
            original["data"]["extra"]["links"][0], original["data"]["extra"]["links"][1],
            {"url":url,"label":"Ticket"},
            {"url":other_link["url"],"label":other_link["url"]},
            {"url":second_pr,"label":second_pr}
        ])
    );
    let stale = json!({"url":url,"expected_updated_at":written["updated_at"]});
    for token in [both, write] {
        let rejected = remove(token, &stale).await;
        rejected.assert_status(StatusCode::CONFLICT);
        rejected.assert_json(&json!({"error":"task_changed"}));
    }
    let removed = remove(
        write,
        &json!({"url":url,"expected_updated_at":appended["updated_at"]}),
    )
    .await;
    removed.assert_status_ok();
    let removed = removed.json::<Value>();
    assert_eq!(
        removed,
        json!({"id":task,"updated_at":removed["updated_at"],"usage":removed["usage"]})
    );
    assert_eq!(
        removed["usage"]["used"].as_i64().unwrap(),
        appended["usage"]["used"].as_i64().unwrap() + 1
    );
    assert_ne!(removed["updated_at"], appended["updated_at"]);
    let retry = remove(both, &stale).await;
    retry.assert_status_ok();
    retry.assert_json(&json!({"id":task,"updated_at":removed["updated_at"]}));
    remove(write, &stale)
        .await
        .assert_status(StatusCode::CONFLICT);
    let retry = remove(
        write,
        &json!({"url":url,"expected_updated_at":removed["updated_at"]}),
    )
    .await;
    retry.assert_status_ok();
    retry.assert_json(&json!({"id":task,"updated_at":removed["updated_at"]}));

    // Removal uses the precise stored text, without applying the append policy.
    let legacy_miss = remove(
        write,
        &json!({"url":legacy_url.trim(),"expected_updated_at":removed["updated_at"]}),
    )
    .await;
    legacy_miss.assert_status_ok();
    legacy_miss.assert_json(&json!({"id":task,"updated_at":removed["updated_at"]}));
    let legacy_removed = remove(
        write,
        &json!({"url":legacy_url,"expected_updated_at":removed["updated_at"]}),
    )
    .await;
    legacy_removed.assert_status_ok();
    let legacy_removed = legacy_removed.json::<Value>();
    assert_ne!(legacy_removed["updated_at"], removed["updated_at"]);
    assert_eq!(
        legacy_removed["usage"]["used"].as_i64().unwrap(),
        removed["usage"]["used"].as_i64().unwrap() + 1
    );
    assert_eq!(
        legacy_removed,
        json!({"id":task,"updated_at":legacy_removed["updated_at"],"usage":legacy_removed["usage"]})
    );

    let edit = |token: &str, body: Value| {
        server
            .patch(&path)
            .add_header("authorization", token)
            .json(&body)
    };
    let assignment =
        json!({"ticket_id":"  EMP-3543  ","expected_updated_at":legacy_removed["updated_at"]});
    edit(read, assignment.clone())
        .await
        .assert_status(StatusCode::FORBIDDEN);
    edit(
        both,
        json!({"ticket_id":"invalid\0text","expected_updated_at":legacy_removed["updated_at"]}),
    )
    .await
    .assert_status(StatusCode::BAD_REQUEST);
    let changed = edit(write, assignment.clone()).await;
    changed.assert_status_ok();
    let changed = changed.json::<Value>();
    assert_eq!(
        changed,
        json!({"id":task,"updated_at":changed["updated_at"],"usage":changed["usage"]})
    );
    assert_eq!(
        changed["usage"]["used"].as_i64().unwrap(),
        legacy_removed["usage"]["used"].as_i64().unwrap() + 1
    );
    let retry = edit(both, assignment.clone()).await;
    retry.assert_status_ok();
    assert_eq!(retry.json::<Value>()["updated_at"], changed["updated_at"]);
    edit(write, assignment)
        .await
        .assert_status(StatusCode::CONFLICT);
    edit(
        both,
        json!({"ticket_id":null,"expected_updated_at":legacy_removed["updated_at"]}),
    )
    .await
    .assert_status(StatusCode::CONFLICT);

    let usage: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
        .bind(user)
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(json!(usage), changed["usage"]["used"]);

    // Replaying the older snapshot cannot undo the ticket or link edits (row-level LWW).
    push(json!({"entities":[original]}))
        .await
        .assert_status_ok();
    let mut expected = original["data"]["extra"].clone();
    let expected_links = expected["links"].as_array_mut().unwrap();
    expected_links.remove(1);
    expected_links.push(json!({"url":other_link["url"],"label":other_link["url"]}));
    expected_links.push(json!({"url":second_pr,"label":second_pr}));
    let saved = get().await.json::<Value>();
    assert_eq!(saved["extra"], expected);
    assert_eq!(saved["notes"], original["data"]["notes"]);
    assert_eq!(saved["updated_at"], changed["updated_at"]);
    assert_eq!(saved["links"], expected["links"]);
    let project = check_task_project(
        server,
        pool,
        user,
        ws,
        task,
        foreign_task,
        [both, read, write],
    )
    .await;
    let saved = get().await.json::<Value>();
    assert_eq!(saved["project_id"], json!(project));
    assert_eq!(saved["ticket_id"], "EMP-3543"); // Other edits omitted ticket_id.
    let listed = server
        .get(&format!(
            "/agent/v1/tasks?workspace_id={ws}&project_id={project}&query=emp-3543"
        ))
        .add_header("authorization", read)
        .await;
    listed.assert_status_ok();
    assert_eq!(listed.json::<Value>()["tasks"], json!([saved]));
    server
        .post(&format!("{path}/placement"))
        .add_header("authorization", both)
        .json(&json!({"to":"today"}))
        .await
        .assert_status_ok();
    for view in ["today", "pending"] {
        let path = format!("/agent/v1/{view}?workspace_id={ws}");
        let response = server.get(&path).add_header("authorization", read).await;
        response.assert_status_ok();
        let row = &response.json::<Value>()["task_view"]["tasks"][0];
        assert_eq!(row["id"], json!(task));
        assert_eq!(row["project_id"], saved["project_id"]);
        assert_eq!(row["ticket_id"], "EMP-3543");
        assert_eq!(row["links"], saved["links"]);
        server
            .get(&path)
            .add_header("authorization", write)
            .await
            .assert_status(StatusCode::FORBIDDEN);
    }
    let pull = server
        .get(&format!("/sync/pull?since={cursor}"))
        .add_header("authorization", human)
        .add_header("x-pomodoso-sync-epoch", &epoch)
        .await;
    pull.assert_status_ok();
    let pull = pull.json::<Value>();
    let synced = pull["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["table"] == "task" && e["id"] == json!(task))
        .unwrap();
    assert_eq!(synced["data"]["extra"], expected);
    assert_eq!(synced["data"]["project_id"], json!(project));
    assert_eq!(synced["data"]["ticket_id"], "EMP-3543");

    let before_clear = get().await.json::<Value>();
    let cleared = edit(
        both,
        json!({"ticket_id":null,"expected_updated_at":before_clear["updated_at"]}),
    )
    .await;
    cleared.assert_status_ok();
    let cleared = cleared.json::<Value>();
    assert_eq!(cleared["ticket_id"], Value::Null);
    assert_eq!(cleared["extra"], expected);
    let blank = edit(
        write,
        json!({"ticket_id":"  \t ","expected_updated_at":cleared["updated_at"]}),
    )
    .await;
    blank.assert_status_ok();
    blank.assert_json(&json!({"id":task,"updated_at":cleared["updated_at"]}));
    let cursor = pull["server_time"].as_str().unwrap().replace('+', "%2B");
    let pull = server
        .get(&format!("/sync/pull?since={cursor}"))
        .add_header("authorization", human)
        .add_header("x-pomodoso-sync-epoch", &epoch)
        .await;
    pull.assert_status_ok();
    let pull = pull.json::<Value>();
    let synced = pull["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["table"] == "task" && e["id"] == json!(task))
        .unwrap();
    assert_eq!(synced["data"].get("ticket_id"), Some(&Value::Null));
}

async fn check_task_project(
    server: &TestServer,
    pool: &sqlx::PgPool,
    user: Uuid,
    ws: Uuid,
    task: Uuid,
    foreign_task: Uuid,
    [both, read, write]: [&str; 3],
) -> Uuid {
    let path = format!("/agent/v1/tasks/{task}");
    let create = |token: &str, body: Value| {
        server
            .post("/agent/v1/tasks")
            .add_header("authorization", token)
            .json(&body)
    };
    let edit = |token: &str, body: Value| {
        server
            .patch(&path)
            .add_header("authorization", token)
            .json(&body)
    };
    let foreign_ws: Uuid = sqlx::query_scalar("SELECT workspace_id FROM task WHERE id = $1")
        .bind(foreign_task)
        .fetch_one(pool)
        .await
        .unwrap();
    let owned_other_ws = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO workspace (id, owner_id, name) VALUES ($1,$2,'Other owned workspace')",
    )
    .bind(owned_other_ws)
    .bind(user)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO workspace_member (workspace_id, user_id) VALUES ($1,$2)")
        .bind(owned_other_ws)
        .bind(user)
        .execute(pool)
        .await
        .unwrap();
    let [project, create_project, deleted, foreign, wrong_workspace] =
        std::array::from_fn(|_| Uuid::new_v4());
    for (id, workspace) in [
        (project, ws),
        (create_project, ws),
        (deleted, ws),
        (foreign, foreign_ws),
        (wrong_workspace, owned_other_ws),
    ] {
        sqlx::query("INSERT INTO project (id, workspace_id, name, deleted_at) VALUES ($1,$2,'Project fixture', CASE WHEN $1 = $3 THEN now() END)")
            .bind(id).bind(workspace).bind(deleted).execute(pool).await.unwrap();
    }
    let before = server
        .get(&path)
        .add_header("authorization", read)
        .await
        .json::<Value>();
    let revision = &before["updated_at"];
    let mut not_found = None;
    for id in [Uuid::new_v4(), foreign, wrong_workspace, deleted] {
        for response in [create(both, json!({"id":Uuid::new_v4(),"workspace_id":ws,"title":"Invalid project","project_id":id})).await,
                         edit(both, json!({"project_id":id,"expected_updated_at":revision})).await] {
            response.assert_status_not_found();
            let missing = not_found.get_or_insert_with(|| response.json::<Value>());
            response.assert_json(missing);
        }
    }
    let created_id = Uuid::new_v4();
    let create_body = json!({"id":created_id,"workspace_id":ws,"title":"Assigned at creation","project_id":create_project,"ticket_id":"  External reference / 42  "});
    let created = create(write, create_body.clone()).await;
    created.assert_status(StatusCode::CREATED);
    let created = created.json::<Value>();
    assert_eq!(
        created,
        json!({"id":created_id,"updated_at":created["updated_at"],"usage":created["usage"]})
    );
    let created_task = server
        .get(&format!("/agent/v1/tasks/{created_id}"))
        .add_header("authorization", read)
        .await
        .json::<Value>();
    assert_eq!(created_task["project_id"], json!(create_project));
    assert_eq!(created_task["ticket_id"], "External reference / 42");
    assert_eq!(created_task["extra"], json!({}));
    sqlx::query("UPDATE project SET deleted_at = clock_timestamp() WHERE id = $1")
        .bind(create_project)
        .execute(pool)
        .await
        .unwrap();
    let mut replay_body = create_body.clone();
    replay_body["ticket_id"] = json!("A different ticket");
    let replay = create(write, replay_body).await;
    replay.assert_status_ok();
    replay.assert_json(&json!({"id":created_id,"updated_at":created["updated_at"]}));
    let usage: i32 = sqlx::query_scalar("SELECT used FROM agent_daily_usage WHERE user_id = $1")
        .bind(user)
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(json!(usage), created["usage"]["used"]);
    for (id, workspace) in [
        (created_id, owned_other_ws),
        (foreign_task, ws),
        (created_id, foreign_ws),
    ] {
        create(
            write,
            json!({"id":id,"workspace_id":workspace,"title":"Not a replay"}),
        )
        .await
        .assert_status_not_found();
    }
    let created_path = format!("/agent/v1/tasks/{created_id}");
    let changed = server
        .patch(&created_path)
        .add_header("authorization", write)
        .json(
            &json!({"title":"Edited after creation","expected_updated_at": created["updated_at"]}),
        )
        .await;
    changed.assert_status_ok();
    let denied = create(write, create_body.clone()).await;
    denied.assert_status(StatusCode::CONFLICT);
    denied.assert_json(&json!({"error":"task_changed"}));
    let replay = create(both, create_body.clone()).await;
    replay.assert_status_ok();
    let replay = replay.json::<Value>();
    assert_eq!(replay["title"], "Edited after creation");
    assert_eq!(replay["ticket_id"], "External reference / 42");
    sqlx::query("UPDATE task SET deleted_at = clock_timestamp() WHERE id = $1")
        .bind(created_id)
        .execute(pool)
        .await
        .unwrap();
    create(write, create_body).await.assert_status_not_found();

    let assignment = json!({"project_id":project,"expected_updated_at":revision});
    edit(read, assignment.clone())
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let assigned = edit(both, assignment.clone()).await;
    assigned.assert_status_ok();
    let assigned = assigned.json::<Value>();
    assert_eq!(assigned["project_id"], json!(project));
    edit(write, assignment)
        .await
        .assert_status(StatusCode::CONFLICT);
    edit(
        both,
        json!({"project_id":null,"expected_updated_at":revision}),
    )
    .await
    .assert_status(StatusCode::CONFLICT);
    let omitted = edit(
        both,
        json!({"title":"Review the intake form","expected_updated_at":assigned["updated_at"]}),
    )
    .await;
    omitted.assert_status_ok();
    let omitted = omitted.json::<Value>();
    assert_eq!(omitted["project_id"], json!(project));
    let cleared = edit(
        write,
        json!({"project_id":null,"expected_updated_at":omitted["updated_at"]}),
    )
    .await;
    cleared.assert_status_ok();
    let cleared = cleared.json::<Value>();
    assert_eq!(
        cleared,
        json!({"id":task,"updated_at":cleared["updated_at"],"usage":cleared["usage"]})
    );
    let unassigned = server
        .get(&path)
        .add_header("authorization", read)
        .await
        .json::<Value>();
    assert_eq!(unassigned["project_id"], Value::Null);
    assert_eq!(unassigned["extra"], before["extra"]);
    edit(
        both,
        json!({"project_id":project,"expected_updated_at":cleared["updated_at"]}),
    )
    .await
    .assert_status_ok();
    project
}
