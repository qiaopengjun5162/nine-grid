# 决策记录（DECISIONS）

> 每一条都是**承重**的取舍。后续要推翻时，**新增一条并注明取代哪一条**，
> 不要静默改写历史 —— 否则后来的人（包括 AI）看不出当初为什么这么选。
> 格式：`决策 / 备选方案 / 为什么 / 钉在哪里（证据）`。原文出处以行号指路，内容不在此复制。

| 编号 | 决策 | 一句话理由 | 原文出处 |
|---|---|---|---|
| D-01 | 规则只有一份，`core` 零 IO，被本地版、bot、链上共用 | 三宿主判胜必须逐位一致 | `README.md` 25–49 |
| D-02 | 本地版存 `moves` 棋谱、链上版存 9 格快照 + 事件 | 本地天然带回放；链上按字节计费 | `README.md` 82–88 |
| D-03 | 并发用 `FOR UPDATE` + `version` 乐观锁，旧版本返回 409 | 不靠运气 | `README.md` 94–96 |
| D-04 | `e2e` 冒烟是真正挡事故的 CI job（起真 Postgres） | 单测证明不了"服务能启动、migrations 能跑" | `README.md` 299–301 |
| D-05 | MSRV 由 `msrv` job 真跑，不写没验证的版本号 | 承诺必须被验证；已被 uuid/sqlx 打脸两次 | `README.md` 302–304 |
| D-06 | 链上版用 rustc 1.89，不继承 workspace 的 1.94 | SBF 工具链固定 1.89，继承会编译失败 | `crates/core/Cargo.toml` 注释；`README.md` 305–307 |
| D-07 | 审计忽略项写进 `.cargo/audit.toml`，每条带理由 | 让"为什么忽略"跟着代码走；不编译的后端不该被当成漏洞 | `README.md` 308–310；`.cargo/audit.toml` |
| D-08 | Lean 不用 Mathlib，只用三条标准公理 | 有限组合结构用 `decide`/`cases`/`simp` 足够，构建秒级、不联网 | `README.md` 648–651 |
| D-09 | 超时看 `last_activity_at` 而非 `created_at`，复用字段保持账户 101 字节 | 避免长局误判，且不用 realloc/迁移 | `docs/AUDIT.md` 200–204 |
| D-10 | `core` 里不加"认输"；认输是协议动作，不是棋盘规则 | 塞进 `GameState` 会污染"状态由棋盘决定"的不变量 | `docs/AUDIT.md` 205–208 |
| D-11 | `play` 进规则层前先按账户状态短路，规则层不迁就协议动作 | 认输终局无三连线，否则报 `InconsistentState` 而非 `GameAlreadyOver` | `docs/AUDIT.md` 209–212 |
| D-12 | 300 秒超时硬编码，不做每局参数 | 防"设 1 秒逼对手超时"的攻击面；代价是长考局可能误判 | `docs/AUDIT.md` 213–215 |
| D-13 | 本地版身份用座位令牌缓解冒充（A-02 部分修复），不假装已解决 | 本地版本质是"谁拿到房间码谁坐那个位"，无密码学身份 | `docs/AUDIT.md` 101–130 |
| D-14 | 战绩榜只统计真人对真人，人机局整局排除 | 否则挂个简单机器人刷百局就霸榜 | `README.md` 76–80 |
| D-15 | 观战 SSE 只广播通知，端上回拉快照，自己不判胜负 | 与"服务端权威"铁律一致，杜绝双真相 | `README.md` 68–75 |
| D-16 | 写接口按 TCP 对端 IP 限流，不读 `X-Forwarded-For` | 那个头可伪造，信了等于没限流；反代场景由代理自己限 | `crates/server/src/api.rs` 52–56 |
| D-17 | 学习 tyrchen 项目后，移植"制度"而非"规模" | 其 README/CI 普遍弱于本项目；只抄 AGENTS.md、pre-commit、配置校验、可测试性 | 本次调研（2026-11-29） |
| D-18 | 首页改为介绍页，对局移到 `/play.html` | 原来首页直接进大厅，第一次来的人看不出"这是什么"；备选是把说明塞进大厅顶部，会被直接跳过 | `crates/server/static/index.html`、`play.html`（2026-11-30） |
| D-19 | 介绍页上的数字只写一份：`static/facts.json`，用 `scripts/check-facts.sh` 对账 | 借鉴"制品即代码"的单一真相：此前测试数在 README、showcase、DEMO 各写一份，已经漂移过（44/45、11/15） | `static/facts.json`、`scripts/check-facts.sh`、`Justfile` |
| D-20 | GitHub Pages 的根改成介绍页；没有后端时把「开一局」换成「需自部署」说明 | 纯静态托管跑不了对局 API，留着入口等于给 404；备选是 Pages 仍以链上版为首页，但第一次来的人同样看不懂那是什么 | `.github/workflows/pages.yml`、`static/landing.js`（2026-11-30） |
| D-21 | 首次访问先给 30 秒引导，昵称只作战绩榜显示名 | 原来打开就是大厅，只能靠猜；昵称不参与身份判断，改名字不换座位、不继承战绩 | `static/play.html`、`static/app.js`（2026-11-30） |
| D-22 | Web3 独立为功能开关，默认不上线；清单 `static/features.json` 是唯一真相 | 链上版虽已跑通但未审计、未上主网，留着入口等于让用户踩半成品；备选是删掉页面，那样要上线就得回滚代码 | `static/features.json`、`features.js`、`feature-gate.js`、`feature-off.html`（2026-11-30） |
| D-23 | 前端用真实浏览器做 23 项检查，挂在 CI 的 e2e job 而非单元测试 | 白屏、404、死链只有真加载才暴露；备选是 Playwright 完整测试框架 + 下载浏览器，对纯静态页是过度工程，playwright-core 复用 runner 自带 Chrome 够用 | `scripts/web-check.mjs`、`tests/web/`、`ci.yml` e2e（2026-11-30） |

| D-24 | 前端按"知道多少"拆成 5 个原生 ES module，`app.js` 只做编排 | 800 行单体改一处要通读全文；不引打包器（"没有构建步骤"是卖点，也不需要为 5 个文件加一层工具链）；备选是继续单文件，代价是每次改动都靠肉眼回归 | `crates/server/static/js/`、`app.js`、`play.html`（2026-12-01） |
| D-25 | 同名玩家的**显示名**加 `#2`/`#3` 后缀，`handle` 原样保留 | 昵称只是显示名，撞名是常事；为了消除显示歧义去加唯一约束拦注册，是把成本转嫁给用户。也不能"先注册先占"——榜单按胜率排，谁排前面谁拿干净名字才和看到的顺序一致 | `crates/server/src/db.rs`、`api.rs`（2026-12-01） |
| D-26 | 数字对账从"介绍页"扩到"文档口径"，并进 `just check` 与 CI | `facts.json` 只治了介绍页，README/AUDIT/AGENTS 里还各写一份，已经漂移过（44/45、11/15）。历史增量叙述用 `facts:historical` 豁免，不改写历史 | `scripts/check-facts.sh`、`.github/workflows/ci.yml`（2026-12-01） |
| D-27 | `typos` 排除 `static/vendor/`，只查我们自己写的字 | 压缩 bundle 里那些两三个字母的标识符是上游的短变量名，改它等于改上游；不排除的话 hook 长期红着，最后只会被 `--no-verify` 绕过 | `_typos.toml`（2026-12-01） |

| D-28 | 战绩详情做成独立页 `/player.html?id=`，档案口径与榜单严格一致 | 「榜上点不进去」等于一张壁纸；档案只回答"这人最近怎么样"，排名仍归榜单。两条 SQL 容易各算各的，所以冒烟里有一条直接比对两边的 `played` | `crates/server/static/player.html`、`player.js`、`db.rs`、`scripts/smoke.sh`（2026-12-01） |
| D-29 | 浏览器检查的项数也进 `facts.json`，由 `web-check` 自己核对 | 加一条检查就得改 README/AGENTS 里三处「N 项」，人一定会漏；让脚本在跑完时自报项数，漏了就红 | `scripts/web-check.mjs`、`static/facts.json`（2026-12-01） |

| D-30 | 门禁必须自带 `--selftest`：造越界样本证明它真的会红 | 一个永远退 0 的门禁和一个正确的门禁在流水线上长得一模一样。本项目吃过「测试假绿」（等 `#off-name` 等于清单名，兜底名恰好同名），那是同一种病的轻症版。自证是被吸收自 assay 的做法：绿色只有在「它本来能红」的前提下才算证据 | `scripts/check-doc-facts.sh`、`check-links.sh`、`check-arch.sh`、`check-invariants.sh`（2026-12-11） |
| D-31 | 不变量登记表 `invariants.toml`：声明、登记、门禁三者必须对上 | 不变量写在 AGENTS.md 里只是声明。三条铁律此前没有任何机检在守：「core 不反向依赖」「前端不判胜」「行锁只有一处」全靠人记。登记表强制每条要么挂门禁、要么写清为什么自动化不了（`max_manual` 有上限） | `invariants.toml`、`scripts/check-invariants.sh`、`AGENTS.md`（2026-12-11） |
| D-32 | 结构门禁单独成一个秒级 CI job，不塞进 e2e | 数字漂移、死链、依赖方向反了，应该在 1 分钟内红，而不是等 Postgres 起好、冒烟跑完。反馈延迟本身就是一种门禁失效方式 | `.github/workflows/ci.yml`（2026-12-11） |
| D-33 | 提交信息用 Conventional Commits，由 commit-msg hook 守形状 | 提交历史是最便宜、最常被读的文档。规范只靠自觉时，第一个「update」进来后面就有了先例。只查首行形状（type/scope/72 字），不查写得好不好 —— 那是 review 的事 | `scripts/check-commit-msg.sh`、`.pre-commit-config.yaml`（2026-12-11） |

| D-34 | PWA 缓存一律 network-first，不做 precache 清单 | 缓存与「改完刷新就是新的」天生冲突，后者是项目的工程卖点。network-first 让在线时永远拿最新，只有失败或 3 秒超时才退化。不做 precache 还省掉一份「哪些文件」的名单 —— 名单本身会成为第二份真相，加模块忘写就离线缺一块 | `crates/server/static/sw.js`（2026-12-11） |
| D-35 | `/api/**` 完全不进 service worker | 从缓存里拿一份旧棋盘比直接报错更糟：用户会以为落子没生效，然后在错误的局面上继续下。可用性不能拿正确性去换 | `crates/server/static/sw.js`（2026-12-11） |
| D-36 | 图形只有一个源：`make-images.mjs` 里的 `grid()`，渲染出 icon.svg / 三张 PNG / og.png | 之前 6 个页面各内联一份 data URI 的 favicon，改图形要改 6 遍，必然漏。PNG 与矢量图分开维护也会漂。og 图上的数字取自 `facts.json`，避免它成为第 20 处会过期的手写数字 | `scripts/make-images.mjs`、`static/icons/`、`Justfile`（2026-12-11） |
| D-37 | PWA 检查测到「SW 接管 + 断网不白屏」，不只测文件返回 200 | 文件都在、manifest 字段也齐，SW 却可能注册失败或没 claim —— 页面上完全看不出区别，只有真断网才暴露。同样，图标声明 192×192 而实际 128×128 会被浏览器静默拒绝安装 | `scripts/web-check.mjs`（2026-12-11） |
| D-38 | 页面、模块、接口调用统一用相对路径；`net.js` 用模块 URL 推导 API 根 | 挂在 `/game/` 之类前缀下部署时，`/api/games` 会打到域名根的另一个服务上，全部 404。推导 API 根而不是让每个调用点写相对路径，是因为调用点散落各处、而模块位置只有一个 | `crates/server/static/js/net.js`、各页 HTML（2026-12-11） |

## 新增决策模板

```markdown
| D-NN | 决策一句话 | 为什么（含放弃的备选） | 原文/证据出处 |
```
