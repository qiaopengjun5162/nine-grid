// 战绩榜渲染。数据来自 /api/leaderboard，这里只做展示，不排序、不算胜率 ——
// 排序和「满 N 局才上榜」都由服务端决定，页面自己再算一遍就等于第二个真相。

import { escapeHtml } from "./html.js";

const COLUMNS = 4;

function emptyRow(message) {
  return `<tr><td colspan="${COLUMNS}" class="board-empty">${escapeHtml(message)}</td></tr>`;
}

/** 把服务端条目变成表格行。抽成纯函数，方便单独核对文案。 */
export function renderRows(entries, minGames) {
  if (entries.length === 0) {
    // 「一局都没下过」和「有人下过但没满门槛」是两件事，别混成一句话
    return `<tr><td colspan="${COLUMNS}" class="board-empty">还没有人打满 ${minGames} 局真人对局（满 ${minGames} 局才上榜）</td></tr>`;
  }

  return entries
    .map((entry, index) => {
      // display_name 由服务端消歧（同名会带 #2），老接口没有这个字段就退回 handle
      const name = entry.display_name || entry.handle || entry.player_id.slice(0, 6).toUpperCase();
      const record = `${entry.wins} 胜 / ${entry.losses} 负 / ${entry.draws} 平`;
      const rate = `${Math.round(entry.win_rate * 100)}%`;
      const games = `（${entry.played} 局）`;
      // 名字本身就是入口：只排个名次、点不进去的榜，回答不了「这人最近怎么样」
      const href = `player.html?id=${encodeURIComponent(entry.player_id)}`;
      return `<tr><td>${index + 1}</td><td><a href="${href}">${escapeHtml(name)}</a></td><td>${record}${games}</td><td>${rate}</td></tr>`;
    })
    .join("");
}

/**
 * 拉一次榜单并写进 tbody。
 * @param {HTMLElement} body tbody 元素
 * @param {(path: string) => Promise<any>} request api()
 */
export async function loadLeaderboard(body, request) {
  if (!body) return;
  try {
    const data = await request("/api/leaderboard");
    body.innerHTML = renderRows(data.entries ?? [], data.min_games ?? 5);
  } catch {
    body.innerHTML = emptyRow("战绩载入失败");
  }
}
