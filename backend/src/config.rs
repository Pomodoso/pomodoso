use anyhow::{Context, Result};

#[derive(Clone, Debug)]
pub struct Config {
    // Required
    pub database_url: String,
    pub supabase_url: String,
    pub port: u16,
    pub frontend_url: String,
    // Keep pairing dark until limited sync and both MCP transports are ready.
    pub agents_enabled: bool,
    // Off by default. When configured, only Supabase OAuth tokens minted for
    // this dedicated MCP resource are accepted by the agent API.
    pub agents_oauth_audience: Option<String>,
    // Public Supabase anon/publishable key for user-bound consent calls.
    pub agents_oauth_anon_key: Option<String>,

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
            agents_enabled: std::env::var("AGENTS_ENABLED").is_ok_and(|value| value == "true"),
            agents_oauth_audience: optional_mcp_audience(
                std::env::var("AGENTS_OAUTH_AUDIENCE").ok(),
            )?,
            agents_oauth_anon_key: std::env::var("AGENTS_OAUTH_ANON_KEY")
                .ok()
                .filter(|value| !value.is_empty()),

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
        };

        if cfg.stripe_secret_key.is_none() {
            tracing::warn!("STRIPE_SECRET_KEY not set — billing endpoints will return 501");
        }
        if cfg.supabase_service_role_key.is_none() {
            tracing::warn!("SUPABASE_SERVICE_ROLE_KEY not set — account deletion will fail");
        }
        if cfg.postmark_server_token.is_none() {
            tracing::warn!("POSTMARK_SERVER_TOKEN not set — emails will not be sent");
        }

        Ok(cfg)
    }
}

fn optional_mcp_audience(value: Option<String>) -> Result<Option<String>> {
    let Some(value) = value.filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let url = reqwest::Url::parse(&value).context("AGENTS_OAUTH_AUDIENCE must be an MCP URL")?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    anyhow::ensure!(
        (url.scheme() == "https" || (url.scheme() == "http" && loopback))
            && url.path() == "/mcp"
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && url.as_str() == value,
        "AGENTS_OAUTH_AUDIENCE must be the canonical HTTPS MCP URL (or HTTP loopback)"
    );
    Ok(Some(value))
}

fn required(key: &str) -> Result<String> {
    std::env::var(key).with_context(|| format!("missing required env var: {key}"))
}
