#!/usr/bin/env bash
# 架构门禁：crate 之间的依赖方向只允许一条。
#
#   bash scripts/check-arch.sh              # 对当前仓库
#   bash scripts/check-arch.sh --root DIR   # 对指定仓库根
#   bash scripts/check-arch.sh --selftest   # 造一条反向依赖，证明它真的会红
#
# 为什么需要它：`core` 不依赖 `server` 这件事，现在只写在一个人的记忆里。
# 一旦有人为了图省事在 core 里 `use nine_grid_server::…`，编译能过、测试能过、
# 覆盖率还会上升 —— 唯一的后果是「规则只有一份」那条卖点悄悄变成假的：
# 从 core 出发已经能看见 HTTP 和 SQL 了。这种倒退不会让任何流水线变红，
# 所以它必须由一条专门的门禁来守。
#
# 允许的方向：
#   core    → 无内部依赖
#   bot     → core
#   server  → core, bot
#
# 新增 crate 必须先在下面的表里登记，否则门禁直接红 —— 「新加一个 crate」
# 是一次架构决定，不该和新建目录一样安静。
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
      sed -n '2,16p' "$SELF"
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
  mkdir -p "$tmp/crates/core/src" "$tmp/crates/bot/src" "$tmp/crates/server/src"
  printf '[package]\nname = "nine-grid-core"\n\n[dependencies]\nserde = "1"\n' >"$tmp/crates/core/Cargo.toml"
  printf '[package]\nname = "nine-grid-bot"\n\n[dependencies]\nnine-grid-core = { workspace = true }\n' >"$tmp/crates/bot/Cargo.toml"
  printf '[package]\nname = "nine-grid-server"\n\n[[bin]]\nname = "nine-grid"\npath = "src/main.rs"\n\n[dependencies]\nnine-grid-core = { workspace = true }\nnine-grid-bot = { workspace = true }\n' >"$tmp/crates/server/Cargo.toml"

  fail=0
  if bash "$SELF" --root "$tmp" >/dev/null 2>&1; then
    printf '  ✓ 自证 A：正确的依赖方向被放行\n'
  else
    printf '  ✗ 自证 A：干净的依赖被误判\n'
    bash "$SELF" --root "$tmp" 2>&1 | sed 's/^/      /'
    fail=1
  fi

  printf '[package]\nname = "nine-grid-core"\n\n[dependencies]\nserde = "1"\nnine-grid-server = { workspace = true }\n' >"$tmp/crates/core/Cargo.toml"
  out="$(bash "$SELF" --root "$tmp" 2>&1)"
  if [ $? -ne 0 ] && printf '%s' "$out" | grep -q 'nine-grid-server'; then
    printf '  ✓ 自证 B：core 反向依赖 server 被抓到并点名\n'
  else
    printf '  ✗ 自证 B：反向依赖没红 —— 分层会静默烂掉\n'
    printf '%s\n' "$out" | sed 's/^/      /'
    fail=1
  fi

  printf '[package]\nname = "nine-grid-core"\n\n[dependencies]\nserde = "1"\n' >"$tmp/crates/core/Cargo.toml"
  mkdir -p "$tmp/crates/extra/src"
  printf '[package]\nname = "nine-grid-extra"\n\n[dependencies]\nnine-grid-core = { workspace = true }\n' >"$tmp/crates/extra/Cargo.toml"
  out="$(bash "$SELF" --root "$tmp" 2>&1)"
  if [ $? -ne 0 ] && printf '%s' "$out" | grep -q '未登记'; then
    printf '  ✓ 自证 C：没登记的新 crate 被抓到\n'
  else
    printf '  ✗ 自证 C：新 crate 悄悄出现却没红\n'
    printf '%s\n' "$out" | sed 's/^/      /'
    fail=1
  fi

  if [ "$fail" -eq 0 ]; then
    echo "自证通过：方向对的放行，反向的和没登记的都会红。"
  else
    echo "自证失败：门禁本身不可信。"
  fi
  exit "$fail"
fi

echo "== 对账：crate 依赖方向 =="
python3 - "$ROOT" <<'PY'
import pathlib, re, sys

root = pathlib.Path(sys.argv[1])
# 允许表：包名 → 它允许依赖的内部包。这份表是架构决定的唯一落点。
ALLOWED = {
    "nine-grid-core": set(),
    "nine-grid-bot": {"nine-grid-core"},
    "nine-grid-server": {"nine-grid-core", "nine-grid-bot"},
}

def parse(path: pathlib.Path):
    name, deps, section = None, [], None
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        # 数组表（`[[bin]]`）必须先认，否则里面的 `name = "…"` 会被当成包名 ——
        # 这条曾经真的把 `crates/server` 读成 `nine-grid`（它的 bin 名），
        # 于是门禁红了却红错了地方。门禁自己也要能被证伪。
        m = re.match(r'^\[\[([^\]]+)\]\]$', line)
        if m:
            section = m.group(1)
            continue
        m = re.match(r'^\[([^\]]+)\]$', line)
        if m:
            section = m.group(1)
            continue
        if section == "package":
            nm = re.match(r'^name\s*=\s*"([^"]+)"', line)
            if nm:
                name = nm.group(1)
        elif section in ("dependencies", "build-dependencies"):
            # 行内表与纯字符串两种写法都认；workspace 继承只是值的形状不同
            dm = re.match(r'^([A-Za-z0-9_-]+)\s*=', line)
            if dm:
                deps.append(dm.group(1))
    return name, deps

crates = {}
for manifest in sorted((root / "crates").glob("*/Cargo.toml")):
    name, deps = parse(manifest)
    if name:
        crates[name] = (manifest, deps)

internal = {name for name in crates if name.startswith("nine-grid-")}
bad = []

for name, (manifest, deps) in sorted(crates.items()):
    if name not in ALLOWED:
        bad.append(f"{manifest.relative_to(root)} 的 crate `{name}` 未登记依赖方向，请补 scripts/check-arch.sh 的允许表")
        continue
    used = [d for d in deps if d in internal]
    for dep in used:
        if dep not in ALLOWED[name]:
            allowed = ", ".join(sorted(ALLOWED[name])) or "（无内部依赖）"
            bad.append(f"{name} 依赖了 {dep}，但允许的是：{allowed}")

if bad:
    for item in bad:
        print(f"  ✗ {item}")
    print("  提示：依赖方向反了通常意味着有个东西放错了层，而不是表写错了")
    sys.exit(1)

print(f"  ✓ {'依赖方向':14} {len(crates)} 个 crate，{len(internal)} 条内部依赖，全部合规")
PY
