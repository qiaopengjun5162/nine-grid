//! 九宫棋 Web 服务的可复用部分。
//!
//! 拆出 lib 的目的：`api::router` 和 `AppError` 能被集成测试 import，
//! 不必再起一个真服务 + 真 Postgres 才能测路由层。启动逻辑留在 `main.rs`。
//! 模块边界与依赖方向和拆分前完全一致 —— 这里只改可见性，不改行为。

pub mod api;
pub mod config;
pub mod db;
pub mod error;
pub mod events;
pub mod ratelimit;
pub mod store;

pub use config::Config;
pub use error::AppError;
pub use events::{AppState, GameEvent};
pub use ratelimit::RateLimiter;
pub use store::{GameStore, InMemoryStore, PgStore};

/// 前端文件从哪读。按优先级：
///
/// 1. `STATIC_DIR` 环境变量 —— 部署时想放哪就放哪；
/// 2. **可执行文件旁边的 `static/`** —— 发布包解压即用，不依赖编译期路径；
/// 3. 源码目录下的 `crates/server/static` —— `cargo run` 开发时用。
///
/// 第 2 条是刻意加的：`env!("CARGO_MANIFEST_DIR")` 是**编译时**的绝对路径，
/// 在 CI 机器上是 `/home/runner/work/...`，原样搬到发布包里就会指到不存在的目录。
#[must_use]
pub fn resolve_static_dir() -> std::path::PathBuf {
    if let Some(dir) = std::env::var_os("STATIC_DIR") {
        return std::path::PathBuf::from(dir);
    }

    if let Ok(exe) = std::env::current_exe()
        && let Some(parent) = exe.parent()
    {
        let beside_exe = parent.join("static");
        if beside_exe.join("index.html").is_file() {
            return beside_exe;
        }
    }

    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("static")
}
