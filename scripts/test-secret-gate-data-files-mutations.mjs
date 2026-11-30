#!/usr/bin/env node
// F090.11 + F090.12 — mutation pass for the data-file gate (secret-gate/*.sh).
//
// Each mutation is applied to a COPY of secret-gate/ in a temp dir and the
// self-test is run against that copy. The real scripts are never written to, so
// an interrupted run cannot leave a mutant behind.
//
// Every mutation asserts its ANCHOR applied: a substitution that matched nothing
// reads exactly like a surviving mutant.

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"]).toString().trim();
const GATE = join(REPO, "secret-gate");

const MUTATIONS = [
  { name: "the predicate never fires (every path passes)", file: "scan-data-files.sh",
    find: `  [ -n "$k" ] || continue\n`, replace: `  continue\n` },
  { name: ".data-file-allow is ignored (a listed fixture is refused)", file: "scan-data-files.sh",
    find: `  [ -f "$ROOT/.data-file-allow" ] || return 1\n`, replace: `  return 1\n` },
  { name: "--paths outside a work tree passes again (the pre-F090.11 behaviour)", file: "scan-data-files.sh",
    find: `{ [ "\${1:-}" = "--paths" ] && exit 2; exit 0; }`, replace: `exit 0` },
  { name: "changed-files reports no changed files", file: "changed-files.sh",
    find: `changed() { git diff --name-only --diff-filter=ACMR -z "$1" --; }`, replace: `changed() { :; }` },
  { name: "a new branch diffs against nothing instead of the merge-base", file: "changed-files.sh",
    find: `  changed "$mb..$target"\n`, replace: `  changed "$target..$target"\n` },
  { name: "the CI step swallows 'cannot tell what changed'", file: "data-file-gate.sh",
    find: `"$here/changed-files.sh" "$@" > "$list" || exit 2`, replace: `"$here/changed-files.sh" "$@" > "$list" || exit 0` },
  // F090.12 — the generated .gitignore block
  { name: "a pattern is dropped from the printed block", file: "scan-data-files.sh",
    find: `  for r in "\${NAME_RULES[@]}"; do echo "\${r%%|*}"; done\n`,
    replace: `  for r in "\${NAME_RULES[@]}"; do [ "\${r%%|*}" = "*.db" ] || echo "\${r%%|*}"; done\n` },
  { name: "the ! lines for code about a db are dropped", file: "scan-data-files.sh",
    find: `do echo "!*.$s.$e"; echo "!*.$s.*.$e"; done; done`, replace: `do :; done; done` },
  { name: "the block prints a pattern the gate does not refuse", file: "scan-data-files.sh",
    find: `  echo "# Source files ABOUT a database`, replace: `  echo "*.log"\n  echo "# Source files ABOUT a database` },
];

let uncaught = 0;
const redSets = new Map();
for (const m of MUTATIONS) {
  const dir = mkdtempSync(join(tmpdir(), "f090-11-mut-"));
  try {
    cpSync(GATE, dir, { recursive: true });
    const f = join(dir, m.file);
    const src = readFileSync(f, "utf8");
    if (!src.includes(m.find)) throw new Error(`ANCHOR NOT FOUND for «${m.name}» in ${m.file} — the mutation would be a no-op`);
    writeFileSync(f, src.replace(m.find, m.replace));
    const r = spawnSync("bash", [join(dir, "selftest-data-files.sh"), dir], { encoding: "utf8" });
    const fails = (r.stdout || "").split("\n").filter((l) => l.includes("FAIL ")).map((l) => l.trim());
    if (r.status === 0) { uncaught++; console.log(`  UNCAUGHT  ${m.name}`); continue; }
    console.log(`  killed    ${m.name}`);
    for (const l of fails) console.log(`     ${l}`);
    const key = fails.join("|");
    if (redSets.has(key)) console.log(`     (same red set as «${redSets.get(key)}»)`);
    else redSets.set(key, m.name);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log(`\n${MUTATIONS.length} mutations, ${uncaught} uncaught`);
if (uncaught) { console.log(`::error::${uncaught} mutation(s) of the data-file gate went unnoticed by its self-test`); process.exit(1); }
