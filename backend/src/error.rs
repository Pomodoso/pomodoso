use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("unauthorized")]
    Unauthorized,

    #[error("forbidden")]
    Forbidden,

    #[error("not found")]
    #[allow(dead_code)]
    NotFound,

    #[error("bad request: {0}")]
    BadRequest(String),

    /// A 400 with a structured JSON body supplied by the caller.
    /// Use only for cases where the client needs machine-readable fields
    /// beyond a plain error code (e.g. select option lists).
    #[error("bad request (structured)")]
    BadRequestData(serde_json::Value),

    /// Forbidden, with the reason shown to the user (a paid feature, say).
    #[error("forbidden: {0}")]
    ForbiddenBecause(String),

    #[error("insufficient scope: {0}")]
    InsufficientScope(&'static str),

    #[error("conflict: {0}")]
    Conflict(String),

    #[error("too many requests: {0}")]
    TooManyRequests(String),

    /// The agent daily allowance is spent; the body says when it renews.
    #[error("too many requests: agent_daily_limit")]
    DailyLimit(crate::routes::agent_tools::AgentUsage),

    #[error("service unavailable: {0}")]
    Unavailable(String),

    #[error("database error: {0}")]
    Sqlx(#[from] sqlx::Error),

    #[error("internal error: {0}")]
    Internal(#[from] anyhow::Error),
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        if let AppError::DailyLimit(usage) = &self {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({ "error": "agent_daily_limit", "usage": usage })),
            )
                .into_response();
        }
        if let AppError::BadRequestData(body) = self {
            return (StatusCode::BAD_REQUEST, Json(body)).into_response();
        }
        let (status, message) = match &self {
            AppError::Unauthorized => (StatusCode::UNAUTHORIZED, self.to_string()),
            AppError::Forbidden => (StatusCode::FORBIDDEN, self.to_string()),
            AppError::NotFound => (StatusCode::NOT_FOUND, self.to_string()),
            AppError::BadRequest(msg) => (StatusCode::BAD_REQUEST, msg.clone()),
            // BadRequestData is handled by the early-return above and never reaches here.
            AppError::BadRequestData(_) => {
                unreachable!("BadRequestData must be handled before the match")
            }
            AppError::ForbiddenBecause(msg) => (StatusCode::FORBIDDEN, msg.clone()),
            AppError::InsufficientScope(scope) => {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": "insufficient_scope", "required_scope": scope })),
                )
                    .into_response();
            }
            AppError::Conflict(msg) => (StatusCode::CONFLICT, msg.clone()),
            AppError::TooManyRequests(msg) => (StatusCode::TOO_MANY_REQUESTS, msg.clone()),
            AppError::DailyLimit(_) => (StatusCode::TOO_MANY_REQUESTS, "agent_daily_limit".into()),
            AppError::Unavailable(msg) => (StatusCode::SERVICE_UNAVAILABLE, msg.clone()),
            AppError::Sqlx(e) => {
                tracing::error!("database error: {e}");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal server error".into(),
                )
            }
            AppError::Internal(e) => {
                tracing::error!("internal error: {e:#}");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal server error".into(),
                )
            }
        };

        (status, Json(json!({ "error": message }))).into_response()
    }
}

pub type Result<T> = std::result::Result<T, AppError>;
