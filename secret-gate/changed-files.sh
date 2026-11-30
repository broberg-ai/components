#!/usr/bin/env bash
# F090.11 — which files did this push / pull request ADD or CHANGE? (NUL-separated on stdout)
#
#   changed-files.sh <event> <pr-base> <pr-head> <push-before> <push-after> <default-branch>
#
# Only changed files are checked, so data already tracked in a repo does not turn
# the whole fleet red on the day the gate ships (that is cardmem F452.4's report).
#
#   pull_request                 base...head
#   push                         before..after
#   push, before = 000… or not   new branch / force-push: merge-base with the default
#   in this clone                branch..after; only when there is none (or it IS
#                                after), every tracked file at after — never nothing.
# Exit 2 = cannot tell what changed. The caller treats that as red, never as clean.
set -euo pipefail
event="${1:-}" base="${2:-}" head="${3:-}" before="${4:-}" after="${5:-}" default="${6:-}"

is_commit() { [ -n "$1" ] && ! [[ "$1" =~ ^0+$ ]] && git cat-file -e "$1^{commit}" 2>/dev/null; }
changed() { git diff --name-only --diff-filter=ACMR -z "$1" --; }

case "$event" in
  pull_request|pull_request_target)
    if ! is_commit "$base" || ! is_commit "$head"; then
      echo "changed-files: pull request base/head ($base / $head) not in this clone — cannot tell what changed" >&2
      exit 2
    fi
    changed "$base...$head"
    exit 0 ;;
esac

target="$after"
is_commit "$target" || target="$(git rev-parse HEAD)"

if is_commit "$before"; then
  changed "$before..$target"
  exit 0
fi

mb=""
for ref in "origin/$default" "refs/heads/$default"; do
  [ -n "$default" ] && is_commit "$ref" || continue
  mb="$(git merge-base "$ref" "$target" 2>/dev/null || true)"
  [ -n "$mb" ] && break
done
if [ -n "$mb" ] && [ "$mb" != "$(git rev-parse "$target")" ]; then
  echo "changed-files: no usable 'before' — checking everything since the merge-base with $default" >&2
  changed "$mb..$target"
  exit 0
fi
echo "changed-files: no usable 'before' and no merge-base below it — checking every tracked file" >&2
git ls-tree -r -z --name-only "$target"
