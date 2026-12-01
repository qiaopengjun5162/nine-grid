// 唯一一处 fetch 封装。
//
// 为什么值得单独一个文件：错误文案是产品的一部分。
// 浏览器只会给 "Failed to fetch" / "请求失败（500）" 这种话，
// 对下棋的人没有任何指导意义。这里把它们翻成"接下来该做什么"，
// 并挂上 code / status 两个字段，让调用方能分支（比如 409 就重新同步）。

/**
 * @param {string} path
 * @param {{method?: string, body?: unknown}} [options]
 * @returns {Promise<any>}
 */
export async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    // fetch 只在网络层失败时 reject：断网、服务没起、被墙都落在这里。
    const err = new Error("连不上服务器：检查网络，或确认本地服务已经启动");
    err.code = "network";
    throw err;
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    // 204 / 代理返回的 HTML 错误页：没有 JSON 就当没有，交给下面的状态码判断
    data = null;
  }

  if (!res.ok) {
    const err = new Error(data?.error?.message ?? `请求失败（${res.status}）`);
    err.code = data?.error?.code;
    err.status = res.status;
    throw err;
  }
  return data;
}
