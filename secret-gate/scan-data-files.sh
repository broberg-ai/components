#!/usr/bin/env bash
# F452.1 — no data file ever reaches GitHub. THE one predicate: what counts as a data file.
#
# Owner, 29 Nov 2026: «lav en harness for at agenter ikke committer database filer eller
# andre filer med data til github - det må ALDRIG SKE». Measured: helpdesk tracked
# apps/core/data/helpdesk.db (+ -wal/-shm) since 9c55383; cardmem once committed
# packages/db/local.db.pre-sync-backup with a live GitHub token in it (e6f3ae3).
#
# Home: broberg-ai/components secret-gate/ (F090.11) — cardmem's install.sh fetches it from
# here like gitleaks.toml, so there is ONE copy. Moved from cardmem e52c547.
#
# Called from the fleet commit gate (scan-staged.sh — git pre-commit AND the cc guard) and,
# with --paths, from CI (F452.2). One list, so the three can never disagree.
#
#   scan-data-files.sh             check the STAGED files of the repo in $PWD
#   scan-data-files.sh --paths F…  check the given paths (CI: the files the push/PR changed)
#
# A data file is refused unless its exact path is listed in .data-file-allow at the repo
# root (one path per line, # comments). No globs: the allow is per FILE, never a blanket.
# Exit 0 = clean, 1 = data file(s) found (listed on stderr with the fix), 2 = cannot check.
set -uo pipefail
# F090.11: outside a git work tree the pre-commit may pass (nothing is being committed),
# but CI (--paths) must never: a silent pass there is the one outcome the gate cannot give.
ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || { [ "${1:-}" = "--paths" ] && exit 2; exit 0; }
cd "$ROOT" || exit 2

# Size thresholds for exports (bytes). Small CSV/JSON is config or a fixture; big is data.
TABLE_MAX=102400      # .csv .tsv .xlsx .xls .parquet — 100 KB
JSON_MAX=1048576      # .json .ndjson .jsonl — 1 MB
SQL_INSERT_MAX=20     # an .sql with more INSERT INTO rows than this is a data dump

mode=staged
paths=()
if [ "${1:-}" = "--paths" ]; then mode=paths; shift; paths=("$@"); fi
if [ "$mode" = staged ]; then
  while IFS= read -r -d '' p; do paths+=("$p"); done < <(git diff --cached --name-only --diff-filter=ACMR -z 2>/dev/null)
fi
[ "${#paths[@]}" -gt 0 ] || exit 0

allowed() {
  [ -f "$ROOT/.data-file-allow" ] || return 1
  grep -v '^[[:space:]]*#' "$ROOT/.data-file-allow" | grep -qxF -- "$1"
}

# Size and content of the version that would be COMMITTED (the index), not the working tree.
blob_size() {
  if [ "$mode" = staged ]; then git cat-file -s ":$1" 2>/dev/null || echo 0
  else wc -c < "$1" 2>/dev/null | tr -d ' ' || echo 0; fi
}
blob_text() {
  if [ "$mode" = staged ]; then git show ":$1" 2>/dev/null; else cat -- "$1" 2>/dev/null; fi
}
in_fixtures() { case "/$1" in */fixtures/*|*/__fixtures__/*|*/testdata/*|*/test-data/*) return 0 ;; esac; return 1; }

# kind_of PATH → prints a short reason when PATH is a data file, nothing otherwise.
kind_of() {
  local p="$1" base lower size
  base="${p##*/}"; lower="$(printf '%s' "$base" | tr '[:upper:]' '[:lower:]')"
  # Source code may carry ".db." in its NAME (xrt81 tracks chat.db.test.ts and eight more):
  # that is a file about a database, not a copy of one.
  case "$lower" in
    *.ts|*.tsx|*.mts|*.cts|*.js|*.jsx|*.mjs|*.cjs|*.py|*.rb|*.go|*.rs|*.java|*.kt|*.swift|*.php|*.cs|*.sh|*.md|*.mdx) return ;;
  esac
  case "$lower" in
    *.db|*.sqlite|*.sqlite3|*.db3|*.mdb|*.accdb) echo "database file"; return ;;
    *.db-wal|*.db-shm|*.db-journal|*.sqlite-wal|*.sqlite-shm|*.sqlite-journal|*.sqlite3-wal|*.sqlite3-shm) echo "database WAL/shared-memory file"; return ;;
    *.db.*|*.sqlite.*|*.sqlite3.*) echo "database copy/backup"; return ;;
    *.dump|*.bak|*.backup|*.orig.db) echo "dump/backup file"; return ;;
    .env.bak|.env.old|.env.backup|.env.orig|.env.save|.env.*.bak|.env.bak.*|.env~) echo "backup of a .env file"; return ;;
    .mcp.json.bak*|.mcp.json.old|.mcp.json~) echo "backup of .mcp.json (holds an MCP key)"; return ;;
  esac
  case "$lower" in
    *.sql)
      local n; n="$(blob_text "$p" | grep -ci 'insert into' || true)"
      [ "${n:-0}" -gt "$SQL_INSERT_MAX" ] && echo "SQL dump with ${n} INSERT rows"; return ;;
    *.csv|*.tsv|*.xlsx|*.xls|*.parquet)
      in_fixtures "$p" && return
      size="$(blob_size "$p")"; [ "${size:-0}" -gt "$TABLE_MAX" ] && echo "data export (${size} bytes)"; return ;;
    *.json|*.ndjson|*.jsonl)
      case "$lower" in *lock*.json|package.json|tsconfig*.json|composer.json) return ;; esac
      in_fixtures "$p" && return
      size="$(blob_size "$p")"; [ "${size:-0}" -gt "$JSON_MAX" ] && echo "large JSON export (${size} bytes)"; return ;;
  esac
}

found=()
for p in "${paths[@]}"; do
  k="$(kind_of "$p")"
  [ -n "$k" ] || continue
  allowed "$p" && continue
  found+=("$p — $k")
done
[ "${#found[@]}" -eq 0 ] && exit 0

{
  echo ""
  echo "COMMIT BLOCKED — data file gate (F452.1)"
  echo "  A data file may never reach GitHub. Found:"
  for f in "${found[@]}"; do echo "    • $f"; done
  echo ""
  echo "  Fix, per file:"
  for f in "${found[@]}"; do
    p="${f%% — *}"
    echo "    git rm --cached -- '$p'   and add this line to .gitignore:  /$p"
  done
  echo ""
  echo "  A genuine test fixture may be allowed by listing its exact path in .data-file-allow."
  echo ""
} >&2
exit 1
