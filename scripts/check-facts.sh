#!/usr/bin/env bash
# 介绍页上的数字只能有一份真相：static/facts.json。
# 这个脚本把 facts.json 和仓库实际数出来的数字对一遍，不一致就退出 1。
#
#   bash scripts/check-facts.sh            # 单元测试 + 定理 + 棋盘（不启动服务）
#   bash scripts/check-facts.sh --smoke    # 额外跑 45 项冒烟（需要服务已在跑）
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FACTS="$ROOT/crates/server/static/facts.json"
BASE="${BASE_URL:-http://127.0.0.1:8080}"
FAIL=0

if [ ! -f "$FACTS" ]; then
  echo "✗ 找不到 $FACTS"
  exit 1
fi

fact() {
  python3 -c "import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])" "$FACTS" "$1"
}

report() {
  # $1 名称，$2 仓库实际值，$3 facts.json 值
  if [ "$2" = "$3" ]; then
    printf '  ✓ %-16s %s\n' "$1" "$2"
  else
    printf '  ✗ %-16s 仓库=%s facts.json=%s\n' "$1" "$2" "$3"
    FAIL=1
  fi
}

echo "== 对账：facts.json =="

cd "$ROOT" || exit 1

actual_tests="$(cargo test --workspace 2>&1 | grep -oE '[0-9]+ passed' | awk '{s+=$1} END {print s+0}')"
report "Rust 测试" "${actual_tests:-0}" "$(fact rust_tests)"

actual_lean="$(grep -hE '^(theorem|@\[simp\] theorem)' verification/lean/NineGrid/*.lean | wc -l | tr -d ' ')"
report "Lean 定理" "$actual_lean" "$(fact lean_theorems)"

actual_boards="$((3 ** 9))"
report "棋盘穷举" "$actual_boards" "$(fact boards)"

if [ "${1:-}" = "--smoke" ]; then
  if curl -s -m 2 "$BASE/healthz" | grep -q ok; then
    # smoke.sh 末尾打印「全部 N 项通过」；失败时没有这一行，按 0 处理
    smoke_out="$(bash scripts/smoke.sh "$BASE" 2>&1)"
    smoke_pass="$(printf '%s' "$smoke_out" | grep -oE '全部 [0-9]+ 项通过' | grep -oE '[0-9]+')"
    if [ -z "$smoke_pass" ]; then
      printf '  ✗ %-16s 冒烟没跑完：\n' "端到端冒烟"
      printf '%s\n' "$smoke_out" | tail -5
      FAIL=1
    else
      report "端到端冒烟" "$smoke_pass" "$(fact smoke)"
    fi
  else
    echo "  ! 服务未在 $BASE 运行，跳过冒烟对账（先 just up 或 cargo run）"
  fi
fi

echo "== 对账：文档口径 =="
# facts.json 只解决了「介绍页」的数字，README / AUDIT / og:description 里还各写了一份，
# 已经漂移过好几次（44/45、11/15）。这里把「N 项测试」「N 项冒烟」「N 条定理」
# 这类句式也一起对一遍。历史上的增量叙述（如「从 42 项增到 44 项」）不该被改写，
# 在那一行写 facts:historical 即可豁免。
python3 - "$FACTS" "$ROOT" <<'PY'
import json, pathlib, re, sys

facts = json.load(open(sys.argv[1]))
root = pathlib.Path(sys.argv[2])
patterns = [
    (re.compile(r'(\d+)\s*项冒烟'), "smoke"),
    (re.compile(r'(\d+)\s*项端到端'), "smoke"),
    (re.compile(r'端到端\s*(\d+)\s*项'), "smoke"),
    (re.compile(r'(\d+)\s*项测试'), "rust_tests"),
    (re.compile(r'(\d+)\s*项真浏览器检查'), "web_checks"),
    (re.compile(r'(\d+)\s*项真实浏览器检查'), "web_checks"),
    (re.compile(r'(\d+)\s*条定理'), "lean_theorems"),
]
targets = [root / "README.md", root / "AGENTS.md"]
targets += sorted((root / "docs").glob("*.md"))
targets += sorted((root / "crates/server/static").glob("*.html"))

bad, seen = [], 0
for path in targets:
    if not path.is_file():
        continue
    for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if "facts:historical" in line:
            continue
        for pattern, key in patterns:
            for match in pattern.finditer(line):
                seen += 1
                if int(match.group(1)) != facts[key]:
                    rel = path.relative_to(root)
                    bad.append(f"{rel}:{lineno} 写 {match.group(1)}，facts.json={facts[key]}（{key}）")

if bad:
    for item in bad:
        print(f"  ✗ {item}")
    print("  提示：把数字改成 facts.json 的值；确属历史叙述的行加 facts:historical")
    sys.exit(1)
print(f"  ✓ {'文档口径':14} {seen} 处一致")
PY
if [ $? -ne 0 ]; then
  FAIL=1
fi

if [ "$FAIL" -eq 0 ]; then
  echo "介绍页数字与仓库一致。"
else
  echo "不一致：改代码后请顺手更新 facts.json（只改这一处，页面会自己读）。"
fi

exit "$FAIL"
