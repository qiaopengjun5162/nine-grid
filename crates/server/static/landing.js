// 介绍页：数字从 facts.json 读，不在 HTML 里手抄第二份。
// 取不到就保留 HTML 里的兜底值 —— 静态托管（没有后端）也能正常显示。
(function () {
  "use strict";

  var nodes = document.querySelectorAll("[data-fact]");
  if (nodes.length && window.fetch) {
    fetch("./facts.json", { cache: "no-cache" })
      .then(function (resp) {
        return resp.ok ? resp.json() : null;
      })
      .then(function (facts) {
        if (!facts) return;
        for (var i = 0; i < nodes.length; i += 1) {
          var key = nodes[i].getAttribute("data-fact");
          if (typeof facts[key] === "number") {
            nodes[i].textContent = String(facts[key]);
          }
        }
      })
      .catch(function () {
        /* 静态托管或离线：保留兜底数字 */
      });
  }

  // ── 有没有后端？ ──
  // 这页同时跑在两种地方：本地服务（有 /healthz 和完整对局 API），
  // 以及 GitHub Pages（纯静态，没有后端）。后者不能给「开一局」的假入口，
  // 否则用户点进去只有一个 404 —— 所以探测一次，再按结果切换文案。
  //
  // 默认按「有后端」渲染（HTML 里不写 hidden），
  // 只有确定没有后端时才改写，避免探测失败把本地用户挡在门外。
  var live = document.querySelectorAll("[data-when-live]");
  var stat = document.querySelectorAll("[data-when-static]");
  var settled = false;

  function hostIsStatic() {
    if (settled) return;
    settled = true;
    document.documentElement.setAttribute("data-host", "static");
    for (var i = 0; i < live.length; i += 1) live[i].hidden = true;
    for (var j = 0; j < stat.length; j += 1) stat[j].hidden = false;
  }

  if (!window.fetch) {
    hostIsStatic();
    return;
  }

  var ctrl = window.AbortController ? new AbortController() : null;
  var timer = setTimeout(function () {
    if (ctrl) ctrl.abort();
    hostIsStatic();
  }, 2500);

  fetch("./healthz", { cache: "no-store", signal: ctrl ? ctrl.signal : undefined })
    .then(function (resp) {
      clearTimeout(timer);
      // 静态托管会返回 404 的 HTML；只要有服务在，这个接口一定是 JSON
      if (!resp.ok) hostIsStatic();
    })
    .catch(function () {
      clearTimeout(timer);
      hostIsStatic();
    });
})();
