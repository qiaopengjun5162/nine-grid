// 功能开关：Web3 入口展示与否，只认 Git 里的 features.json。
//
// 约定（很重要）：
//   1. HTML 里所有链上入口都写 `data-feature="web3" hidden`。
//      默认关闭，所以不需要等脚本就能保证「不会先闪一下再消失」。
//   2. 只有清单里 web3.enabled === true 才去掉 hidden。
//   3. 取不到清单、格式不对、脚本报错，一律保持关闭 —— 宁可不展示，
//      也不给用户一个点进去才发现没上线的入口。
//
// 这份脚本同时服务本地服务和 GitHub Pages：路径用相对路径，子路径下也能用。
(function () {
  "use strict";

  var KEY = "web3";

  function apply(flags) {
    var entry = flags && flags[KEY];
    var on = !!(entry && entry.enabled === true);
    var nodes = document.querySelectorAll('[data-feature="' + KEY + '"]');
    for (var i = 0; i < nodes.length; i += 1) {
      nodes[i].hidden = !on;
    }
    // 反向标记：「暂未开放」这类说明只在关闭时显示
    var notes = document.querySelectorAll('[data-feature-note="' + KEY + '"]');
    for (var j = 0; j < notes.length; j += 1) {
      notes[j].hidden = on;
    }
    document.documentElement.setAttribute("data-feature-" + KEY, on ? "on" : "off");
  }

  if (!window.fetch) {
    apply(null);
    return;
  }

  fetch("./features.json", { cache: "no-cache" })
    .then(function (resp) {
      return resp.ok ? resp.json() : null;
    })
    .then(apply)
    .catch(function () {
      apply(null);
    });
})();
