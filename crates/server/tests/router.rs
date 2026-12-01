//! 路由层离线单测（不需要 Postgres、不需要起进程、毫秒级）。
//!
//! 拆出 lib + 抽出 `GameStore` 之后，`api::router` 可以被 import，
//! 存储可以注入 `InMemoryStore`：连建局→入座→落子→终局这条闭环都能在内存里跑完。
//! 真库行为（事务、FOR UPDATE、座位令牌 SHA-256、bot 同事务应招）仍由
//! `scripts/smoke.sh` 的 48 项端到端检查覆盖，两边不重复。

use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
    sync::Arc,
};

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use nine_grid_server::{AppState, InMemoryStore, api, ratelimit::RateLimiter};
use tower::{Service, ServiceExt};

const CLIENT: SocketAddr = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(203, 0, 113, 7)), 51515);

fn offline_state() -> AppState {
    AppState::new(Arc::new(InMemoryStore::new()), None)
}

async fn call(state: AppState, req: Request<Body>) -> axum::response::Response {
    let app = api::router(state, PathBuf::from("/nonexistent-static"));
    let mut make = app.into_make_service_with_connect_info::<SocketAddr>();
    let service = make.call(CLIENT).await.expect("构造 service 失败");
    service.oneshot(req).await.expect("请求执行失败")
}

fn get(uri: &str) -> Request<Body> {
    Request::builder().uri(uri).body(Body::empty()).expect("构造 GET")
}

fn post_json(uri: &str, body: impl AsRef<str>) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.as_ref().to_owned()))
        .expect("构造 POST")
}

async fn body_json(resp: axum::response::Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(resp.into_body(), 64 * 1024).await.expect("读取响应体失败");
    serde_json::from_slice(&bytes).expect("响应不是合法 JSON")
}

const PLAYER_O: &str = "00000000-0000-0000-0000-000000000001";
const PLAYER_X: &str = "00000000-0000-0000-0000-000000000002";

#[tokio::test]
async fn short_room_code_is_rejected_before_touching_store() {
    let resp = call(offline_state(), get("/api/games/ABCDE")).await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let body = body_json(resp).await;
    assert_eq!(body["error"]["code"], "bad_request");
    assert!(body["error"]["message"].as_str().unwrap().contains("6 位"));
}

#[tokio::test]
async fn room_code_with_symbol_is_rejected_before_touching_store() {
    let resp = call(offline_state(), get("/api/games/ABC-12")).await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let body = body_json(resp).await;
    assert_eq!(body["error"]["code"], "bad_request");
}

#[tokio::test]
async fn health_uses_injected_store() {
    // 内存实现的 health 永远 Ok：证明健康检查走的是 trait，而不是硬编码的 PgPool。
    let resp = call(offline_state(), get("/healthz")).await;
    assert_eq!(resp.status(), StatusCode::OK);
    let body = body_json(resp).await;
    assert_eq!(body["status"], "ok");
}

#[tokio::test]
async fn full_game_lifecycle_through_router() {
    // 建局 → 入座 → 落子 → 终局，全程不碰 Postgres，规则由 core 裁决。
    let state = offline_state();

    let resp = call(
        state.clone(),
        post_json("/api/games", format!(r#"{{"player_id":"{PLAYER_O}"}}"#)),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::CREATED);
    let created = body_json(resp).await;
    let code = created["code"].as_str().unwrap().to_owned();
    let o_token = created["seat_token"].as_str().unwrap().to_owned();
    assert_eq!(created["state"], "waiting");
    assert!(code.starts_with("MEM"), "房间码来自内存实现: {code}");

    let join_body = format!(r#"{{"player_id":"{PLAYER_X}"}}"#);
    let resp = call(
        state.clone(),
        post_json(&format!("/api/games/{code}/join"), join_body),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let joined = body_json(resp).await;
    let x_token = joined["seat_token"].as_str().unwrap().to_owned();
    assert_eq!(joined["state"], "in_progress");

    // O 依次下 0 / 1 / 2，X 下 3 / 4（O 竖线获胜）
    let moves = [
        (PLAYER_O, 0, &o_token),
        (PLAYER_X, 3, &x_token),
        (PLAYER_O, 1, &o_token),
        (PLAYER_X, 4, &x_token),
        (PLAYER_O, 2, &o_token),
    ];
    let mut last = serde_json::Value::Null;
    for (player, position, token) in moves {
        // version 每次落子递增，必须从上一手响应里读 —— 这也顺带验证了乐观锁真的在路上。
        let version = last["version"].as_i64().unwrap_or(1);
        let body = format!(
            r#"{{"player_id":"{player}","position":{position},"version":{version},"seat_token":"{token}"}}"#
        );
        let resp = call(
            state.clone(),
            post_json(&format!("/api/games/{code}/moves"), body),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        last = body_json(resp).await;
    }
    assert_eq!(last["state"], "o_won");
    assert_eq!(last["winner"], "O");

    // 终局后再落子必须被规则层拒绝（服务端权威）
    let final_version = last["version"].as_i64().unwrap();
    let body = format!(
        r#"{{"player_id":"{PLAYER_X}","position":8,"version":{final_version},"seat_token":"{x_token}"}}"#
    );
    let resp = call(state, post_json(&format!("/api/games/{code}/moves"), body)).await;
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let body = body_json(resp).await;
    assert_eq!(body["error"]["code"], "game_over");
}

#[tokio::test]
async fn stale_version_is_rejected() {
    let state = offline_state();
    let resp = call(
        state.clone(),
        post_json("/api/games", format!(r#"{{"player_id":"{PLAYER_O}"}}"#)),
    )
    .await;
    let created = body_json(resp).await;
    let code = created["code"].as_str().unwrap().to_owned();
    let token = created["seat_token"].as_str().unwrap().to_owned();

    let resp = call(
        state.clone(),
        post_json(
            &format!("/api/games/{code}/join"),
            format!(r#"{{"player_id":"{PLAYER_X}"}}"#),
        ),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);

    let body =
        format!(r#"{{"player_id":"{PLAYER_O}","position":0,"version":-1,"seat_token":"{token}"}}"#);
    let resp = call(state, post_json(&format!("/api/games/{code}/moves"), body)).await;
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let body = body_json(resp).await;
    assert_eq!(body["error"]["code"], "stale_version");
}

#[tokio::test]
async fn write_endpoint_rejects_second_request_when_limited() {
    let limiter = Arc::new(RateLimiter::per_minute(1).expect("容量 1 合法"));
    let state = AppState::new(Arc::new(InMemoryStore::new()), Some(limiter));

    let first = call(
        state.clone(),
        post_json("/api/games", format!(r#"{{"player_id":"{PLAYER_O}"}}"#)),
    )
    .await;
    assert_eq!(first.status(), StatusCode::CREATED);

    let second = call(
        state,
        post_json("/api/games", format!(r#"{{"player_id":"{PLAYER_O}"}}"#)),
    )
    .await;
    assert_eq!(second.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(second.headers().contains_key("retry-after"));
    let body = body_json(second).await;
    // 限流中间件的格式与业务错误不同：error 是字符串
    assert_eq!(body["error"], "too_many_requests");
}

#[tokio::test]
async fn limiter_off_allows_repeated_writes() {
    let state = offline_state();
    let first = call(
        state.clone(),
        post_json("/api/games", format!(r#"{{"player_id":"{PLAYER_O}"}}"#)),
    )
    .await;
    let second = call(
        state,
        post_json("/api/games", format!(r#"{{"player_id":"{PLAYER_O}"}}"#)),
    )
    .await;
    assert_eq!(first.status(), StatusCode::CREATED);
    assert_eq!(second.status(), StatusCode::CREATED);
}

/// 走完一局 O 竖线获胜，返回房间码。档案类测试只关心结果，不关心中间过程。
async fn play_o_wins(state: &AppState) -> String {
    let created = body_json(
        call(
            state.clone(),
            post_json("/api/games", format!(r#"{{"player_id":"{PLAYER_O}"}}"#)),
        )
        .await,
    )
    .await;
    let code = created["code"].as_str().unwrap().to_owned();
    let o_token = created["seat_token"].as_str().unwrap().to_owned();

    let joined = body_json(
        call(
            state.clone(),
            post_json(
                &format!("/api/games/{code}/join"),
                format!(r#"{{"player_id":"{PLAYER_X}"}}"#),
            ),
        )
        .await,
    )
    .await;
    let x_token = joined["seat_token"].as_str().unwrap().to_owned();

    let mut last = serde_json::Value::Null;
    for (player, position, token) in [
        (PLAYER_O, 0, &o_token),
        (PLAYER_X, 3, &x_token),
        (PLAYER_O, 1, &o_token),
        (PLAYER_X, 4, &x_token),
        (PLAYER_O, 2, &o_token),
    ] {
        let version = last["version"].as_i64().unwrap_or(1);
        let body = format!(
            r#"{{"player_id":"{player}","position":{position},"version":{version},"seat_token":"{token}"}}"#
        );
        last = body_json(
            call(
                state.clone(),
                post_json(&format!("/api/games/{code}/moves"), body),
            )
            .await,
        )
        .await;
    }
    assert_eq!(last["state"], "o_won", "前置条件没成立，后面的断言就没意义");
    code
}

#[tokio::test]
async fn player_profile_summarizes_finished_games() {
    let state = offline_state();
    let code = play_o_wins(&state).await;

    let resp = call(state, get(&format!("/api/players/{PLAYER_O}"))).await;
    assert_eq!(resp.status(), StatusCode::OK);
    let body = body_json(resp).await;

    assert_eq!(body["played"], 1);
    assert_eq!(body["wins"], 1);
    assert_eq!(body["losses"], 0);
    assert_eq!(body["win_rate"], 1.0);
    // 只下过一局，还没到上榜门槛 —— 档案里也要如实说"没上榜"
    assert_eq!(body["ranked"], false);

    let recent = body["recent"].as_array().expect("recent 是数组");
    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0]["code"], code);
    assert_eq!(recent[0]["result"], "win");
    assert_eq!(recent[0]["your_mark"], "O");
    assert_eq!(recent[0]["opponent_is_bot"], false);
}

#[tokio::test]
async fn player_profile_marks_the_loser_as_loss() {
    // 同一局换个视角看：X 方的 recent[0] 必须是 loss，而不是跟着 O 一起显示赢
    let state = offline_state();
    play_o_wins(&state).await;

    let resp = call(state, get(&format!("/api/players/{PLAYER_X}"))).await;
    let body = body_json(resp).await;
    assert_eq!(body["played"], 1);
    assert_eq!(body["wins"], 0);
    assert_eq!(body["losses"], 1);
    assert_eq!(body["recent"][0]["result"], "loss");
    assert_eq!(body["recent"][0]["your_mark"], "X");
}

#[tokio::test]
async fn player_profile_unknown_player_is_404() {
    let resp = call(
        offline_state(),
        get("/api/players/00000000-0000-0000-0000-0000000000ff"),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn player_profile_rejects_non_uuid() {
    let resp = call(offline_state(), get("/api/players/not-a-uuid")).await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let body = body_json(resp).await;
    assert_eq!(body["error"]["code"], "bad_request");
}
