mod agent_retention;
mod apple;
mod config;
mod db;
mod email;
mod error;
mod habit_streak;
mod middleware;
mod models;
mod routes;

use axum::{
    middleware as axum_middleware,
    routing::{get, patch, post},
    Router,
};
use jsonwebtoken::jwk::JwkSet;
use sqlx::PgPool;
use std::sync::Arc;
use tower_http::{
    cors::{Any, CorsLayer},
    trace::TraceLayer,
};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

use config::Config;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<Config>,
    pub http: reqwest::Client,
    pub jwks: Arc<JwkSet>,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // Load .env in development
    let _ = dotenvy::dotenv();

    // Operator command, not part of the server. See mcp/ops/mirror-retention.md.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("retire-agent-mirror") {
        return retire_agent_mirror_cli(&args[1..]).await;
    }

    // Error reporting — only active when SENTRY_DSN is set. The guard must live
    // for the whole program, so keep it bound until main returns.
    let _sentry = std::env::var("SENTRY_DSN").ok().map(|dsn| {
        // Default 20% trace sampling; override with SENTRY_TRACES_SAMPLE_RATE.
        let traces_sample_rate = std::env::var("SENTRY_TRACES_SAMPLE_RATE")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(0.2);
        sentry::init((
            dsn,
            sentry::ClientOptions {
                release: sentry::release_name!(),
                traces_sample_rate,
                enable_logs: true,
                ..Default::default()
            },
        ))
    });

    tracing_subscriber::registry()
        .with(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .with(tracing_subscriber::fmt::layer())
        // Forward `tracing::error!`/`warn!` to Sentry (no-op when SENTRY_DSN unset).
        .with(sentry::integrations::tracing::layer())
        .init();

    let config = Config::from_env()?;
    let pool = db::create_pool(&config.database_url).await?;

    // Run migrations
    sqlx::migrate!("./migrations").run(&pool).await?;
    tracing::info!("migrations applied");

    let http = reqwest::Client::new();
    let jwks = fetch_jwks(&http, &config.supabase_url).await?;
    tracing::info!("JWKS loaded ({} keys)", jwks.keys.len());

    let state = AppState {
        pool,
        config: Arc::new(config.clone()),
        http,
        jwks: Arc::new(jwks),
    };

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let auth = axum_middleware::from_fn_with_state(state.clone(), middleware::auth::require_auth);

    let span_expiry_pool = state.config.agents_enabled.then(|| state.pool.clone());
    let agents = if state.config.agents_enabled {
        routes::agents::router(state.clone())
    } else {
        Router::new()
    };
    let app = Router::new()
        .merge(agents)
        // Public routes — no auth
        .route("/health", get(routes::health::health))
        // Plugin directory: browsing is public, like the web directory.
        .route("/plugins/directory", get(routes::plugin_directory::search))
        .route(
            "/plugins/directory/{slug}",
            get(routes::plugin_directory::get_listing),
        )
        .route(
            "/plugins/directory/{slug}/versions/{version}",
            get(routes::plugin_directory::get_version),
        )
        .route(
            "/plugins/directory/{slug}/installs",
            post(routes::plugin_directory::record_install),
        )
        // The anonymous form Chrome opens after the extension is removed.
        .route("/feedback/uninstall", post(routes::feedback::uninstall))
        // Google Calendar's token exchange: adds the client secret, which
        // stays on the server. Public, like Calendar (Free, works signed out).
        .route(
            "/calendar/token",
            post(routes::calendar::token).layer(axum::extract::DefaultBodyLimit::max(
                routes::calendar::MAX_BODY_BYTES,
            )),
        )
        .route("/webhooks/stripe", post(routes::billing::stripe_webhook))
        // App Store Server Notifications. No auth layer and none needed: the
        // body is a JWS signed by Apple, and the signature is the credential.
        .route("/webhooks/app-store", post(routes::iap::app_store_webhook))
        // Protected routes — auth applied per-route to avoid affecting public routes after merge
        .route(
            "/me",
            get(routes::me::get_me)
                .delete(routes::account::delete_account)
                .route_layer(auth.clone()),
        )
        .route(
            "/plugins/publish",
            post(routes::plugin_directory::publish).route_layer(auth.clone()),
        )
        .route(
            "/plugins/installed",
            get(routes::installed_plugins::list).route_layer(auth.clone()),
        )
        .route(
            "/plugins/mine",
            get(routes::plugin_directory::mine).route_layer(auth.clone()),
        )
        .route(
            "/plugins/mine/{slug}",
            get(routes::plugin_directory::get_mine)
                .delete(routes::plugin_directory::take_down)
                .route_layer(auth.clone()),
        )
        .route(
            "/plugins/directory/{slug}/report",
            post(routes::plugin_directory::report).route_layer(auth.clone()),
        )
        .route(
            "/iap/verify",
            post(routes::iap::verify_transaction).route_layer(auth.clone()),
        )
        .route(
            "/me/entitlements",
            get(routes::me::get_entitlements).route_layer(auth.clone()),
        )
        .route(
            "/devices",
            get(routes::me::get_devices).route_layer(auth.clone()),
        )
        .route(
            "/sync/push",
            post(routes::sync::push).route_layer(auth.clone()),
        )
        .route(
            "/sync/pull",
            get(routes::sync::pull).route_layer(auth.clone()),
        )
        .route(
            "/sync/epoch",
            get(routes::sync::get_epoch).route_layer(auth.clone()),
        )
        .route(
            "/workspaces",
            get(routes::workspaces::list_workspaces).route_layer(auth.clone()),
        )
        .route(
            "/workspaces/{id}",
            patch(routes::workspaces::update_workspace)
                .delete(routes::workspaces::delete_workspace)
                .route_layer(auth.clone()),
        )
        .route(
            "/workspaces/{id}/archive",
            post(routes::workspaces::archive_workspace).route_layer(auth.clone()),
        )
        .route(
            "/workspaces/{id}/unarchive",
            post(routes::workspaces::unarchive_workspace).route_layer(auth.clone()),
        )
        .route(
            "/today",
            get(routes::today::get_today).route_layer(auth.clone()),
        )
        .route(
            "/tasks",
            get(routes::today::get_tasks).route_layer(auth.clone()),
        )
        .route(
            "/tasks/{id}",
            get(routes::today::get_task_detail).route_layer(auth.clone()),
        )
        .route(
            "/task-statuses",
            get(routes::today::get_task_statuses).route_layer(auth.clone()),
        )
        .route(
            "/history",
            get(routes::history::get_history).route_layer(auth.clone()),
        )
        .route(
            "/projects",
            get(routes::projects::list_projects)
                .post(routes::projects::create_project)
                .route_layer(auth.clone()),
        )
        .route(
            "/projects/{id}",
            patch(routes::projects::update_project)
                .delete(routes::projects::delete_project)
                .route_layer(auth.clone()),
        )
        .route(
            "/projects/{id}/archive",
            post(routes::projects::archive_project).route_layer(auth.clone()),
        )
        .route(
            "/projects/{id}/unarchive",
            post(routes::projects::unarchive_project).route_layer(auth.clone()),
        )
        .route(
            "/habits",
            get(routes::habits::list_habits)
                .post(routes::habits::create_habit)
                .route_layer(auth.clone()),
        )
        .route(
            "/habits/history",
            get(routes::habits::get_habits_history).route_layer(auth.clone()),
        )
        .route(
            "/habits/{id}",
            patch(routes::habits::update_habit)
                .delete(routes::habits::delete_habit)
                .route_layer(auth.clone()),
        )
        .route(
            "/habits/{id}/log",
            post(routes::habits::log_habit).route_layer(auth.clone()),
        )
        .route(
            "/achievements",
            get(routes::habits::list_achievements).route_layer(auth.clone()),
        )
        .route(
            "/billing/checkout",
            post(routes::billing::create_checkout).route_layer(auth.clone()),
        )
        .route(
            "/billing/portal",
            post(routes::billing::create_portal).route_layer(auth.clone()),
        )
        .with_state(state)
        .layer(cors)
        .layer(TraceLayer::new_for_http());

    let addr = format!("0.0.0.0:{}", config.port);
    tracing::info!("listening on {addr}");

    let listener = tokio::net::TcpListener::bind(&addr).await?;
    if let Some(pool) = span_expiry_pool {
        tokio::spawn(routes::agent_time::work::run_expiry(pool));
    }
    axum::serve(listener, app).await?;

    Ok(())
}

async fn fetch_jwks(http: &reqwest::Client, supabase_url: &str) -> anyhow::Result<JwkSet> {
    let url = format!("{}/auth/v1/.well-known/jwks.json", supabase_url);
    let jwks = http.get(&url).send().await?.json::<JwkSet>().await?;
    Ok(jwks)
}

/// `pomodoso-backend retire-agent-mirror <user-uuid> [--execute]`. Dry run by
/// default. Prints only the outcome and counts, never content.
async fn retire_agent_mirror_cli(args: &[String]) -> anyhow::Result<()> {
    let (user, execute) = match args {
        [user] => (user, false),
        [user, flag] if flag == "--execute" => (user, true),
        _ => anyhow::bail!("usage: retire-agent-mirror <user-uuid> [--execute]"),
    };
    let user: uuid::Uuid = user.parse()?;
    let database_url = std::env::var("DATABASE_URL")?;
    let pool = db::create_pool(&database_url).await?;
    let outcome = agent_retention::retire_free_agent_mirror(&pool, user, execute).await?;
    println!("{outcome:?}");
    if matches!(outcome, agent_retention::RetireOutcome::Eligible { .. }) {
        // The erasure bumps sync_epoch; builds without epoch recovery stop syncing.
        eprintln!("Before --execute: the account's devices must run releases with sync-epoch recovery (see mcp/ops/mirror-retention.md).");
    }
    match outcome {
        agent_retention::RetireOutcome::Eligible { .. }
        | agent_retention::RetireOutcome::Erased { .. } => Ok(()),
        _ => std::process::exit(2),
    }
}
