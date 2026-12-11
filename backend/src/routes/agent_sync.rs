//! Account lock and device-slot transitions for limited agent sync. Every
//! transition takes the same user row lock as limited push/pull. Never delete
//! user data here: expiration only closes access.
use axum::{
    extract::State,
    http::{header::CACHE_CONTROL, StatusCode},
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    error::{AppError, Result},
    middleware::auth::AuthUser,
    models::EntitlementFeatures,
    AppState,
};

pub(super) async fn lock_account(conn: &mut PgConnection, user: Uuid) -> Result<()> {
    sqlx::query_scalar!(
        r#"SELECT id FROM "user" WHERE id = $1 FOR NO KEY UPDATE"#,
        user
    )
    .fetch_optional(conn)
    .await?
    .ok_or(AppError::Forbidden)?;
    Ok(())
}

/// Mark a limited write inside its already authorized transaction. PostgreSQL
/// drops this setting at commit/rollback, so a pooled connection can't carry it
/// over to a first-party/full-sync write.
pub(super) async fn mark_mirror_writer(conn: &mut PgConnection, user: Uuid) -> Result<()> {
    sqlx::query!(
        "SELECT set_config('pomodoso.agent_mirror_owner', $1, true)",
        user.to_string()
    )
    .fetch_one(conn)
    .await?;
    Ok(())
}

/// Call only after explicit approval and under the account lock.
pub(super) async fn activate(conn: &mut PgConnection, user: Uuid) -> Result<()> {
    sqlx::query!(
        "INSERT INTO agent_sync (user_id) VALUES ($1)
         ON CONFLICT (user_id) DO UPDATE
         SET drain_until = NULL, drained_at = NULL, drain_receipt = NULL, drain_recovery_epoch = NULL",
        user,
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// Call after revocation under the account lock. Subsequent revoke retries
/// cannot extend a drain or undo an acknowledgement.
pub(super) async fn start_drain_if_last(conn: &mut PgConnection, user: Uuid) -> Result<()> {
    sqlx::query!(
        "UPDATE agent_sync SET drain_until = clock_timestamp() + interval '30 days'
         WHERE user_id = $1 AND drain_until IS NULL
           AND NOT EXISTS (SELECT 1 FROM agent WHERE user_id = $1 AND revoked_at IS NULL)",
        user,
    )
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Phase {
    Active,
    Draining,
    Off,
}

#[derive(Serialize)]
pub(super) struct SyncState {
    pub phase: Phase,
    pub device_id: Option<Uuid>,
    pub sync_epoch: i32,
}

pub(super) async fn state(conn: &mut PgConnection, user: Uuid) -> Result<SyncState> {
    let row = sqlx::query!(
        r#"SELECT agent_sync_device_id, sync_epoch, drain_until,
                  (drain_until IS NOT NULL AND drained_at IS NULL
                   AND drain_until > clock_timestamp()) AS "can_drain!"
           FROM agent_sync WHERE user_id = $1"#,
        user,
    )
    .fetch_optional(conn)
    .await?;
    Ok(match row {
        None => SyncState {
            phase: Phase::Off,
            device_id: None,
            sync_epoch: 0,
        },
        Some(row) => {
            let phase = if row.drain_until.is_none() {
                Phase::Active
            } else if row.can_drain {
                Phase::Draining
            } else {
                Phase::Off
            };
            SyncState {
                phase,
                device_id: row.agent_sync_device_id,
                sync_epoch: row.sync_epoch,
            }
        }
    })
}

pub(super) async fn authorize_device(
    conn: &mut PgConnection,
    user: Uuid,
    device: Uuid,
    pulling: bool,
) -> Result<Phase> {
    let current = state(conn, user).await?;
    match current.phase {
        Phase::Off => return Err(AppError::Forbidden),
        Phase::Draining if !pulling => {
            return Err(AppError::ForbiddenBecause("agent_sync_draining".into()));
        }
        _ => {}
    }
    match current.device_id {
        Some(id) if id != device => return Err(AppError::ForbiddenBecause("device_limit".into())),
        Some(_) => {}
        None => {
            // If no device ever synced, the first device may still claim the
            // final pull to recover data created by the agent alone.
            sqlx::query!(
                "UPDATE agent_sync SET agent_sync_device_id = $2 WHERE user_id = $1",
                user,
                device
            )
            .execute(conn)
            .await?;
        }
    }
    Ok(current.phase)
}

pub(super) async fn drain_receipt(conn: &mut PgConnection, user: Uuid) -> Result<Uuid> {
    // Same receipt until acknowledged or a new connection cancels this drain.
    let receipt = Uuid::new_v4();
    let row = sqlx::query_scalar!(
        r#"UPDATE agent_sync SET drain_receipt = COALESCE(drain_receipt, $2)
           WHERE user_id = $1 RETURNING drain_receipt AS "drain_receipt!""#,
        user,
        receipt,
    )
    .fetch_one(conn)
    .await?;
    Ok(row)
}

pub(super) async fn get_state(
    State(app): State<AppState>,
    Extension(auth): Extension<AuthUser>,
) -> Result<Response> {
    let body = state(&mut *app.pool.acquire().await?, auth.id).await?;
    Ok(([(CACHE_CONTROL, "no-store")], Json(body)).into_response())
}

#[derive(Deserialize)]
pub(super) struct SwitchDevice {
    device_id: Uuid,
}

pub(super) async fn switch_device(
    State(app): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    Json(body): Json<SwitchDevice>,
) -> Result<StatusCode> {
    if body.device_id.is_nil() {
        return Err(AppError::BadRequest("invalid device id".into()));
    }
    let mut tx = app.pool.begin().await?;
    lock_account(&mut tx, auth.id).await?;
    let (features, _) = sync_features(&mut tx, auth.id).await?;
    let current = state(&mut tx, auth.id).await?;
    if features.sync || !features.agents || current.phase != Phase::Active {
        return Err(AppError::Forbidden);
    }
    if current.device_id != Some(body.device_id) {
        let updated = sqlx::query!(
            "UPDATE agent_sync SET agent_sync_device_id = $2,
                 switched_at = CASE WHEN agent_sync_device_id IS NULL THEN switched_at ELSE clock_timestamp() END
             WHERE user_id = $1 AND (agent_sync_device_id IS NULL OR switched_at IS NULL
                  OR switched_at <= clock_timestamp() - interval '24 hours')", auth.id, body.device_id,
        ).execute(&mut *tx).await?;
        if updated.rows_affected() != 1 {
            return Err(AppError::TooManyRequests("device_switch_limit".into()));
        }
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub(super) struct DrainAck {
    device_id: Uuid,
    receipt: Uuid,
    recovery_epoch: Option<i32>,
}

pub(super) async fn acknowledge_drain(
    State(app): State<AppState>,
    Extension(auth): Extension<AuthUser>,
    Json(body): Json<DrainAck>,
) -> Result<StatusCode> {
    let mut tx = app.pool.begin().await?;
    lock_account(&mut tx, auth.id).await?;
    let updated = sqlx::query!(
        "UPDATE agent_sync SET drained_at = COALESCE(drained_at, clock_timestamp()),
           drain_recovery_epoch = CASE WHEN drained_at IS NULL AND $4::integer = sync_epoch THEN $4 ELSE drain_recovery_epoch END
         WHERE user_id = $1 AND agent_sync_device_id = $2 AND drain_receipt = $3
           AND (drained_at IS NOT NULL OR drain_until > clock_timestamp())",
        auth.id,
        body.device_id,
        body.receipt,
        body.recovery_epoch,
    )
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() != 1 {
        return Err(AppError::NotFound);
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn sync_features(
    conn: &mut PgConnection,
    user: Uuid,
) -> Result<(EntitlementFeatures, i32)> {
    let sub = sqlx::query!(
        r#"SELECT s.plan, s.feature_overrides, COALESCE(a.sync_epoch, 0) AS "sync_epoch!"
           FROM subscription s LEFT JOIN agent_sync a ON a.user_id = s.user_id
           WHERE s.user_id = $1"#,
        user
    )
    .fetch_optional(conn)
    .await?
    .ok_or(AppError::Forbidden)?;
    Ok((
        EntitlementFeatures::resolve(&sub.plan, sub.feature_overrides.as_ref()),
        sub.sync_epoch,
    ))
}

pub(super) async fn fill_entitlement(
    app: &AppState,
    user: Uuid,
    features: &mut EntitlementFeatures,
) -> Result<()> {
    if app.config.agents_available_for(user) && !features.sync {
        let current = state(&mut *app.pool.acquire().await?, user).await?;
        features.agent_sync =
            current.phase == Phase::Draining || (features.agents && current.phase == Phase::Active);
    }
    Ok(())
}
