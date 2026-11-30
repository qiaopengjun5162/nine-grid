// 介绍页：数字从 facts.json 读，不在 HTML 里手抄第二份。
// 取不到就保留 HTML 里的兜底值 —— 静态托管（没有后端）也能正常显示。
(function () {
  "use strict";

  var nodes = document.querySelectorAll("[data-fact]");
  if (nodes.length && window.fetch) {
    fetch("/facts.json", { cache: "no-cache" })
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

})();
