# 九宫棋 · Nine Grid

<!-- 仓库名如果改了，把下面 badge 里的 nine-grid 一起换掉 -->

[![CI](https://github.com/qiaopengjun5162/nine-grid/actions/workflows/ci.yml/badge.svg)](https://github.com/qiaopengjun5162/nine-grid/actions/workflows/ci.yml)
[![Pages](https://github.com/qiaopengjun5162/nine-grid/actions/workflows/pages.yml/badge.svg)](https://github.com/qiaopengjun5162/nine-grid/actions/workflows/pages.yml)
[![release](https://github.com/qiaopengjun5162/nine-grid/actions/workflows/release.yml/badge.svg)](https://github.com/qiaopengjun5162/nine-grid/actions/workflows/release.yml)
[![MSRV](https://img.shields.io/badge/MSRV-1.94-blue)](Cargo.toml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green)](LICENSE)

**链上版在线试玩**：<https://qiaopengjun5162.github.io/nine-grid/> （已部署到 Solana Devnet，连 Phantom 即可玩）

公园里的九宫棋（井字棋），先用 Rust 做成一个**真能下**的网页游戏。

> 三个棋子横、竖、斜连成一条直线即获胜。规则只有一句话，正好用来练「把状态机写对」这件事。

当前状态：**本地版 + 链上版都已跑通** —— 建局 → 邀请 → 轮流落子 → 规则裁决 → 终局 → 棋谱回放，
外加「一个人也能下」的机器人（简单 / 中等 / 困难三档）。本地版端到端检查、链上版 15 项真实交易测试全过（另 1 项 5 分钟超时长测默认跳过）。

两个阶段共用**同一份规则代码**（`crates/core`）：本地版和 Solana 链上程序都调用它，规则只有一份。
先做本地版再上链的理由，以及迁移时哪些代码没动，见文末。

### 快速导航：我该看哪份文档 / 跑哪条命令

| 你想知道 | 去这里 | 或跑这条命令 |
|---|---|---|
| 第一次来，这产品到底是什么 | 起服务后打开 `/`（介绍页） | `just up` |
| Web3 为什么进不去、怎么上线 | 本文第八章「功能开关」 | `just features-check` |
| 前端改完怎么验、会不会白屏 | 本文第八章「前端怎么验」 | `just web-check` |
| 这个项目可信吗、审计发现哪些问题 | [docs/AUDIT.md](docs/AUDIT.md) | `just check` |
| 我要上台演示，照着讲什么 | [docs/DEMO.md](docs/DEMO.md) | `just smoke` |
| 真机上钱包怎么测、该看到什么 | [docs/PHANTOM_TESTING.md](docs/PHANTOM_TESTING.md) | `just browser-e2e` |
| 形式化证明证了什么、没证什么 | [verification/lean/README.md](verification/lean/README.md) | `just lean-verify && just lean-compare` |
| 为什么这么设计、当初放弃了什么 | [docs/decisions.md](docs/decisions.md) | — |
| 改代码的规矩（AI 和人都要看） | [AGENTS.md](AGENTS.md) | `just check && just msrv` |
| 链上真的能跑通吗 | 本文第十一章 | `just chain-unit && just chain-test` |

常用命令一张表（`just` 是入口，等同命令写在 [Justfile](Justfile)）：

| 场景 | 命令 | 前置条件 |
|---|---|---|
| 提交前全量自检 | `just check && just msrv` | 装好 `cargo-nextest`、`taplo`、`cargo-audit` |
| 本地版端到端 53 项 | 起服务后 `just smoke` | 服务在 `127.0.0.1:8080` |
| 前端 31 项真浏览器检查 | 起服务后 `just web-check` | 先跑一次 `npm ci --prefix tests/web` |
| 链上单测（无需验证器） | `just chain-unit` | 装好 Solana / Anchor 工具链 |
| 链上真机 15 项 | `just chain-test` | 同上，脚本自包含、自动清理 |
| 慢测试（5 分钟超时长测） | `just chain-test-live` / `just test-live` | 默认跳过，只在需要时显式打开 |
| 一键容器部署 | `just up` / `just down` | Docker + Compose |

### 能力矩阵：两版各自能做什么

规则层（`apply` / `replay` / `restore` / `after`）两版完全一致；下面这些**不共享**，别搞混：

| 能力 | 本地版（Web + Postgres） | 链上版（Solana Devnet） |
|---|---|---|
| 钱包身份 / 签名 | 无（座位令牌缓解冒充，见 A-02） | 有，钱包即身份 |
| 认输 / 判超时 / 关局退款 | 无 | 有（`resign` / `claim_timeout` / `close`） |
| 机器人三档难度 | 有 | 无 |
| SSE 观战 + 回放时间轴 | 有 | 靠链上事件重建，见 `chain-archive.html` |
| 写接口 IP 限流 | 有（默认 300 次/分） | 由链本身和钱包签名约束 |
| 战绩榜 | 有（只统计真人对真人） | 无 |
| 5 分钟超时 | 无 | 有，硬编码；暂无和棋协议 |

---

## 一、架构：一个引擎，三个宿主

```text
                      ┌──────────────────────────────┐
                      │  nine-grid-core（纯规则）      │
                      │  无 HTTP · 无 DB · 无链        │
                      └───▲──────────▲──────────▲────┘
                apply()   │          │          │  to_rules()/apply()
          ┌───────────────┴──┐  ┌────┴──────┐  ┌┴──────────────────┐
          │ nine-grid-server │─▶│   bot     │  │ nine-grid (Anchor)│
          │ axum + Postgres  │  │ 极小化极大 │  │ Solana 链上程序    │
          └────────┬─────────┘  └───────────┘  └─────────┬─────────┘
                   │ JSON                                │ PDA 账户
            浏览器（原生 JS）                        Phantom / 钱包
```

规则层**不知道**自己跑在哪 —— 三个宿主调用的是同一个 `Game::apply`。
链上程序负责钱包身份、PDA、签名与事件；判胜、轮次、终局冻结一律委托 core。
`core` 为此只多了几个「存储格式 ↔ 规则状态」的桥接方法（`Board::from_codes`、`Game::restore`），
没有引入任何链上依赖 —— 它依旧零 IO。

机器人和人类在结构上是**同一种东西**：一个占 X 座位的普通玩家。
它落子前先问规则层 `game.after(me, pos)`，落子后再走一遍 `apply()` 校验 —— 规则只有一份，机器人不可能"开挂"。

### 三档难度：共用一套搜索，只在"怎么挑"上分叉

难度是**这一局的属性**（存在 `games.bot_difficulty`），邀请机器人时选定，中途不能改 ——
否则同一盘棋里它忽强忽弱，棋谱就没法解释了。三档跑的是**同一个极小化极大搜索**，
区别只在面对若干候选着法时怎么选：

| 档位 | 策略 | 结果 |
|---|---|---|
| 困难 | 永远走搜索分最高的一步 | 完美防守，你最多逼平 |
| 中等 | 只在"不输"的着法里挑，65% 走最优、35% 随机换一个平局分支 | 不犯低级错，但对手失误时它未必抓得住 |
| 简单 | 有立即胜手 80% 抓住，其余大多随手下 | 人类有明显胜面 |

关键约束：**"不输"这个判断来自搜索分（≈0 是平），不是另写一套规则。**
三档都只是从 `scored_moves()` 给出的候选里挑，挑完照样走 `apply()` 校验，
所以即使简单档"放水"，它落的每一步也依然是规则允许的合法棋。
数据库默认值是 `hard`，老数据不用回填就保持原行为。

### 观战与战绩：通知归通知，裁决归裁决

**观战**（`/watch.html?room=CODE`）走 SSE：每个房间一个广播频道，落子/入座后推一条轻量
`move` 事件（`{code, plies, state, version}`）。观战端收到后**回拉完整快照**重新渲染，
自己不判胜负、不算轮次 —— 所以它和玩家端看到的是同一份服务端真相，不存在"观战端算出另一个结果"的可能。
订阅前先拉一次快照，避免漏掉订阅之前的落子；每 15 秒一条心跳，防止反向代理掐断长连接。

观战页还有一条**回放时间轴**：进度条 / 上一步 / 下一步可以把盘面逐手倒回任意时刻，
「回到实时」一键归队。回放只按快照里的棋谱摆子，不自己判胜负；中间态不显示终局的胜利高亮，
免得第 1 手就"提前宣布获胜"。有新的落子进来时，实时模式自动跟到最新，回放模式则停在你锁定的那一手。

**战绩榜**（`/api/leaderboard`）只统计**真人对真人**的终局对局：
判定人机局的办法是看这局有没有机器人座位（机器人就是一个 `player_id = BOT_ID` 的普通玩家行），
有则整局排除。否则挂个简单机器人刷一百局就能霸榜，数字就没有意义了。
聚合用一条 CTE：终局局 → 每玩家胜负平 → group by，不新增表。

### 三条铁律

1. **本地版：棋谱是唯一真相；链上版：盘面快照 + 事件是真相。**
   数据库里没有 `board` 字段，只有 `moves` 序列，局面由 `Game::replay` 重算，天然带「回放」。
   链上因为账户空间按字节计费、且每笔落子本来就发 `MovePlayed` 事件，所以账户存 9 格盘面快照，
   棋谱由事件拼出来。两种存储走的是**同一个规则状态机**：本地用 `replay`，链上用 `restore`
   从快照还原后再 `apply`。存法不同，规则一致。

2. **服务端权威，客户端只发意图。**
   前端只发 `{position: 4}`，不自己判胜负、不自己切轮次。它连"能不能点"都来自服务端返回的 `turn`。
   这跟链上「你只能发交易、结果由程序决定」的语义完全一致。

3. **并发用锁，不靠运气。**
   每笔落子在事务里 `SELECT ... FOR UPDATE` 锁住这一局，等价于链上的账户锁；
   另外对外暴露 `version`，客户端带旧版本号落子会被 `409 stale_version` 拒绝。

### 铁律不只是写在文档里：6 条不变量都有机器在守

上面三条铁律，加上「数字只有一份」「功能开关只有一份」「前端零构建步骤」，
共 6 条**项目不变量**，全部登记在 [`invariants.toml`](invariants.toml) 里。
每条要么挂一个真在 `just check` 依赖里的门禁，要么用内建 `probe` 查代码形状，
要么写清为什么自动化不了（这种人工项有上限，不能当默认状态）。

| 不变量 | 守它的是什么 |
|---|---|
| 规则只有一份 | `test` + `arch-check`（core 不许反向依赖上层） |
| 服务端权威，前端只发意图 | probe：`app.js` 不许碰 `WIN_LINES`；`isOver` 只读 `view.state` |
| 并发用锁，不靠运气 | `unique`：全仓 `for update` 只允许出现在 `lock_game` 一处 |
| 数字只有一份 | `facts-check`（把 `facts.json` 和全部文档口径逐一比） |
| 功能开关只有一份 | `features-check` |
| 前端零构建步骤 | probe：`static/` 下不许出现 `.ts`/`.jsx`/`vite.config`/`package.json` |

**关键是这些门禁会自己证明自己会红。** 每条都带 `--selftest`：造一份数字写错的样本、
一条死链、一条反向依赖、一组破坏不变量，然后断言门禁真的拦住了。
一个永远退 0 的门禁和一个正确的门禁，在流水线上都是绿的 —— 唯一的区别就在这里。
`just gates-selftest` 一次跑完全部自证，CI 的 `gates` job 也先跑它再跑门禁。

---

## 二、目录

```text
nine-grid/
├── crates/
│   ├── core/                   # 纯规则引擎，0 IO，被三个宿主共用
│   │   └── src/lib.rs          # Board / Game / Mark / RuleError + 22 个测试
│   ├── bot/                    # 机器人：极小化极大 + alpha-beta
│   │   └── src/lib.rs          # 三档难度共用一套搜索，13 个测试（含 200 局不败验证）
│   └── server/
│       ├── src/main.rs         # 启动、日志、优雅退出
│       ├── src/api.rs          # 玩法 + SSE 观战 + 战绩榜路由
│       ├── src/db.rs           # sqlx 查询 + 事务 + 锁 + 机器人应招 + 战绩聚合
│       ├── src/events.rs       # 房间事件总线（SSE 观战用）
│       ├── src/error.rs        # 规则错误 → HTTP 状态码
│       ├── src/config.rs
│       └── static/             # 无构建步骤：改完刷新就是新的
│           ├── app.js          # 对局页入口，只做编排（ES module）
│           ├── js/             # identity / net / sound / board / leaderboard / pwa
│           ├── manifest.webmanifest  # 装到主屏的声明（start_url 用相对路径）
│           ├── sw.js           # service worker：network-first，断网才回退缓存
│           ├── icons/          # icon.svg 是唯一图形源，PNG 由 just images 渲染
│           ├── og.png          # 分享卡片图，数字取自 facts.json
│           └── chain/idl.json  # 链上 IDL，从 chain/target/idl 复制，随合约提交
├── migrations/
│   ├── 0001_init.sql
│   └── 0002_bot_difficulty.sql
├── scripts/
│   ├── smoke.sh                # 本地版 53 项端到端检查
│   ├── chain-test.sh           # 链上端到端：验证器+部署+15 项链上测试+前端交易验证，自包含
│   └── browser-e2e.sh/.py      # 浏览器端到端：模拟 Phantom 走真实 UI 三局 + 棋谱馆还原棋谱
├── chain/                      # Solana + Anchor 链上程序（已接入 core）
│   ├── programs/nine-grid/     # 指令：create/join/play/resign/claim_timeout/close，规则委托 core
│   │   └── src/{lib,state,errors}.rs
│   ├── Anchor.toml
│   └── tests/nine-grid.ts      # 15 项真实链上交易测试（+1 项 5 分钟长测）
├── verification/lean/          # Lean 4 形式化验证：判胜规格 + 状态机不变量，零 sorry
│   ├── NineGrid/{Basic,Winner,Game}.lean
│   ├── Dump.lean               # 导出全部 19683 个棋盘的判胜结果
│   └── compare.sh              # 与 Rust core 逐行交叉验证
├── .github/
│   ├── workflows/ci.yml        # fmt · clippy · test · msrv · audit · e2e · chain · lean
│   ├── workflows/release.yml   # tag → 三平台 tar.gz + 自动发版说明
│   ├── workflows/pages.yml     # 链上版前端 → GitHub Pages（Devnet）
│   └── dependabot.yml
├── docs/PHANTOM_TESTING.md      # Phantom 真机测试清单（沙盒无法自动验证的部分）
├── LICENSE                     # MIT
├── .cargo/audit.toml           # cargo-audit 的忽略项（每条带理由）
├── .rustfmt.toml / .taplo.toml # 格式规则（stable 可用子集）
├── cliff.toml                  # git-cliff：按 conventional commit 生成 changelog
├── Justfile                    # just check = CI；just chain-test = 链上端到端
└── Cargo.toml                  # workspace
```

---

## 三、数据模型

```sql
players(id, handle, wallet, created_at)          -- wallet 留给阶段 B
games(id, code, state, turn, plies, version, ...)
game_players(game_id, player_id, mark)           -- 1=O 2=X
moves(game_id, ply, mark, position, player_id)   -- 唯一的真相
```

**没有 `board` 列。** 这是刻意的 —— 见上面铁律 1。

状态机：

```text
waiting ──join──▶ in_progress ──三连──▶ o_won / x_won
                              └─下满──▶ draw
```

---

## 四、接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/games` | 建局，创建者执 O |
| POST | `/api/games/{code}/join` | 凭 6 位房间码加入，执 X |
| POST | `/api/games/{code}/bot` | 建局者邀请机器人坐 X，请求体带 `difficulty`（easy/medium/hard，缺省 hard） |
| GET | `/api/games/{code}?player_id=` | 全量局面（`you` 告诉你执什么子） |
| POST | `/api/games/{code}/moves` | 落子 `{player_id, position, version}` |
| GET | `/api/games/{code}/replay` | 纯棋谱，可独立重放 |
| GET | `/api/games/{code}/events` | SSE 观战流：只推 `move` 通知，端上收到后回拉快照 |
| GET | `/api/leaderboard` | 战绩榜（只统计真人对真人） |
| GET | `/api/players/{id}` | 单个玩家的战绩档案：总战绩 + 最近 20 局（战绩榜每一行点进去看的就是它） |
| GET | `/healthz` | 健康检查（含 DB 探活） |

另有观战页 `/watch.html?room=CODE`：只读旁观，收到 SSE 通知后回拉完整快照，不自己判规则。

错误统一为 `{"error": {"code": "...", "message": "..."}}`：

`not_started` · `not_your_turn` · `cell_occupied` · `game_over` · `game_full` · `stale_version` · `not_a_player` · `not_host` · `out_of_range` · `game_not_found`

写接口另有一层**按 IP 的限流**：默认每 IP 每分钟 300 次（`RATE_LIMIT_PER_MIN`，0 关闭），
超了返回 `429` 和 `too_many_requests`，响应头带 `Retry-After`（秒）。
只挡 `POST`——读接口和观战 SSE 不限，否则正常人看棋会被误伤。
限流认的是 TCP 对端地址，**不读 `X-Forwarded-For`**（那个头能伪造）；放在反向代理后面时请让代理自己限流。

房间码是 6 位 Crockford 风格字母表（去掉 `I/L/O/0/1`），手输不会看错。

---

## 五、跑起来

前置：Postgres 14+、Rust 1.94+（CI 里的 `msrv` job 会守住这条）。

```bash
createdb nine_grid
cp .env.example .env        # 可选，默认就是本机 nine_grid 库
cargo run -p nine-grid-server
```

打开 <http://127.0.0.1:8080>：

1. 点「开一局新棋」→ 拿到 6 位房间码 + 邀请链接；
2. 把链接发给对手（或换一个无痕窗口打开），对方自动入座执 X；
3. 懒得找人？选好难度点「和机器人下一盘」，它执 X 跟你下：困难档每步最优（你最多逼平），中等档少犯低级错，简单档你赢得动；
4. 轮流点格子，非法操作会给出中文提示；
5. 终局后展开「棋谱」能看到每一手落在哪；
6. 杀掉服务再启动，刷新页面 —— 棋局还在（落库了）。

`migrations` 在启动时自动执行，不需要手动迁移。

### 不想装 Rust 和 Postgres？用 Docker

```bash
docker compose up -d --build      # 首次构建约 3–5 分钟，之后秒起
open http://127.0.0.1:8080        # 同一个地址，同一份前端
docker compose down               # 停掉；数据留在 pgdata 卷里
docker compose down -v            # 连库一起删
```

`compose.yaml` 起两个服务：`db`（Postgres 17，带 `pg_isready` 健康检查）和 `app`
（多阶段构建，运行层只有二进制 + 静态文件，非 root、带 `/healthz` 健康检查）。
服务端启动时自己去跑内嵌的 `migrations`，所以库里是空的也能直接起来。

镜像本身不带数据库，也可以单独用：

```bash
docker build -t nine-grid .
docker run --rm -p 8080:8080 \
  -e DATABASE_URL=postgres://user:pass@host:5432/nine_grid nine-grid
```

> 这是「自托管」的最低配，不是生产加固版：没有 TLS、没有反向代理、没有速率限制（见 `docs/AUDIT.md` A-05）。
> 对外暴露前先补这三样。

---

## 六、CI/CD

`.github/workflows/` 里三个 workflow（CI、release、Pages）。CI 里每个 job 都在替一句具体的话做担保，不跑没用的检查：

| job | 担保的是什么 | 对应命令 |
|---|---|---|
| `fmt` | 代码和 TOML 都别手搓格式 | `cargo fmt --check` + `taplo fmt --check` |
| `clippy` | 没有"能编译但显然写错"的地方 | `cargo clippy --all-targets --all-features --tests --benches -- -D warnings` |
| `test` | 35 个单测（含 3⁹ 穷举）在干净环境也能过 | `cargo nextest run --all-features` |
| `msrv` | `rust-version = "1.94"` 不是一句空话 | `cargo +1.94.0 check --locked` |
| `audit` | 依赖里没有已知漏洞 | `cargo audit` |
| `e2e` | **真 Postgres + 真二进制 + 53 项冒烟** | `cargo build` → 启动 → `scripts/smoke.sh` |
| `chain` | 链上单测 + 格式/lint，兼守 SBF 的 rustc 1.89 不被 MSRV 抬高 | `cargo test` + `fmt` + `clippy`（在 `chain/`，工具链 1.89） |
| `lean` | 证明没过期：零 `sorry`，且与 Rust 判胜逐格一致 | `lake build`（扫 `sorry`/`sorryAx`）+ `compare.sh`（19683 棋盘 diff） |

本地一条命令对齐 CI 的主 workspace 部分：`just check`（fmt + taplo + clippy + test + audit；需要 taplo、cargo-nextest、cargo-audit）；链上那套用 `just chain-unit`（本地是 SBF 版，CI 是 1.89 稳定版守卫）。

四个设计决定值得单独说：

1. **`e2e` 才是真正能挡住事故的那一步。** 单测证明规则对，但证明不了「服务能启动、migrations 能跑、落库是真的」——
   所以 CI 里起一个 `postgres:17` service，跑完整个 53 项冒烟。这一步的存在感比前面五个加起来还高。
2. **`msrv` 是被 `uuid` 打脸之后才补的。** 原本写的 1.88，但 `uuid 1.29` 已经要求 1.89。
   不跑这个 job，README 上那句「Rust 1.88+」就是假话 —— 后来改成 1.89 并由 CI 看着。
   再后来 `sqlx 0.9` 把门槛抬到 1.94，这个 job 又跟着升了一次。历史可以变，但「承诺必须被验证」这条没变。
3. **`chain` 用 1.89，故意不用主 workspace 的 1.94。** 链上程序由 Solana SBF 工具链编译，它内置的 rustc 固定在 1.89；
   server 因 sqlx 0.9 需要 1.94，但 `core` 被链上复用，一旦 `core` 继承了 1.94，`anchor build` 就会报
   `requires rustc 1.94`——2026-11 真发生过一次。这条 job 让回归在 push 时暴露，而不是等到本地编译。
4. **`audit` 的两条忽略写在 `.cargo/audit.toml` 里，每条都带理由。** 它们来自 sqlx 的 sqlite / mysql 后端
   （`cargo tree -i libsqlite3-sys` 在默认 target 下返回 `nothing to print`，根本没编译进产物），
   不是我们能升级的。用配置文件而不是 `--ignore` 参数，是为了让"为什么忽略"跟着代码一起走。
5. **`lean` 是专门防"证明腐烂"的。** 形式化的价值在于它能被反复检查；core 改了判胜、Lean 侧没跟上，
   那些定理就退化成历史文档。这条 job 除了编译（并把 `sorry` 警告升级成失败），
   还会把两边的 19683 个棋盘判胜结果 diff 一遍 —— 定理保证"规格对"，交叉验证保证"两边说的是同一件事"。
   elan 工具链和 `.lake` 都做了缓存：实测冷启动 43 秒，热缓存更快。

发版是 tag 驱动的：

```bash
git tag v0.1.0 && git push --tags
```

`release.yml` 会在 linux-amd64 / linux-arm64 / macos-arm64 上各打一个 tar.gz（**二进制 + static/ 一起**）+ sha256，
发版说明用 git-cliff 按 conventional commit 自动生成。解压即用：

```bash
tar xzf nine-grid-linux-amd64.tar.gz && cd nine-grid-linux-amd64
DATABASE_URL=postgres://... ./nine-grid      # 自动读同目录的 static/
```

`STATIC_DIR` 可以指到别处（见 `main.rs` 的 `resolve_static_dir`）。这个 fallback 顺序是刻意设计的：
`env!("CARGO_MANIFEST_DIR")` 是**编译时**的绝对路径，在 CI 机器上是 `/home/runner/work/...`，
原样打进发布包就会指到不存在的目录 —— 所以先找可执行文件旁边的 `static/`，再退回源码路径。

---

## 七、测试

```bash
just check                       # = fmt + taplo + clippy + test + audit（和 CI 同款）
cargo test                       # 35 个单元测试（core 22 + bot 13）
bash scripts/smoke.sh            # 本地版 53 项端到端检查（服务需先跑起来）
just chain-unit                  # 链上 Rust 单测（含 19683 棋盘一致性）
just chain-test                  # 链上端到端：验证器+部署+15 项真实交易
just browser-e2e                 # 浏览器 E2E：模拟 Phantom 走真实 UI（三局 + 棋谱馆还原棋谱）
```

单元测试里有三个值得单说的：

- **`winner_matches_reference_on_all_19683_boards`**（core）：把 3⁹ 种棋盘全部跑一遍，
  用一份手写的独立判胜实现作为参照，抓常量数组里的索引笔误。
- **`winning_move_ends_game_and_freezes_turn`**（core）：三连之后 `turn` 不再翻转 —— 这类"看起来无所谓"的细节，
  上链后对应的是"账户还能不能被写"，必须钉死。
- **`never_loses_against_random_play`**（bot）：200 局机器人执 O 对随机对手，一局都不许输。
  这条比"能赢"更重要 —— 它证明搜索没有漏掉防守分支。
- **`hard_beats_easy_and_never_loses_to_medium`**（bot）：三档对下 200 局，
  困难档对中档不落下风、对简单档净胜 —— 证明三档确实有强弱之分，不是换个名字的同一档。

冒烟脚本覆盖了正常对局 + 全部拒绝分支（不是你的回合、格子被占、版本过期、非玩家、终局后落子、第三人加入……）。

链上还有一条关键的**一致性测试** `judge_matches_core_on_all_19683_boards`：把 3⁹ 种棋盘在链上账户编码和 core 之间反复往返，
证明「u8 盘面 → core 判胜」这条桥不丢信息。链上端到端测试 15 项跑在真实 `solana-test-validator` 上，
用部署后的 `.so` 发真实交易，覆盖完整对局 + 全部拒绝分支 + 终局冻结 + 关账户退租金。

---

## 八、前端：让棋盘站起来

棋盘参照公园里那台装置做的：锈铁框、能翻面的木方块。实现上**没有用 WebGL**，
而是 CSS 3D + 原生 JS —— 页面打开就能下，不需要下载几 MB 的渲染引擎。

拆开看是四层：

| 层 | 做法 | 效果 |
|---|---|---|
| 透视 | `.stage` 给 `perspective`，`.board` 用 `rotateX(18deg)` 躺倒 | 近大远小，棋盘像放在桌上 |
| 体积 | 每格用 6 层实色 `box-shadow` 偏移叠出侧面 | 木块有厚度，不是贴纸 |
| 交互 | 悬停时 `translateZ(26px)` 抬起 + 淡色落点提示 | 手指还没落，木头先"被拿起来" |
| 落子 | `translateZ(160px)` 坠入、轻微过冲再稳住 | 棋子是"放"下去的，不是"出现"的 |

几个容易忽略的点：

- **轮询不能重播动画。** 前端每 1.2 秒拉一次状态，如果每次都重建 DOM，棋子会反复掉落。
  所以 `renderBoard` 做的是 diff：只改 `data-mark` 变了的那一格，并且只有
  `moves.length > 已渲染手数` 的那一手才加 `.drop`。
- **声音是算出来的，不是下载的。** 木质叩击 = 一段快速衰减的噪声（木头表面摩擦）+
  一个下滑的三角波（落定的闷响），全部用 WebAudio 现场合成，零音频文件。
  三连是三个上行泛音；平局是两声下沉。可以在棋盘下方关掉。
- **`filter` 不能随便加。** 在 3D 场景里给父元素加 `filter` 会强制扁平化，
  子元素的 `translateZ` 立刻失效。所以获胜光晕做在 `::after` 上，而不是给格子加滤镜。
- **触摸设备要收掉 hover。** 手机上点过的格子会一直保持 `:hover`，
  木块会一直翘着，所以 `@media (hover: none)` 里单独把它按回去。

页面底部还加了一小段「九宫源流」，以及一块洛书九宫图 —— 这部分是纯静态内容，
但仍然遵守同一条纪律：**文化归文化，规则归规则**，不参与任何判胜。

### 代码怎么摆：按"知道多少"拆，不按"文件多大"拆

`app.js` 一度是 800 多行的单体，改一处得先通读全文。现在拆成 5 个模块（原生 ES module，
没有打包器、没有构建步骤，浏览器直接跑）：

| 文件 | 它知道什么 | 不知道什么 |
|---|---|---|
| `js/identity.js` | 我在这台设备上是谁：`player_id`、昵称、座位凭证 | 棋盘长什么样 |
| `js/net.js` | 怎么跟服务端说话：唯一一处 `fetch`，把网络错误翻成人话 | 业务语义 |
| `js/sound.js` | 声音怎么响：WebAudio 合成，懒创建 `AudioContext` | 对局状态 |
| `js/board.js` | 九格骨架、视差、方向键，以及"这格能不能下" | 怎么落子、怎么判胜 |
| `js/leaderboard.js` | 榜单怎么显示 | 怎么排名（服务端决定） |
| `js/html.js` | 拼 HTML 时怎么转义 | 拼什么 |
| `js/pwa.js` | 怎么注册 service worker | 缓存策略（在 `sw.js` 里） |
| `app.js` | 谁在什么时候调用上面这些 | 具体实现 |
| `player.js` | 战绩详情页怎么摆 | 战绩怎么算（服务端决定） |

两个约束值得记住：

- **`app.js` 里没有判胜逻辑，`board.js` 里的 `WIN_LINES` 只用来加高亮。**
  真正决定胜负的永远是服务端返回的 `view.state` —— 这条不变，前端怎么拆都不会拆出第二个真相。
- **模块路径用相对路径**（`./js/net.js`），所以 Pages 的 `/nine-grid/` 子路径不用改代码；
  `type="module"` 自带 defer 语义，和原来的 `defer` 一样在解析完 DOM 之后执行。

### 战绩详情：榜上那一行点得进去

`/play.html` 底部的战绩榜里，名字是指向 `/player.html?id=<uuid>` 的链接。
详情页显示四件事：真人对局数、胜、负、胜率，下面是最近 20 盘（房间码可以点进
`/watch.html` 回看）。

两个刻意的取舍：

- **口径与榜单完全一致** —— 只算真人对真人。人机局不进胜负，但仍然列在最近对局里
  并标注「人机」，否则一个人只跟机器人下过时，页面会看起来像坏了。
- **两条 SQL 算同一件事，所以冒烟里有一条专门比对它们**：榜单给出的 `played`
  和档案给出的 `played` 必须相等。这两条查询是分开写的，口径一旦漂移，
  用户会看到「榜上 5 局，点进去 3 局」。

### 装到主屏：PWA 三件套，且不牺牲「刷新就是新的」

`manifest.webmanifest` + `sw.js` + `icons/` 让手机上「添加到主屏」之后全屏打开、没有地址栏 ——
但仍然是「发个链接就能玩」，不需要去应用商店。

缓存和「改完刷新就是新的」天生冲突，所以策略按请求类型分开：

| 请求 | 策略 | 为什么 |
|---|---|---|
| 页面（导航） | 先问网络，3 秒没响应或失败才用缓存 | 在线时永远拿新的，只有断网才退化 |
| css / js / 图标 | 同上 | 同上 |
| `/api/**` | **完全不拦** | 缓存里拿一份旧棋盘比报错更糟：用户会以为自己的落子没生效 |
| 其他（比如将来的 websocket） | 不接管 | 不猜 |

三条值得记住的细节：

- **不做 precache 清单。** 预缓存要维护「哪些文件」的名单，加个模块忘了写进去，
  离线就缺一块；而名单本身又是第二份真相。改成「访问过就缓存」，名单由用户的实际路径决定。
- **导航请求按路径缓存，丢掉 query。** `play.html?code=xxx` 每局都不一样，
  按完整 URL 缓存会让缓存随着对局数量无限增长。
- **只有改 `sw.js` 里的 `VERSION` 才清旧缓存。** 改业务代码不用动它 —— network-first 会拿新的。

断网且从没缓存过时，返回一段内联说明页（「每一手都要服务器确认，离线时下不了」），
而不是浏览器的恐龙页。那段 HTML 内联在 `sw.js` 里，因为它不能依赖任何外部资源。

图标与分享图由 `just images`（`scripts/make-images.mjs`）生成，产物进仓库。
**图形只有一个源：脚本里那个 `grid()` 字符串** —— 它同时写出 `icons/icon.svg` 与三张 PNG
（192 / 512 / maskable）、以及 `og.png`。所以「改图形」是改脚本再跑一次，不是去改 SVG：
手改 `icon.svg` 会在下次 `just images` 时被覆盖，而且中间那段时间 PNG 和矢量图是不一致的。
页面这边只指向 `icons/icon.svg` 一个文件，7 个页面不再各内联一份 data URI。`og.png` 上的数字取自 `facts.json`，
所以测试数变了要重跑一次，否则分享卡片会一直写着旧数字。

`og:image` 用相对路径 `./og.png`。某个平台要求绝对 URL 时改这一处即可 ——
写死 Pages 的地址会让自建域名那边永久错。对局页也补了整组 og，因为分享的通常是房间链接。

**子路径部署**：页面、模块、接口调用全部用相对路径（`./style.css`、`./api/games`），
`js/net.js` 里用 `new URL("../", import.meta.url)` 推导 API 根。
nginx 把站点挂在 `/game/` 下也能直接跑 —— 之前写的是 `/api/games` 这种根路径，挂子路径就全 404。

微信内的两处具体处理：

- `viewport` 带 `viewport-fit=cover`。不带的话 `env(safe-area-inset-*)` 在 iOS 上恒为 0，
  后面的安全区适配等于没写。
- `min-height` 用 `100dvh` 并保留 `100vh` 兜底。`100vh` 在 iOS 微信里包含地址栏高度，
  页面比可视区高一截，底部按钮会被顶到屏幕外。
  同理，`@media (max-width: 640px)` 里重写 `body { padding }` 时也要带上 `env(safe-area-inset-bottom)`
  —— 整条简写一重写，最容易丢的就是底部那一段。

### 前端怎么验：31 项真浏览器检查

后端有三层防护（Rust 单测 / 53 项冒烟 / 链上 E2E），前端以前只有"改完看一眼"。
这里真出过事：加滚动淡入导致无 JS 时整段空白、Pages 少拷一个文件 job 绿了线上 404、
三个页面漏了 favicon 一直在打 404。这些都属于**页面能打开但坏在细节里**。

所以 `scripts/web-check.mjs` 用真实浏览器走一遍用户会走的路，31 项真浏览器检查：

| 组 | 验什么 |
|---|---|
| 介绍页 | 标题说清是什么、数字与 `facts.json` 一致、Web3 关闭时零可见入口、无横向溢出、无 JS 报错、资源无 404 |
| 对局页 | 首访先给引导、填昵称建局、棋盘九格、手机宽度不溢出、无报错 |
| 邀请链接 | `?room=` 直接入座、不弹引导、对手能看到昵称（证明 handle 真的存到服务端） |
| 错误态 | 房间码不存在、连不上服务，两种文案都要留在页面上而不是闪一下 |
| 功能闸门 | 直达 `/chain.html` 被拦到说明页、说明页文案来自 `features.json`、观战页无可见链上入口 |
| 静态托管 | 拦掉 `/healthz` 模拟 Pages：主按钮变成能用的入口，不留死链 |
| 静态检查 | HTML 里 `data-feature="web3"` 的元素必须默认带 `hidden`（否则开关关掉会闪一下） |

依赖只有 `playwright-core`，**不下载浏览器**：本机找已装的 Chrome / Chromium
（`CHROME_PATH` 可指定），CI 用 runner 自带的 Chrome。失败时截图落到
`tests/web/artifacts/`，CI 里作为 artifact 上传。

`just check` 不含它（要服务在跑、要浏览器），但它挂在 `ci.yml` 的 `e2e` job 里，
和 53 项冒烟同一个服务实例上跑。

### 第一次打开：先说清楚，再让你下

页面本身做得再细，第一次来的人仍然要先回答三个问题：这是什么、怎么开始、输了会怎样。
所以 `/` 是介绍页，`/play.html` 首次访问先给一张 30 秒引导卡：

| 场景 | 之前 | 现在 |
|---|---|---|
| 第一次进对局页 | 直接看到一排按钮，靠自己猜 | 一句规则 + 三条实用次序 + 两个明确动作 |
| 战绩榜上的名字 | 一串 `A1B2C3` 的编号 | 可填昵称（留空仍回退编号）；昵称只是显示名，不参与身份判断 |
| 房间码输错 | 弹条提示，两秒消失 | 大厅里留一条说明，明确「码不存在」还是「连不上服务器」 |
| 服务没起 / 断网 | `Failed to fetch` | 「连不上服务器，本地版要先 `just up`」 |
| Pages 静态托管 | 点「开一局」是 404 | 探测 `/healthz`，没有后端就换成「需自部署」入口 |

昵称存在 `localStorage`，建局 / 入座时作为 `handle` 提交，落在 `players.handle` 上；
它不换座位、不继承战绩，清空后战绩榜回退显示 `player_id` 前六位。

### 功能开关：Web3 暂时不上线

链上版已经写完、Devnet 也跑通过，但**当前不对外开放**。开不开放不靠口头约定，
靠仓库里的 `crates/server/static/features.json`：

```json
{ "web3": { "enabled": false, "name": "链上对局（Devnet）", "reason": "…", "updated": "2026-11-30" } }
```

这一份清单同时管三件事：

| 层面 | 关闭时（`enabled=false`） | 打开后（`enabled=true`） |
|---|---|---|
| 展示 | 介绍页、对局页、观战页里所有链上入口隐藏；介绍页换成「暂未开放」卡片 | 入口全部恢复 |
| 直达 | 直接输 `/chain.html` 或 `/chain-archive.html`，先被闸门拦到 `feature-off.html`，不加载链上 bundle、不碰钱包 | 正常进入链上页 |
| 文案 | 说明页的名称、原因、日期都从 `features.json` 读，不在页面里另写一份 | 同一份清单仍是唯一真相 |

要上线：把 `web3.enabled` 改成 `true`，重新部署即可，页面代码一行不用动。
反之，要临时下线也只改这一个字段。本地服务和 GitHub Pages 读的是同一份文件。

`just features-check` 会核对清单结构、每个入口是否都带 `hidden`（防止开关生效前闪一下）、
两个链上页是否都接了闸门；`just check` 已包含这一项。

### 两套主题：一键切换「古典 / 星穹会员」

页眉右上角有一个切换开关，两套风格共用**同一套 DOM 和同一份规则**，只是换肤：

| 主题 | 视觉 | 灵感来源 |
|---|---|---|
| 古典（默认） | 锈铁框 + 可翻面木块 + 暖色纸质标牌 | 公园里那台实体九宫棋装置（项目起点） |
| ✦ 星穹会员 | 深空夜幕 + 星点闪烁 + 洛书星盘 + 青金发光棋子 | 中国传统星象（紫微垣 / 洛书）+ 未来科技感 |

实现要点：主题写在 `<html data-theme>` 上，CSS 用 `[data-theme="cosmos"]` 覆盖配色，
**没有第二套页面**；选择存 `localStorage`，每页 `<head>` 里有防闪烁内联脚本，深色用户不会先看到一帧浅色。
会员版的棋盘仍是那套 CSS 3D（透视 / 落子坠落 / 抬起），只是把木纹换成发光能量块，
光晕做在伪元素上而非 3D 祖先，避免 `filter` 把纵深压平。三页（本地 / 观战 / 链上）都能切换，
链上页是会员风的天然主场；`prefers-reduced-motion` 下自动关掉星光闪烁。

### 链上棋谱馆：把「任何人都能查」做成页面

`chain-archive.html` 是纯只读页：不连钱包、不签名、不经过这台服务器，只用 RPC 把链上数据读回来。

- **对局列表**：`getProgramAccounts` 枚举程序账户，就地算出总局数、终局数、O/X 胜与和棋；
- **我的战绩**：地址与账户里的 `player_o` / `player_x` 比对，胜 / 负 / 和按终局统计（和棋计入胜率分母）；
- **棋谱**：账户只存 101 字节快照，存不下历史；但每一手都是一笔 `play(position)` 交易。
  点「看棋谱」时按 PDA 的签名历史逐笔取回交易，用 Anchor 的指令解码器解出落子位置，
  再按 O 先手交替重建整盘棋 —— **重建完会和账户里的终局盘面比对，不一致直接标红**。

这也顺便校正了一句容易说过头的话：链上**存的是终局盘面，不是棋谱**；棋谱在交易里，需要时才重建。
创建者 `close_game` 之后账户消失，该局不再出现在列表里 —— 但交易仍在链上，
所以这一页只承诺「列出还没被关掉的局」。浏览器 E2E 会建三局（O 胜 / X 胜 / 等待入座），
关掉其中一局，再去棋谱馆核对统计、还原 5 手棋谱并比对盘面。

### 项目介绍页：`/showcase.html`

`crates/server/static/showcase.html` 是一份单文件的演示稿，12 页，讲「为什么做 / 它是什么 /
能做什么 / 五层验证 / 优劣势 / 完成度 / 怎么用 / 下一步」，每页带讲稿。

- `←` `→` 或空格翻页，`#5` 这样的地址可以直接定位到某一页；
- `N` 开讲稿，`F` 全屏，`P` 打印成 PDF（16:9，一页一屏）；
- 零外部依赖：不联网、不加载字体和脚本，双击文件就能放。

线上地址：`/showcase.html`（沿 Pages 一起发布，和链上页同一套静态目录）。

演示前看 `docs/DEMO.md`：60 秒自检、5 分钟讲稿与演示交替、翻车预案，以及三句「别说错」的边界话术。
网络全断时的兜底是 `docs/media/demo-local.webm`（真人一局赢机器人的录屏）。

### 为什么没有上 Bevy

[Bevy](https://docs.rs/bevy/latest/bevy/) 是真 3D 游戏引擎，我建了探针工程实际试过：

- bevy 0.20.1，MSRV 1.97.1，本机 Rust 1.100 满足；
- 用 `default-features = false` 只开 3D + winit + render，仍要拉 66 个 `bevy_*` crate
  和数百个第三方依赖；
- `cargo check --target wasm32-unknown-unknown --release` 跑了 12 分钟还停在下载阶段
  （这台机器磁盘也只剩 24GB），我把探针停了。

但真正的原因不是编译时间，而是**它解决的问题和这里不匹配**：

| | CSS 3D（现在） | Bevy |
|---|---|---|
| 首屏 | 零额外下载 | wasm 产物 + 资源，通常 10MB 量级 |
| 构建 | 无，改完刷新 | trunk / wasm-bindgen / wasm-opt |
| 表单与中文文本 | 浏览器原生 | 要自备字体、自己做输入框 |
| 擅长 | 固定视角的棋盘 | 自由镜头、材质、粒子、复杂动画 |

所以主线不换。真要做「3D 棋院」——镜头绕着桌子走、木纹材质、观战回放——Bevy 是对的工具，
但它应该是一个**独立的只读页面**：从 `/api/games/{code}/replay` 拉棋谱，只负责渲染。
规则永远留在服务端，这一点不因为换渲染器而改变。

---

## 九、九宫源流：这盘棋的文化来路

「九宫」不是游戏公司起的名字，它比井字棋古老得多。

**「井」字来自田制。** 《孟子·滕文公上》说「方里而井，井九百亩」：一里见方的土地划成九区，
中间是公田，八家各耕百亩。田埂纵横，形如「井」字 —— 九格布局从此有了名字。

**九宫来自数术。** 汉代的明堂有九室，太一有九宫；洛书把 1 到 9 填进九格，
排成「戴九履一，左三右七，二四为肩，六八为足」，纵横斜相加都是 15。
九宫于是不只是格子，也成了一套关于方位与平衡的说法。

**棋来自民间。** 九格、三子、轮流落子，规则简单到不用文字就能教会。
它在乡野、茶馆、庙会里一路传下来，各地叫法不同：三子棋、成三棋、九宫棋。

**字格来自蒙学。** 明清习字也用九宫格：把字放进九个方格里，一笔一画都要交代清楚位置，
写稳了再撤格。今天练字仍用九宫格与米字格 —— 同一个九宫，换了用途。

**电子游戏来自 1952 年。** 英国学者 Alexander S. Douglas 在 EDSAC 上写出 OXO，
用阴极射线管显示井字棋。它是最早的电子游戏之一，比「电子游戏」这个词诞生还早。

为什么这盘棋总是和？它的全部棋盘排布不到两万种，合法局面只有五千多种，穷尽之后结论很干脆：
**双方都不犯错，先手赢不了，后手也赢不了，一定是和棋。** 真正的胜负不在棋盘上，
而在谁先看漏。三条实用次序：先占中心（唯一「一处四用」的格子）、再抢角（角参与三条线，边只参与两条）、
对手已有两子成线时先堵再谈别的。

---

## 十、开发中真实踩到的三个坑

**1. 空棋谱把 `in_progress` 算回了 `waiting`。**
对手加入后、双方还没落子时，`moves` 是空的。最初 `snapshot` 直接用棋谱重放，
于是"已开局但没落子"被算成"还在等人"，导致所有落子都报 `not_started`。
修法：重放必须带上存储层的开局标志 —— `Game::replay_with(moves, started)`，
因为「开局」是加入动作触发的，它不产生落子，棋谱里看不出来。

**2. 穷举测试暴露了"双方同时三连"的优先级未定义。**
只看棋盘（不看棋谱）时，可能存在 O 和 X 都已三连的非法局面，此时谁优先返回是随意的。
真实对局里三连即终局，这种局面不可能出现，所以没有强行规定优先级，
而是把测试改成断言不变量：单方三连必须判对，双方便只能要求"识别出有人赢了"。

**3. 静态目录用的是编译期路径，打包必然失效。**
原先写的是 `PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("static")` —— 它在 `cargo run` 下完全正常，
所以本地永远不会暴露问题。但 `CARGO_MANIFEST_DIR` 是**编译那一刻**的绝对路径，
在 GitHub runner 上是 `/home/runner/work/nine-grid/...`，打进发布包后指向空气。
是准备 release workflow 时才发现"这个包解压出来一定 404"。
修法：`resolve_static_dir()` 按 `STATIC_DIR` → 可执行文件同级的 `static/` → 源码目录 依次回退。
**教训是：凡是用 `env!` 拿到的路径，都要问一句"换台机器还成立吗"。**

---

## 十一、上链：哪些换了宿主，哪些一行没动

阶段 B 已经做完并跑通。链上程序用 Anchor 0.32.1，程序 ID `AtRporBXQDCnT5ibxMic5joWwj2qJ6UpoBQgw5Yu4HD6`，
6 个指令（create_game / join_game / play / resign / claim_timeout / close_game），15 项真实交易测试全过，另有前端交易构造验证。

| 本地版 | 链上版 | 规则代码要改吗 |
|---|---|---|
| 6 位房间码 | PDA `["game", 创建者, game_id]` | 否 |
| `games` 一行 + `moves` 多行 | 一个 101 字节账户 + 落子事件 | 否（存法不同，走同一个状态机） |
| `if !ok { return Err(...) }` | `require!(ok, Error)` | 否，错误由 `RuleError → NineGridError` 一一映射 |
| `FOR UPDATE` 行锁 | Solana 账户锁（天然串行） | 否 |
| `version` 乐观锁 | 每笔交易自带 recent blockhash | 客户端换实现 |
| `player_id`（localStorage UUID）+ 座位凭证 | 钱包签名 + Pubkey | 新增一层鉴权 |
| `Game::apply` 判胜/轮次/终局 | **同一个 `Game::apply`** | **完全没动** |

**关局不是随时能关**：`close_game` 只允许「等待入座」或「已终局」两个时刻。对局中关不掉 ——
账户就是这盘棋唯一的记录，允许创建者单方销毁等于允许「快输了就掀桌」，对手的棋谱和胜负会一起消失。
这条约束写在校验里（`CloseGame` 的 `constraint`），不是靠前端把按钮藏起来。审计发现的问题与修复记录见
[`docs/AUDIT.md`](docs/AUDIT.md)。

**最关键的一点**：冻结版合约原本自己抄了一份 `judge()` 和 `WIN_LINES`，这次上链把它们全删了。
链上账户通过 `to_rules()`（内部 `Board::from_codes` + `Game::restore`）还原成 core 的状态机，
调 `apply()` 裁决后再 `apply_rules()` 写回。规则从此只有一份 —— 改 core 一处，本地和链上同时生效。

本地版的「座位凭证」只解决一个问题：知道你的 `player_id` 不等于能替你落子。
建局 / 入座时服务端签发 32 字节随机凭证（只存 SHA-256），落子必须带；但它不回答「你是谁」，
所以自己开两个浏览器对刷战绩仍然拦不住 —— 那是身份问题，得钱包签名，见 `docs/AUDIT.md` A-02。

core 为适配链上只新增了几个**纯存储桥接**方法：`Board::from_codes/to_codes`、`GameState::to_code/from_code`、
`Game::restore`。它们只做「字节 ↔ 规则状态」的翻译和一致性校验（比如状态说 O 赢，棋盘就必须真有三连），
不引入 anchor / solana 依赖，所以 core 仍然是零 IO、可独立测试的那份规则。

### 两个值得记的细节

- **账户布局保持 101 字节不变**：冻结版老账户可以直接读，不需要迁移。IDL 里的 `GameState` 枚举顺序
  与 core 的 `to_code` 严格对齐（0–4），有专门的测试守着，错位就编译期红灯。
- **`InProgress` + 0 手是合法状态**：两个钱包都入座但还没落子时就是这样。本地版曾因此踩过坑
  （空棋谱被误判成 `waiting`），链上用 `restore` 时刻意不从手数反推开局与否，只校验状态与棋盘不矛盾。

链上测试环境被沙盒坑过一次：ts-node 默认在 `$HOME` 建缓存目录，受限环境里 `mkdir` 被拒，
报成费解的 `[ERROR] No such file or directory`。`scripts/chain-test.sh` 里用 `TS_NODE_CACHE=false` 绕开了。

### 链上前端：`/chain.html`，一个能连 Phantom 的页面

浏览器端的"另一半"已经补齐。打开 `/chain.html`，连 Phantom 就能建局、凭 PDA 地址入座、
点击落子、认输或判对方超时、终局后关局退租金。几个实现上的取舍：

- **两条「结束这局」的路，都不是摆设**：
  - `认输`：局内任一方可点，对手获胜。没有它，「对局中不许关账户」（A-01）会把双方一起锁死；
  - `判对方超时`：只有**等着的那一方**能点。链上按「最后活动时间 + 5 分钟」裁决，
    建局/入座/每落一手都会续期，所以只惩罚「轮到你了却一直不动」。
    按钮由前端倒计时点亮，但**判不判得成由程序说了算** —— 本地时钟快几秒，链上会直接拒绝。
  两条指令都不改 `crates/core`：认输不改变任何一格棋子，它是协议动作；core 继续只表达棋盘事实。

- **无构建步骤，也不依赖 CDN**：Anchor / web3.js / Buffer 的 **bundle 产物直接进仓库**
  （`crates/server/static/vendor/*.mjs`，取自 esm.sh 的 `?bundle`，子依赖已内联、无外部 import），
  importmap 指向本地文件（版本与 `chain/package.json` 对齐：anchor 0.32.1、web3.js 1.98.4），
  IDL 本地托管在 `/chain/idl.json` —— 页面是纯静态文件，不需要打包器。
  ESM 依赖**不会**自动提供 Node 的全局 `Buffer`，而 `chain.js` 顶层第一句就是 `Buffer.from("game")`；
  所以另有一行 `import { Buffer } from "./vendor/buffer.bundle.mjs"` 挂到 `globalThis`，且必须排在 `chain.js` 前面
  —— 少了它整个模块会在顶层崩溃、连钱包按钮都点不动。这条是踩过坑才补的，别删。
- **两种链上验证，缺一不可**：`chain-test.sh` 用 Node keypair 直接调 `program.methods`，
  证明交易构造对；`browser-e2e.sh` 用 Playwright 注入模拟 Phantom，走**真实 UI**
  连钱包→建局→入座→5 手落子→判胜→关局，证明浏览器那条链（`boot()` 初始化、按钮绑定、
  账户订阅刷新）也活着。Buffer 崩溃那次就是前者全绿、后者才能发现的事故 ——
  CI 目前只跑前者（Node 环境装 Playwright + Solana 工具链成本高，留在本地跑）。
- **Phantom → Anchor Wallet**：Phantom 注入的 `window.solana` 已经有 `publicKey` 和签名方法，
  补一层薄适配器就能喂给 `AnchorProvider`，不用引入整套 wallet-adapter。
- **账户订阅代替轮询**：`connection.onAccountChange(pda, …)` 在账户变化时重新解码渲染，
  比本地版的 1.2 秒轮询更及时；解码用的仍是链上账户的真实数据，前端不自己算棋盘。
- **PDA 地址就是房间号**：`["game", 创建者公钥, game_id_le]` 派生出的地址可以直接当邀请链接发出去，
  没有中心化的房间表。

因为浏览器里没法自动操作 Phantom，`chain-test.sh` 的第 5 步用 Node keypair 代替钱包，
以**和 chain.js 完全相同的方式**（同一份 IDL、同样的 PDA 派生、同样的 `program.methods` 调用、
同样的账户解码）跑一局，保证前端的交易构造逻辑不跑偏。真机上仍需手动连 Phantom 验证签名流程，
逐步操作见 [`docs/PHANTOM_TESTING.md`](docs/PHANTOM_TESTING.md)。

**公网部署**：程序已用同一把 keypair 部署到 **Solana Devnet**（程序 ID 与本地一致，所以 IDL 通用），
链上版前端经 GitHub Actions 发布到 <https://qiaopengjun5162.github.io/nine-grid/>。
页面默认 Devnet，可用 `?cluster=localnet` 切回本地验证器。
devnet 上已用 Node 脚本实跑一局（建局→入座→落子→关局）全部通过。

### 链上棋谱馆：`/chain-archive.html`

打完一局就没下文，是链游最容易露怯的地方 —— 交易在链上，但没人给你看。棋谱馆补上这一半：
不连钱包、不签名、不经过后端，直接枚举程序账户算全局战绩，按钱包地址比对个人胜负，
再点开某局、顺着 PDA 的签名历史把每一手从交易里解出来重放，最后和账户里的终局盘面核对。
细节与边界见 [第八章](#八前端让棋盘站起来) 的「链上棋谱馆」小节。

再往后才是可选项：做跨局积分（现在的「我的战绩」只是链上账户的只读聚合，不是积分体系）。
（三档难度、SSE 观战 + 回放时间轴、战绩榜、连 Phantom 的链上前端都已经落地，见下。）

机器人已经落地了，但它是**最后一个被允许进这条流水线的东西**：
它只是坐在 X 座位上的一个普通玩家、走同一条 `/moves` 路径、留下的棋谱和真人下的没有区别。
如果哪天它想自己判胜负，这个项目就毁了 —— 那意味着规则有了第二份实现。链上版同理。

---

## 十二、形式化验证：让规则自己证明自己

测试回答"我试过的输入都对"，证明回答"**所有输入**都对"。`verification/lean/` 用 Lean 4
把 `crates/core` 的规则重述了一遍，并用机器检查的证明给出四条承诺：

| 证明 | 内容 |
|---|---|
| `winner_ne_none_iff` | 判胜的**完整规格**：有胜者 ⟺ 存在三连线（不漏判、不误判） |
| `inProgress_no_winner` | 对局进行中的棋盘上没有任何三连 |
| `terminal_no_apply` | 终局后任何落子都被拒绝 |
| `reachable_not_both` | 可达状态下**双方不可能同时三连** |

### 一个反例，说明为什么必须靠状态机

`counterBoard_has_both_lines` 证明了一件反直觉的事：**在任意棋盘上，双方可以同时三连**
（O 占第一行、X 占第二行）。所以"互斥"不是棋盘的定理，而是**可达状态**的定理 ——
终局由一次落子产生，若那一手之后另一方也有线，它在落子前就已存在，
而落子前对局还在进行、棋盘上不该有任何三连。

这正是当初 Rust 穷举测试抓到的那个 bug 的一般化：问题不在判胜函数，而在"终局后还能不能落子"。

### 与 Rust 的一致性怎么保证

Lean 是**重述**而不是从 Rust 自动翻译，所以两者可能走偏。`compare.sh` 兜这个底：
两边都把 `0..19682` 按三进制铺成棋盘、各自算 `winner`，输出后逐行 diff。

```bash
bash verification/lean/compare.sh
# ✓ 两侧判胜结果完全一致（19683 个棋盘）
```

### 严格性

- **零 `sorry`**，没有未完成的证明；
- 只依赖 Lean 三条标准公理（`propext`、`Classical.choice`、`Quot.sound`）；
- 不依赖 Mathlib —— 九宫棋是有限组合结构，core 的 `decide`/`cases`/`simp` 足够，
  构建从分钟级降到秒级，也不需要联网拉依赖。

### 边界（诚实比夸大有用）

- **不证明 Rust 代码本身**。证明的是 Lean 这份规则；与 Rust 的一致性靠 19683 个棋盘的穷举比对。
- **不建模存储、网络、链上**。`apply` 只覆盖规则判定；`RuleError` 错误码、
  数据库事务、Anchor 账户校验都不在这一层。
- **不验证 AI**。机器人策略不在形式化范围内。
- 这套验证**曾经不进 CI**，理由是"工具链体积大、规则又不常改"。后来改了主意：
  规则变更恰恰是最需要重跑证明的时刻，而"看起来没人改过"这种判断本身不可靠。
  现在 CI 有一条 `lean` job（缓存 elan 与 `.lake`），把 `sorry` 和"与 Rust 不一致"都变成红灯；
  本地仍可用 `just lean-verify` / `just lean-compare` 单跑。

对外解释这件事有现成话术：见 `verification/lean/README.md` 的「怎么讲给别人听」——
一句话 / 三十秒 / 技术版三档说法、造桥的类比，以及三个最容易说错的表述。

---

## License

MIT
