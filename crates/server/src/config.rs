//! 运行期配置：全部来自环境变量（`.env` 可选）。
//!
//! 参考 rustack 的 `settings.rs` 做了三件事，但**没有**引入它的 YAML schema / OnceLock：
//! 九宫棋只有 4 个变量，加一整套配置框架不划算。这里只抄真正解决问题的部分：
//! 1. 每个值都校验，拼错了立刻报错，不静默采用默认值；
//! 2. 错误里给候选名，让人一眼看出把 `BIND_ADDR` 写成了 `BIND_ADDRESS`；
//! 3. `Debug` 给 `DATABASE_URL` 打码 —— 连接串里可能有密码，日志不能原样打印。

use std::{env, fmt, net::SocketAddr};

use anyhow::{Context, Result};

/// 已知的环境变量名。校验未知键时会拿它做"你是不是想写这个"的提示。
const KNOWN_KEYS: [&str; 4] = ["DATABASE_URL", "BIND_ADDR", "STATIC_DIR", "RATE_LIMIT_PER_MIN"];

/// 运行期配置。
///
/// 刻意**不** derive `Debug`：手工实现以便给 `database_url` 打码。
/// 事件总线、tracing 里到处都有 `AppState` 的 Debug，漏一次密码就是事故。
pub struct Config {
    pub database_url: String,
    pub bind_addr: SocketAddr,
    /// 每个 IP 每分钟允许的写请求数；0 表示关闭限流
    pub rate_limit_per_min: u32,
    pub static_dir: Option<String>,
}

impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("database_url", &redact_url(&self.database_url))
            .field("bind_addr", &self.bind_addr)
            .field("rate_limit_per_min", &self.rate_limit_per_min)
            .field("static_dir", &self.static_dir)
            .finish()
    }
}

/// 只保留 scheme + host + port + db 名，丢掉 userinfo 和 query。
fn redact_url(url: &str) -> String {
    // postgres://user:pass@host:5432/db?sslmode=require → host:5432/db
    let after_scheme = url.split_once("://").map_or(url, |(_, rest)| rest);
    let after_auth = after_scheme.rsplit_once('@').map_or(after_scheme, |(_, rest)| rest);
    let without_query = after_auth.split_once('?').map_or(after_auth, |(head, _)| head);
    format!("***@{without_query}")
}

/// 找最像的已知键：按最长公共前缀打分。
/// 用前缀而不是编辑距离，是为了让 `BIND_ADDRESS` 也能指回 `BIND_ADDR`
/// —— 这类"多写了几个字母"的拼错，编辑距离往往大于 2。
fn closest_key(raw: &str) -> Option<&'static str> {
    KNOWN_KEYS
        .iter()
        .copied()
        .filter(|known| {
            let prefix_len = raw.bytes().zip(known.bytes()).take_while(|(a, b)| a == b).count();
            prefix_len >= 5
        })
        .max_by_key(|known| raw.bytes().zip(known.bytes()).take_while(|(a, b)| a == b).count())
}

impl Config {
    /// 从环境变量构造配置。
    ///
    /// # Errors
    /// `BIND_ADDR` 不是 `host:port`、`RATE_LIMIT_PER_MIN` 不是非负整数、
    /// 或出现疑似拼错的配置键时返回错误。
    pub fn from_env() -> Result<Self> {
        Self::from_vars(env::vars())
    }

    /// 可注入的构造入口，方便单测校验逻辑而不污染进程环境。
    ///
    /// # Errors
    /// 同 [`Self::from_env`]。
    pub fn from_vars<I>(vars: I) -> Result<Self>
    where
        I: IntoIterator<Item = (String, String)>,
    {
        let mut found: Vec<(String, String)> = Vec::new();
        let mut hints = Vec::new();

        for (key, value) in vars {
            if KNOWN_KEYS.contains(&key.as_str()) {
                found.push((key, value));
            } else if looks_like_config_typo(&key) {
                let hint = closest_key(&key)
                    .map(|known| format!(" → 你是不是想写 {known}?"))
                    .unwrap_or_default();
                hints.push(format!("{key}{hint}"));
            }
        }

        if !hints.is_empty() {
            hints.sort();
            anyhow::bail!("配置键疑似拼错：{}", hints.join("；"));
        }

        let get = |name: &str| found.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());

        let database_url =
            get("DATABASE_URL").unwrap_or_else(|| "postgres://localhost:5432/nine_grid".to_owned());
        validate_database_url(&database_url)?;

        let bind_raw = get("BIND_ADDR").unwrap_or_else(|| "127.0.0.1:8080".to_owned());
        let bind_addr: SocketAddr = bind_raw
            .parse()
            .context("BIND_ADDR 需要是 host:port 形式，例如 127.0.0.1:8080")?;

        // 默认 300：一局棋正常人也就几十次写请求，300 足够宽松；
        // 真被刷时这个数会把「一秒建一万局」压到「一分钟三百局」。
        let rate_limit_per_min = match get("RATE_LIMIT_PER_MIN") {
            Some(raw) => {
                raw.parse().context("RATE_LIMIT_PER_MIN 需要是非负整数，0 表示关闭限流")?
            }
            None => 300,
        };

        Ok(Self {
            database_url,
            bind_addr,
            rate_limit_per_min,
            static_dir: get("STATIC_DIR"),
        })
    }
}

/// 只拦明显的畸形连接串：scheme 不对或没有 host。
/// 不做"必须包含密码"这类假设 —— 本机 peer 认证就是没密码的。
fn validate_database_url(url: &str) -> Result<()> {
    let (scheme, rest) = url
        .split_once("://")
        .context("DATABASE_URL 缺少 scheme，应形如 postgres://host:5432/db")?;
    anyhow::ensure!(
        scheme == "postgres" || scheme == "postgresql",
        "DATABASE_URL 的 scheme 必须是 postgres/postgresql，实际是 {scheme}"
    );
    let host = rest.rsplit_once('@').map_or(rest, |(_, h)| h);
    anyhow::ensure!(
        !host.is_empty() && !host.starts_with('/'),
        "DATABASE_URL 缺少 host"
    );
    Ok(())
}

/// 只认"像配置但拼错"的键，避免把 PATH / HOME 这类正常环境变量当成嫌疑犯。
fn looks_like_config_typo(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    ["DATABASE", "BIND", "STATIC", "RATE_LIMIT"]
        .iter()
        .any(|prefix| upper.starts_with(prefix) && !KNOWN_KEYS.contains(&upper.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
    }

    #[test]
    fn defaults_match_documented_values() {
        let cfg = Config::from_vars(vars(&[])).unwrap();
        assert_eq!(cfg.bind_addr.to_string(), "127.0.0.1:8080");
        assert_eq!(cfg.rate_limit_per_min, 300);
        assert!(cfg.static_dir.is_none());
    }

    #[test]
    fn typo_in_bind_addr_is_reported_with_hint() {
        let err = Config::from_vars(vars(&[("BIND_ADDRESS", "127.0.0.1:8080")]))
            .unwrap_err()
            .to_string();
        assert!(err.contains("BIND_ADDR"), "{err}");
    }

    #[test]
    fn typo_in_rate_limit_is_reported_with_hint() {
        let err = Config::from_vars(vars(&[("RATE_LIMIT_PER_MINT", "300")]))
            .unwrap_err()
            .to_string();
        assert!(err.contains("RATE_LIMIT_PER_MIN"), "{err}");
    }

    #[test]
    fn invalid_bind_addr_fails_fast() {
        assert!(Config::from_vars(vars(&[("BIND_ADDR", "not-an-address")])).is_err());
    }

    #[test]
    fn negative_rate_limit_fails_fast() {
        assert!(Config::from_vars(vars(&[("RATE_LIMIT_PER_MIN", "-1")])).is_err());
    }

    #[test]
    fn zero_rate_limit_disables_limiter() {
        let cfg = Config::from_vars(vars(&[("RATE_LIMIT_PER_MIN", "0")])).unwrap();
        assert_eq!(cfg.rate_limit_per_min, 0);
    }

    #[test]
    fn malformed_database_url_fails_fast() {
        assert!(Config::from_vars(vars(&[("DATABASE_URL", "localhost:5432/db")])).is_err());
        assert!(Config::from_vars(vars(&[("DATABASE_URL", "mysql://localhost/db")])).is_err());
    }

    #[test]
    fn debug_redacts_password_and_query() {
        let cfg = Config::from_vars(vars(&[(
            "DATABASE_URL",
            "postgres://alice:supersecret@db.internal:5432/nine_grid?sslmode=require",
        )]))
        .unwrap();
        let debug = format!("{cfg:?}");
        assert!(!debug.contains("supersecret"), "{debug}");
        assert!(!debug.contains("alice"), "{debug}");
        assert!(!debug.contains("sslmode"), "{debug}");
        assert!(debug.contains("db.internal:5432/nine_grid"), "{debug}");
    }

    #[test]
    fn unrelated_env_vars_are_ignored() {
        let cfg = Config::from_vars(vars(&[
            ("PATH", "/usr/bin"),
            ("HOME", "/home/tester"),
            ("RUST_LOG", "debug"),
        ]))
        .unwrap();
        assert_eq!(cfg.rate_limit_per_min, 300);
    }
}
