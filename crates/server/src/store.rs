//! 对局存储抽象：把 handler 和 Postgres 解耦。
//!
//! 参考 rustack 的 "trait 定义在边界、实现放在外围" 做法：
//! - [`PgStore`] 委托 `db.rs` 的现有函数，**生产行为一行没改**；
//! - [`InMemoryStore`] 让路由层能在没有 Postgres 的机器上跑完整对局。
//!
//! 为什么要这层：拆出 lib 之后 handler 能被 import 了，但 `AppState` 里还钉着 `PgPool`，
//! 任何 handler 单测都得先连库。把存储抽成 trait 之后，"建局→入座→落子→终局"这条
//! 闭环可以在毫秒级离线跑完，真库行为仍由 `scripts/smoke.sh` 45 项端到端检查覆盖。
//!
//! 用 `BoxFuture` 而不是 `async fn in trait`：后者对 `dyn` 不对象安全，
//! 而 `AppState` 要持有 `Arc<dyn GameStore>` 才能在两种实现间切换。

use std::{collections::HashMap, sync::Mutex};

use futures_util::future::BoxFuture;
use nine_grid_bot::Difficulty;
use nine_grid_core::{FIRST_MARK, Game, GameState, Mark};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    db::{
        BOT_ID, GameSnapshot, LeaderboardEntry, MoveView, PlayerGame, PlayerProfile, Seat, Seats,
    },
    error::AppError,
};

type Fut<'a, T> = BoxFuture<'a, Result<T, AppError>>;

/// 对局存储的能力边界。所有方法都与目标状态无关，方便两种实现互换。
pub trait GameStore: Send + Sync + std::fmt::Debug {
    /// 健康检查：真实实现执行 `select 1`，内存实现永远返回 Ok。
    fn health<'a>(&'a self) -> Fut<'a, ()>;

    fn create_game<'a>(
        &'a self,
        player_id: Uuid,
        handle: Option<&'a str>,
    ) -> Fut<'a, (GameSnapshot, String)>;

    fn join_game<'a>(
        &'a self,
        code: &'a str,
        player_id: Uuid,
        handle: Option<&'a str>,
    ) -> Fut<'a, (GameSnapshot, String)>;

    fn seat_bot<'a>(
        &'a self,
        code: &'a str,
        caller: Uuid,
        difficulty: Difficulty,
        seat_token: Option<&'a str>,
    ) -> Fut<'a, GameSnapshot>;

    fn play<'a>(
        &'a self,
        code: &'a str,
        player_id: Uuid,
        position: u8,
        expected_version: Option<i64>,
        seat_token: Option<&'a str>,
    ) -> Fut<'a, GameSnapshot>;

    fn snapshot<'a>(&'a self, code: &'a str) -> Fut<'a, GameSnapshot>;

    fn leaderboard<'a>(&'a self) -> Fut<'a, Vec<LeaderboardEntry>>;

    /// 单个玩家的战绩档案；没有这个人返回 [`AppError::NotFound`]。
    fn player_profile<'a>(&'a self, player_id: Uuid) -> Fut<'a, PlayerProfile>;
}

/// 生产实现：薄薄一层委托给 `db.rs`，行为与拆分前逐字一致。
#[derive(Debug, Clone)]
pub struct PgStore {
    pool: PgPool,
}

impl PgStore {
    #[must_use]
    pub const fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

impl GameStore for PgStore {
    fn health(&self) -> Fut<'_, ()> {
        Box::pin(async move {
            sqlx::query("select 1").execute(&self.pool).await?;
            Ok(())
        })
    }

    fn create_game<'a>(
        &'a self,
        player_id: Uuid,
        handle: Option<&'a str>,
    ) -> Fut<'a, (GameSnapshot, String)> {
        Box::pin(async move { crate::db::create_game(&self.pool, player_id, handle).await })
    }

    fn join_game<'a>(
        &'a self,
        code: &'a str,
        player_id: Uuid,
        handle: Option<&'a str>,
    ) -> Fut<'a, (GameSnapshot, String)> {
        Box::pin(async move { crate::db::join_game(&self.pool, code, player_id, handle).await })
    }

    fn seat_bot<'a>(
        &'a self,
        code: &'a str,
        caller: Uuid,
        difficulty: Difficulty,
        seat_token: Option<&'a str>,
    ) -> Fut<'a, GameSnapshot> {
        Box::pin(async move {
            crate::db::seat_bot(&self.pool, code, caller, difficulty, seat_token).await
        })
    }

    fn play<'a>(
        &'a self,
        code: &'a str,
        player_id: Uuid,
        position: u8,
        expected_version: Option<i64>,
        seat_token: Option<&'a str>,
    ) -> Fut<'a, GameSnapshot> {
        Box::pin(async move {
            crate::db::play(
                &self.pool,
                code,
                player_id,
                position,
                expected_version,
                seat_token,
            )
            .await
        })
    }

    fn snapshot<'a>(&'a self, code: &'a str) -> Fut<'a, GameSnapshot> {
        Box::pin(async move { crate::db::snapshot(&self.pool, code).await })
    }

    fn leaderboard(&self) -> Fut<'_, Vec<LeaderboardEntry>> {
        Box::pin(async move { crate::db::leaderboard(&self.pool).await })
    }

    fn player_profile<'a>(&'a self, player_id: Uuid) -> Fut<'a, PlayerProfile> {
        Box::pin(async move { crate::db::player_profile(&self.pool, player_id).await })
    }
}

/// 测试专用内存实现。规则裁决复用 `nine_grid_core`，所以"规则只有一份"在这里也成立。
///
/// 刻意**不**做：座位令牌的 SHA-256 存储（这里直接比明文）、bot 应招（测试显式落子）、
/// 战绩榜（返回空）。这些是生产行为，由 45 项冒烟覆盖，不在路由单测里重写一遍 ——
/// 重写反而会产生"测试通过但生产不一致"的假安全感。
#[derive(Debug, Default)]
pub struct InMemoryStore {
    games: Mutex<HashMap<String, MemGame>>,
}

#[derive(Debug)]
struct MemGame {
    state: GameState,
    version: i64,
    difficulty: Difficulty,
    o: Option<Seat>,
    x: Option<Seat>,
    o_token: Option<String>,
    x_token: Option<String>,
    moves: Vec<(Mark, u8, Uuid)>,
}

impl InMemoryStore {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    fn snapshot_of(game: &MemGame, code: &str) -> Result<GameSnapshot, AppError> {
        let sequence: Vec<(Mark, u8)> =
            game.moves.iter().map(|(mark, pos, _)| (*mark, *pos)).collect();
        let replayed = Game::replay_with(&sequence, game.state != GameState::Waiting)
            .map_err(AppError::from_rule)?;
        Ok(GameSnapshot {
            code: code.to_owned(),
            state: game.state,
            turn: replayed.turn(),
            board: *replayed.board().cells(),
            plies: replayed.plies(),
            version: game.version,
            winner: nine_grid_core::winner_mark(game.state),
            players: Seats {
                o: game.o.clone(),
                x: game.x.clone(),
            },
            moves: game
                .moves
                .iter()
                .enumerate()
                .map(|(i, (mark, pos, _))| MoveView {
                    ply: i16::try_from(i + 1).unwrap_or(i16::MAX),
                    mark: *mark,
                    position: *pos,
                })
                .collect(),
            bot_difficulty: game.difficulty,
        })
    }

    fn guard(game: &MemGame, mark: Mark, token: Option<&str>) -> Result<(), AppError> {
        let expected = match mark {
            Mark::O => game.o_token.as_deref(),
            Mark::X => game.x_token.as_deref(),
        };
        match (expected, token) {
            (None, _) => Err(AppError::forbidden("missing_seat_token", "缺少座位凭证")),
            (Some(_), None) => Err(AppError::forbidden("missing_seat_token", "缺少座位凭证")),
            (Some(want), Some(got)) if want != got => {
                Err(AppError::forbidden("invalid_seat_token", "座位凭证不对"))
            }
            _ => Ok(()),
        }
    }

    fn seat_of(game: &MemGame, player_id: Uuid) -> Option<Mark> {
        if game.o.as_ref().is_some_and(|s| s.id == player_id) {
            Some(FIRST_MARK)
        } else if game.x.as_ref().is_some_and(|s| s.id == player_id) {
            Some(FIRST_MARK.other())
        } else {
            None
        }
    }

    /// 把一个玩家的所有终局摊成档案。统计口径与 SQL 版一致：
    /// 只算真人对真人，人机局仍列在最近对局里但打标记。
    fn profile_of(
        games: &HashMap<String, MemGame>,
        player_id: Uuid,
    ) -> Result<PlayerProfile, AppError> {
        let mut found = false;
        let mut handle: Option<String> = None;
        let mut finished: Vec<(&String, &MemGame, Mark)> = Vec::new();

        for (code, game) in games {
            let Some(mark) = Self::seat_of(game, player_id) else {
                continue;
            };
            found = true;
            let seat = if matches!(mark, Mark::O) {
                game.o.as_ref()
            } else {
                game.x.as_ref()
            };
            if let Some(name) = seat.and_then(|s| s.handle.clone()) {
                handle = Some(name);
            }
            if game.state.is_over() {
                finished.push((code, game, mark));
            }
        }

        if !found {
            return Err(AppError::NotFound);
        }

        // 房间码递增生成，倒序即"最近的在前"
        finished.sort_by(|a, b| b.0.cmp(a.0));
        finished.truncate(usize::try_from(crate::db::RECENT_GAMES).unwrap_or(20));

        let (mut played, mut wins, mut draws) = (0_i64, 0_i64, 0_i64);
        let recent = finished
            .iter()
            .map(|(code, game, mark)| {
                let opponent = if matches!(mark, Mark::O) {
                    game.x.as_ref()
                } else {
                    game.o.as_ref()
                };
                let opponent_is_bot = opponent.is_some_and(|s| s.is_bot);
                let outcome = crate::db::outcome_of(game.state, *mark);
                // 人机局不进胜率，和战绩榜同一把尺子
                if !opponent_is_bot {
                    played += 1;
                    match outcome {
                        "win" => wins += 1,
                        "draw" => draws += 1,
                        _ => {}
                    }
                }
                PlayerGame {
                    code: (*code).clone(),
                    state: game.state.as_str(),
                    your_mark: if matches!(mark, Mark::O) { "O" } else { "X" },
                    result: outcome,
                    opponent: opponent.and_then(|s| s.handle.clone()),
                    opponent_is_bot,
                    plies: i16::try_from(game.moves.len()).unwrap_or(i16::MAX),
                    played_on: String::new(),
                }
            })
            .collect();

        Ok(PlayerProfile {
            player_id,
            display_name: handle.clone(),
            handle,
            played,
            wins,
            losses: played - wins - draws,
            draws,
            win_rate: if played > 0 {
                wins as f64 / played as f64
            } else {
                0.0
            },
            ranked: played >= crate::db::MIN_RANKED_GAMES,
            min_games: crate::db::MIN_RANKED_GAMES,
            recent,
        })
    }
}

impl GameStore for InMemoryStore {
    fn health(&self) -> Fut<'_, ()> {
        Box::pin(async { Ok(()) })
    }

    fn create_game<'a>(
        &'a self,
        player_id: Uuid,
        handle: Option<&'a str>,
    ) -> Fut<'a, (GameSnapshot, String)> {
        Box::pin(async move {
            let mut games = self.games.lock().expect("内存存储锁被污染");
            for n in 0.. {
                let code = format!("MEM{n:03}");
                if games.contains_key(&code) {
                    continue;
                }
                let token = format!("tok-{code}-o");
                let game = MemGame {
                    state: GameState::Waiting,
                    version: 0,
                    difficulty: Difficulty::Hard,
                    o: Some(Seat {
                        id: player_id,
                        handle: handle.map(str::to_owned),
                        is_bot: false,
                    }),
                    x: None,
                    o_token: Some(token.clone()),
                    x_token: None,
                    moves: Vec::new(),
                };
                let snapshot = Self::snapshot_of(&game, &code)?;
                games.insert(code, game);
                return Ok((snapshot, token));
            }
            unreachable!("内存存储空间不会耗尽")
        })
    }

    fn join_game<'a>(
        &'a self,
        code: &'a str,
        player_id: Uuid,
        handle: Option<&'a str>,
    ) -> Fut<'a, (GameSnapshot, String)> {
        Box::pin(async move {
            let mut games = self.games.lock().expect("内存存储锁被污染");
            let game = games.get_mut(code).ok_or(AppError::NotFound)?;
            if game.state != GameState::Waiting {
                return Err(AppError::conflict("game_full", "这一局已经有对手了"));
            }
            if Self::seat_of(game, player_id).is_some() {
                return Err(AppError::conflict(
                    "cannot_play_yourself",
                    "这是你自己建的房间，等对手来吧",
                ));
            }
            let token = format!("tok-{code}-x");
            game.x = Some(Seat {
                id: player_id,
                handle: handle.map(str::to_owned),
                is_bot: false,
            });
            game.x_token = Some(token.clone());
            game.state = GameState::InProgress;
            game.version += 1;
            let snapshot = Self::snapshot_of(game, code)?;
            Ok((snapshot, token))
        })
    }

    fn seat_bot<'a>(
        &'a self,
        code: &'a str,
        caller: Uuid,
        difficulty: Difficulty,
        seat_token: Option<&'a str>,
    ) -> Fut<'a, GameSnapshot> {
        Box::pin(async move {
            let mut games = self.games.lock().expect("内存存储锁被污染");
            let game = games.get_mut(code).ok_or(AppError::NotFound)?;
            if Self::seat_of(game, caller) != Some(FIRST_MARK) {
                return Err(AppError::forbidden("not_host", "只有建局者能邀请机器人"));
            }
            Self::guard(game, FIRST_MARK, seat_token)?;
            if game.state != GameState::Waiting {
                return Err(AppError::conflict("game_full", "这一局已经开始了"));
            }
            game.x = Some(Seat {
                id: BOT_ID,
                handle: Some("机器人".to_owned()),
                is_bot: true,
            });
            game.x_token = Some(format!("tok-{code}-bot"));
            game.difficulty = difficulty;
            game.state = GameState::InProgress;
            game.version += 1;
            Self::snapshot_of(game, code)
        })
    }

    fn play<'a>(
        &'a self,
        code: &'a str,
        player_id: Uuid,
        position: u8,
        expected_version: Option<i64>,
        seat_token: Option<&'a str>,
    ) -> Fut<'a, GameSnapshot> {
        Box::pin(async move {
            let mut games = self.games.lock().expect("内存存储锁被污染");
            let game = games.get_mut(code).ok_or(AppError::NotFound)?;
            if let Some(expected) = expected_version
                && expected != game.version
            {
                return Err(AppError::conflict(
                    "stale_version",
                    "有人抢先走了一步，刷新后重试",
                ));
            }
            let mark = Self::seat_of(game, player_id)
                .ok_or_else(|| AppError::forbidden("not_a_player", "你不是这局棋的玩家"))?;
            Self::guard(game, mark, seat_token)?;

            let mut replayed = Game::replay_with(
                &game.moves.iter().map(|(m, p, _)| (*m, *p)).collect::<Vec<_>>(),
                game.state != GameState::Waiting,
            )
            .map_err(AppError::from_rule)?;
            // 越界、格子被占、不是你的回合、已终局 —— 全由 core 的 apply 统一裁决。
            replayed.apply(mark, position).map_err(AppError::from_rule)?;
            game.moves.push((mark, position, player_id));
            game.state = replayed.state();
            game.version += 1;
            Self::snapshot_of(game, code)
        })
    }

    fn snapshot<'a>(&'a self, code: &'a str) -> Fut<'a, GameSnapshot> {
        Box::pin(async move {
            let games = self.games.lock().expect("内存存储锁被污染");
            Self::snapshot_of(games.get(code).ok_or(AppError::NotFound)?, code)
        })
    }

    fn leaderboard(&self) -> Fut<'_, Vec<LeaderboardEntry>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    /// 内存版档案：直接扫自己的对局表。
    ///
    /// 与生产实现的差异只有两处，都写在这里而不是藏起来：
    /// 没有真实时间（所以 `played_on` 为空，页面显示「—」），
    /// 名字不做同名消歧（榜本身是空的，没有"榜上第几个小明"这回事）。
    fn player_profile<'a>(&'a self, player_id: Uuid) -> Fut<'a, PlayerProfile> {
        Box::pin(async move {
            let games = self.games.lock().expect("内存存储锁被污染");
            Self::profile_of(&games, player_id)
        })
    }
}
