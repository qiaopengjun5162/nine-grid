#!/usr/bin/env bash
# 不变量核对：AGENTS.md 里声明的每条不变量，必须真的有机检在守。
#
#   bash scripts/check-invariants.sh              # 对当前仓库
#   bash scripts/check-invariants.sh --root DIR   # 对指定仓库根
#   bash scripts/check-invariants.sh --selftest   # 逐条破坏样本，证明每类检查都会红
#
# 三类核对（细则见 invariants.toml 头部）：
#   1. AGENTS.md 的编号与标题 ↔ invariants.toml 的 id 与 title，两边必须逐字一致；
#   2. auto 条目：gates 在 `just check` 依赖里、witness 文件与符号真的存在、
#      unique 字面量全仓只出现一次；
#   3. manual 条目：必须写清 why 与 review，且总数不超过 max_manual。
set -uo pipefail

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SELFTEST=0

while [ $# -gt 0 ]; do
  case "$1" in
    --root)
      ROOT="${2:?--root 需要一个目录}"
      shift 2
      ;;
    --selftest)
      SELFTEST=1
      shift
      ;;
    -h | --help)
      sed -n '2,14p' "$SELF"
      exit 0
      ;;
    *)
      printf '未知参数：%s\n' "$1" >&2
      exit 2
      ;;
  esac
done

# tomllib 是 3.11 起的，缺了就跑不了 —— 但这不是「门禁红了」，是环境不对。
# assay 那边把这两种情况分开成退出码 1 与 2，本项目沿用：2 = 环境，别当成判据。
if ! python3 -c 'import tomllib' >/dev/null 2>&1; then
  echo "✗ python3 需要 3.11+（缺 tomllib）。这不是不变量违反，是环境不对。" >&2
  exit 2
fi

if [ "$SELFTEST" -eq 1 ]; then
  # 每条检查都要被证明会红：一个永远退 0 的门禁，在流水线上和正确的门禁长得一样。
  fail=0
  base="$(mktemp -d)"
  trap 'rm -rf "$base"' EXIT

  # 造一个最小但结构完整的样本仓库
  mk() {
    d="$1"
    rm -rf "$d"
    mkdir -p "$d/crates/core/src" "$d/scripts"
    cat >"$d/Justfile" <<'JUST'
check: test facts-check web-check
test:
    cargo test
facts-check:
    bash scripts/check-doc-facts.sh
web-check:
    node scripts/web-check.mjs
JUST
    cat >"$d/AGENTS.md" <<'MD'
# AGENTS

## 项目不变量

1. **规则只有一份**（`core::apply`）。
2. **数字只有一份**。
MD
    printf 'pub fn apply() {}\n' >"$d/crates/core/src/lib.rs"
    printf 'let x = 1;\n' >"$d/scripts/a.sh"
    printf 'let x = 1;\n' >"$d/scripts/b.sh"
    cat >"$d/invariants.toml" <<'TOML'
max_manual = 1

[[invariant]]
id = 1
title = "规则只有一份"
kind = "auto"
gates = ["test"]
witness = ["crates/core/src/lib.rs::fn apply("]
unique = ["SAMPLE_UNIQUE_MARKER"]

[[invariant]]
id = 2
title = "数字只有一份"
kind = "auto"
gates = ["facts-check"]
witness = ["scripts/a.sh"]
TOML
  }

  run() { bash "$SELF" --root "$1"; }

  base="$base/ok"
  mk "$base"
  if run "$base" >/dev/null 2>&1; then
    printf '  ✓ 自证 A：合规的样本被放行\n'
  else
    printf '  ✗ 自证 A：合规样本被误判\n'
    run "$base" 2>&1 | sed 's/^/      /'
    fail=1
  fi

  base="$base/title"
  mk "$base"
  sed -i.bak 's/title = "数字只有一份"/title = "数字只有一处"/' "$base/invariants.toml" && rm -f "$base/invariants.toml.bak"
  if run "$base" >/dev/null 2>&1; then
    printf '  ✗ 自证 B：标题与 AGENTS.md 不一致却没红\n'
    fail=1
  else
    printf '  ✓ 自证 B：标题不一致被抓到（声明与登记必须逐字对齐）\n'
  fi

  base="$base/witness"
  mk "$base"
  sed -i.bak 's|scripts/a.sh"|scripts/gone.sh"|' "$base/invariants.toml" && rm -f "$base/invariants.toml.bak"
  if run "$base" >/dev/null 2>&1; then
    printf '  ✗ 自证 C：witness 指向不存在的文件却没红\n'
    fail=1
  else
    printf '  ✓ 自证 C：凭证文件消失被抓到\n'
  fi

  base="$base/symbol"
  mk "$base"
  sed -i.bak 's|::fn apply("|::fn apply_all("|' "$base/invariants.toml" && rm -f "$base/invariants.toml.bak"
  if run "$base" >/dev/null 2>&1; then
    printf '  ✗ 自证 D：witness 符号不在文件里却没红\n'
    fail=1
  else
    printf '  ✓ 自证 D：凭证符号消失被抓到（实现被删/改名会红）\n'
  fi

  base="$base/gate"
  mk "$base"
  sed -i.bak 's/gates = \["test"\]/gates = ["not-in-check"]/' "$base/invariants.toml" && rm -f "$base/invariants.toml.bak"
  if run "$base" >/dev/null 2>&1; then
    printf '  ✗ 自证 E：门禁不在 just check 里却没红\n'
    fail=1
  else
    printf '  ✓ 自证 E：门禁被摘出 check 被抓到\n'
  fi

  base="$base/unique"
  mk "$base"
  printf 'SAMPLE_UNIQUE_MARKER\n' >>"$base/scripts/a.sh"
  printf 'SAMPLE_UNIQUE_MARKER\n' >>"$base/scripts/b.sh"
  if run "$base" >/dev/null 2>&1; then
    printf '  ✗ 自证 F：同一字面量出现两次却没红\n'
    fail=1
  else
    printf '  ✓ 自证 F：实现被复制成第二份被抓到\n'
  fi

  base="$base/manual"
  mk "$base"
  cat >>"$base/invariants.toml" <<'TOML'

[[invariant]]
id = 3
title = "人工核对项"
kind = "manual"
TOML
  printf '3. **人工核对项**。\n' >>"$base/AGENTS.md"
  if run "$base" >/dev/null 2>&1; then
    printf '  ✗ 自证 G：manual 条目缺 why/review 却没红\n'
    fail=1
  else
    printf '  ✓ 自证 G：manual 条目没写清为什么自动化不了，被抓到\n'
  fi

  base="$base/manual-limit"
  mk "$base"
  sed -i.bak 's/^max_manual = 1$/max_manual = 0/' "$base/invariants.toml" && rm -f "$base/invariants.toml.bak"
  cat >>"$base/invariants.toml" <<'TOML'

[[invariant]]
id = 3
title = "人工核对项"
kind = "manual"
why = "无法自动化"
review = "改文案时人工看"
TOML
  printf '3. **人工核对项**。\n' >>"$base/AGENTS.md"
  if run "$base" >/dev/null 2>&1; then
    printf '  ✗ 自证 H：manual 超过上限却没红\n'
    fail=1
  else
    printf '  ✓ 自证 H：manual 超上限被抓到（上限只能降不能随手升）\n'
  fi

  if [ "$fail" -eq 0 ]; then
    echo "自证通过：8 类破坏样本全部被拦住。"
  else
    echo "自证失败：有检查形同虚设。"
  fi
  exit "$fail"
fi

echo "== 核对：项目不变量 =="
python3 - "$ROOT" <<'PY'
import pathlib, re, sys, tomllib

root = pathlib.Path(sys.argv[1])
kan = root / "invariants.toml"
if not kan.is_file():
    print("  ✗ 找不到 invariants.toml")
    sys.exit(2)

data = tomllib.loads(kan.read_text(encoding="utf-8"))
max_manual = data.get("max_manual")
invariants = data.get("invariant", [])
KNOWN_PROBES = {"frontend-not-judging", "no-build-step"}
bad = []

# ── 1. AGENTS.md 的编号与标题 ──
agents_path = root / "AGENTS.md"
if not agents_path.is_file():
    print("  ✗ 找不到 AGENTS.md")
    sys.exit(2)
agents = agents_path.read_text(encoding="utf-8")
m = re.search(r'^##\s*项目不变量\s*$(.*?)(?=^##\s|\Z)', agents, re.M | re.S)
if not m:
    print("  ✗ AGENTS.md 里没有「## 项目不变量」章节 —— 声明都没有，登记表无从对齐")
    sys.exit(1)
declared = {int(n): t.strip() for n, t in re.findall(r'^(\d+)\.\s+\*\*(.+?)\*\*', m.group(1), re.M)}
registered = {inv["id"]: inv["title"] for inv in invariants}

for i in sorted(set(declared) - set(registered)):
    bad.append(f"AGENTS.md 第 {i} 条「{declared[i]}」没有登记到 invariants.toml")
for i in sorted(set(registered) - set(declared)):
    bad.append(f"invariants.toml 的 id={i}「{registered[i]}」在 AGENTS.md 里找不到")
for i in sorted(set(declared) & set(registered)):
    if declared[i] != registered[i]:
        bad.append(f"id={i} 标题不一致：AGENTS.md「{declared[i]}」vs toml「{registered[i]}」")

# ── 2. just check 的依赖集合 ──
just = (root / "Justfile").read_text(encoding="utf-8") if (root / "Justfile").is_file() else ""
check_line = re.search(r'^check:\s*(.+)$', just, re.M)
check_deps = set(check_line.group(1).split()) if check_line else set()

manuals, probe_hits = [], 0
for inv in invariants:
    kind = inv.get("kind")
    label = f"id={inv['id']}「{inv['title']}」"
    if kind == "manual":
        manuals.append(label)
        if not str(inv.get("why", "")).strip():
            bad.append(f"{label} 是 manual 但没写 why（为什么自动化不了）")
        if not str(inv.get("review", "")).strip():
            bad.append(f"{label} 是 manual 但没写 review（由谁在哪一步人工核对）")
        continue
    if kind != "auto":
        bad.append(f"{label} 的 kind 只能是 auto 或 manual，实际是 {kind!r}")
        continue

    if not inv.get("gates") and not inv.get("probe"):
        bad.append(f"{label} 标了 auto 却既没有 gate 也没有 probe —— 那就还是口号")

    for gate in inv.get("gates", []):
        if gate not in check_deps:
            bad.append(f"{label} 的 gate `{gate}` 不在 just check 的依赖里（现在是：{' '.join(sorted(check_deps)) or '空'}）")

    for w in inv.get("witness", []):
        path_part, _, symbol = w.partition("::")
        target = root / path_part
        if not target.exists():
            bad.append(f"{label} 的 witness 文件不在：{path_part}")
            continue
        if symbol and target.is_file():
            if symbol not in target.read_text(encoding="utf-8", errors="replace"):
                bad.append(f"{label} 的 witness 符号不在 {path_part}：{symbol!r}")

    for literal in inv.get("unique", []):
        hits = []
        for base in ("crates", "scripts"):
            d = root / base
            if not d.is_dir():
                continue
            for f in d.rglob("*"):
                if not f.is_file() or "target" in f.parts or "node_modules" in f.parts:
                    continue
                try:
                    text = f.read_text(encoding="utf-8")
                except (UnicodeDecodeError, OSError):
                    continue
                n = text.count(literal)
                if n:
                    hits.append((f.relative_to(root), n))
        total = sum(n for _, n in hits)
        if total > 1:
            where = "、".join(f"{p}×{n}" for p, n in hits)
            bad.append(f"{label} 的字面量 {literal!r} 出现 {total} 次（{where}），只允许 1 次")

    probe = inv.get("probe")
    if probe:
        probe_hits += 1
        if probe not in KNOWN_PROBES:
            bad.append(f"{label} 的 probe `{probe}` 不存在（已知：{', '.join(sorted(KNOWN_PROBES))}）")
        elif probe == "frontend-not-judging":
            # 「前端只发意图」的正确形状：编排层不碰判胜表，isOver 只读服务端给的 state。
            app = (root / "crates/server/static/app.js").read_text(encoding="utf-8")
            board = (root / "crates/server/static/js/board.js").read_text(encoding="utf-8")
            if "WIN_LINES" in app:
                bad.append("app.js 引用了 WIN_LINES —— 编排层不该接触判胜表")
            m2 = re.search(r'^export const isOver\s*=.*$', board, re.M)
            if not m2:
                bad.append("board.js 里找不到 isOver 定义 —— 判据失效，别当成通过")
            elif "WIN_LINES" in m2.group(0) or "board" in m2.group(0):
                bad.append("isOver 读了棋盘/判胜表 —— 前端开始自己判胜负了（铁律 2）")
        elif probe == "no-build-step":
            static = root / "crates/server/static"
            banned_suffix = {".ts", ".tsx", ".jsx", ".vue", ".svelte"}
            banned_name = {"package.json", "tsconfig.json", "vite.config.js", "vite.config.ts",
                           "webpack.config.js", "rollup.config.js"}
            for f in static.rglob("*"):
                if not f.is_file():
                    continue
                if f.suffix in banned_suffix or f.name in banned_name:
                    bad.append(f"static/ 里出现构建链文件：{f.relative_to(root)}（卖点是零构建步骤）")

if max_manual is None:
    bad.append("invariants.toml 缺 max_manual —— 上限缺失等于没有上限")
elif len(manuals) > max_manual:
    bad.append(f"manual 有 {len(manuals)} 条，超过 max_manual={max_manual}（新增一条要显式抬高上限并说明理由）")

if bad:
    for item in bad:
        print(f"  ✗ {item}")
    print("  提示：声明不等于约束。要么补门禁，要么在 invariants.toml 里写清为什么自动化不了")
    sys.exit(1)

print(f"  ✓ {'项目不变量':14} {len(invariants)} 条（auto {len(invariants) - len(manuals)} / manual {len(manuals)}），probe {probe_hits} 个，全部有守")
PY
