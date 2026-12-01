// 战绩详情页：/player.html?id=<uuid>
//
// 这里只做一件事：把 /api/players/{id} 给的东西摆出来。
// 胜负、胜率、是否上榜全部由服务端算好 —— 页面自己再算一遍就是第二个真相，
// 而那正是三铁律第一条禁止的。

import { escapeHtml } from "./js/html.js";
import { api } from "./js/net.js";

const RESULT_LABEL = { win: "胜", loss: "负", draw: "平", pending: "未终局" };

const ui = {
  lede: document.getElementById("pl-lede"),
  loading: document.getElementById("pl-loading"),
  loadingText: document.getElementById("pl-loading-text"),
  error: document.getElementById("pl-error"),
  errorText: document.getElementById("pl-error-text"),
  body: document.getElementById("pl-body"),
  played: document.getElementById("pl-played"),
  wins: document.getElementById("pl-wins"),
  losses: document.getElementById("pl-losses"),
  rate: document.getElementById("pl-rate"),
  note: document.getElementById("pl-note"),
  recent: document.getElementById("pl-recent"),
  recentNote: document.getElementById("pl-recent-note"),
  recentBody: document.getElementById("pl-recent-body"),
};

const shortId = (id) => (id ? id.slice(0, 4).toUpperCase() : "—");

function showError(message) {
  ui.loadingText.textContent = message;
  ui.errorText.textContent = message;
  ui.loading.classList.add("hidden");
  ui.body.classList.add("hidden");
  ui.recent.classList.add("hidden");
  ui.error.classList.remove("hidden");
  document.title = "查不到这位玩家 · 九宫棋";
}

function statNote(profile) {
  if (profile.ranked) {
    return `已经上榜。战绩只算真人对真人：人机局不计入胜负，但会列在下面。`;
  }
  if (profile.played === 0) {
    return `还没有打满 ${profile.min_games} 局真人对局，所以暂时不在榜上。人机局不计入战绩。`;
  }
  const left = Math.max(profile.min_games - profile.played, 0);
  return `还差 ${left} 局真人对局才上榜（满 ${profile.min_games} 局进榜）。人机局不计入战绩。`;
}

function recentRow(game) {
  const label = RESULT_LABEL[game.result] ?? game.result;
  const opponent = game.opponent_is_bot ? "机器人" : game.opponent || "（未留名）";
  const code = encodeURIComponent(game.code);
  return [
    "<tr>",
    `<td class="pl-result ${escapeHtml(game.result)}">${escapeHtml(label)}</td>`,
    `<td class="pl-code"><a href="watch.html?room=${code}">${escapeHtml(game.code)}</a></td>`,
    `<td>${escapeHtml(opponent)}${game.opponent_is_bot ? "（人机）" : ""}</td>`,
    `<td>${game.plies} 手</td>`,
    `<td>${escapeHtml(game.played_on || "—")}</td>`,
    "</tr>",
  ].join("");
}

function render(profile) {
  const name = profile.display_name || profile.handle || shortId(profile.player_id);
  document.title = `${name} · 战绩 · 九宫棋`;

  ui.lede.textContent = `${name} 的战绩 —— 只算真人对真人，人机局单独标注。`;

  ui.played.textContent = String(profile.played);
  ui.wins.textContent = String(profile.wins);
  ui.losses.textContent = String(profile.losses);
  ui.rate.textContent = profile.played === 0 ? "—" : `${Math.round(profile.win_rate * 100)}%`;
  ui.note.textContent = statNote(profile);

  ui.recentNote.textContent = profile.recent.length === 0 ? "" : `共 ${profile.recent.length} 盘`;
  ui.recentBody.innerHTML =
    profile.recent.length === 0
      ? '<tr><td colspan="5" class="board-empty">还没有下完的对局</td></tr>'
      : profile.recent.map(recentRow).join("");

  ui.loading.classList.add("hidden");
  ui.error.classList.add("hidden");
  ui.body.classList.remove("hidden");
  ui.recent.classList.remove("hidden");
}

async function boot() {
  const id = (new URLSearchParams(location.search).get("id") || "").trim();
  if (!id) {
    showError("地址里没有玩家编号。");
    return;
  }

  try {
    // 编号是服务端给的 UUID，但仍然 encode：非法字符不该把请求拼坏
    render(await api(`/api/players/${encodeURIComponent(id)}`));
  } catch (err) {
    if (err.code === "network") {
      showError("连不上服务器：检查网络，或确认本地服务已经启动。");
    } else if (err.status === 404) {
      showError("没有这个玩家编号。可能是链接抄错了一位。");
    } else if (err.status === 400) {
      showError("玩家编号格式不对。正确形式是一串 UUID。");
    } else {
      showError(err.message);
    }
  }
}

boot();
