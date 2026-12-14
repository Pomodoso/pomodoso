use std::{path::Path, process::Stdio, time::Duration};

use serde_json::Value;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
};

use crate::error::{AppError, Result};

const MAX_INPUT: usize = 8 * 1024 * 1024;
const MAX_OUTPUT: u64 = 256 * 1024 + 1; // JSON plus newline
static SLOTS: Semaphore = Semaphore::const_new(4);

pub(super) async fn invoke(path: Option<&Path>, input: &Value) -> Result<Value> {
    let unavailable = || AppError::Unavailable("apps_engine_unavailable".into());
    let path = path.filter(|p| p.is_absolute()).ok_or_else(unavailable)?;
    let input = serde_json::to_vec(input).map_err(|_| unavailable())?;
    if input.len() > MAX_INPUT {
        return Err(AppError::Conflict("app_snapshot_too_large".into()));
    }
    let _slot = SLOTS.try_acquire().map_err(|_| unavailable())?;
    let run = async {
        // Never give the engine the API process's tokens, database URL or other
        // environment secrets. Only the single account snapshot goes to stdin.
        let mut child = Command::new("node")
            .arg("--max-old-space-size=96")
            .arg(path)
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| unavailable())?;
        let mut stdin = child.stdin.take().ok_or_else(unavailable)?;
        let stdout = child.stdout.take().ok_or_else(unavailable)?;
        let write = async move {
            stdin.write_all(&input).await?;
            stdin.shutdown().await
        };
        let read = async move {
            let mut out = Vec::new();
            stdout.take(MAX_OUTPUT + 1).read_to_end(&mut out).await?;
            if out.len() as u64 > MAX_OUTPUT {
                return Err(std::io::ErrorKind::InvalidData.into());
            }
            Ok(out)
        };
        let (_, out) = tokio::try_join!(write, read).map_err(|_| unavailable())?;
        if !child.wait().await.map_err(|_| unavailable())?.success() {
            return Err(unavailable());
        }
        serde_json::from_slice::<Value>(&out).map_err(|_| unavailable())
    };
    let result = tokio::time::timeout(Duration::from_secs(3), run)
        .await
        .map_err(|_| unavailable())??;
    match result["ok"].as_bool() {
        Some(true) => Ok(result),
        Some(false) => match result["code"].as_str() {
            Some("invalid_record_data") => {
                // Do not echo data or arbitrary issue paths from input.
                Err(AppError::BadRequest("app_record_validation_failed".into()))
            }
            Some(code @ ("ambiguous_select_option" | "unknown_select_option")) => {
                // Surface structured option data: field name and the installation's
                // effective options as [{value, label}]. Input is not echoed back.
                let field = result["field"].as_str().unwrap_or("");
                let options = result["options"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|o| {
                                let v = o["value"].as_str()?;
                                let l = o["label"].as_str()?;
                                Some(serde_json::json!({"value": v, "label": l}))
                            })
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                let api_code = if code == "ambiguous_select_option" {
                    "app_record_select_ambiguous"
                } else {
                    "app_record_select_unknown"
                };
                Err(AppError::BadRequestData(serde_json::json!({
                    "error": api_code,
                    "field": field,
                    "options": options,
                })))
            }
            Some("unknown_computed_key" | "invalid_record_identity") => {
                Err(AppError::BadRequest("invalid_app_record_request".into()))
            }
            Some("record_not_found") => Err(AppError::NotFound),
            Some("unsupported_manifest") => {
                Err(AppError::Conflict("app_manifest_unsupported".into()))
            }
            Some("snapshot_too_large" | "result_too_large") => {
                Err(AppError::Conflict("app_snapshot_too_large".into()))
            }
            _ => Err(unavailable()),
        },
        None => Err(unavailable()),
    }
}
