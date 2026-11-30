//! 九宫棋服务进程：只负责启动、日志、优雅退出。
//! 路由与状态在 lib.rs 里，测试可以直接 import，不必起进程。

use std::{net::SocketAddr, sync::Arc};

use anyhow::Context;
use nine_grid_server::{Config, PgStore, api, db, events::AppState, ratelimit, resolve_static_dir};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
                tracing_subscriber::EnvFilter::new("info,nine_grid_server=debug")
            }),
        )
        .init();

    let config = Config::from_env()?;
    tracing::info!(addr = %config.bind_addr, "九宫棋服务启动中");

    let pool = db::connect(&config.database_url)
        .await
        .context("连接 Postgres 或执行 migrations 失败（检查 DATABASE_URL）")?;
    tracing::info!("数据库已就绪，migrations 已应用");

    let static_dir = resolve_static_dir();

    let limiter = ratelimit::RateLimiter::per_minute(config.rate_limit_per_min).map(Arc::new);
    match &limiter {
        Some(_) => tracing::info!(
            per_min = config.rate_limit_per_min,
            "写接口限流已启用（按来源 IP）"
        ),
        None => tracing::warn!("写接口限流已关闭（RATE_LIMIT_PER_MIN=0）"),
    }

    let app = api::router(
        AppState::new(Arc::new(PgStore::new(pool)), limiter),
        static_dir,
    );
    let listener = tokio::net::TcpListener::bind(config.bind_addr).await?;
    tracing::info!("打开 http://{} 就能开始下棋", config.bind_addr);

    // 要 ConnectInfo 才能拿到来源 IP —— 限流按 IP 分桶靠它，别改回 `serve(listener, app)`。
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;
    Ok(())
}

async fn shutdown_signal() {
    if let Err(err) = tokio::signal::ctrl_c().await {
        tracing::error!(error = %err, "监听退出信号失败");
    }
    tracing::info!("收到退出信号，正在关闭");
}
