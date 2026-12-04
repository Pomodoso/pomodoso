use anyhow::{Context, Result};

#[derive(Clone, Debug)]
pub struct Config {
    // Required
    pub database_url: String,
    pub supabase_url: String,
    pub port: u16,
    pub frontend_url: String,

    // Optional — legacy HS256 fallback for local dev without JWKS
    pub supabase_jwt_secret: Option<String>,

    // Optional — needed only to delete accounts (Supabase admin API). A
    // service_role JWT or a new-style `sb_secret_…` key both work.
    pub supabase_service_role_key: Option<String>,

    // Optional — billing won't work without these, but server starts fine
    pub stripe_secret_key: Option<String>,
    pub stripe_webhook_secret: Option<String>,
    pub stripe_pro_annual_price_id: Option<String>,
    pub stripe_pro_monthly_price_id: Option<String>,
    pub stripe_founder_lifetime_price_id: Option<String>,

    // Optional — emails won't send without this
    pub postmark_server_token: Option<String>,
    pub postmark_from_email: Option<String>,

    // Optional — Google Calendar sign-in (the extension's OAuth client). The
    // secret lives only here, never in a client bundle.
    pub google_calendar_client_id: Option<String>,
    pub google_calendar_client_secret: Option<String>,
    /// The extension ids whose redirect `/calendar/token` accepts: the Web
    /// Store's by default, plus an unpacked build's id in development
    /// (comma-separated, CALENDAR_EXTENSION_IDS).
    pub calendar_extension_ids: Vec<String>,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let cfg = Self {
            database_url: required("DATABASE_URL")?,
            supabase_url: required("SUPABASE_URL")?,
            supabase_jwt_secret: std::env::var("SUPABASE_JWT_SECRET").ok(),
            supabase_service_role_key: std::env::var("SUPABASE_SERVICE_ROLE_KEY")
                .ok()
                .filter(|s| !s.is_empty()),
            port: std::env::var("PORT")
                .unwrap_or_else(|_| "8080".into())
                .parse()
                .context("PORT must be a number")?,
            frontend_url: std::env::var("FRONTEND_URL")
                .unwrap_or_else(|_| "http://localhost:5173".into()),

            stripe_secret_key: std::env::var("STRIPE_SECRET_KEY").ok(),
            stripe_webhook_secret: std::env::var("STRIPE_WEBHOOK_SECRET").ok(),
            stripe_pro_annual_price_id: std::env::var("STRIPE_PRO_ANNUAL_PRICE_ID").ok(),
            stripe_pro_monthly_price_id: std::env::var("STRIPE_PRO_MONTHLY_PRICE_ID").ok(),
            stripe_founder_lifetime_price_id: std::env::var("STRIPE_FOUNDER_LIFETIME_PRICE_ID")
                .ok(),

            // A blank value counts as unset: Railway keeps emptied variables
            // rather than removing them, and an empty token would send every
            // request to Postmark to be rejected.
            postmark_server_token: std::env::var("POSTMARK_SERVER_TOKEN")
                .ok()
                .filter(|s| !s.is_empty()),
            postmark_from_email: std::env::var("POSTMARK_FROM_EMAIL")
                .ok()
                .filter(|s| !s.is_empty()),
            google_calendar_client_id: std::env::var("GOOGLE_CALENDAR_CLIENT_ID")
                .ok()
                .filter(|s| !s.is_empty()),
            google_calendar_client_secret: std::env::var("GOOGLE_CALENDAR_CLIENT_SECRET")
                .ok()
                .filter(|s| !s.is_empty()),
            calendar_extension_ids: std::env::var("CALENDAR_EXTENSION_IDS")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| WEB_STORE_EXTENSION_ID.into())
                .split(',')
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .collect(),
        };

        if cfg.stripe_secret_key.is_none() {
            tracing::warn!("STRIPE_SECRET_KEY not set — billing endpoints will return 501");
        }
        if cfg.supabase_service_role_key.is_none() {
            tracing::warn!("SUPABASE_SERVICE_ROLE_KEY not set — account deletion will fail");
        }
        if cfg.google_calendar_client_id.is_none() || cfg.google_calendar_client_secret.is_none() {
            tracing::warn!("GOOGLE_CALENDAR_CLIENT_ID/SECRET not set — Calendar sign-in will fail");
        }
        if cfg.postmark_server_token.is_none() {
            tracing::warn!("POSTMARK_SERVER_TOKEN not set — emails will not be sent");
        }

        Ok(cfg)
    }
}

/// Pomodoso's id on the Chrome Web Store.
const WEB_STORE_EXTENSION_ID: &str = "kloaflkoffpkpldhaipegeabhhkijhbj";

fn required(key: &str) -> Result<String> {
    std::env::var(key).with_context(|| format!("missing required env var: {key}"))
}
