// HTML 拼接的唯一出入口。
//
// 页面里有几处必须用 innerHTML（表格批量渲染比逐个 createElement 清楚），
// 那就得保证插进去的东西一定被转义过。把 escapeHtml 收在一个模块里，
// 是为了让「这里有执行 HTML 的地方」变成一件容易审计的事：
// 谁要拼 HTML，谁 import 它。

/** 把任意文本变成 HTML 安全的片段（走浏览器的文本节点，不手写正则） */
export function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text == null ? "" : String(text);
  return div.innerHTML;
}
