use nine_grid_bot::Difficulty;
use nine_grid_core::{FIRST_MARK, Game, GameState, Mark};
use rand::RngExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{
    PgConnection, PgPool, Postgres, Row,
    postgres::{PgPoolOptions, PgRow},
};
use uuid::Uuid;

use crate::error::AppError;

/// 房间码字母表：去掉 I / L / O / 0 / 1，避免手输时看错
const ROOM_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const ROOM_LEN: usize = 6;

/// 机器人的固定身份。
///
/// 它就是一个普通的 `players` 行 —— 这是有意的：机器人**不是特权角色**，
/// 它的落子同样要走规则校验、同样写进棋谱、同样占用一个座位。
/// 将来换成真人对手或链上地址，这一列代码不用动。
pub const BOT_ID: Uuid = Uuid::from_u128(0xb070);
const BOT_HANDLE: &str = "机器人";

/// 生成座位凭证：返回「给客户端的明文」与「入库的哈希」。
///
/// 明文只在签发这一次出现，服务端不保留 —— 即使库被读走，也拿不到能用的凭证。
/// 32 字节随机量，够这局棋用到结束。
fn issue_seat_token() -> (String, String) {
    let mut rng = rand::rng();
    let bytes: Vec<u8> = (0..32).map(|_| rng.random::<u8>()).collect();
    let raw: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let hash = hash_seat_token(&raw);
    (raw, hash)
}

fn hash_seat_token(raw: &str) -> String {
    Sha256::digest(raw.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// 校验「你是不是这个座位」。
///
/// 顺序是刻意的：先看这一局有没有这个座位的凭证，再看调用方带没带对。
/// 两种情况给不同的错误码，前端才能给出「这局不是从这台设备开的」这种人话。
async fn verify_seat_token(
    tx: &mut PgConnection,
    game_id: Uuid,
    mark: Mark,
    presented: Option<&str>,
) -> Result<(), AppError> {
    let stored: Option<String> =
        sqlx::query_scalar("select token_hash from seat_tokens where game_id = $1 and mark = $2")
            .bind(game_id)
            .bind(mark.code())
            .fetch_optional(&mut *tx)
            .await?;

    let expected = stored.ok_or_else(|| {
        AppError::forbidden(
            "missing_seat_token",
            "这一局开在本迁移之前，没有座位凭证，无法继续落子",
        )
    })?;
    let presented = presented.ok_or_else(|| {
        AppError::forbidden(
            "missing_seat_token",
            "缺少座位凭证 —— 这局不是从这台设备开的，换回建局的那个浏览器",
        )
    })?;

    if hash_seat_token(presented) != expected {
        return Err(AppError::forbidden("bad_seat_token", "座位凭证不对"));
    }
    Ok(())
}

/// 连接数据库并把 migrations 全部应用一遍
pub async fn connect(database_url: &str) -> anyhow::Result<PgPool> {
    let pool = PgPoolOptions::new().max_connections(8).connect(database_url).await?;
    sqlx::migrate!("../../migrations").run(&pool).await?;
    Ok(pool)
}

#[derive(Debug, Clone, Serialize)]
pub struct Seat {
    pub id: Uuid,
    pub handle: Option<String>,
    /// 这个座位是不是机器人。前端据此显示名字、隐藏「邀请对手」之类的入口。
    pub is_bot: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Seats {
    pub o: Option<Seat>,
    pub x: Option<Seat>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MoveView {
    pub ply: i16,
    pub mark: Mark,
    pub position: u8,
}

/// 返回给前端的完整快照。
///
/// 注意 `board` 是**算出来的**，不是存出来的 —— 它来自 `moves` 的重放结果。
#[derive(Debug, Clone, Serialize)]
pub struct GameSnapshot {
    pub code: String,
    pub state: GameState,
    pub turn: Mark,
    pub board: [Option<Mark>; 9],
    pub plies: u8,
    pub version: i64,
    pub winner: Option<Mark>,
    pub players: Seats,
    pub moves: Vec<MoveView>,
    /// 机器人难度（只有 X 座位是机器人时有意义，前端据此显示档位）
    pub bot_difficulty: Difficulty,
}

impl GameSnapshot {
    /// 某个玩家在这局里执什么子
    pub fn mark_of(&self, player_id: Uuid) -> Option<Mark> {
        if self.players.o.as_ref().is_some_and(|seat| seat.id == player_id) {
            Some(Mark::O)
        } else if self.players.x.as_ref().is_some_and(|seat| seat.id == player_id) {
            Some(Mark::X)
        } else {
            None
        }
    }
}

#[derive(Debug)]
struct GameRow {
    id: Uuid,
    state: GameState,
    version: i64,
    bot_difficulty: Difficulty,
}

/// 建局：创建者执 O 先手，等待对手加入
pub async fn create_game(
    pool: &PgPool,
    player_id: Uuid,
    handle: Option<&str>,
) -> Result<(GameSnapshot, String), AppError> {
    upsert_player(pool, player_id, handle).await?;

    // 房间码冲突概率极低，但仍然要处理；重试 8 次仍冲突就报错
    for _ in 0..8 {
        let code = random_room_code();
        let id = Uuid::new_v4();

        let mut tx = pool.begin().await?;
        let inserted = sqlx::query(
            "insert into games (id, code, state, turn) values ($1, $2, $3, $4)
             on conflict (code) do nothing",
        )
        .bind(id)
        .bind(&code)
        .bind(GameState::Waiting.as_str())
        .bind(FIRST_MARK.code())
        .execute(&mut *tx)
        .await?;

        if inserted.rows_affected() == 0 {
            continue;
        }

        sqlx::query("insert into game_players (game_id, player_id, mark) values ($1, $2, $3)")
            .bind(id)
            .bind(player_id)
            .bind(FIRST_MARK.code())
            .execute(&mut *tx)
            .await?;

        let (seat_token, token_hash) = issue_seat_token();
        sqlx::query("insert into seat_tokens (game_id, mark, token_hash) values ($1, $2, $3)")
            .bind(id)
            .bind(FIRST_MARK.code())
            .bind(&token_hash)
            .execute(&mut *tx)
            .await?;

        tx.commit().await?;
        return Ok((snapshot(pool, &code).await?, seat_token));
    }

    Err(AppError::Internal("房间号分配失败，请重试".to_owned()))
}

/// 加入一局正在等人的棋，加入者执 X
pub async fn join_game(
    pool: &PgPool,
    code: &str,
    player_id: Uuid,
    handle: Option<&str>,
) -> Result<(GameSnapshot, String), AppError> {
    upsert_player(pool, player_id, handle).await?;

    let mut tx = pool.begin().await?;

    // FOR UPDATE 就是本地版的"账户锁"：同一局的并发请求会被串行化
    let game = lock_game(&mut tx, code).await?;

    if game.state != GameState::Waiting {
        return Err(AppError::conflict("game_full", "这一局已经有对手了"));
    }
    if seat_mark(&mut tx, game.id, player_id).await?.is_some() {
        return Err(AppError::conflict(
            "cannot_play_yourself",
            "这是你自己建的房间，等对手来吧",
        ));
    }

    sqlx::query("insert into game_players (game_id, player_id, mark) values ($1, $2, $3)")
        .bind(game.id)
        .bind(player_id)
        .bind(Mark::X.code())
        .execute(&mut *tx)
        .await?;

    // X 落座即开局（不产生落子，所以棋谱里看不出来 —— 重放时要靠库里的 state 补这个信息）
    sqlx::query(
        "update games
            set state = $2, turn = $3, version = version + 1, updated_at = now()
          where id = $1",
    )
    .bind(game.id)
    .bind(GameState::InProgress.as_str())
    .bind(FIRST_MARK.code())
    .execute(&mut *tx)
    .await?;

    let (seat_token, token_hash) = issue_seat_token();
    sqlx::query("insert into seat_tokens (game_id, mark, token_hash) values ($1, $2, $3)")
        .bind(game.id)
        .bind(Mark::X.code())
        .bind(&token_hash)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;
    Ok((snapshot(pool, code).await?, seat_token))
}

/// 让机器人坐进 X 座位。只有建局者（O 方）能邀请。
///
/// 走的是和真人加入完全相同的路径：占用同一个座位、让对局进入进行中。
/// 难度写在这一局上，之后机器人的每一次应招都按它走 —— 中途不能改，
/// 否则同一盘棋里机器人忽强忽弱，棋谱就没法解释了。
pub async fn seat_bot(
    pool: &PgPool,
    code: &str,
    caller: Uuid,
    difficulty: Difficulty,
    seat_token: Option<&str>,
) -> Result<GameSnapshot, AppError> {
    let mut tx = pool.begin().await?;
    let game = lock_game(&mut tx, code).await?;

    // 只有建局者（O 方）能邀请机器人。
    // 先判身份再判状态：别人房间里的状态对你来说无关紧要，直接说"你没这个权限"更清楚。
    if seat_mark(&mut tx, game.id, caller).await? != Some(FIRST_MARK) {
        return Err(AppError::forbidden("not_host", "只有建局者能邀请机器人"));
    }
    verify_seat_token(&mut tx, game.id, FIRST_MARK, seat_token).await?;
    if game.state != GameState::Waiting {
        return Err(AppError::conflict("game_full", "这一局已经开始了"));
    }

    upsert_player(&mut *tx, BOT_ID, Some(BOT_HANDLE)).await?;

    sqlx::query("insert into game_players (game_id, player_id, mark) values ($1, $2, $3)")
        .bind(game.id)
        .bind(BOT_ID)
        .bind(Mark::X.code())
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        "update games
            set state = $2, turn = $3, bot_difficulty = $4,
                version = version + 1, updated_at = now()
          where id = $1",
    )
    .bind(game.id)
    .bind(GameState::InProgress.as_str())
    .bind(FIRST_MARK.code())
    .bind(difficulty.as_str())
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    snapshot(pool, code).await
}

/// 落子。规则裁决全部交给 `nine_grid_core`，数据库只负责存取。
pub async fn play(
    pool: &PgPool,
    code: &str,
    player_id: Uuid,
    position: u8,
    expected_version: Option<i64>,
    seat_token: Option<&str>,
) -> Result<GameSnapshot, AppError> {
    let mut tx = pool.begin().await?;
    let game_row = lock_game(&mut tx, code).await?;

    if let Some(expected) = expected_version
        && expected != game_row.version
    {
        return Err(AppError::conflict(
            "stale_version",
            "有人抢先走了一步，刷新后重试",
        ));
    }

    let moves = load_moves(&mut *tx, game_row.id).await?;
    let sequence: Vec<(Mark, u8)> = moves.iter().map(|m| (m.mark, m.position)).collect();
    let started = game_row.state != GameState::Waiting;
    let mut game = Game::replay_with(&sequence, started).map_err(AppError::from_rule)?;

    let mark = seat_mark(&mut tx, game_row.id, player_id)
        .await?
        .ok_or_else(|| AppError::forbidden("not_a_player", "你不是这局棋的玩家"))?;

    // 知道 player_id 不等于坐在这把椅子上 —— 还要拿得出这把椅子的凭证。
    verify_seat_token(&mut tx, game_row.id, mark, seat_token).await?;

    record_move(&mut tx, game_row.id, &mut game, mark, position, player_id).await?;

    // 机器人在**同一个事务**里应招。
    //
    // 为什么不丢到后台任务：同步走完只有一种可观察状态，不会出现
    // "人类下完、机器人还没动"的中间态被人读到，也就不需要额外的状态字段
    // 来表达"正在思考"。代价是这一步多花不到 1 毫秒（见 bot crate 的测试耗时）。
    let bot_mark = seat_mark(&mut tx, game_row.id, BOT_ID).await?;
    if let Some(bot_mark) = bot_mark
        && !game.is_over()
        && game.turn() == bot_mark
        && let Some(reply) = nine_grid_bot::choose_move_with(&game, game_row.bot_difficulty)
    {
        record_move(&mut tx, game_row.id, &mut game, bot_mark, reply, BOT_ID).await?;
    }

    tx.commit().await?;
    snapshot(pool, code).await
}

/// 落一步棋：先过规则校验，再把 `moves` 与 `games` 一起推进。
///
/// 两个写操作必须在同一个事务里 —— 只写棋谱不更新状态，会让下一次重放错位。
async fn record_move(
    tx: &mut PgConnection,
    game_id: Uuid,
    game: &mut Game,
    mark: Mark,
    position: u8,
    player_id: Uuid,
) -> Result<(), AppError> {
    game.apply(mark, position).map_err(AppError::from_rule)?;
    let ply = i16::from(game.plies());

    sqlx::query(
        "insert into moves (game_id, ply, mark, position, player_id) values ($1, $2, $3, $4, $5)",
    )
    .bind(game_id)
    .bind(ply)
    .bind(mark.code())
    .bind(i16::from(position))
    .bind(player_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "update games
            set state = $2, turn = $3, plies = $4, version = version + 1, updated_at = now()
          where id = $1",
    )
    .bind(game_id)
    .bind(game.state().as_str())
    .bind(game.turn().code())
    .bind(ply)
    .execute(&mut *tx)
    .await?;

    Ok(())
}

/// 战绩榜里的一行。只统计真人对真人的终局对局。
#[derive(Debug, Clone, Serialize)]
pub struct LeaderboardEntry {
    pub player_id: Uuid,
    pub handle: Option<String>,
    /// 榜单上真正显示的名字：同名玩家会被加上 `#2`、`#3` 后缀，由
    /// [`disambiguate_handles`] 填。`handle` 保持原样，作为「他自己写的名字」。
    pub display_name: Option<String>,
    pub played: i64,
    pub wins: i64,
    pub losses: i64,
    pub draws: i64,
    /// 胜率，0.0–1.0；前端自己乘 100 显示
    pub win_rate: f64,
}

/// 上榜门槛：真人终局对局不足这个数就不进榜。
///
/// 原来只按 `wins` 排序，赢一局的新号就能压过下了二十场的人 —— 那个榜只能当
/// 「谁赢过」，不能当排名。改成「满 N 局才参与排名，按胜率排」，样本太小的
/// 极端值（1 战 1 胜）就不会出现在榜首。
pub const MIN_RANKED_GAMES: i64 = 5;

/// 战绩榜：只统计真人对真人的终局对局，且满 [`MIN_RANKED_GAMES`] 局才上榜。
///
/// 为什么排除人机局：否则挂个简单机器人刷一百局就能霸榜，数字就失去意义了。
/// 判定"人机局"的办法是看这局有没有机器人座位（player_id = BOT_ID）——
/// 不用加字段，机器人身份本来就是一个普通 players 行。
pub async fn leaderboard(pool: &PgPool) -> Result<Vec<LeaderboardEntry>, AppError> {
    let rows = sqlx::query(
        "with human_games as (
            select g.id, g.state
              from games g
             where g.state in ('o_won', 'x_won', 'draw')
               -- 两个座位都不是机器人
               and not exists (
                    select 1 from game_players gp
                     where gp.game_id = g.id and gp.player_id = $1
               )
         ),
         per_player as (
            select gp.player_id,
                   p.handle,
                   case
                     when hg.state = 'draw' then 'draw'
                     when (hg.state = 'o_won' and gp.mark = 1)
                       or (hg.state = 'x_won' and gp.mark = 2) then 'win'
                     else 'loss'
                   end as result
              from human_games hg
              join game_players gp on gp.game_id = hg.id
              join players p on p.id = gp.player_id
         )
         select player_id,
                max(handle) as handle,
                count(*)::bigint as played,
                count(*) filter (where result = 'win')::bigint as wins,
                count(*) filter (where result = 'loss')::bigint as losses,
                count(*) filter (where result = 'draw')::bigint as draws
           from per_player
          group by player_id
         having count(*) >= $2
          order by
            (count(*) filter (where result = 'win'))::float8 / count(*) desc,
            count(*) desc,
            wins desc
          limit 50",
    )
    .bind(BOT_ID)
    .bind(MIN_RANKED_GAMES)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .iter()
        .map(|row| {
            let played: i64 = row.try_get("played")?;
            let wins: i64 = row.try_get("wins")?;
            Ok(LeaderboardEntry {
                player_id: row.try_get("player_id")?,
                handle: row.try_get("handle")?,
                display_name: None,
                played,
                wins,
                losses: row.try_get("losses")?,
                draws: row.try_get("draws")?,
                win_rate: if played > 0 {
                    wins as f64 / played as f64
                } else {
                    0.0
                },
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?)
}

/// 给同名玩家消歧：榜单上第二个「小明」显示成「小明#2」。
///
/// 为什么不在 `handle` 上加唯一约束：昵称只是显示名，撞名是常事，
/// 为了消除显示歧义去拦住注册，是把成本转嫁给用户。也不能「先注册先占」——
/// 榜单是按胜率排的，谁排在前面谁拿干净的名字，才和用户看到的顺序一致。
///
/// 已知边界：如果有人真把昵称起成「小明#2」，而榜上恰好有两个「小明」，
/// 会出现两行看起来同名的记录。属于小概率文案撞车，不引入转义（转义更难读）。
pub fn disambiguate_handles(entries: &mut [LeaderboardEntry]) {
    let mut used: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for entry in entries.iter_mut() {
        let Some(handle) = entry.handle.clone() else {
            entry.display_name = None;
            continue;
        };
        let seen = used.entry(handle.clone()).or_insert(0);
        *seen += 1;
        entry.display_name = Some(if *seen == 1 {
            handle
        } else {
            format!("{handle}#{seen}")
        });
    }
}

/// 单个玩家的战绩档案：总战绩 + 最近几局。
///
/// 「战绩」的口径与战绩榜严格一致：**只算真人对真人**。人机局不进统计，
/// 但仍然出现在最近对局里并打上标记 —— 少下一局不该让页面看起来空空的，
/// 而把机器人算进胜率又会让数字失去意义。
#[derive(Debug, Serialize)]
pub struct PlayerProfile {
    pub player_id: Uuid,
    pub handle: Option<String>,
    /// 与战绩榜一致的名字（同名带 `#2` 后缀）；没上榜就是 `handle` 本身
    pub display_name: Option<String>,
    pub played: i64,
    pub wins: i64,
    pub losses: i64,
    pub draws: i64,
    /// 胜率，0.0–1.0；前端自己乘 100 显示
    pub win_rate: f64,
    /// 场次是否够上榜（口径同战绩榜）
    pub ranked: bool,
    /// 上榜门槛。页面要显示「还差几局」，数字不该在前端再抄一份
    pub min_games: i64,
    pub recent: Vec<PlayerGame>,
}

/// 档案里的一局。
#[derive(Debug, Serialize)]
pub struct PlayerGame {
    pub code: String,
    /// 终局状态：`o_won` / `x_won` / `draw`
    pub state: &'static str,
    /// 你在这局执什么子：`O` / `X`
    pub your_mark: &'static str,
    /// `win` / `loss` / `draw`
    pub result: &'static str,
    /// 对手昵称；没填昵称就是 `None`，前端退回短 id
    pub opponent: Option<String>,
    pub opponent_is_bot: bool,
    pub plies: i16,
    /// UTC 日期，`YYYY-MM-DD`
    pub played_on: String,
}

/// 一局的胜负归属：只认「你的子有没有连成线」。
///
/// 抽成纯函数是为了能被单测盯住 —— 这是页面上唯一一处「谁赢了」的判断，
/// 但它仍然不是规则：`state` 是服务端算好的终局，这里只做视角转换（我方 / 对方）。
pub const fn outcome_of(state: GameState, mark: Mark) -> &'static str {
    match (state, mark) {
        (GameState::Draw, _) => "draw",
        (GameState::OWon, Mark::O) | (GameState::XWon, Mark::X) => "win",
        (GameState::OWon, Mark::X) | (GameState::XWon, Mark::O) => "loss",
        // 没下完的局不会进档案（SQL 和内存实现都过滤了），这里给中性值，
        // 而不是让"还没下完"看起来像"输了"
        (GameState::Waiting | GameState::InProgress, _) => "pending",
    }
}

const fn mark_label(mark: Mark) -> &'static str {
    match mark {
        Mark::O => "O",
        Mark::X => "X",
    }
}

/// 档案里"最近几局"最多列几盘。够看出状态，又不至于让页面变成流水账。
pub const RECENT_GAMES: i64 = 20;

/// 读一个玩家的战绩档案。查不到这个人返回 [`AppError::NotFound`]。
pub async fn player_profile(pool: &PgPool, player_id: Uuid) -> Result<PlayerProfile, AppError> {
    let handle: Option<String> = sqlx::query("select handle from players where id = $1")
        .bind(player_id)
        .fetch_optional(pool)
        .await?
        .ok_or(AppError::NotFound)?
        .try_get("handle")?;

    let stats = sqlx::query(
        "with human_games as (
            select g.state, me.mark
              from game_players me
              join games g on g.id = me.game_id
             where me.player_id = $1
               and g.state in ('o_won', 'x_won', 'draw')
               -- 人机局整局排除，和战绩榜同一把尺子
               and not exists (
                    select 1 from game_players b
                     where b.game_id = g.id and b.player_id = $2
               )
         )
         select count(*)::bigint as played,
                count(*) filter (
                  where (state = 'o_won' and mark = 1)
                     or (state = 'x_won' and mark = 2)
                )::bigint as wins,
                count(*) filter (where state = 'draw')::bigint as draws
           from human_games",
    )
    .bind(player_id)
    .bind(BOT_ID)
    .fetch_one(pool)
    .await?;

    let played: i64 = stats.try_get("played")?;
    let wins: i64 = stats.try_get("wins")?;
    let draws: i64 = stats.try_get("draws")?;

    let recent = sqlx::query(
        "select g.code,
                g.state,
                g.plies,
                me.mark,
                to_char(g.updated_at at time zone 'utc', 'YYYY-MM-DD') as played_on,
                exists (
                    select 1 from game_players b
                     where b.game_id = g.id and b.player_id = $2
                ) as vs_bot,
                (
                    select p.handle
                      from game_players op
                      join players p on p.id = op.player_id
                     where op.game_id = g.id and op.player_id <> $1
                     limit 1
                ) as opponent
           from game_players me
           join games g on g.id = me.game_id
          where me.player_id = $1
            and g.state in ('o_won', 'x_won', 'draw')
          order by g.updated_at desc
          limit $3",
    )
    .bind(player_id)
    .bind(BOT_ID)
    .bind(RECENT_GAMES)
    .fetch_all(pool)
    .await?;

    let mut games = Vec::with_capacity(recent.len());
    for row in &recent {
        let state_text: String = row.try_get("state")?;
        let state = state_text
            .parse::<GameState>()
            .map_err(|_| AppError::Internal(format!("数据库里存在未知状态 {state_text}")))?;
        let mark_code: i16 = row.try_get("mark")?;
        let mark = if mark_code == 1 { Mark::O } else { Mark::X };
        games.push(PlayerGame {
            code: row.try_get("code")?,
            state: state.as_str(),
            your_mark: mark_label(mark),
            result: outcome_of(state, mark),
            opponent: row.try_get("opponent")?,
            opponent_is_bot: row.try_get::<bool, _>("vs_bot")?,
            plies: row.try_get("plies")?,
            played_on: row.try_get("played_on")?,
        });
    }

    // 名字跟战绩榜保持一致：从榜上取消歧后的显示名，没上榜就用他自己的昵称。
    // 多跑一条 50 行的聚合查询，换「点进详情不会突然少了个 #2」。
    let mut board = leaderboard(pool).await?;
    disambiguate_handles(&mut board);
    let display_name = board
        .iter()
        .find(|entry| entry.player_id == player_id)
        .and_then(|entry| entry.display_name.clone())
        .or_else(|| handle.clone());

    Ok(PlayerProfile {
        player_id,
        handle,
        display_name,
        played,
        wins,
        losses: played - wins - draws,
        draws,
        win_rate: if played > 0 {
            wins as f64 / played as f64
        } else {
            0.0
        },
        ranked: played >= MIN_RANKED_GAMES,
        min_games: MIN_RANKED_GAMES,
        recent: games,
    })
}

/// 读一局的完整快照（棋盘由棋谱重放得出）
pub async fn snapshot(pool: &PgPool, code: &str) -> Result<GameSnapshot, AppError> {
    let row = sqlx::query("select * from games where code = $1")
        .bind(code)
        .fetch_optional(pool)
        .await?
        .ok_or(AppError::NotFound)?;
    let game_row = row_to_game(&row)?;

    let moves = load_moves(pool, game_row.id).await?;
    let sequence: Vec<(Mark, u8)> = moves.iter().map(|m| (m.mark, m.position)).collect();
    let started = game_row.state != GameState::Waiting;
    let rules = Game::replay_with(&sequence, started)
        .map_err(|err| AppError::Internal(format!("棋谱重放失败: {err}")))?;

    if rules.state() != game_row.state {
        tracing::warn!(
            code,
            db_state = %game_row.state,
            replay_state = %rules.state(),
            "数据库状态与棋谱重放结果不一致，以棋谱为准"
        );
    }

    Ok(GameSnapshot {
        code: code.to_owned(),
        state: rules.state(),
        turn: rules.turn(),
        board: *rules.board().cells(),
        plies: rules.plies(),
        version: game_row.version,
        winner: nine_grid_core::winner_mark(rules.state()),
        players: load_seats(pool, game_row.id).await?,
        moves,
        bot_difficulty: game_row.bot_difficulty,
    })
}

fn random_room_code() -> String {
    let mut rng = rand::rng();
    (0..ROOM_LEN)
        .map(|_| char::from(ROOM_ALPHABET[rng.random_range(0..ROOM_ALPHABET.len())]))
        .collect()
}

async fn upsert_player<'e, E>(
    executor: E,
    player_id: Uuid,
    handle: Option<&str>,
) -> Result<(), AppError>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    sqlx::query(
        "insert into players (id, handle) values ($1, $2)
         on conflict (id) do update set handle = coalesce(excluded.handle, players.handle)",
    )
    .bind(player_id)
    .bind(handle)
    .execute(executor)
    .await?;
    Ok(())
}

async fn lock_game(tx: &mut PgConnection, code: &str) -> Result<GameRow, AppError> {
    let row = sqlx::query("select * from games where code = $1 for update")
        .bind(code)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(AppError::NotFound)?;
    row_to_game(&row)
}

async fn load_moves<'e, E>(executor: E, game_id: Uuid) -> Result<Vec<MoveView>, AppError>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    let rows = sqlx::query("select ply, mark, position from moves where game_id = $1 order by ply")
        .bind(game_id)
        .fetch_all(executor)
        .await?;

    rows.iter()
        .map(|row| {
            let mark_code: i16 = row.try_get("mark")?;
            let position: i16 = row.try_get("position")?;
            let mark = Mark::from_code(mark_code)
                .ok_or_else(|| AppError::Internal(format!("非法的棋子编码 {mark_code}")))?;
            Ok(MoveView {
                ply: row.try_get("ply")?,
                mark,
                position: u8::try_from(position)
                    .map_err(|_| AppError::Internal(format!("非法的格子编号 {position}")))?,
            })
        })
        .collect()
}

async fn load_seats<'e, E>(executor: E, game_id: Uuid) -> Result<Seats, AppError>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    let rows = sqlx::query(
        "select gp.mark, p.id, p.handle
           from game_players gp
           join players p on p.id = gp.player_id
          where gp.game_id = $1",
    )
    .bind(game_id)
    .fetch_all(executor)
    .await?;

    let mut seats = Seats { o: None, x: None };
    for row in &rows {
        let mark_code: i16 = row.try_get("mark")?;
        let id: Uuid = row.try_get("id")?;
        let seat = Seat {
            id,
            handle: row.try_get("handle")?,
            is_bot: id == BOT_ID,
        };
        match Mark::from_code(mark_code) {
            Some(Mark::O) => seats.o = Some(seat),
            Some(Mark::X) => seats.x = Some(seat),
            None => return Err(AppError::Internal(format!("非法的座位编码 {mark_code}"))),
        }
    }
    Ok(seats)
}

async fn seat_mark(
    tx: &mut PgConnection,
    game_id: Uuid,
    player_id: Uuid,
) -> Result<Option<Mark>, AppError> {
    let code: Option<i16> =
        sqlx::query_scalar("select mark from game_players where game_id = $1 and player_id = $2")
            .bind(game_id)
            .bind(player_id)
            .fetch_optional(&mut *tx)
            .await?;

    code.map(|value| {
        Mark::from_code(value).ok_or_else(|| AppError::Internal(format!("非法的座位编码 {value}")))
    })
    .transpose()
}

fn row_to_game(row: &PgRow) -> Result<GameRow, AppError> {
    let state_text: String = row.try_get("state")?;
    let state = state_text
        .parse::<GameState>()
        .map_err(|_| AppError::Internal(format!("数据库里存在未知状态 {state_text}")))?;
    let difficulty_text: String = row.try_get("bot_difficulty")?;
    let bot_difficulty = difficulty_text
        .parse::<Difficulty>()
        .map_err(|err| AppError::Internal(format!("数据库里存在未知机器人难度: {err}")))?;
    Ok(GameRow {
        id: row.try_get("id")?,
        state,
        version: row.try_get("version")?,
        bot_difficulty,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 造一条只用于消歧测试的榜单记录；其余字段与消歧无关。
    fn entry(handle: Option<&str>) -> LeaderboardEntry {
        LeaderboardEntry {
            player_id: Uuid::nil(),
            handle: handle.map(str::to_owned),
            display_name: None,
            played: 5,
            wins: 3,
            losses: 2,
            draws: 0,
            win_rate: 0.6,
        }
    }

    fn names(entries: &[LeaderboardEntry]) -> Vec<Option<&str>> {
        entries.iter().map(|e| e.display_name.as_deref()).collect()
    }

    #[test]
    fn keeps_unique_handles_untouched() {
        let mut rows = vec![entry(Some("阿甲")), entry(Some("阿乙"))];
        disambiguate_handles(&mut rows);
        assert_eq!(names(&rows), vec![Some("阿甲"), Some("阿乙")]);
    }

    #[test]
    fn suffixes_duplicates_in_rank_order() {
        // 排序由 SQL 决定，函数只按拿到的顺序编号：谁排前面谁拿干净名字
        let mut rows = vec![entry(Some("小明")), entry(Some("小明")), entry(Some("小明"))];
        disambiguate_handles(&mut rows);
        assert_eq!(
            names(&rows),
            vec![Some("小明"), Some("小明#2"), Some("小明#3")]
        );
    }

    #[test]
    fn leaves_handle_alone_so_owner_can_still_rename() {
        let mut rows = vec![entry(Some("小明")), entry(Some("小明"))];
        disambiguate_handles(&mut rows);
        // handle 是他自己写的名字，显示名只是榜单上的临时后缀
        assert_eq!(rows[1].handle.as_deref(), Some("小明"));
        assert_eq!(rows[1].display_name.as_deref(), Some("小明#2"));
    }

    #[test]
    fn nameless_entries_stay_nameless() {
        let mut rows = vec![entry(None), entry(Some("小明")), entry(None)];
        disambiguate_handles(&mut rows);
        assert_eq!(names(&rows), vec![None, Some("小明"), None]);
    }

    #[test]
    fn outcome_is_always_from_your_side() {
        // 同一局换个视角看，结果必须跟着座位翻过来
        assert_eq!(outcome_of(GameState::OWon, Mark::O), "win");
        assert_eq!(outcome_of(GameState::OWon, Mark::X), "loss");
        assert_eq!(outcome_of(GameState::XWon, Mark::X), "win");
        assert_eq!(outcome_of(GameState::XWon, Mark::O), "loss");
        assert_eq!(outcome_of(GameState::Draw, Mark::O), "draw");
        assert_eq!(outcome_of(GameState::Draw, Mark::X), "draw");
        // 没下完的局不进档案；就算误传进来，也不能显示成"输"
        assert_eq!(outcome_of(GameState::InProgress, Mark::O), "pending");
        assert_eq!(outcome_of(GameState::Waiting, Mark::X), "pending");
    }

    #[test]
    fn empty_board_is_fine() {
        let mut rows: Vec<LeaderboardEntry> = Vec::new();
        disambiguate_handles(&mut rows);
        assert!(rows.is_empty());
    }
}
