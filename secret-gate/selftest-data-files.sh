#!/usr/bin/env bash
# F090.11 — prove the data-file gate has teeth BEFORE trusting its "clean".
#
#   secret-gate/selftest-data-files.sh [<gate-dir>]     (default: this script's directory)
#
# Builds a throwaway repo, plants data files and harmless look-alikes, and checks
# both halves the CI step uses: scan-data-files.sh (what is a data file) and
# changed-files.sh (which files a push / PR touched). Exit 0 only if every case holds.
set -uo pipefail
GATE="$(cd "${1:-$(dirname "$0")}" && pwd)"
SCAN="$GATE/scan-data-files.sh"
CHANGED="$GATE/changed-files.sh"
step="$GATE/data-file-gate.sh"
fail=0
ok()  { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fail=1; }
expect_exit() { # <want> <label> <cmd…>
  local want="$1" label="$2"; shift 2
  "$@" >/dev/null 2>&1; local got=$?
  [ "$got" -eq "$want" ] && ok "$label (exit $got)" || bad "$label (exit $got, want $want)"
}
list() { tr '\0' '\n' | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//'; }
expect_list() { # <want> <label> <cmd…>
  local want="$1" label="$2"; shift 2
  local got; got="$("$@" 2>/dev/null | list)"
  [ "$got" = "$want" ] && ok "$label → [$got]" || bad "$label → [$got], want [$want]"
}

dir="$(mktemp -d)"; out="$(mktemp -d)"
trap 'rm -rf "$dir" "$out"' EXIT
cd "$dir"
g() { git -c core.hooksPath=/dev/null -c user.name=selftest -c user.email=selftest@example.invalid "$@"; }
g init -q -b main .

echo "scan-data-files.sh — what is a data file"
mkdir -p src test
for f in app.db cache.sqlite-wal .env.bak src/a.ts src/chat.db.test.ts test/allowed.db; do : > "$f"; done
expect_exit 1 "a .db is refused"                 "$SCAN" --paths app.db
expect_exit 1 "a .sqlite-wal is refused"         "$SCAN" --paths cache.sqlite-wal
expect_exit 1 "a .env.bak is refused"            "$SCAN" --paths .env.bak
expect_exit 0 "a .ts passes"                     "$SCAN" --paths src/a.ts
expect_exit 0 "chat.db.test.ts (code ABOUT a db) passes" "$SCAN" --paths src/chat.db.test.ts
expect_exit 1 "an unlisted test .db is refused"  "$SCAN" --paths test/allowed.db
printf '# fixture\ntest/allowed.db\n' > .data-file-allow
expect_exit 0 "a path listed in .data-file-allow passes" "$SCAN" --paths test/allowed.db
expect_exit 1 "the allow is per FILE, not per directory" "$SCAN" --paths app.db test/allowed.db
"$SCAN" --paths app.db 2>"$out/err" >/dev/null
grep -q "git rm --cached -- 'app.db'" "$out/err" && ok "the refusal names the fix" || bad "the refusal names the fix"
rm -f .data-file-allow
# Not in a subshell: a FAIL recorded there would be lost (the mutation pass caught that).
cd "$out"; expect_exit 2 "--paths outside a git work tree is 'cannot check', never clean" "$SCAN" --paths x.db; cd "$dir"

echo "changed-files.sh — which files a push / PR touched"
rm -rf src test app.db cache.sqlite-wal .env.bak
echo base > README.md; : > legacy.db
g add -A; g commit -q -m base; A="$(git rev-parse HEAD)"
: > new.db; echo 1 > code.ts
g add -A; g commit -q -m second; B="$(git rev-parse HEAD)"
g checkout -q -b feat "$A"; : > feat.db; g add -A; g commit -q -m feat; F="$(git rev-parse HEAD)"
g checkout -q -b clean "$A"; echo x > only.ts; g add -A; g commit -q -m clean; C="$(git rev-parse HEAD)"
Z=0000000000000000000000000000000000000000
expect_list "code.ts new.db" "push before..after — the pushed files, not what was already there" "$CHANGED" push "" "" "$A" "$B" main
expect_list "feat.db"        "push of a NEW branch (before=000…) — since the merge-base with main" "$CHANGED" push "" "" "$Z" "$F" main
expect_list "feat.db"        "force-push (before not in the clone) — since the merge-base"         "$CHANGED" push "" "" "1234567890123456789012345678901234567890" "$F" main
expect_list "feat.db"        "pull_request base...head"                                           "$CHANGED" pull_request "$B" "$F" "" "" main
expect_list "README.md legacy.db" "no before and nothing below main — every tracked file, never nothing" "$CHANGED" push "" "" "" "$A" main
expect_exit 2 "a pull request whose head is not in the clone cannot be checked" "$CHANGED" pull_request "$A" "$Z" "" "" main

echo "end to end — data-file-gate.sh, the CI step"
g checkout -q feat;  expect_exit 1 "a new branch with a planted .db is RED" "$step" push "" "" "$Z" "$F" main
g checkout -q clean; expect_exit 0 "the same kind of branch without it is GREEN" "$step" push "" "" "$Z" "$C" main
expect_exit 2 "a range it cannot read is RED (exit 2), never clean" "$step" pull_request "$A" "$Z" "" "" main

[ "$fail" -eq 0 ] && { echo "PASS"; exit 0; }
echo "data-file gate self-test FAILED — this gate must not report any repo clean"; exit 1
