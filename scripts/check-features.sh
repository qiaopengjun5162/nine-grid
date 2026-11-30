#!/usr/bin/env bash
# 功能开关不能靠"我记得隐藏了"：这个脚本把 features.json 和页面里的标记对一遍。
#
#   bash scripts/check-features.sh
#
# 检查四件事：
#   1. features.json 是合法 JSON，web3 段字段齐全；
#   2. 每个 data-feature="web3" 的元素都自带 hidden —— 默认关闭，不开脚本也不会闪一下；
#   3. 两个链上页面都走 feature-gate，直达时会被拦到说明页；
#   4. 说明页存在，且确实读同一份 features.json。
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATIC="$ROOT/crates/server/static"
FLAGS="$STATIC/features.json"
FAIL=0

ok()   { printf '  ✓ %s\n' "$1"; }
bad()  { printf '  ✗ %s\n' "$1"; FAIL=1; }

echo "== 对账：features.json =="

if [ ! -f "$FLAGS" ]; then
  bad "找不到 $FLAGS"
  exit 1
fi

# 1. 清单结构
if command -v python3 >/dev/null 2>&1; then
  python3 - <<'PY' || FAIL=1
import json, sys
p = "crates/server/static/features.json"
try:
    d = json.load(open(p, encoding="utf-8"))
except Exception as e:
    print("  ✗ JSON 解析失败:", e); sys.exit(1)
w = d.get("web3")
if not isinstance(w, dict):
    print("  ✗ 缺少 web3 段"); sys.exit(1)
if not isinstance(w.get("enabled"), bool):
    print("  ✗ web3.enabled 必须是 true / false"); sys.exit(1)
for key in ("name", "reason", "updated"):
    if not isinstance(w.get(key), str) or not w[key].strip():
        print("  ✗ web3.%s 不能为空" % key); sys.exit(1)
print("  ✓ 清单结构合法，web3.enabled = %s" % str(w["enabled"]).lower())
PY
else
  bad "找不到 python3，无法校验 JSON"
fi

# 2. 所有 Web3 入口默认隐藏
MISSING_HIDDEN="$(grep -rl 'data-feature="web3"' "$STATIC" --include='*.html' | while read -r f; do
  python3 - "$f" <<'PY'
import re, sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()
for m in re.finditer(r'<[^>]*data-feature="web3"[^>]*>', s):
    if "hidden" not in m.group(0):
        print("%s: %s" % (p.rsplit("/", 1)[-1], m.group(0)[:90]))
PY
done)"
if [ -n "$MISSING_HIDDEN" ]; then
  bad "这些入口没写 hidden，会在开关生效前闪一下："
  printf '%s\n' "$MISSING_HIDDEN"
else
  ok "所有 Web3 入口默认隐藏"
fi

# 3. 链上页面必须走闸门
for f in chain.html chain-archive.html; do
  if grep -q 'web3Gate' "$STATIC/$f"; then
    ok "$f 已接入上线闸门"
  else
    bad "$f 没接 web3Gate，直接输地址能绕过开关"
  fi
done

# 4. 说明页
if [ -f "$STATIC/feature-off.html" ] && grep -q 'features.json' "$STATIC/feature-off.html"; then
  ok "未开放说明页存在，且读同一份清单"
else
  bad "feature-off.html 缺失或不读 features.json"
fi

echo
echo "当前状态：$(python3 -c "import json; print('Web3 上线' if json.load(open('$FLAGS'))['web3']['enabled'] else 'Web3 暂不上线（入口隐藏、直达拦截）')")"

if [ "$FAIL" -eq 0 ]; then
  echo "功能开关检查通过。"
else
  echo "功能开关检查失败。"
fi
exit "$FAIL"
