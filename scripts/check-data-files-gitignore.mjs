#!/usr/bin/env node
// F090.13 — secret-gate/data-files.gitignore is a CACHE of
// `scan-data-files.sh --gitignore-block`, committed so cardmem's server can read
// it at a pinned tag without running a shell script. This check makes sure it is
// never a second source: a change to the gate's name list without regenerating
// the file turns CI red.
//
//   node scripts/check-data-files-gitignore.mjs [file]      (default: the committed file)
//   node scripts/check-data-files-gitignore.mjs --self-test

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"]).toString().trim();
const FILE = join(REPO, "secret-gate", "data-files.gitignore");
const REGEN = "bash secret-gate/scan-data-files.sh --gitignore-block > secret-gate/data-files.gitignore";
const generate = () => execFileSync("bash", [join(REPO, "secret-gate", "scan-data-files.sh"), "--gitignore-block"]).toString();

function check(path) {
  const want = generate();
  let got;
  try { got = readFileSync(path, "utf8"); } catch (e) { return { ok: false, msg: `${path} cannot be read (${e.code}) — run: ${REGEN}` }; }
  if (got === want) return { ok: true };
  const a = got.split("\n"), b = want.split("\n");
  let i = 0; while (i < Math.max(a.length, b.length) && a[i] === b[i]) i++;
  return { ok: false, msg: `${path} differs from the gate's own list at line ${i + 1}: file «${a[i] ?? "<end>"}» vs generated «${b[i] ?? "<end>"}» — run: ${REGEN}` };
}

if (process.argv[2] === "--self-test") {
  const dir = mkdtempSync(join(tmpdir(), "f090-13-"));
  let fail = 0;
  const expect = (label, path, want) => {
    const r = spawnSync(process.execPath, [process.argv[1], path], { encoding: "utf8" });
    const ok = r.status === want; if (!ok) fail++;
    console.log(`  ${ok ? "ok  " : "FAIL"} ${label} (exit ${r.status}, want ${want})`);
  };
  try {
    const good = generate();
    writeFileSync(join(dir, "same"), good);
    writeFileSync(join(dir, "dropped"), good.replace("*.db\n", ""));
    writeFileSync(join(dir, "added"), good.replace("*.dump\n", "*.dump\n*.log\n"));
    expect("an exact copy passes", join(dir, "same"), 0);
    expect("a line removed is red", join(dir, "dropped"), 1);
    expect("a line added is red", join(dir, "added"), 1);
    expect("a missing file is red", join(dir, "missing"), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  if (fail) { console.log("::error::check-data-files-gitignore self-test failed"); process.exit(1); }
  console.log("check-data-files-gitignore self-test: PASS");
  process.exit(0);
}

const r = check(process.argv[2] ?? FILE);
if (!r.ok) { console.log(`::error::${r.msg}`); process.exit(1); }
console.log("✓ secret-gate/data-files.gitignore matches scan-data-files.sh --gitignore-block");
