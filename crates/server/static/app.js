// 九宫棋前端：只负责「渲染服务端给的局面」和「发送落子意图」。
// 这里刻意不做胜负判定 —— 规则只存在于 Rust 的 nine-grid-core 里。
//
// 拆分约定（按"知道多少"分，不按"文件多大"分）：
//   js/identity.js   我在这台设备上是谁（player_id / 昵称 / 座位凭证）
//   js/net.js        怎么跟服务端说话（唯一一处 fetch + 错误翻译）
//   js/sound.js      声音怎么响（WebAudio 合成）
//   js/board.js      九格长什么样、键盘怎么走（纯装饰 + 三个只读判断）
//   js/leaderboard.js 榜单怎么显示
//   app.js           只剩编排：谁在什么时候调用上面的东西
// 这样新加一个页面时，能只拿走 identity + net，不必把整盘棋的渲染也带上。

import {
  ensurePlayerId,
  getHandle,
  hasSeenWelcome,
  markWelcomeSeen,
  rememberSeat,
  seatToken,
  setHandle,
} from "./js/identity.js";
import { api } from "./js/net.js";
import { chime, clack, sigh, sound, syncSoundButton, toggleSound } from "./js/sound.js";
import {
  bindBoardKeys,
  bindParallax,
  buildBoard,
  canPlay as canPlace,
  isOver,
  shortId,
  winningCells,
} from "./js/board.js";
import { loadLeaderboard } from "./js/leaderboard.js";

const ui = {
  welcome: document.getElementById("welcome"),
  welcomeForm: document.getElementById("welcome-form"),
  welcomeName: document.getElementById("welcome-name"),
  welcomeBot: document.getElementById("welcome-bot"),
  welcomeCreate: document.getElementById("welcome-create"),
  welcomeSkip: document.getElementById("welcome-skip"),
  playerChip: document.getElementById("player-chip"),
  playerName: document.getElementById("player-name"),
  renameBtn: document.getElementById("rename-btn"),
  lobbyError: document.getElementById("lobby-error"),
  lobby: document.getElementById("lobby"),
  game: document.getElementById("game"),
  createBtn: document.getElementById("create-btn"),
  joinForm: document.getElementById("join-form"),
  codeInput: document.getElementById("code-input"),
  roomCode: document.getElementById("room-code"),
  copyBtn: document.getElementById("copy-btn"),
  botBtn: document.getElementById("bot-btn"),
  botCreateBtn: document.getElementById("bot-create-btn"),
  botDifficulty: document.getElementById("bot-difficulty"),
  seatO: document.getElementById("seat-o"),
  seatX: document.getElementById("seat-x"),
  seatOName: document.getElementById("seat-o-name"),
  seatXName: document.getElementById("seat-x-name"),
  status: document.getElementById("status"),
  stage: document.getElementById("stage"),
  board: document.getElementById("board"),
  soundBtn: document.getElementById("sound-btn"),
  plyCount: document.getElementById("ply-count"),
  moveList: document.getElementById("move-list"),
  newBtn: document.getElementById("new-btn"),
  toast: document.getElementById("toast"),
  leaderboardBody: document.getElementById("leaderboard-body"),
};

const state = {
  playerId: ensurePlayerId(),
  room: null,
  view: null,
  timer: null,
  busy: false,
  // 已经渲染过多少手：只有比它新的那一手才播落下动画与声音，
  // 否则 1.2 秒一次的轮询会把整盘棋反复「重放」。
  renderedPlies: 0,
};

const canPlay = (view, index) => canPlace(view, index, state.busy);

const fetchView = (code) =>
  api(`/api/games/${encodeURIComponent(code)}?player_id=${encodeURIComponent(state.playerId)}`);

const DIFFICULTY_LABEL = { easy: "简单", medium: "中等", hard: "困难" };

function render(view) {
  const previous = state.view;
  state.view = view;
  ui.lobby.classList.add("hidden");
  if (ui.welcome) ui.welcome.classList.add("hidden");
  ui.game.classList.remove("hidden");
  ui.roomCode.textContent = view.code;
  document.title = `${view.code} · 九宫棋`;

  // 换了一局（手数回退）就把动画基线归零
  if (view.moves.length < state.renderedPlies) state.renderedPlies = 0;

  renderSeats(view);
  renderStatus(view);
  renderBoard(view);
  renderMoves(view);
  ui.newBtn.classList.toggle("hidden", !isOver(view.state));
  ui.botBtn.classList.toggle("hidden", !(view.state === "waiting" && view.you === "O"));

  // 终局音只在「刚刚结束」时响，进房间看一盘已结束的棋不该有声音
  if (previous && previous.state === "in_progress" && isOver(view.state)) {
    if (view.state === "draw") sigh();
    else chime();
  }
}

function renderSeats(view) {
  const { o, x } = view.players;
  ui.seatOName.textContent = seatLabel(o, view.you, "O", view);
  ui.seatXName.textContent = seatLabel(x, view.you, "X", view);
  ui.seatO.classList.toggle("active", view.state === "in_progress" && view.turn === "O");
  ui.seatX.classList.toggle("active", view.state === "in_progress" && view.turn === "X");
}

// 座位怎么显示：自己 → 你；机器人 → 机器人（带档位）；真人 → 昵称或短 id
function seatLabel(seat, you, mark, view) {
  if (!seat) return "待入座";
  if (you === mark) return "你";
  if (seat.is_bot) {
    const label = DIFFICULTY_LABEL[view.bot_difficulty] ?? view.bot_difficulty;
    return `机器人 · ${label}`;
  }
  return seat.handle || shortId(seat.id);
}

function renderStatus(view) {
  let text = "";
  let over = false;

  if (view.state === "waiting") {
    text = "等对手入座。把房间码或邀请链接递过去，也可以请机器人来。";
  } else if (view.state === "in_progress") {
    const opponent = view.turn === "O" ? view.players.o : view.players.x;
    if (!view.you) text = "你在旁观这一局。";
    else if (view.turn === view.you) text = `轮到你落子（${view.you}）`;
    else text = opponent?.is_bot ? "机器人正在想…" : "等对手落子…";
  } else if (view.state === "draw") {
    text = "九格下满，平局。";
    over = true;
  } else {
    const winner = view.state === "o_won" ? "O" : "X";
    text = `${winner} 方连成一线，赢了`;
    text += view.you === winner ? "，恭喜。" : "。";
    over = true;
  }

  ui.status.textContent = text;
  ui.status.classList.toggle("over", over);
}

function renderBoard(view) {
  const winSet = new Set(winningCells(view));
  const isNewPly = view.moves.length > state.renderedPlies;
  const latest = isNewPly ? view.moves[view.moves.length - 1].position : -1;

  Array.from(ui.board.children).forEach((cell, index) => {
    const mark = view.board[index] || "";
    // 只改动真正变了的那一格：轮询不重建 DOM，动画才不会被反复触发
    if ((cell.dataset.mark || "") !== mark) {
      cell.dataset.mark = mark;
      cell.innerHTML = "";
      if (mark) {
        const symbol = document.createElement("span");
        symbol.className = `mark ${mark.toLowerCase()}`;
        if (index === latest) symbol.classList.add("drop");
        cell.appendChild(symbol);
      }
    }

    cell.disabled = !canPlay(view, index);
    cell.classList.toggle("win", winSet.has(index));

    const row = Math.floor(index / 3) + 1;
    const col = (index % 3) + 1;
    cell.setAttribute("aria-label", `第 ${row} 行第 ${col} 列，${mark ? `已有 ${mark}` : "空"}`);
  });

  if (latest >= 0) clack(1);
  state.renderedPlies = view.moves.length;
}

function renderMoves(view) {
  ui.plyCount.textContent = String(view.moves.length);
  ui.moveList.innerHTML = view.moves
    .map((move) => {
      const row = Math.floor(move.position / 3) + 1;
      const col = (move.position % 3) + 1;
      return `<li><b>${move.mark}</b> 落在第 ${row} 行第 ${col} 列</li>`;
    })
    .join("");
}

async function onCellClick(index) {
  const view = state.view;
  if (!view || !canPlay(view, index)) return;

  state.busy = true;
  renderBoard(view);
  try {
    const next = await api(`/api/games/${encodeURIComponent(view.code)}/moves`, {
      method: "POST",
      body: {
        player_id: state.playerId,
        position: index,
        version: view.version,
        seat_token: seatToken(view.code),
      },
    });
    render(next);
  } catch (err) {
    if (err.code === "stale_version") {
      toast("有人抢先走了一步，已同步最新局面");
      await refresh();
    } else {
      toast(err.message);
    }
  } finally {
    state.busy = false;
    if (state.view) renderBoard(state.view);
  }
}

async function refresh() {
  if (!state.room) return null;
  try {
    const view = await fetchView(state.room);
    render(view);
    return view;
  } catch (err) {
    if (err.status === 404) {
      stopPolling();
      state.room = null;
      showLobby();
      toast("这一局不存在了");
    }
    return null;
  }
}

function stopPolling() {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
}

function startPolling() {
  stopPolling();
  const loop = async () => {
    if (!state.room) return;
    await refresh();
    const interval = isOver(state.view?.state ?? "") ? 4000 : 1200;
    state.timer = setTimeout(loop, interval);
  };
  state.timer = setTimeout(loop, 1200);
}

async function createGame() {
  ui.createBtn.disabled = true;
  try {
    const view = await api("/api/games", {
      method: "POST",
      body: { player_id: state.playerId, handle: getHandle() || undefined },
    });
    state.room = view.code;
    state.renderedPlies = 0;
    rememberSeat(view.code, view.seat_token);
    history.replaceState(null, "", `?room=${view.code}`);
    render(view);
    startPolling();
    toast("棋局已开，把链接递给对手");
  } catch (err) {
    toast(err.message);
  } finally {
    ui.createBtn.disabled = false;
  }
}

// 建局 + 立刻让机器人落座：一个人也能开一局
async function createBotGame() {
  ui.botCreateBtn.disabled = true;
  try {
    const created = await api("/api/games", {
      method: "POST",
      body: { player_id: state.playerId, handle: getHandle() || undefined },
    });
    state.room = created.code;
    state.renderedPlies = 0;
    rememberSeat(created.code, created.seat_token);
    history.replaceState(null, "", `?room=${created.code}`);
    render(created);
    await seatBot();
    startPolling();
  } catch (err) {
    toast(err.message);
  } finally {
    ui.botCreateBtn.disabled = false;
  }
}

// 让机器人坐进 X 座位。之后它就是一个普通对手：
// 你每落一子，服务端在同一个事务里走完它的应招。
async function seatBot() {
  if (!state.room) return;
  ui.botBtn.disabled = true;
  try {
    const difficulty = ui.botDifficulty?.value ?? "hard";
    const view = await api(`/api/games/${encodeURIComponent(state.room)}/bot`, {
      method: "POST",
      body: {
        player_id: state.playerId,
        difficulty,
        seat_token: seatToken(state.room),
      },
    });
    render(view);
    toast(`机器人（${DIFFICULTY_LABEL[difficulty] ?? difficulty}）执 X 入座，你先走`);
  } catch (err) {
    toast(err.message);
  } finally {
    ui.botBtn.disabled = false;
  }
}

async function openRoom(code) {
  state.room = code;
  state.renderedPlies = 0;
  try {
    let view = await fetchView(code);
    // 链接打开者如果还没入座、且这局在等人，就直接坐进去
    if (!view.you && view.state === "waiting") {
      view = await api(`/api/games/${encodeURIComponent(code)}/join`, {
        method: "POST",
        body: { player_id: state.playerId, handle: getHandle() || undefined },
      });
      rememberSeat(view.code, view.seat_token);
      toast("已入座，你执 X");
    }
    history.replaceState(null, "", `?room=${view.code}`);
    clearLobbyError();
    render(view);
    startPolling();
  } catch (err) {
    stopPolling();
    state.room = null;
    showLobby();
    ui.codeInput.value = code;
    showLobbyError(code, err);
  }
}

// ── 大厅里的错误提示 ──
// toast 两秒就消失，用户回头找不着原因。房间码错误、服务器连不上
// 这类「他需要做点什么」的错误，留在大厅里，直到下次成功。
function showLobbyError(code, err) {
  if (!ui.lobbyError) return;
  let message;
  if (err.code === "network") {
    message =
      "连不上服务器。本地版要先启动服务（just up，或 cargo run -p nine-grid-server）；只想看链上的话，去「链上对局」。";
  } else if (err.status === 404) {
    message = `房间码 ${code} 不存在。检查六位码有没有输错，或让房主重新发一次邀请链接。`;
  } else if (err.status === 429) {
    message = "操作太频繁，等几秒再试。";
  } else {
    message = err.message;
  }
  ui.lobbyError.textContent = message;
  ui.lobbyError.classList.remove("hidden");
}

function clearLobbyError() {
  if (!ui.lobbyError) return;
  ui.lobbyError.classList.add("hidden");
  ui.lobbyError.textContent = "";
}

function showLobby() {
  ui.game.classList.add("hidden");
  ui.lobby.classList.remove("hidden");
  if (ui.welcome) ui.welcome.classList.add("hidden");
  document.title = "九宫棋 · Nine Grid";
}

// ── 首访引导 ──
// 第一次打开的人看到的是「这是什么 + 从哪开始」，不是一排按钮。
// 名字只是战绩榜的显示名，跳过也不影响下棋。
function syncPlayerChip() {
  if (!ui.playerChip) return;
  const name = getHandle();
  ui.playerChip.hidden = !name;
  if (name && ui.playerName) ui.playerName.textContent = name;
}

function showWelcome(mode) {
  if (!ui.welcome) return;
  ui.lobby.classList.add("hidden");
  ui.game.classList.add("hidden");
  ui.welcome.classList.remove("hidden");
  ui.welcome.classList.toggle("rename", mode === "rename");
  if (ui.welcomeName) {
    ui.welcomeName.value = getHandle();
    setTimeout(() => ui.welcomeName.focus(), 60);
  }
  document.title = mode === "rename" ? "改个名字 · 九宫棋" : "先认识一下 · 九宫棋";
}

function saveHandleFromInput() {
  const name = setHandle(ui.welcomeName ? ui.welcomeName.value : "");
  if (ui.welcomeName) ui.welcomeName.value = name;
  markWelcomeSeen();
  syncPlayerChip();
  return name;
}

let toastTimer = null;

function toast(message) {
  clearTimeout(toastTimer);
  if (!message) {
    ui.toast.classList.remove("show");
    return;
  }
  ui.toast.textContent = message;
  ui.toast.classList.add("show");
  toastTimer = setTimeout(() => ui.toast.classList.remove("show"), 2800);
}

async function copyLink() {
  if (!state.room) return;
  const link = `${location.origin}${location.pathname}?room=${state.room}`;
  try {
    await navigator.clipboard.writeText(link);
    toast("邀请链接已复制");
  } catch {
    toast(link);
  }
}

async function boot() {
  buildBoard(ui.board, onCellClick);
  bindParallax(ui.stage, ui.board);
  bindBoardKeys(ui.board);
  syncSoundButton(ui.soundBtn);
  loadLeaderboard(ui.leaderboardBody, api);

  // 从导航点「战绩榜」进来时自动展开折叠面板
  if (location.hash === "#leaderboard") {
    document.getElementById("leaderboard-details")?.setAttribute("open", "");
  }

  ui.createBtn.addEventListener("click", createGame);
  ui.botCreateBtn.addEventListener("click", createBotGame);
  ui.botBtn.addEventListener("click", seatBot);
  ui.newBtn.addEventListener("click", createGame);
  ui.copyBtn.addEventListener("click", copyLink);

  ui.soundBtn.addEventListener("click", () => {
    toggleSound();
    syncSoundButton(ui.soundBtn);
    if (sound.on) clack(0.8);
  });

  ui.joinForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = ui.codeInput.value.trim().toUpperCase();
    clearLobbyError();
    if (code.length !== 6) {
      showLobbyError(code, { message: "房间码是六位，例如 ABCD12。" });
      return;
    }
    openRoom(code);
  });
  ui.codeInput.addEventListener("input", () => {
    ui.codeInput.value = ui.codeInput.value.toUpperCase();
    clearLobbyError();
  });

  // ── 首访引导 ──
  if (ui.welcomeForm) {
    ui.welcomeForm.addEventListener("submit", (event) => {
      event.preventDefault();
      saveHandleFromInput();
      if (ui.welcome.classList.contains("rename")) {
        showLobby();
        toast(getHandle() ? "名字已更新" : "已清空，战绩榜会显示编号");
        return;
      }
      showLobby();
    });
  }
  ui.welcomeBot?.addEventListener("click", () => {
    saveHandleFromInput();
    showLobby();
    createBotGame();
  });
  ui.welcomeCreate?.addEventListener("click", () => {
    saveHandleFromInput();
    showLobby();
    createGame();
  });
  ui.welcomeSkip?.addEventListener("click", () => {
    saveHandleFromInput();
    showLobby();
  });
  ui.renameBtn?.addEventListener("click", () => showWelcome("rename"));

  const room = new URLSearchParams(location.search).get("room");
  if (!room) {
    syncPlayerChip();
    // 名字还没有 = 第一次来，先讲清楚再进大厅；有名字就直接开
    if (getHandle() || hasSeenWelcome()) showLobby();
    else showWelcome("intro");
    return;
  }
  await openRoom(room.trim().toUpperCase());
}

boot();
