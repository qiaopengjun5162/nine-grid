# AGENTS.md — 九宫棋仓库的协作约定

> README 讲「这个项目是什么」，这份文件讲「在这个仓库里怎么改才不算添乱」。
> 适用对象：人 + 在本仓库干活的 AI。规则来源：`README.md` 三条铁律与 CI 章、`docs/AUDIT.md`。
> **细则去原文看，这里只做约束和指路，不复制原文。**

## 一、三条铁律（细化解释见 README.md 第 82–96 行）

1. **规则只有一份。** 判胜、轮次、终局一律走 `crates/core` 的 `Game::apply`。
   本地版用 `replay`，链上版用 `restore` + `apply`，三个宿主共用同一个状态机。
   禁止在前端 JS、server handler、链上程序里另写一套判定 —— 那等于把"规则只有一份"这条卖点亲手删掉。
2. **服务端权威，客户端只发意图。** 前端只发 `{position: 4}`，不判胜、不算轮次。
   链上同理：交易是意图，结果由程序决定。改前端时若加了"本地先判一下"的逻辑，必须停下来说明原因。
3. **并发用锁，不靠运气。** 每笔落子在事务里 `SELECT ... FOR UPDATE`，并对外暴露 `version`。
   不要为了性能拆掉锁或放宽 409 `stale_version`。

## 二、完成的定义（Done ≠ "看起来能跑"）

一个任务只有同时满足下面四条才算完成：

1. **不留半成品。** 禁止 `todo!()` / `unimplemented!()` / 注释掉的实现 / "先这样后面再改"。
   卡住了就停下来讲清楚问题，不要交空壳。
2. **修根因，不糊灯。** 编译错误或测试失败先找根因；不许用 `#[allow(...)]`、删测试、放宽断言把红灯变绿。
   确实需要 `#[allow]` 时，必须在旁边写一句中文理由。
3. **贴证据。** 交付时贴出跑过的命令和结果数字：测试数、`19683` 棋盘 diff 结果、CI job 状态。
   "应该没问题"不算证据。
4. **诚实状态。** 做不完就说做不完，写清哪部分没做、为什么。不许把第一版脚手架说成"已完成"。

## 三、收尾必须跑的命令

主 workspace（改动 `crates/` 后必跑，对应 `ci.yml`）：

```sh
just check          # 见下表的完整清单（含三条仓库结构门禁）
just msrv           # 1.94 编译，保证 Cargo.toml 里的 rust-version 不是摆设
```

`just check` 的组成，以及每条门禁各自守什么：

| 门禁 | 守什么 | 它怎么自证 |
|---|---|---|
| `facts-check` | `facts.json` ↔ README / AUDIT / AGENTS / 介绍页里的数字 | `check-doc-facts.sh --selftest` 造一份错数字，断言会红 |
| `features-check` | 功能开关只有 `features.json` 一份真相，入口不许漏 `hidden` | 逐条列出缺 `hidden` 的元素 |
| `arch-check` | `core` 不许反向依赖 `server`/`bot`；新 crate 必须登记方向 | 造一条反向依赖，断言会红 |
| `links-check` | 文档里的相对路径与 `#锚点` 必须可达 | 造死链和错锚点各一条，断言会红 |
| `invariants-check` | AGENTS.md 的声明 ↔ `invariants.toml` 的登记 ↔ 真的挂着门禁 | 8 类破坏样本，逐一断言会红 |

改了测试数或冒烟项数，**只改 `facts.json`**，然后让它告诉你哪几处文案过期了 ——
不要手工去各份文档里找数字，那正是它存在的理由。

`just gates-selftest` 一次跑完四条自证。**自证红了先修门禁本身**：
一个永远退 0 的门禁和一个正确的门禁在流水线上都是绿的，唯一的区别就在这里。

改了前端（`crates/server/static/**`）再加一条，需要服务在跑：

```sh
npm ci --prefix tests/web   # 只需第一次，或 lockfile 变动后
just web-check              # 真浏览器走一遍，31 项
```

`web-check` 失败会把截图落到 `tests/web/artifacts/`，先看图再猜原因。

改了图标、配色或 `facts.json` 里的数字，还要重画分享图：

```sh
just images                 # 重渲染 icons/*.png 与 og.png，产物进仓库
```

图形的源是 `scripts/make-images.mjs` 里的 `grid()`：`icon.svg`、三张 PNG、`og.png` 全是它的产物。
所以改图形＝改脚本 + 跑 `just images`，别去改生成的 SVG 或 PNG —— 改了会被覆盖，
而覆盖之前的那段时间，几个文件之间是不一致的。`og.png` 上的数字取自 `facts.json`，测试数变了必须重跑，
否则分享卡片会一直写着旧数字，而没人会主动点开链接检查。

按改动范围追加：

| 改了什么 | 必跑 | 为什么 |
|---|---|---|
| `crates/core/**` | `just chain-unit && just lean-verify && just lean-compare` | core 被链上和 Lean 共用，改了要三方对齐 |
| `chain/programs/**` | `just chain-unit`，改了指令再跑 `just chain-test` | 链上程序不进主 workspace CI，不跑发现不了 |
| `crates/server/**` | 起服务后 `just smoke` | 53 项端到端检查覆盖真实 HTTP 行为 |
| `crates/server/static/**` | 起服务后 `just web-check` | 31 项真实浏览器检查：入口、首访引导、错误态、功能闸门、PWA、资源 404 |
| `static/icons/**`、`manifest.webmanifest`、`sw.js` | `just images` + `just web-check` | 图标尺寸与声明不符会装不进主屏，SW 没接管则缓存永远不生效 |
| 动了钱包 / 链上 UI | `just browser-e2e` | 真钱包 UI 只有真环境能验，web-check 不替代它 |
| `migrations/**` 或 `docs/AUDIT.md` 涉及项 | `just smoke` + 更新 `docs/AUDIT.md` 状态 | 审计发现的状态表要跟着动 |
| `AGENTS.md` 的不变量章节 / `invariants.toml` | `just invariants-check` | 声明改了没登记、登记的门禁被摘掉，都会红 |

### 快测试与慢测试的约定

默认测试必须在秒级跑完。凡是**等真实时间、要真钱包、连外部服务**的测试，一律默认跳过：

- Rust：`#[ignore = "需要 xxx"]`，靠 `just test-live`（`cargo test -- --ignored`）显式打开；
- 链上 TS：`(process.env.LIVE_TIMEOUT ? it : it.skip)`，靠 `just chain-test-live` 打开；
- 新增慢测试时，必须同时说明它验证了什么常规测试验证不了的东西，以及预计耗时。

**禁止 `cargo clean`。** 链上 SBF 产物和 Lean 构建产物重建极慢，清理会让验证循环变小时级。
遇到诡异编译问题，先说现象，再决定是否定点删除某个子目录的缓存。

## 四、不许绕过门禁

- 不许 `--no-verify` 跳过 hook；hook 红了就修根因。
- 不许把门禁的 `--selftest` 摘掉来让 CI 变绿。自证是「这条门禁可信」的唯一证据，
  摘掉它等于把绿色降级成「没跑出问题」而不是「检查过了」。
- 不许 `#[allow(clippy::...)]` 压 warning 凑 `-D warnings` 通过。
- 不许为了让测试过而改测试期望值 —— 除非能说清"期望值本来就写错了"并给出证据。
- 新增依赖先在 `deny.toml` 里确认许可证与来源，不要引入一把拉进整棵生态树的包
  （参考 qdrant-lib 移除 `actix-web-validator` 的做法）。

## 五、文档怎么改

- 改了行为 → 同步 `README.md`；改了取舍 → 追加 `docs/decisions.md`（**新决策新条目，不静默改写历史**）。
- 改了安全相关 → 同步 `docs/AUDIT.md` 发现清单的状态列，别让文档和代码说两套话。
- 新增文档前先问：这个问题现成的哪份文档答不了？答得了就补那一份，不要另起炉灶。

## 六、老实话说在前面

本地版没有链上那样的钱包身份（A-02 部分修复，靠座位令牌缓解），链上版 5 分钟超时是硬编码、
没有和棋协议。这些是已知边界，写文档或演示时**如实说**，不要包装成"已解决"。

## 项目不变量

> 每条都登记在 [`invariants.toml`](invariants.toml)，`just invariants` 逐条核对
> 「凭证文件还在、符号还在、门禁在 `just check` 的依赖里、该唯一的字面量只有一份」。
> 没有自动门禁的条目必须写清为什么自动化不了、由谁人工守，且总数不超过 `max_manual`（当前 1 条）。
> **新增不变量不登记，门禁直接红** —— 声明不等于约束，这条链路是唯一让俩对齐的地方。
>
> 上面三条铁律就是这里的 1–3 条。它俩不是两套规则：铁律是给人读的说法，
> 这里是给机器查的说法；改一处必须同时改另一处，否则 `just invariants` 会红。

1. **规则只有一份**：判胜与轮次只在 `core::Game` 里，`server` 与链上程序都调它。
   由 `test` 与 `check-arch` 守（core 不允许反向依赖上层）。
2. **服务端权威，前端只发意图**：前端只发 `{position}`，胜负只读 `view.state`。
   `board.js` 里那份 `WIN_LINES` 是**装饰**，只给终局三格加高亮，不许进 `isOver`。
   由 `web-check` 与不许碰判胜表的 probe 守。
3. **并发用锁，不靠运气**：行锁只有 `lock_game` 里那一处 `for update`。
   第二处出现就说明有人绕开加锁路径直接查 `games` 表，由 `unique` 守。
4. **数字只有一份**：测试数、冒烟项数、定理数只在 `static/facts.json`，文档引用由
   `facts-check` 对账（它自己带 `--selftest`，能证明数字写错时真的会红）。
5. **功能开关只有一份**：是否上线只看 `static/features.json`，页面不许另写一份默认值。
   由 `features-check` 守。
6. **前端零构建步骤**：`static/` 下不许出现 `.ts`/`.jsx`/`vite.config`/`package.json`。
   这是「`git clone` 之后直接能开」的前提，也是最容易在一次「顺手加个打包器」里丢掉的东西。
