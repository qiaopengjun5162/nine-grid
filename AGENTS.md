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
just check          # fmt + toml + clippy + test + audit + features-check + facts-check
just msrv           # 1.94 编译，保证 Cargo.toml 里的 rust-version 不是摆设
```

`facts-check` 会把 `facts.json` 和 README / AUDIT / AGENTS / 介绍页里写的数字对一遍。
改了测试数或冒烟项数，**只改 `facts.json`**，然后让它告诉你哪几处文案过期了 ——
不要手工去各份文档里找数字，那正是它存在的理由。

改了前端（`crates/server/static/**`）再加一条，需要服务在跑：

```sh
npm ci --prefix tests/web   # 只需第一次，或 lockfile 变动后
just web-check              # 真浏览器走一遍，23 项
```

`web-check` 失败会把截图落到 `tests/web/artifacts/`，先看图再猜原因。

按改动范围追加：

| 改了什么 | 必跑 | 为什么 |
|---|---|---|
| `crates/core/**` | `just chain-unit && just lean-verify && just lean-compare` | core 被链上和 Lean 共用，改了要三方对齐 |
| `chain/programs/**` | `just chain-unit`，改了指令再跑 `just chain-test` | 链上程序不进主 workspace CI，不跑发现不了 |
| `crates/server/**` | 起服务后 `just smoke` | 48 项端到端检查覆盖真实 HTTP 行为 |
| `crates/server/static/**` | 起服务后 `just web-check` | 23 项真实浏览器检查：入口、首访引导、错误态、功能闸门、资源 404 |
| 动了钱包 / 链上 UI | `just browser-e2e` | 真钱包 UI 只有真环境能验，web-check 不替代它 |
| `migrations/**` 或 `docs/AUDIT.md` 涉及项 | `just smoke` + 更新 `docs/AUDIT.md` 状态 | 审计发现的状态表要跟着动 |

### 快测试与慢测试的约定

默认测试必须在秒级跑完。凡是**等真实时间、要真钱包、连外部服务**的测试，一律默认跳过：

- Rust：`#[ignore = "需要 xxx"]`，靠 `just test-live`（`cargo test -- --ignored`）显式打开；
- 链上 TS：`(process.env.LIVE_TIMEOUT ? it : it.skip)`，靠 `just chain-test-live` 打开；
- 新增慢测试时，必须同时说明它验证了什么常规测试验证不了的东西，以及预计耗时。

**禁止 `cargo clean`。** 链上 SBF 产物和 Lean 构建产物重建极慢，清理会让验证循环变小时级。
遇到诡异编译问题，先说现象，再决定是否定点删除某个子目录的缓存。

## 四、不许绕过门禁

- 不许 `--no-verify` 跳过 hook；hook 红了就修根因。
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
