#!/usr/bin/env node
// 前端冒烟：用真实浏览器把用户会走的路走一遍。
//
// 为什么不用单元测试替代：后端已经有三层防护（Rust 单测 / 45 项冒烟 / 链上 E2E），
// 但前端一直靠"改完拿眼睛看一眼"。历史上真出过事：
//   · 加了滚动淡入，无 JS 时整段空白
//   · 空 body 被 JSON extractor 提前拒，测试假绿
//   · Pages 少拷一个文件，job 绿了线上 404
// 这些都属于"页面能打开但坏在细节里"，只有真的加载一遍才能发现。
//
// 依赖只有 playwright-core（不下载浏览器，用本机已装的 Chrome / Chromium）。
// 用法：node scripts/web-check.mjs [--base-url http://127.0.0.1:8080]
//      失败时把截图放到 tests/web/artifacts/。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser } from "./lib/browser.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

// ── 参数 ──
const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const BASE = argOf("--base-url", process.env.BASE_URL || "http://127.0.0.1:8080").replace(/\/$/, "");
// --static：目标是纯静态托管（GitHub Pages），跳过所有需要后端的用例。
// 这样同一份脚本既能验本地服务，也能在部署后直接验线上。
const STATIC_ONLY = argv.includes("--static");
const PROXY = process.env.WEB_PROXY || "";
const ARTIFACTS = path.join(root, "tests/web/artifacts");
const FACTS = JSON.parse(fs.readFileSync(path.join(root, "crates/server/static/facts.json"), "utf8"));
const FEATURES = JSON.parse(fs.readFileSync(path.join(root, "crates/server/static/features.json"), "utf8"));

// ── 断言与计数 ──
let passed = 0;
const failures = [];

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function eq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}
function includes(haystack, needle, msg) {
  if (!String(haystack).includes(needle)) {
    throw new Error(`${msg}：${JSON.stringify(String(haystack).slice(0, 120))} 里找不到 ${JSON.stringify(needle)}`);
  }
}

async function check(name, fn, page) {
  const id = passed + failures.length + 1;
  try {
    await fn();
    passed += 1;
    console.log(`ok ${id} - ${name}`);
  } catch (err) {
    failures.push(`${name}\n    ${err.message}`);
    console.log(`not ok ${id} - ${name}`);
    if (page) {
      try {
        fs.mkdirSync(ARTIFACTS, { recursive: true });
        const file = path.join(ARTIFACTS, `${String(id).padStart(2, "0")}-${name.replace(/[^\w\u4e00-\u9fa5]+/g, "-")}.png`);
        await page.screenshot({ path: file, fullPage: true });
        console.log(`    # 截图：${path.relative(root, file)}`);
      } catch {
        /* 截图失败不影响结论 */
      }
    }
  }
}

// ── 浏览器：不下载，优先用本机已装的 Chrome / Chromium ──
// 候选顺序与启动细节在 scripts/lib/browser.mjs：make-images 也要用同一份，
// 两处各写一遍必然漂移（一边补了 Windows 路径，另一边不知道）。
// proxy 只作用于浏览器进程，不走环境变量 —— 环境变量会被 page 里的 fetch 继承，
// 把本地 127.0.0.1:8080 的请求也代理走，测试会以最难查的方式失败。
const launch = () => launchBrowser({ proxy: PROXY });

// 每个页面收集 JS 错误：白屏、undefined 引用这类问题只会在这里冒出来
function watchErrors(page) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  return errors;
}

// 资源 404 单独看响应码，不靠 console 文案猜。
// 静态托管那组会故意让 /healthz 返 404，用 ignore 排除掉。
function watchBadResponses(page, ignore = []) {
  const bad = [];
  page.on("response", (r) => {
    if (r.status() < 400) return;
    const url = r.url();
    if (ignore.some((re) => re.test(url))) return;
    bad.push(`${r.status()} ${url}`);
  });
  return bad;
}

async function newPage(browser, { width = 1280, height = 900, mobile = false, ignoreResponses = [] } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    deviceScaleFactor: mobile ? 2 : 1,
  });
  const page = await context.newPage();
  const errors = watchErrors(page);
  const badResponses = watchBadResponses(page, ignoreResponses);
  // 被 ignore 的 404 会留下一条 "Failed to load resource" 的 console 噪音，
  // 资源完整性已经由响应码检查覆盖，这里只滤掉这类无信息量的文案。
  const keptErrors = () =>
    ignoreResponses.length ? errors.filter((e) => !/^console: Failed to load resource/.test(e)) : errors;
  return { page, errors: keptErrors, context, badResponses };
}

// ── 造一局真数据（战绩详情页要看真结果，不接受 mock）──
async function postJson(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`POST ${path} → ${res.status} ${JSON.stringify(data)}`);
  return data;
}

/** O 走 0/1/2 连成一线赢下这局，返回房间码。 */
async function playOneGame(oId, xId) {
  const created = await postJson("/api/games", { player_id: oId, handle: "冒烟甲" });
  const { code } = created;
  const joined = await postJson(`/api/games/${code}/join`, { player_id: xId, handle: "冒烟乙" });
  // 入座会把 version 从 0 推到 1，第一手要带的是入座之后的版本
  let last = joined;
  const moves = [
    [oId, 0, created.seat_token],
    [xId, 3, joined.seat_token],
    [oId, 1, created.seat_token],
    [xId, 4, joined.seat_token],
    [oId, 2, created.seat_token],
  ];
  for (const [player, position, token] of moves) {
    last = await postJson(`/api/games/${code}/moves`, {
      player_id: player,
      position,
      version: last.version,
      seat_token: token,
    });
  }
  if (last.state !== "o_won") throw new Error(`前置对局没下成 o_won，而是 ${last.state}`);
  return code;
}

const overflowOf = (page) =>
  page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));

// ── 开跑 ──
const browser = await launch();
console.log(`# 目标 ${BASE}`);
console.log(`# 浏览器 ${browser.version()}`);

try {
  // ═══ A. 介绍页（有后端）═══
  const home = await newPage(browser, STATIC_ONLY ? { ignoreResponses: [/\/healthz$/] } : {});
  await home.page.goto(`${BASE}/`, { waitUntil: "networkidle" });

  await check("介绍页：标题说清这是什么", async () => {
    const brand = (await home.page.textContent(".brand")) || "";
    includes(brand, "九宫棋", "品牌名");
    const h1 = (await home.page.textContent("h1")) || "";
    assert(h1.trim().length >= 6, `主标语太短：${JSON.stringify(h1)}`);
    const lede = (await home.page.textContent(".lede")) || "";
    assert(lede.trim().length > 20, "首屏缺一句定位说明");
  }, home.page);

  await check("介绍页：数字与 facts.json 一致", async () => {
    const shown = await home.page.evaluate(() =>
      [...document.querySelectorAll("[data-fact]")].map((n) => [n.dataset.fact, n.textContent.trim()]),
    );
    assert(shown.length >= 3, `页面上只有 ${shown.length} 个数字位`);
    for (const [key, text] of shown) {
      eq(text, String(FACTS[key]), `[data-fact=${key}]`);
    }
  }, home.page);

  await check("介绍页：Web3 关闭时入口全隐藏", async () => {
    const state = await home.page.evaluate(() => ({
      flag: document.documentElement.getAttribute("data-feature-web3"),
      chainLinks: [...document.querySelectorAll('a[href*="chain"]')].filter((a) => !a.hidden).length,
      noteVisible: [...document.querySelectorAll("[data-feature-note]")].some((n) => !n.hidden),
    }));
    eq(state.flag, FEATURES.web3.enabled ? "on" : "off", "data-feature-web3");
    if (!FEATURES.web3.enabled) {
      eq(state.chainLinks, 0, "可见的链上链接数");
      assert(state.noteVisible, "关闭时应有「暂未开放」说明");
    }
  }, home.page);

  await check("介绍页：没有横向溢出", async () => {
    const { scroll, client } = await overflowOf(home.page);
    assert(scroll <= client + 1, `scrollWidth ${scroll} > clientWidth ${client}`);
  }, home.page);

  await check("介绍页：无 JS 报错", async () => {
    eq(home.errors().length, 0, `错误：${home.errors().join(" | ")}`);
  }, home.page);

  await check("介绍页：资源无 404", async () => {
    eq(home.badResponses.length, 0, `坏响应：${home.badResponses.join(" | ")}`);
  }, home.page);

  const nickname = "冒烟老张";
  let roomCode = "";

  // ═══ B. 对局页首访（需要后端）═══
  if (!STATIC_ONLY) {
    const first = await newPage(browser, { width: 390, height: 844, mobile: true });
    await first.page.goto(`${BASE}/play.html`, { waitUntil: "networkidle" });

    await check("对局页：首次访问先给 30 秒引导", async () => {
      const s = await first.page.evaluate(() => ({
        welcome: !document.getElementById("welcome").classList.contains("hidden"),
        lobby: document.getElementById("lobby").classList.contains("hidden"),
        rules: document.querySelectorAll(".welcome-rules li").length,
      }));
      assert(s.welcome, "首次访问没有显示引导");
      assert(s.lobby, "引导和大厅同时显示了");
      assert(s.rules >= 3, `规则只列了 ${s.rules} 条`);
    }, first.page);

    await check("对局页：填昵称建局后进入对局", async () => {
      await first.page.fill("#welcome-name", nickname);
      await first.page.click("#welcome-create");
      await first.page.waitForSelector("#game:not(.hidden)", { timeout: 10000 });
      roomCode = (await first.page.textContent("#room-code")).trim();
      assert(/^[A-Z0-9]{6}$/.test(roomCode), `房间码不合法：${JSON.stringify(roomCode)}`);
      // 自己的座位显示「你」，昵称走 localStorage，对手看到的是真名（下一条验证）
      const seat = (await first.page.textContent("#seat-o-name")).trim();
      eq(seat, "你", "自己的座位名");
      const stored = await first.page.evaluate(() => window.localStorage.getItem("nine-grid-handle"));
      eq(stored, nickname, "localStorage 里的昵称");
    }, first.page);

    await check("对局页：棋盘渲染九格", async () => {
      const n = await first.page.locator("#board .cell").count();
      eq(n, 9, "棋盘格数");
    }, first.page);

    await check("对局页：手机宽度没有横向溢出，底部留出安全区", async () => {
      const { scroll, client } = await overflowOf(first.page);
      assert(scroll <= client + 1, `scrollWidth ${scroll} > clientWidth ${client}`);
      // 对局页底部是操作区，iPhone 的 Home 指示条会压在上面。
      // 手机视口下 style.css 收到 64px（桌面 80），安全区再往上加（headless 下 inset 为 0）。
      const pad = await first.page.evaluate(() =>
        parseFloat(getComputedStyle(document.body).paddingBottom),
      );
      assert(pad >= 64, `body 底部内边距只有 ${pad}px，底部按钮会被 Home 条压住`);
    }, first.page);

    await check("对局页：无 JS 报错", async () => {
      eq(first.errors().length, 0, `错误：${first.errors().join(" | ")}`);
    }, first.page);

    await check("对局页：资源无 404", async () => {
      eq(first.badResponses.length, 0, `坏响应：${first.badResponses.join(" | ")}`);
    }, first.page);
  }

  // ═══ C. 邀请链接（需要后端）═══
  if (!STATIC_ONLY) {
    const invite = await newPage(browser, { width: 390, height: 844, mobile: true });
    await check("邀请链接：直接入座且不弹引导", async () => {
      await invite.page.goto(`${BASE}/play.html?room=${roomCode}`, { waitUntil: "networkidle" });
      await invite.page.waitForSelector("#game:not(.hidden)", { timeout: 10000 });
      const s = await invite.page.evaluate(() => ({
        room: document.getElementById("room-code").textContent.trim(),
        seatX: document.getElementById("seat-x-name").textContent.trim(),
        seatO: document.getElementById("seat-o-name").textContent.trim(),
        welcome: !document.getElementById("welcome").classList.contains("hidden"),
        status: document.getElementById("status").textContent.trim(),
      }));
      eq(s.room, roomCode, "房间码");
      assert(!s.welcome, "带 room 参数时不该再弹引导");
      assert(s.seatX !== "待入座", `X 方没入座：${s.seatX}`);
      // 对手视角能看到 O 方昵称 → 说明 handle 真的存到了服务端并回读成功
      eq(s.seatO, nickname, "对手看到的 O 方昵称");
      assert(s.status.length > 0, "对局状态为空");
    }, invite.page);
  }

  // ═══ D. 错误态（需要后端）═══
  if (!STATIC_ONLY) {
    const bad = await newPage(browser);
    await check("错误态：房间码不存在时大厅留内联说明", async () => {
      await bad.page.addInitScript(() => window.localStorage.setItem("nine-grid-welcomed", "1"));
      await bad.page.goto(`${BASE}/play.html`, { waitUntil: "networkidle" });
      await bad.page.fill("#code-input", "ZZZZZZ");
      await bad.page.click("#join-form button[type=submit]");
      await bad.page.waitForSelector("#lobby-error:not(.hidden)", { timeout: 8000 });
      const text = (await bad.page.textContent("#lobby-error")).trim();
      includes(text, "不存在", "错误说明");
      // 错误说明必须留在页面上，不能只闪一个 toast
      assert(await bad.page.isVisible("#lobby-error"), "错误说明不可见");
    }, bad.page);

    const offline = await newPage(browser);
    await check("错误态：连不上服务时说清怎么办", async () => {
      await offline.page.addInitScript(() => window.localStorage.setItem("nine-grid-welcomed", "1"));
      await offline.page.route("**/api/**", (r) => r.abort());
      await offline.page.goto(`${BASE}/play.html`, { waitUntil: "networkidle" });
      await offline.page.fill("#code-input", "ABCDEF");
      await offline.page.click("#join-form button[type=submit]");
      await offline.page.waitForSelector("#lobby-error:not(.hidden)", { timeout: 8000 });
      const text = (await offline.page.textContent("#lobby-error")).trim();
      assert(/连不上|网络|服务器/.test(text), `文案没说清原因：${JSON.stringify(text)}`);
      assert(text.length > 12, `文案太短，等于没说：${JSON.stringify(text)}`);
    }, offline.page);
  }

  // ═══ D2. 战绩详情（需要后端）═══
  // 这个页面存在的理由是「榜单点得进去」；只用假数据测它等于没测，
  // 所以这里先用纯 HTTP 真下一局，再去页面上看数字。
  if (!STATIC_ONLY) {
    const profile = await newPage(browser);
    const oId = crypto.randomUUID();
    const xId = crypto.randomUUID();
    await playOneGame(oId, xId);

    await check("战绩详情：真下一局后胜场与结果都对得上", async () => {
      await profile.page.goto(`${BASE}/player.html?id=${oId}`, { waitUntil: "networkidle" });
      await profile.page.waitForSelector("#pl-body:not(.hidden)", { timeout: 8000 });
      const s = await profile.page.evaluate(() => ({
        played: document.getElementById("pl-played").textContent.trim(),
        wins: document.getElementById("pl-wins").textContent.trim(),
        losses: document.getElementById("pl-losses").textContent.trim(),
        rate: document.getElementById("pl-rate").textContent.trim(),
        note: document.getElementById("pl-note").textContent.trim(),
        firstResult: document.querySelector("#pl-recent-body .pl-result")?.textContent.trim() || "",
        rows: document.querySelectorAll("#pl-recent-body tr").length,
      }));
      eq(s.played, "1", "真人对局数");
      eq(s.wins, "1", "胜场");
      eq(s.losses, "0", "负场");
      eq(s.rate, "100%", "胜率");
      eq(s.firstResult, "胜", "最近一局的结果");
      eq(s.rows, 1, "最近对局行数");
      includes(s.note, "上榜", "上榜说明");
    }, profile.page);

    await check("战绩详情：无 JS 报错、资源无 404", async () => {
      eq(profile.errors().length, 0, `错误：${profile.errors().join(" | ")}`);
      eq(profile.badResponses.length, 0, `坏响应：${profile.badResponses.join(" | ")}`);
    }, profile.page);

    await check("战绩详情：编号查不到时说人话", async () => {
      await profile.page.goto(`${BASE}/player.html?id=00000000-0000-0000-0000-0000000000ff`, {
        waitUntil: "networkidle",
      });
      await profile.page.waitForSelector("#pl-error:not(.hidden)", { timeout: 8000 });
      const text = (await profile.page.textContent("#pl-error-text")).trim();
      includes(text, "没有这个玩家编号", "查不到时的说明");
      // 不能只留下一个空白页面
      assert(await profile.page.isVisible("#pl-error"), "错误说明不可见");
    }, profile.page);

  }

  // ═══ D3. PWA：能"添加到主屏"，且断网不是白屏 ═══
  // 这几项都刻意比"文件返回 200"再深一层：
  //   · manifest 解析失败 / 图标尺寸与声明不符 → 装不进主屏，页面却毫无异样
  //   · SW 注册了但没接管 → 缓存永远不生效，只有真断网才发现
  //   · og:image 尺寸不对 → 分享卡片是空白，而没人会自己去点开链接看
  {
    const pwa = await newPage(browser);
    const page = pwa.page;
    await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });

    await check("PWA：manifest 能解析，图标实际尺寸与声明一致", async () => {
      const data = await page.evaluate(async () => {
        const res = await fetch("./manifest.webmanifest");
        if (!res.ok) return { status: res.status };
        const manifest = await res.json();
        const icons = [];
        for (const icon of manifest.icons ?? []) {
          const r = await fetch(icon.src);
          if (!r.ok) {
            icons.push({ src: icon.src, status: r.status });
            continue;
          }
          const bitmap = await createImageBitmap(await r.blob());
          icons.push({ src: icon.src, w: bitmap.width, h: bitmap.height, sizes: icon.sizes });
        }
        return { status: res.status, manifest, icons };
      });
      eq(data.status, 200, "manifest 状态码");
      eq(data.manifest.display, "standalone", "display");
      eq(data.manifest.start_url, "./", "start_url 必须是相对路径，否则子路径部署会跑偏");
      eq(data.manifest.theme_color, "#efe4d0", "theme_color");
      assert((data.manifest.icons ?? []).length >= 3, "icons 少于 3 个（192 / 512 / maskable）");
      for (const icon of data.icons) {
        assert(icon.w, `图标取不到：${icon.src} → ${icon.status}`);
        // 声明写 192x192、实际是 128x128，浏览器会静默拒绝安装
        eq(`${icon.w}x${icon.h}`, icon.sizes, `${icon.src} 实际尺寸与声明不符`);
      }
    }, page);

    // 首次加载时 SW 可能还在 activating；claim 之后 controller 才有值
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) await navigator.serviceWorker.ready;
    });
    await page.reload({ waitUntil: "networkidle" });

    await check("PWA：service worker 真的注册并接管了页面", async () => {
      const state = await page.evaluate(() => ({
        supported: "serviceWorker" in navigator,
        controller: !!navigator.serviceWorker.controller,
      }));
      assert(state.supported, "浏览器不支持 service worker");
      assert(state.controller, "SW 注册了但没有接管页面，缓存不会生效");
    }, page);

    await check("PWA：分享图是 1200×630 的真图", async () => {
      const info = await page.evaluate(async () => {
        const meta = document.querySelector('meta[property="og:image"]');
        if (!meta) return { missing: true };
        const res = await fetch(meta.content);
        if (!res.ok) return { status: res.status, src: meta.content };
        const bitmap = await createImageBitmap(await res.blob());
        return { status: res.status, w: bitmap.width, h: bitmap.height };
      });
      assert(!info.missing, "页面没有 og:image");
      eq(info.status, 200, `og 图取不到：${info.src}`);
      eq(`${info.w}x${info.h}`, "1200x630", "og 图尺寸不对，微信卡片会被裁");
    }, page);

    await check("PWA：微信内适配的三个前提都在", async () => {
      const got = await page.evaluate(() => {
        const vp = document.querySelector('meta[name="viewport"]')?.content ?? "";
        return {
          cover: vp.includes("viewport-fit=cover"),
          dvh: CSS.supports("min-height", "100dvh"),
          safe: CSS.supports("padding-bottom", "calc(1px + env(safe-area-inset-bottom))"),
        };
      });
      // 少了 viewport-fit=cover，env(safe-area-*) 在 iOS 上恒为 0，适配等于没写。
      // 具体留多少是每页自己的设计值（介绍页全幅 0、对局页 80+），不在这里统一断。
      assert(got.cover, "viewport 缺 viewport-fit=cover");
      assert(got.dvh, "这个浏览器不支持 dvh，换一个再测");
      assert(got.safe, "CSS 不认 env()");
    }, page);

    // 断网能用，是 SW 唯一的意义。这一项在独立 context 里做（会关掉整个上下文的网络），
    // 而且故意不恢复网络就断言 —— 页面必须是在断网状态下渲染出来的。
    const off = await newPage(browser);
    await off.page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
    await off.page.evaluate(async () => {
      if ("serviceWorker" in navigator) await navigator.serviceWorker.ready;
    });
    await off.page.reload({ waitUntil: "networkidle" });

    await check("PWA：断网后仍能打开真页面，不是白屏", async () => {
      await off.context.setOffline(true);
      await off.page.reload({ waitUntil: "domcontentloaded" });
      const state = await off.page.evaluate(() => ({
        ambient: !!document.querySelector(".ambient"),
        chars: (document.body.innerText || "").trim().length,
      }));
      // .ambient 只有真页面才有；SW 的兜底离线页没有它
      assert(
        state.ambient || state.chars > 0,
        "断网后页面完全空白 —— SW 既没缓存页面，也没给出兜底说明",
      );
      assert(state.ambient, "断网后拿到的是兜底页而不是缓存页面：说明 SW 从来没写进缓存");
      await off.context.setOffline(false);
    }, off.page);
  }

  // ═══ E. 功能闸门 ═══
  const gate = await newPage(browser);
  await check("功能闸门：直达链上页会被拦到说明页", async () => {
    await gate.page.goto(`${BASE}/chain.html`, { waitUntil: "domcontentloaded" });
    if (FEATURES.web3.enabled) {
      // 开关打开时不该被拦，这条只验证反向：能正常加载
      await gate.page.waitForTimeout(1200);
      eq(new URL(gate.page.url()).pathname.endsWith("/chain.html"), true, "开关打开时不该跳走");
      return;
    }
    await gate.page.waitForURL(/feature-off\.html/, { timeout: 10000 });
    // 文案来自 features.json（异步），要等它替换掉 HTML 里的中性兜底。
    // 注意别拿 name 当信号：兜底名可能正好等于真名，会假绿。
    try {
      await gate.page.waitForFunction(
        (reason) => document.getElementById("off-reason")?.textContent.trim() === reason,
        FEATURES.web3.reason,
        { timeout: 10000 },
      );
    } catch {
      const shown = (await gate.page.textContent("#off-reason"))?.trim();
      throw new Error(`说明页没读到 features.json，显示的是兜底文案：${JSON.stringify(shown)}`);
    }
    const s = await gate.page.evaluate(() => ({
      name: document.getElementById("off-name")?.textContent.trim() || "",
      reason: document.getElementById("off-reason")?.textContent.trim() || "",
      feature: new URLSearchParams(location.search).get("feature"),
      from: new URLSearchParams(location.search).get("from"),
    }));
    eq(s.feature, "web3", "URL 里的 feature");
    eq(s.from, "chain", "URL 里的 from");
    eq(s.name, FEATURES.web3.name, "说明页名称（应来自 features.json）");
    eq(s.reason, FEATURES.web3.reason, "说明页原因（应来自 features.json）");
  }, gate.page);

  await check("功能闸门：说明页无 JS 报错", async () => {
    eq(gate.errors().length, 0, `错误：${gate.errors().join(" | ")}`);
  }, gate.page);

  await check("功能闸门：说明页资源无 404", async () => {
    eq(gate.badResponses.length, 0, `坏响应：${gate.badResponses.join(" | ")}`);
  }, gate.page);

  const watch = STATIC_ONLY ? null : await newPage(browser);
  if (watch) await check("观战页：导航里没有可见的链上入口", async () => {
    await watch.page.goto(`${BASE}/watch.html`, { waitUntil: "networkidle" });
    const s = await watch.page.evaluate(() => ({
      flag: document.documentElement.getAttribute("data-feature-web3"),
      chainNav: [...document.querySelectorAll('.top-nav a[href*="chain"]')].filter((a) => !a.hidden).length,
      nav: [...document.querySelectorAll(".top-nav a:not([hidden])")].map((a) => a.textContent.trim()),
    }));
    eq(s.flag, FEATURES.web3.enabled ? "on" : "off", "data-feature-web3");
    if (!FEATURES.web3.enabled) eq(s.chainNav, 0, "可见链上导航数");
    assert(s.nav.length > 0, "导航全是空的");
  }, watch.page);

  // ═══ F. 静态托管降级 ═══
  const stat = await newPage(browser, { ignoreResponses: [/\/healthz$/] });
  await check("静态托管：没有后端时不给出假入口", async () => {
    // Pages 上没有 /healthz，返回 404 的 HTML
    await stat.page.route("**/healthz", (r) =>
      r.fulfill({ status: 404, contentType: "text/html", body: "<h1>404</h1>" }),
    );
    await stat.page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await stat.page.waitForFunction(() => document.documentElement.getAttribute("data-host") === "static", null, {
      timeout: 8000,
    });
    const s = await stat.page.evaluate(() => ({
      cta: [...document.querySelectorAll(".cta-row a:not([hidden])")].map((a) => a.textContent.trim()),
      deadLocal: [...document.querySelectorAll('a[href*="play.html"]')].filter((a) => !a.hidden).length,
      chainLinks: [...document.querySelectorAll('a[href*="chain"]')].filter((a) => !a.hidden).length,
    }));
    assert(s.cta.length > 0, "静态托管时首屏没有按钮");
    assert(
      s.cta.some((t) => /开放计划|链上/.test(t)),
      `主按钮应指向能用的地方，实际：${JSON.stringify(s.cta)}`,
    );
    if (!FEATURES.web3.enabled) eq(s.chainLinks, 0, "静态托管下的链上链接数");
    eq(s.deadLocal, 0, "静态托管下仍指向本地版的死链数");
  }, stat.page);

  await check("静态托管：无 JS 报错", async () => {
    eq(stat.errors().length, 0, `错误：${stat.errors().join(" | ")}`);
  }, stat.page);

  await check("静态托管：除 healthz 外资源无 404", async () => {
    eq(stat.badResponses.length, 0, `坏响应：${stat.badResponses.join(" | ")}`);
  }, stat.page);

  // 静态检查：HTML 里 web3 入口必须默认 hidden，否则开关关掉也会闪一下
  await check("静态检查：web3 入口默认带 hidden", async () => {
    const dir = path.join(root, "crates/server/static");
    const offenders = [];
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".html"))) {
      const html = fs.readFileSync(path.join(dir, name), "utf8");
      for (const m of html.matchAll(/<[^>]*data-feature="web3"[^>]*>/g)) {
        if (!/\shidden(?:[=\s>])/.test(m[0])) offenders.push(`${name}: ${m[0].slice(0, 70)}`);
      }
    }
    eq(offenders.length, 0, `缺少 hidden：\n    ${offenders.join("\n    ")}`);
  });
} finally {
  await browser.close();
}

console.log("");
if (failures.length) {
  console.log(`${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.log(`\n✗ ${f}`);
  process.exit(1);
}
console.log(`${passed} passed, 0 failed`);

// 项数也是要对的数字：加/删检查时忘记同步 facts.json，介绍页和文档就会继续
// 宣称旧数字。--static 只跑其中一部分，项数天然比全量少，所以那一模式不对账。
if (!STATIC_ONLY && passed !== FACTS.web_checks) {
  console.log(
    `\n✗ facts.json 写着 ${FACTS.web_checks} 项浏览器检查，实际跑了 ${passed} 项 —— 请同步 web_checks`,
  );
  process.exit(1);
}
