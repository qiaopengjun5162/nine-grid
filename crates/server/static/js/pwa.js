// 注册 service worker。只有这一处注册，所有页面共用。
//
// 失败一律静默：PWA 是增强，不是前提。用户在 HTTP（非 localhost）下打开、
// 或者浏览器禁用 SW，页面都必须照常能下棋 —— 所以这里没有失败提示，
// 也没有把注册结果写进任何 UI 状态。

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    // 相对路径：Pages 的 /nine-grid/ 子路径与自建根路径都不用改
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {
      /* 不支持或非安全上下文：当作没有 PWA，不影响使用 */
    });
  });
}
