use std::{convert::Infallible, net::SocketAddr, path::PathBuf, time::Duration};

use axum::{
    Json, Router,
    extract::{ConnectInfo, Path, Query, Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{Event, Sse},
    },
    routing::{get, post},
};
use futures_util::Stream;
use nine_grid_bot::Difficulty;
use nine_grid_core::Mark;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::broadcast;
use tower_http::services::ServeDir;
use uuid::Uuid;

use crate::{
    db::{self, GameSnapshot, PlayerProfile},
    error::AppError,
    events::{AppState, GameEvent},
};

/// 路由表：玩法接口 + 观战 SSE + 战绩榜 + 健康检查，其余全部交给静态文件
///
/// 写接口（建局 / 入座 / 请机器人 / 落子）单独挂一层限流；读接口与 SSE 不限，
/// 因为它们幂等、而且观战是长连接 —— 给它们限流只会让正常人看不了棋。
pub fn router(state: AppState, static_dir: PathBuf) -> Router {
    let writes = Router::new()
        .route("/api/games", post(create_game))
        .route("/api/games/{code}/join", post(join_game))
        .route("/api/games/{code}/bot", post(seat_bot))
        .route("/api/games/{code}/moves", post(play_move))
        .route_layer(middleware::from_fn_with_state(state.clone(), limit_writes));

    Router::new()
        .route("/healthz", get(healthz))
        .route("/api/games/{code}", get(get_game))
        .route("/api/games/{code}/replay", get(replay))
        .route("/api/games/{code}/events", get(game_events))
        .route("/api/leaderboard", get(leaderboard))
        .route("/api/players/{id}", get(player_profile))
        .merge(writes)
        .fallback_service(ServeDir::new(static_dir).append_index_html_on_directories(true))
        .with_state(state)
}

/// 写接口限流：每个来源 IP 一个令牌桶，挡不住就回 429 + `Retry-After`。
///
/// 刻意只认 TCP 对端地址，不读 `X-Forwarded-For` —— 那个头客户端能随便伪造，
/// 信了等于没限流。真放在反向代理后面时，请让代理自己限流（nginx `limit_req`），
/// 否则所有用户会共用代理这一个桶。
async fn limit_writes(
    State(app): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    req: Request,
    next: Next,
) -> Response {
    let Some(limiter) = app.limiter.as_ref() else {
        return next.run(req).await;
    };

    if let Err(wait) = limiter.check(addr.ip()) {
        let retry_after = wait.as_secs().max(1).to_string();
        tracing::debug!(ip = %addr.ip(), retry_after, "写接口被限流");
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, retry_after)],
            Json(json!({
                "error": "too_many_requests",
                "message": "请求太频繁了，歇一会儿再下",
            })),
        )
            .into_response();
    }

    next.run(req).await
}

#[derive(Debug, Deserialize)]
struct CreateGameRequest {
    player_id: Uuid,
    handle: Option<String>,
}

#[derive(Debug, Deserialize)]
struct JoinGameRequest {
    player_id: Uuid,
    handle: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SeatBotRequest {
    /// 只用来算"你是谁"，并校验你是建局者
    player_id: Uuid,
    /// 机器人难度；缺省为 hard，兼容老的前端调用
    #[serde(default)]
    difficulty: Difficulty,
    /// 这个座位的凭证；缺省时数据库会给出「缺少座位凭证」
    seat_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct PlayRequest {
    player_id: Uuid,
    position: u8,
    /// 客户端上次看到的版本号；带上它就能避免"抢先后落子"
    version: Option<i64>,
    /// 建局 / 入座时签发的那张凭证
    seat_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ViewQuery {
    player_id: Option<Uuid>,
}

/// 在快照外层补一个 `you` 字段，前端就不用自己算自己执什么子
#[derive(Debug, Serialize)]
struct GameView {
    you: Option<Mark>,
    /// 只在建局 / 入座时出现一次；之后由前端自己保存，丢了就只能重开一局
    #[serde(skip_serializing_if = "Option::is_none")]
    seat_token: Option<String>,
    #[serde(flatten)]
    game: GameSnapshot,
}

#[derive(Debug, Serialize)]
struct ReplayView {
    code: String,
    state: &'static str,
    moves: Vec<db::MoveView>,
}

async fn healthz(State(app): State<AppState>) -> Result<Json<Value>, AppError> {
    app.store.health().await?;
    Ok(Json(json!({ "status": "ok" })))
}

async fn create_game(
    State(app): State<AppState>,
    Json(req): Json<CreateGameRequest>,
) -> Result<(StatusCode, Json<GameView>), AppError> {
    let (game, seat_token) = app.store.create_game(req.player_id, req.handle.as_deref()).await?;
    let you = game.mark_of(req.player_id);
    Ok((
        StatusCode::CREATED,
        Json(GameView {
            you,
            seat_token: Some(seat_token),
            game,
        }),
    ))
}

async fn join_game(
    State(app): State<AppState>,
    Path(code): Path<String>,
    Json(req): Json<JoinGameRequest>,
) -> Result<Json<GameView>, AppError> {
    let code = normalize_code(&code)?;
    let (game, seat_token) =
        app.store.join_game(&code, req.player_id, req.handle.as_deref()).await?;
    publish_move(&app, &game);
    let you = game.mark_of(req.player_id);
    Ok(Json(GameView {
        you,
        seat_token: Some(seat_token),
        game,
    }))
}

/// 建局者邀请机器人坐进对面的座位。
///
/// 机器人不是"内置模式"，而是一个占座位的普通玩家 —— 之后所有落子都走
/// `/moves` 同一条规则路径，所以它对局也会留下完整的棋谱。
async fn seat_bot(
    State(app): State<AppState>,
    Path(code): Path<String>,
    Json(req): Json<SeatBotRequest>,
) -> Result<Json<GameView>, AppError> {
    let code = normalize_code(&code)?;
    let game = app
        .store
        .seat_bot(
            &code,
            req.player_id,
            req.difficulty,
            req.seat_token.as_deref(),
        )
        .await?;
    publish_move(&app, &game);
    let you = game.mark_of(req.player_id);
    Ok(Json(GameView {
        you,
        seat_token: None,
        game,
    }))
}

async fn get_game(
    State(app): State<AppState>,
    Path(code): Path<String>,
    Query(query): Query<ViewQuery>,
) -> Result<Json<GameView>, AppError> {
    let code = normalize_code(&code)?;
    let game = app.store.snapshot(&code).await?;
    let you = query.player_id.and_then(|id| game.mark_of(id));
    Ok(Json(GameView {
        you,
        seat_token: None,
        game,
    }))
}

async fn play_move(
    State(app): State<AppState>,
    Path(code): Path<String>,
    Json(req): Json<PlayRequest>,
) -> Result<Json<GameView>, AppError> {
    let code = normalize_code(&code)?;
    let game = app
        .store
        .play(
            &code,
            req.player_id,
            req.position,
            req.version,
            req.seat_token.as_deref(),
        )
        .await?;
    publish_move(&app, &game);
    let you = game.mark_of(req.player_id);
    Ok(Json(GameView {
        you,
        seat_token: None,
        game,
    }))
}

/// 只回棋谱。这个接口是"棋谱即真相"的直接体现：
/// 任何人拿到这串落子都能独立重放出同一盘棋，不依赖服务器。
async fn replay(
    State(app): State<AppState>,
    Path(code): Path<String>,
) -> Result<Json<ReplayView>, AppError> {
    let code = normalize_code(&code)?;
    let game = app.store.snapshot(&code).await?;
    Ok(Json(ReplayView {
        code: game.code,
        state: game.state.as_str(),
        moves: game.moves,
    }))
}

/// 观战用的 SSE 流。
///
/// 只推轻量通知（手数/状态），端上收到后回拉完整快照 —— 规则裁决始终在服务端。
/// 订阅前先拉一次快照确认房间存在，顺带给端上一个初始画面；
/// 这样"订阅之前发生的落子"不会漏 —— 端上本来就是从这次快照开始画的。
async fn game_events(
    State(app): State<AppState>,
    Path(code): Path<String>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, AppError> {
    let code = normalize_code(&code)?;
    // 房间不存在直接 404，而不是开一个永远没数据的流
    let _ = app.store.snapshot(&code).await?;

    let mut rx = app.subscribe(&code);
    let stream = async_stream::stream! {
        loop {
            match rx.recv().await {
                Ok(event) => {
                    yield Ok::<Event, Infallible>(event_to_sse(event));
                }
                // 观战端落后太多：跳过积压，下一条通知会带最新手数，端上回拉即可
                Err(broadcast::error::RecvError::Lagged(skipped)) => {
                    tracing::debug!(skipped, code, "观战端落后，跳过积压通知");
                    continue;
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    };

    // 每 15 秒一条心跳注释，防止反向代理把安静的长连接掐断
    Ok(Sse::new(stream).keep_alive(
        axum::response::sse::KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keepalive"),
    ))
}

/// 从快照里摘出观战通知并广播。三个会改变局面的 handler 都调用它。
fn publish_move(app: &AppState, game: &GameSnapshot) {
    app.publish(GameEvent {
        code: game.code.clone(),
        plies: game.plies,
        state: game.state,
        version: game.version,
    });
}

/// GameEvent → SSE 事件。data 就是事件本身的 JSON，端上 JSON.parse 即可。
fn event_to_sse(event: GameEvent) -> Event {
    Event::default()
        .event("move")
        .json_data(event)
        .unwrap_or_else(|_| Event::default().event("move").data("{}"))
}

/// 战绩榜：只统计真人对真人的对局（机器人对局不进榜，避免刷榜）。
///
/// `min_games` 一并返回，前端才能把「还没人满 5 局」和「一局都没下过」区分开。
/// 同名消歧放在这一层做，而不是各自的 store 里 —— 否则换一个 store 实现
/// （内存版、将来的只读副本）就漏了，榜单长相会和存储实现绑定。
async fn leaderboard(State(app): State<AppState>) -> Result<Json<Value>, AppError> {
    let mut entries = app.store.leaderboard().await?;
    db::disambiguate_handles(&mut entries);
    Ok(Json(json!({
        "entries": entries,
        "min_games": db::MIN_RANKED_GAMES,
    })))
}

/// 单个玩家的战绩档案：总战绩 + 最近 20 局。
///
/// 为什么单独一刀：战绩榜只能回答"谁排第一"，回答不了"这人最近下得怎么样"。
/// 榜单上点一行就该看到这个 —— 否则那个榜只是一张壁纸。
async fn player_profile(
    State(app): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<PlayerProfile>, AppError> {
    let player_id =
        Uuid::parse_str(id.trim()).map_err(|_| AppError::bad_request("玩家编号不是合法的 UUID"))?;
    Ok(Json(app.store.player_profile(player_id).await?))
}

fn normalize_code(raw: &str) -> Result<String, AppError> {
    let code = raw.trim().to_ascii_uppercase();
    let valid = code.len() == 6 && code.bytes().all(|b| b.is_ascii_alphanumeric());
    if valid {
        Ok(code)
    } else {
        Err(AppError::bad_request("房间码是 6 位字母或数字"))
    }
}
