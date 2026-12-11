// Service worker：让「添加到主屏」之后像个 App，同时**不**破坏项目最大的工程卖点
// ——「改完刷新就是新的」。
//
// 这两件事天然冲突：SW 的默认价值是缓存，而缓存意味着可能看到旧页面。
// 这里的解法是严格 network-first：
//   · 每次打开都先问网络，拿到新的就用新的（所以刷新永远是最新代码）
//   · 只有网络失败、或超过 3 秒没响应，才回退到上次缓存的副本
//   · HTML 也照此办理，但缓存键去掉 query —— 否则 play.html?code=xxx 每局
//     都会在缓存里留一条，缓存会随着对局数量无限长大
//
// 不缓存 /api/：对局状态必须实时。从缓存里拿一份旧棋盘比报错更糟 ——
// 用户会以为自己的落子没生效，然后在错误的局面上继续下。

// 只在**缓存策略本身变化**时改这个号；改代码不需要改它（network-first 会拿新的）。
// activate 时清掉所有非当前版本的 cache，所以改号 = 一次性作废旧缓存。
const VERSION = "v1";
const CACHE = `nine-grid-${VERSION}`;
const TIMEOUT_MS = 3000;

// 网络慢到 3 秒还没响应时，先给缓存里的旧版本，别让用户对着白屏等。
// 注意：超时只是「先用旧的顶上」，不写缓存 —— 迟到的响应不该覆盖较新的副本。
function timed(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

function isCacheableAsset(url) {
  return /\.(css|js|mjs|png|svg|webmanifest|json|woff2?)$/.test(url.pathname);
}

// 部署根（以 / 结尾）下的 api/ 前缀；只算一次
let API_PREFIX = null;
function apiPrefix() {
  if (API_PREFIX === null) API_PREFIX = `${new URL(self.registration.scope).pathname}api/`;
  return API_PREFIX;
}

function cacheKey(request) {
  const url = new URL(request.url);
  // 导航请求按「路径」缓存，不按带 query 的完整 URL
  if (request.mode === "navigate") return new Request(`${url.origin}${url.pathname}`);
  return request;
}

self.addEventListener("install", () => {
  // 新 SW 立即进入 waiting 之后的下一步，不等所有标签页都关掉：
  // 用户不会为了更新一个棋类小游戏去关掉所有窗口。
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 接口与健康检查一律走网络：实时性优先于可用性。
  // 前缀取自注册 scope 而不是写死 "/api/"，否则挂在子路径下会漏拦。
  if (url.pathname.startsWith(apiPrefix()) || url.pathname.endsWith("/healthz")) return;
  // SW 自身不经过 SW，避免「用旧 SW 更新 SW」的死结
  if (url.pathname.endsWith("/sw.js")) return;

  // 只接管页面与静态资源；其余（比如将来的 websocket 升级）交给浏览器
  if (request.mode !== "navigate" && !isCacheableAsset(url)) return;

  event.respondWith(networkFirst(request));
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  const key = cacheKey(request);

  try {
    const response = await timed(fetch(request), TIMEOUT_MS);
    // 只缓存「同源 + 成功」的完整响应；opaque 响应没法检查状态码，不缓存
    if (response.ok && response.type === "basic") {
      cache.put(key, response.clone()).catch(() => {
        /* 配额满了也不影响本次响应 */
      });
    }
    return response;
  } catch {
    const hit = await cache.match(key);
    if (hit) return hit;

    // 从没缓存过（第一次访问就断网）：给一段人话，而不是浏览器的恐龙页
    if (request.mode === "navigate") {
      return new Response(OFFLINE_HTML, {
        status: 503,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    throw new Error("offline");
  }
}

// 内联的最小离线页：不能引用任何外部资源 —— 断网时那些资源也拿不到。
const OFFLINE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>暂时连不上 · 九宫棋</title>
<style>
  html { height: 100%; }
  body {
    margin: 0; height: 100%; display: grid; place-items: center;
    background: #efe4d0; color: #3a2a1d;
    font-family: "PingFang SC", "Noto Sans CJK SC", -apple-system, sans-serif;
  }
  .box { max-width: 22rem; padding: 2rem; text-align: center; line-height: 1.7; }
  h1 { font-size: 1.25rem; margin: 0 0 .75rem; letter-spacing: .08em; }
  p { margin: 0; color: #7d6550; font-size: .95rem; }
</style></head>
<body><div class="box">
  <h1>暂时连不上</h1>
  <p>九宫棋的每一手都要服务器确认，离线时下不了。网络恢复后刷新即可。</p>
</div></body></html>`;
