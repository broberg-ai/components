#!/usr/bin/env bash
# F090.11 — the CI step: every file this push / PR added or changed goes through
# scan-data-files.sh. Same arguments as changed-files.sh.
# Exit 0 clean · 1 a data file was committed · 2 cannot check (red, never clean).
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
list="$(mktemp)"; trap 'rm -f "$list"' EXIT
"$here/changed-files.sh" "$@" > "$list" || exit 2
paths=()
while IFS= read -r -d '' p; do paths+=("$p"); done < "$list"
echo "data-file gate: ${#paths[@]} changed file(s) checked"
[ "${#paths[@]}" -eq 0 ] && exit 0
"$here/scan-data-files.sh" --paths "${paths[@]}"
