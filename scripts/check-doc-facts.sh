#!/usr/bin/env bash
# 文档口径对账：README / AGENTS / docs / 静态页里写的数字，必须等于 facts.json。
#
#   bash scripts/check-doc-facts.sh              # 对当前仓库
#   bash scripts/check-doc-facts.sh --root DIR   # 对指定仓库根（自证与排查用）
#   bash scripts/check-doc-facts.sh --selftest   # 造一份错数字，证明它真的会红
#
# 为什么单独一个脚本：这段话原来长在 check-facts.sh 里，而 check-facts.sh 要跑
# `cargo test`，没法对着一个临时目录跑。自证要求「给定的输入 → 确定的退出码」，
# 所以解析规则必须能独立于 cargo 被执行。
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
      sed -n '2,10p' "$SELF"
      exit 0
      ;;
    *)
      printf '未知参数：%s\n' "$1" >&2
      exit 2
      ;;
  esac
done

# 自证：门禁自己必须先被证明会红。
#
# assay 那边的做法是 `--selftest 造越界样本，证明门禁真的会红`。理由很直白：
# 一个永远退 0 的门禁和一个实现正确的门禁，在流水线上长得一模一样 —— 都是绿色。
# 本项目已经吃过一次「测试假绿」的亏（等 `#off-name` 等于清单名，而兜底名恰好
# 同名，于是等了个空）。这条自证把「它到底会不会红」变成可执行的事实。
if [ "$SELFTEST" -eq 1 ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  mkdir -p "$tmp/crates/server/static" "$tmp/docs"

  # 一份数字全对的样本：四个口径各一个，确保每条规则都被走到
  cat >"$tmp/crates/server/static/facts.json" <<'JSON'
{
  "rust_tests": 10,
  "smoke": 20,
  "web_checks": 5,
  "chain_tests": 7,
  "lean_theorems": 3,
  "boards": 19683
}
JSON
  cat >"$tmp/README.md" <<'MD'
# 样本
10 项测试、20 项冒烟、5 项真浏览器检查、3 条定理。
MD

  fail=0
  if bash "$SELF" --root "$tmp" >/dev/null 2>&1; then
    printf '  ✓ 自证 A：全对的样本被放行\n'
  else
    printf '  ✗ 自证 A：全对的样本被误判为红 —— 门禁会误报，先修正则\n'
    fail=1
  fi

  # 只改一处数字，门禁必须红，并且要点名是哪一行
  sed -i.bak 's/10 项测试/11 项测试/' "$tmp/README.md" && rm -f "$tmp/README.md.bak"
  out="$(bash "$SELF" --root "$tmp" 2>&1)"
  code=$?
  if [ "$code" -ne 0 ] && printf '%s' "$out" | grep -q '11'; then
    printf '  ✓ 自证 B：错一处数字被抓到，并点名了 11\n'
  else
    printf '  ✗ 自证 B：数字写错却没红（退出码 %s）—— 这就是假绿\n' "$code"
    printf '%s\n' "$out" | sed 's/^/      /'
    fail=1
  fi

  # 历史叙述豁免必须真的豁免，否则所有增量记录都会被逼着改写
  cat >"$tmp/docs/decisions.md" <<'MD'
# 决策
- 冒烟从 42 项增到 44 项（facts:historical）
MD
  printf '10 项测试、20 项冒烟、5 项真浏览器检查、3 条定理。\n' >"$tmp/README.md"
  if bash "$SELF" --root "$tmp" >/dev/null 2>&1; then
    printf '  ✓ 自证 C：facts:historical 的行被豁免\n'
  else
    printf '  ✗ 自证 C：历史叙述被当成漂移 —— 豁免失效\n'
    fail=1
  fi

  if [ "$fail" -eq 0 ]; then
    echo "自证通过：这条门禁既会放行对的，也会拦住错的。"
  else
    echo "自证失败：门禁本身不可信，别拿它的绿色当证据。"
  fi
  exit "$fail"
fi

FACTS="$ROOT/crates/server/static/facts.json"

if [ ! -f "$FACTS" ]; then
  printf '✗ 找不到 %s\n' "$FACTS"
  exit 2
fi

echo "== 对账：文档口径 =="
# facts.json 只解决了「介绍页」的数字，README / AUDIT / AGENTS 里还各写了一份，
# 已经漂移过好几次（44/45、11/15）。这里把「N 项测试」「N 项冒烟」「N 条定理」
# 这类句式也一起对一遍。历史上的增量叙述（如「从 42 项增到 44 项」）不该被改写，
# 在那一行写 facts:historical 即可豁免。
python3 - "$FACTS" "$ROOT" <<'PY'
import json, pathlib, re, sys

facts = json.load(open(sys.argv[1], encoding="utf-8"))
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
missing = sorted({key for _, key in patterns} - set(facts))
if missing:
    print(f"  ✗ facts.json 缺字段：{', '.join(missing)} —— 对账无从谈起")
    sys.exit(1)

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
