#!/usr/bin/env bash
# 提交信息门禁：`type(scope): 说明`，type 来自固定白名单。
#
#   bash scripts/check-commit-msg.sh .git/COMMIT_EDITMSG
#
# 为什么值得一条门禁：提交历史是这个仓库最便宜、最常被读的文档。
# 规范一旦只靠自觉，第一个「update」「fix bug」「再改一下」进来之后，
# 后面的人就有了先例 —— 半年后 `git log` 就读不出任何东西了。
# 这条门禁只查首行的形状，不查写得好不好；写得好不好是 review 的事。
set -uo pipefail

msg_file="${1:?用法：check-commit-msg.sh <commit message 文件>}"
[ -f "$msg_file" ] || { printf '✗ 找不到 %s\n' "$msg_file" >&2; exit 2; }

# 空文件（比如只写了注释）交给 git 自己拦，不在这里重复判
subject="$(grep -vE '^\s*#' "$msg_file" | sed '/^$/d' | head -1)"
if [ -z "$subject" ]; then
  exit 0
fi

# git 自动生成的合并 / 回滚信息不是人写的，不要求套格式
case "$subject" in
  Merge\ * | Revert\ * | fixup!\ * | squash!\ *) exit 0 ;;
esac

allowed="feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert"
fail=0

if ! printf '%s' "$subject" | grep -qE "^(${allowed})(\([a-z0-9._/-]+\))?!?: .+"; then
  printf '✗ 提交信息首行不符合约定：\n    %s\n' "$subject" >&2
  printf '  期望：type(scope): 说明，例如 fix(leaderboard): 同名玩家在榜上可区分\n' >&2
  printf '  可用 type：%s\n' "$allowed" >&2
  fail=1
fi

# 中文一字的信息量约等于两个西文单词，所以上限按字符数放宽到 72
len="$(printf '%s' "$subject" | python3 -c 'import sys; print(len(sys.stdin.read().strip()))')"
if [ "$len" -gt 72 ]; then
  printf '✗ 首行 %s 字，超过 72 字；细节应该写进正文而不是挤在首行\n' "$len" >&2
  fail=1
fi

# 首行以句号结尾的，基本都是把正文第一句写进了标题
case "$subject" in
  *。) printf '✗ 首行不要以句号结尾（标题不是句子）\n' >&2; fail=1 ;;
esac

exit "$fail"
