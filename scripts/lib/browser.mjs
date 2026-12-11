// 找一台能用的浏览器。
//
// 这份逻辑被两个脚本共用：web-check（验页面）和 make-images（生成图标与分享图）。
// 抽成模块的理由不是"代码复用"好听，而是浏览器候选列表会随环境变（macOS 的
// Chrome for Testing、CI 的 chrome channel、Windows 的 msedge），两处各写一遍
// 必然漂移：一边修了另一个平台，另一边不知道。
//
// 只用 playwright-core，不下载浏览器 —— 所以候选顺序是"先找本机已有的"，
// 最后才让 playwright 自己按 channel 找。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const require = createRequire(path.join(root, "tests/web/package.json"));
const { chromium } = require("playwright-core");

export function browserCandidates() {
  const out = [];
  if (process.env.CHROME_PATH) out.push({ executablePath: process.env.CHROME_PATH });

  const roots = [
    path.join(os.homedir(), "Library/Caches/ms-playwright"),
    path.join(os.homedir(), ".cache/ms-playwright"),
    path.join(os.homedir(), "AppData/Local/ms-playwright"),
    "/ms-playwright",
  ];
  const rels = [
    "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
    "chrome-linux/chrome",
    "chrome-linux64/chrome",
    "chrome-win64/chrome.exe",
  ];
  for (const dir of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    // 只看 chromium-*；chromium_headless_shell-* 跑不了有头截图
    for (const name of entries.filter((n) => n.startsWith("chromium-")).sort().reverse()) {
      for (const rel of rels) {
        const bin = path.join(dir, name, rel);
        if (fs.existsSync(bin)) out.push({ executablePath: bin });
      }
    }
  }
  out.push({ channel: "chrome" }, { channel: "chromium" }, { channel: "msedge" });
  return out;
}

/**
 * 启动浏览器。proxy 用 playwright 的 proxy 选项而不是环境变量 ——
 * 环境变量会被 page 里的 fetch 继承，把本地请求也代理走。
 */
export async function launchBrowser({ proxy = "", args = ["--no-sandbox"] } = {}) {
  const tries = [];
  for (const opts of browserCandidates()) {
    try {
      return await chromium.launch({
        args,
        ...(proxy ? { proxy: { server: proxy } } : {}),
        ...opts,
      });
    } catch (err) {
      tries.push(`  ${JSON.stringify(opts)} → ${String(err.message).split("\n")[0]}`);
    }
  }
  throw new Error(`找不到可用浏览器。安装 Chrome 或设 CHROME_PATH 后重试：\n${tries.join("\n")}`);
}
