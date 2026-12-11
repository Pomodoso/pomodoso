use anyhow::{Context, Result};
use uuid::Uuid;

#[derive(Clone, Debug)]
pub struct Config {
    // Required
    pub database_url: String,
    pub supabase_url: String,
    pub port: u16,
    pub frontend_url: String,
    // Keep pairing dark until limited sync and both MCP transports are ready.
    pub agents_enabled: bool,
    pub agents_app_engine_path: Option<std::path::PathBuf>,
    // Off by default. When configured, only Supabase OAuth tokens minted for
    // this dedicated MCP resource are accepted by the agent API.
    pub agents_oauth_audience: Option<String>,
    // Public Supabase anon/publishable key for user-bound consent calls.
    pub agents_oauth_anon_key: Option<String>,
    /// A signed-in agent pilot permits just one account, with one OAuth client.
    pub agents_pilot_user_id: Option<Uuid>,
    pub agents_oauth_pilot_client_id: Option<Uuid>,

    // Optional — legacy HS256 fallback for local dev without JWKS
    pub supabase_jwt_secret: Option<String>,

    // Optional — needed only to delete accounts (Supabase admin API). A
    // service_role JWT or a new-style `sb_secret_…` key both work.
    pub supabase_service_role_key: Option<String>,

    // Optional — Sign in with Apple token revocation on account deletion.
    // Without it, deleting an account created with Apple is refused rather
    // than leaving the Apple authorization behind.
    pub apple_siwa: Option<crate::apple::siwa::SiwaConfig>,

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
            apple_siwa: siwa_from_env(),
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
            agents_app_engine_path: std::env::var_os("AGENTS_APP_ENGINE_PATH")
                .filter(|p| !p.is_empty())
                .map(Into::into),
            agents_oauth_audience: optional_mcp_audience(
                std::env::var("AGENTS_OAUTH_AUDIENCE").ok(),
            )?,
            agents_oauth_anon_key: std::env::var("AGENTS_OAUTH_ANON_KEY")
                .ok()
                .filter(|value| !value.is_empty()),
            agents_pilot_user_id: optional_id("AGENTS_PILOT_USER_ID")?,
            agents_oauth_pilot_client_id: optional_id("AGENTS_OAUTH_PILOT_CLIENT_ID")?,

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

        anyhow::ensure!(
            cfg.agents_pilot_user_id.is_some() || cfg.agents_oauth_pilot_client_id.is_none(),
            "AGENTS_OAUTH_PILOT_CLIENT_ID requires AGENTS_PILOT_USER_ID"
        );
        anyhow::ensure!(
            cfg.agents_pilot_user_id.is_none()
                || cfg.agents_oauth_audience.is_none()
                || cfg.agents_oauth_pilot_client_id.is_some(),
            "OAuth pilot requires AGENTS_OAUTH_PILOT_CLIENT_ID"
        );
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

    pub fn agents_available_for(&self, user: Uuid) -> bool {
        self.agents_enabled
            && self
                .agents_pilot_user_id
                .is_none_or(|allowed| user == allowed)
    }

    pub fn oauth_agent_available_for(&self, user: Uuid, client: Uuid) -> bool {
        self.agents_available_for(user)
            && self
                .agents_oauth_pilot_client_id
                .is_none_or(|allowed| client == allowed)
    }
}

fn optional_id(key: &str) -> Result<Option<Uuid>> {
    let value = match std::env::var(key) {
        Ok(value) if !value.is_empty() => value,
        Ok(_) | Err(std::env::VarError::NotPresent) => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("invalid {key}")),
    };
    let id: Uuid = value
        .parse()
        .with_context(|| format!("{key} must be a UUID"))?;
    anyhow::ensure!(!id.is_nil(), "{key} must not be nil");
    Ok(Some(id))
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

/// Pomodoso's id on the Chrome Web Store.
const WEB_STORE_EXTENSION_ID: &str = "kloaflkoffpkpldhaipegeabhhkijhbj";

/// All three variables or nothing: a partial set is a misconfiguration that
/// should surface at the first deletion, not as a half-built secret.
fn siwa_from_env() -> Option<crate::apple::siwa::SiwaConfig> {
    let get = |k: &str| std::env::var(k).ok().filter(|s| !s.is_empty());
    Some(crate::apple::siwa::SiwaConfig {
        team_id: get("APPLE_TEAM_ID")?,
        key_id: get("APPLE_SIWA_KEY_ID")?,
        private_key: get("APPLE_SIWA_PRIVATE_KEY")?,
        client_id: get("APPLE_SIWA_CLIENT_ID")
            .unwrap_or_else(|| crate::apple::BUNDLE_ID.to_string()),
    })
}

fn required(key: &str) -> Result<String> {
    std::env::var(key).with_context(|| format!("missing required env var: {key}"))
}
