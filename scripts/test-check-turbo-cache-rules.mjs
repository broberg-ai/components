#!/usr/bin/env node
// F080.8 — every rule in check-turbo-cache-rules.mjs goes RED on its own mutation of the REAL files.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check } from "./check-turbo-cache-rules.mjs";

const ROOT = new URL("../", import.meta.url).pathname;
const turbo = readFileSync(join(ROOT, "turbo.json"), "utf8");
const testYml = readFileSync(join(ROOT, ".github/workflows/test.yml"), "utf8");

function tree(turboText, ymlText, extra = {}) {
  const d = mkdtempSync(join(tmpdir(), "turbo-rules-"));
  mkdirSync(join(d, ".github/workflows"), { recursive: true });
  writeFileSync(join(d, "turbo.json"), turboText);
  writeFileSync(join(d, ".github/workflows/test.yml"), ymlText);
  for (const [name, text] of Object.entries(extra)) writeFileSync(join(d, ".github/workflows", name), text);
  return d;
}

let failed = 0;
function expect(name, root, wantRed, mustMention) {
  const r = check(root);
  const red = !!r.unreadable || r.problems.length > 0;
  const text = r.unreadable ?? r.problems.join("\n");
  const ok = red === wantRed && (!mustMention || mustMention.test(text));
  console.log(`  ${ok ? "✓" : "✗"} ${name}${ok ? "" : `\n      got ${red ? "RED" : "green"}: ${text}`}`);
  if (!ok) failed++;
}

const t = JSON.parse(turbo);
const noCacheOff = structuredClone(t); delete noCacheOff.tasks.test.cache;
const cacheOn = structuredClone(t); cacheOn.tasks.test.cache = true;
const unsigned = structuredClone(t); unsigned.remoteCache.signature = false;

expect("the real repo is green", ROOT, false);
expect("test cache removed → RED", tree(JSON.stringify(noCacheOff), testYml), true, /tasks\.test\.cache/);
expect("test cache true → RED", tree(JSON.stringify(cacheOn), testYml), true, /tasks\.test\.cache/);
expect("signature off → RED", tree(JSON.stringify(unsigned), testYml), true, /signature/);
expect("tag run gets a token → RED", tree(turbo, testYml.replaceAll("!startsWith(github.ref, 'refs/tags/') && ", "")), true, /withhold the token/);
expect("tag run may read remote → RED", tree(turbo, testYml.replaceAll("startsWith(github.ref, 'refs/tags/') && 'local:rw' || ", "")), true, /local-only/);
expect("write token on any push → RED", tree(turbo, testYml.replaceAll("github.event_name == 'push' && github.ref == 'refs/heads/main' && secrets.TURBO_TOKEN_WRITE", "github.event_name == 'push' && secrets.TURBO_TOKEN_WRITE")), true, /WRITE token/);
expect("cache wiring removed → RED", tree(turbo, testYml.split("\n").filter((l) => !/TURBO_/.test(l)).join("\n")), true, /no job sets TURBO_TOKEN/);
expect("pull_request_target with TURBO_ secrets → RED", tree(turbo, testYml, { "evil.yml": "on:\n  pull_request_target:\njobs:\n  x:\n    env:\n      T: ${{ secrets.TURBO_TOKEN_WRITE }}\n" }), true, /pull_request_target/);
expect("pull_request_target WITHOUT TURBO_ stays green", tree(turbo, testYml, { "ok.yml": "on:\n  pull_request_target:\njobs:\n  x:\n    runs-on: ubuntu-latest\n" }), false);

if (failed) { console.error(`\n${failed} case(s) failed`); process.exit(1); }
console.log("\nall green");
