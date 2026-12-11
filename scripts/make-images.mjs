#!/usr/bin/env node
// 生成 PWA 图标与分享图。手动跑，产物进仓库 —— 不是构建步骤。
//
// 为什么要有这个脚本，而不是直接把 PNG 丢进仓库：
//   · 图标要和 favicon 是同一个九宫格图形，手绘两版迟早不一致
//   · og 图上的数字必须跟 facts.json 同源，否则它会是第 20 处会漂移的文案
//   · 换配色时改一处、重跑一次，三个尺寸一起更新
//
// 用法：node scripts/make-images.mjs
// 产物：static/icons/icon-192.png、icon-512.png、maskable-512.png、static/og.png
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser } from "./lib/browser.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const STATIC = path.join(root, "crates/server/static");
const FACTS = JSON.parse(fs.readFileSync(path.join(STATIC, "facts.json"), "utf8"));

// 配色与 static/style.css / favicon 保持一致；这里改，图标与分享图一起变。
const INK = "#6b4e35"; // 印章棕
const PAPER = "#efe4d0"; // 纸色（theme-color）
const LINE = "#e3c396"; // 格线
const TEXT = "#3a2a1d";
const MUTED = "#7d6550";

/**
 * 九宫格图形本体：O 在左上格、X 在右下格。
 *
 * 棋子画在**格子中心**而不是格线交叉点 —— 九宫棋是格子棋（tic-tac-toe），
 * 下在格子里；画在交叉点上格线会穿过棋子，放大后像个「⊕」。
 * 与 core 里「position 0..8 对应九个格子」的口径也一致。
 */
const grid = (stroke = LINE, base = INK) => `
  <g stroke="${stroke}" stroke-width="2" opacity="0.9" fill="none" stroke-linecap="round">
    <path d="M22 10v44M42 10v44M10 22h44M10 42h44"/>
  </g>
  <circle cx="16" cy="16" r="4" fill="${base}" stroke="${stroke}" stroke-width="2"/>
  <g stroke="${stroke}" stroke-width="2.4" stroke-linecap="round">
    <path d="M45.2 45.2 50.8 50.8M50.8 45.2 45.2 50.8"/>
  </g>`;

/** 普通图标：圆角底 + 九宫格。这个字符串同时写进 icon.svg 与各尺寸 PNG。 */
const iconSvg = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="12" fill="${INK}"/>
  ${grid()}
</svg>`;

/**
 * maskable 图标：底色铺满、不留圆角（系统自己裁），内容缩进中心 80%。
 * 不缩的话，圆形遮罩会把四个角的格线切掉，看起来像是画坏了。
 */
const maskableSvg = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
  <rect width="64" height="64" fill="${INK}"/>
  <g transform="translate(6.4 6.4) scale(0.8)">${grid()}</g>
</svg>`;

/** 分享图：1200×630，微信/Twitter/Facebook 卡片都能直接用。 */
function ogHtml() {
  const n = (v) => Number(v).toLocaleString("en-US");
  const stats = [
    [n(FACTS.rust_tests), "项测试"],
    [n(FACTS.lean_theorems), "条定理"],
    [n(FACTS.boards), "个棋盘穷举"],
  ];
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    width: 1200px; height: 630px; overflow: hidden;
    background: ${PAPER}; color: ${TEXT};
    font-family: "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", -apple-system, sans-serif;
    display: flex; align-items: center; gap: 72px; padding: 0 84px;
    position: relative;
  }
  /* 一层极淡的纸纹，纯 CSS 画，不引图片 */
  body::after {
    content: ""; position: absolute; inset: 0; pointer-events: none;
    background-image: radial-gradient(${INK} 0.5px, transparent 0.5px);
    background-size: 14px 14px; opacity: 0.055;
  }
  .seal { flex: 0 0 340px; }
  .seal svg { width: 340px; height: 340px; display: block; border-radius: 44px;
    box-shadow: 0 22px 48px rgba(59, 42, 29, 0.22); }
  .body { flex: 1; position: relative; z-index: 1; }
  h1 { font-size: 86px; letter-spacing: 0.08em; font-weight: 700; line-height: 1.1; }
  .sub { margin-top: 14px; font-size: 34px; color: ${MUTED}; letter-spacing: 0.04em; }
  .claim { margin-top: 30px; font-size: 25px; line-height: 1.6; color: ${TEXT}; opacity: 0.86; }
  .stats { margin-top: 40px; display: flex; gap: 14px; }
  .stat {
    background: rgba(107, 78, 53, 0.085); border: 1px solid rgba(107, 78, 53, 0.16);
    border-radius: 14px; padding: 14px 20px; min-width: 132px;
  }
  .stat b { display: block; font-size: 32px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .stat span { display: block; margin-top: 4px; font-size: 18px; color: ${MUTED}; }
  .foot { margin-top: 34px; font-size: 20px; color: ${MUTED}; letter-spacing: 0.16em; }
</style></head><body>
  <div class="seal">${iconSvg(340).replace(/width="340" height="340"/, "")}</div>
  <div class="body">
    <h1>九宫棋</h1>
    <div class="sub">三个子连线就赢</div>
    <div class="claim">规则只有一份：网页、机器人、Solana 链上<br>跑的是同一份 Rust 代码。</div>
    <div class="stats">
      ${stats.map(([v, k]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("\n      ")}
    </div>
    <div class="foot">NINE GRID</div>
  </div>
</body></html>`;
}

async function render(browser, { html, width, height, out }) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: "load" });
  // 字体没加载完就截图会得到一堆方框；document.fonts.ready 是最便宜的保险
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out, clip: { x: 0, y: 0, width, height } });
  await page.close();
  const bytes = fs.statSync(out).size;
  console.log(`  ${path.relative(root, out)}  ${width}×${height}  ${(bytes / 1024).toFixed(1)} KB`);
}

const browser = await launchBrowser();
try {
  fs.mkdirSync(path.join(STATIC, "icons"), { recursive: true });

  // 矢量源也写出来：页面 <link rel="icon"> 指向它，一处图形只存在于一个文件里。
  // 之前 6 个页面各内联一份 data URI，改图形要改 6 遍。
  const svgOut = path.join(STATIC, "icons/icon.svg");
  fs.writeFileSync(svgOut, iconSvg(64).trim() + "\n", "utf8");
  console.log(`  ${path.relative(root, svgOut)}  (矢量源)`);

  console.log("生成：");
  for (const [size, out] of [
    [192, "icons/icon-192.png"],
    [512, "icons/icon-512.png"],
  ]) {
    await render(browser, {
      html: `<body style="margin:0">${iconSvg(size)}</body>`,
      width: size,
      height: size,
      out: path.join(STATIC, out),
    });
  }
  await render(browser, {
    html: `<body style="margin:0">${maskableSvg(512)}</body>`,
    width: 512,
    height: 512,
    out: path.join(STATIC, "icons/maskable-512.png"),
  });
  await render(browser, {
    html: ogHtml(),
    width: 1200,
    height: 630,
    out: path.join(STATIC, "og.png"),
  });
} finally {
  await browser.close();
}

// 图标体积是一种信号：超过 100 KB 说明渐变/阴影堆多了，或者尺寸搞错了。
for (const f of ["icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "og.png"]) {
  const kb = fs.statSync(path.join(STATIC, f)).size / 1024;
  if (kb > 100) console.warn(`  ⚠ ${f} 有 ${kb.toFixed(0)} KB，偏大`);
}
console.log("完成。数字取自 static/facts.json。");
