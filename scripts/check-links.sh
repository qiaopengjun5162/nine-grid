#!/usr/bin/env bash
# 文档链接门禁：README / AGENTS / docs 里写的相对路径和 #锚点必须真的存在。
#
#   bash scripts/check-links.sh              # 对当前仓库
#   bash scripts/check-links.sh --root DIR   # 对指定仓库根
#   bash scripts/check-links.sh --selftest   # 造一条死链和一条错锚点，证明它真的会红
#
# 为什么需要它：文档之间靠相对路径互相指路（`docs/AUDIT.md`、`../README.md#三段`）。
# 改名、挪章节、重写标题都不会让任何编译或测试失败 —— 死链只是让下一个人点进去
# 看到 404，然后开始怀疑这份文档整体是不是过期的。这种成本很低，坏处很慢。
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

if [ "$SELFTEST" -eq 1 ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  mkdir -p "$tmp/docs"
  printf '# 甲\n\n## 小节标题\n\n见 [乙](b.md) 与 [自己](#小节标题)。\n' >"$tmp/docs/a.md"
  printf '# 乙\n\n回到 [甲](a.md#小节标题)。\n' >"$tmp/docs/b.md"
  printf '# 根\n\n- [甲](docs/a.md)\n' >"$tmp/README.md"

  fail=0
  if bash "$SELF" --root "$tmp" >/dev/null 2>&1; then
    printf '  ✓ 自证 A：全对的链接被放行（含中文锚点）\n'
  else
    printf '  ✗ 自证 A：正确的链接被误判 —— 锚点 slug 规则写错了\n'
    bash "$SELF" --root "$tmp" 2>&1 | sed 's/^/      /'
    fail=1
  fi

  printf '# 乙\n\n回到 [甲](a.md#根本没有这一节)。\n' >"$tmp/docs/b.md"
  out="$(bash "$SELF" --root "$tmp" 2>&1)"
  if [ $? -ne 0 ] && printf '%s' "$out" | grep -q '根本没有这一节'; then
    printf '  ✓ 自证 B：错锚点被抓到并点名\n'
  else
    printf '  ✗ 自证 B：错锚点没红 —— 这条门禁守不住改名\n'
    printf '%s\n' "$out" | sed 's/^/      /'
    fail=1
  fi

  printf '# 乙\n\n回到 [甲](missing.md)。\n' >"$tmp/docs/b.md"
  out="$(bash "$SELF" --root "$tmp" 2>&1)"
  if [ $? -ne 0 ] && printf '%s' "$out" | grep -q 'missing.md'; then
    printf '  ✓ 自证 C：死链被抓到并点名文件\n'
  else
    printf '  ✗ 自证 C：死链没红 —— 这就是「文档看着还在、点进去 404」\n'
    printf '%s\n' "$out" | sed 's/^/      /'
    fail=1
  fi

  if [ "$fail" -eq 0 ]; then
    echo "自证通过：链接门禁既放行对的，也拦住死的和错锚点的。"
  else
    echo "自证失败：门禁本身不可信。"
  fi
  exit "$fail"
fi

echo "== 对账：文档链接 =="
python3 - "$ROOT" <<'PY'
import pathlib, re, sys, unicodedata

root = pathlib.Path(sys.argv[1])
targets = [root / "README.md", root / "AGENTS.md"]
targets += sorted((root / "docs").glob("*.md"))

link_re = re.compile(r'\]\(([^)\s]+)(?:\s+"[^"]*")?\)')
heading_re = re.compile(r'^(#{1,6})\s+(.+?)\s*$')
fence_re = re.compile(r'^(```|~~~)')

def slug(text: str) -> str:
    """GitHub 标题 slug：小写、去内联代码标记与标点、空格转连字符，中文原样保留。"""
    text = re.sub(r'`([^`]*)`', r'\1', text)
    text = re.sub(r'\[([^\]]*)\]\([^)]*\)', r'\1', text)
    text = text.strip().lower()
    out = []
    for ch in text:
        if ch == ' ':
            out.append('-')
        elif ch.isalnum() or ch in '-_':
            out.append(ch)
        elif unicodedata.category(ch).startswith('M'):
            out.append(ch)
    return ''.join(out)

def anchors_of(path: pathlib.Path) -> set:
    found, in_fence = set(), False
    for line in path.read_text(encoding="utf-8").splitlines():
        if fence_re.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        m = heading_re.match(line)
        if m:
            found.add(slug(m.group(2)))
    return found

bad, seen = [], 0
cache = {}
for src in targets:
    if not src.is_file():
        continue
    in_fence = False
    for lineno, line in enumerate(src.read_text(encoding="utf-8").splitlines(), 1):
        if fence_re.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        for raw in link_re.findall(line):
            target = raw.strip()
            if not target or target.startswith(("http://", "https://", "mailto:", "data:")):
                continue
            seen += 1
            path_part, _, anchor = target.partition('#')
            if path_part:
                dest = (src.parent / path_part).resolve()
                if not dest.exists():
                    bad.append(f"{src.relative_to(root)}:{lineno} 指向不存在的 {target}")
                    continue
                dest_is_file = dest.is_file()
            else:
                dest, dest_is_file = src, True
            if anchor and dest_is_file:
                if dest not in cache:
                    cache[dest] = anchors_of(dest)
                if anchor.lower() not in cache[dest]:
                    rel = dest.relative_to(root) if dest.is_relative_to(root) else dest
                    bad.append(f"{src.relative_to(root)}:{lineno} 锚点不存在：{rel}#{anchor}")

if bad:
    for item in bad:
        print(f"  ✗ {item}")
    print("  提示：改名后把引用一起改；找不到锚点就先看那个标题现在的 slug")
    sys.exit(1)
print(f"  ✓ {'文档链接':14} {seen} 条可达")
PY
