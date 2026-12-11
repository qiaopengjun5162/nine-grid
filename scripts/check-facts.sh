#!/usr/bin/env bash
# 介绍页上的数字只能有一份真相：static/facts.json。
# 这个脚本把 facts.json 和仓库实际数出来的数字对一遍，不一致就退出 1。
#
#   bash scripts/check-facts.sh            # 单元测试 + 定理 + 棋盘（不启动服务）
#   bash scripts/check-facts.sh --smoke    # 额外跑冒烟并核项数（需要服务已在跑）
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

# 文档口径的规则只有一份实现：自己再去解析一遍就等于第二个真相。
# 那个脚本带 --selftest，自己证明「数字写错时它真的会红」。
bash "$ROOT/scripts/check-doc-facts.sh" --root "$ROOT" || FAIL=1

if [ "$FAIL" -eq 0 ]; then
  echo "介绍页数字与仓库一致。"
else
  echo "不一致：改代码后请顺手更新 facts.json（只改这一处，页面会自己读）。"
fi

exit "$FAIL"
