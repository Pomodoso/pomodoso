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
    let original = json!({
        "table": "task", "id": task, "updated_at": Utc::now() - chrono::Duration::minutes(1),
        "data": {"workspace_id": ws, "title": "Review intake form", "notes": "Legacy context", "extra": {
            "links": [{"url": "https://example.com/doc", "label": "Document"}],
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
    let url = "https://example.com/forms/intake?draft=1#fields";
    let input = json!({"url":format!(" {url} "),"label":" Intake form ","expected_updated_at":before["updated_at"]});
    let add = |token: &str, body: &Value| {
        server
            .post(&links)
            .add_header("authorization", token)
            .json(body)
    };
    let denied = add(read, &input).await;
    denied.assert_status(StatusCode::FORBIDDEN);
    denied.assert_json(&json!({"error":"insufficient_scope","required_scope":"tasks:write"}));
    for inaccessible in [foreign_task, Uuid::new_v4()] {
        server
            .post(&format!("/agent/v1/tasks/{inaccessible}/links"))
            .add_header("authorization", both)
            .json(&input)
            .await
            .assert_status_not_found();
    }
    for invalid in [
        "javascript:alert(1)",
        "data:text/html,test",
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
    add(both, &json!({"url":url}))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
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
    let rename = add(
        both,
        &json!({"url":url,"label":"New label","expected_updated_at":written["updated_at"]}),
    )
    .await;
    rename.assert_status(StatusCode::CONFLICT);
    rename.assert_json(&json!({"error":"task_link_url_already_used"}));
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

    // Replaying the older device snapshot cannot undo either append (row-level LWW).
    push(json!({"entities":[original]}))
        .await
        .assert_status_ok();
    let mut expected = original["data"]["extra"].clone();
    expected["links"].as_array_mut().unwrap().extend([
        json!({"url":url,"label":"Intake form"}),
        json!({"url":other_link["url"],"label":other_link["url"]}),
    ]);
    let saved = get().await.json::<Value>();
    assert_eq!(saved["extra"], expected);
    assert_eq!(saved["notes"], original["data"]["notes"]);
    assert_eq!(saved["updated_at"], appended["updated_at"]);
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
}
