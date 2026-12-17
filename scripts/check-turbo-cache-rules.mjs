#!/usr/bin/env node
// F080.8 — the rules that make the Turbo remote cache safe in a PUBLIC repo, checked on every push.
//
//   1. turbo.json: the test task is "cache": false — a gate test is never replayed from a cache
//      (D-e02cfb; the owner's rule with the yes: no cached test result on a release/deploy gate).
//   2. turbo.json: remoteCache.signature is true — an unsigned artefact is never accepted.
//   3. test.yml: every job that sets TURBO_TOKEN gives a TAG run no token and TURBO_CACHE
//      local only — the publish gate reaches test.yml via workflow_call on a tag push.
//   4. test.yml: the WRITE token is only used on a push to refs/heads/main.
//   5. No workflow triggered by pull_request_target or issue_comment (a stranger's trigger
//      WITH secrets) references any TURBO_ secret.
//
//   node scripts/check-turbo-cache-rules.mjs [--root <dir>]   exit 0 ok · 1 a rule is broken · 2 cannot read
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const i = process.argv.indexOf("--root");
const ROOT = i > 0 ? process.argv[i + 1] : new URL("../", import.meta.url).pathname;

export function check(root) {
  const problems = [];
  const turboPath = join(root, "turbo.json");
  const testYml = join(root, ".github/workflows/test.yml");
  if (!existsSync(turboPath) || !existsSync(testYml)) return { unreadable: `turbo.json or test.yml missing under ${root}` };

  const turbo = JSON.parse(readFileSync(turboPath, "utf8"));
  if (turbo.tasks?.test?.cache !== false) problems.push('turbo.json: tasks.test.cache must be false (a gate test is never replayed)');
  if (turbo.remoteCache?.signature !== true) problems.push("turbo.json: remoteCache.signature must be true");

  const yml = readFileSync(testYml, "utf8");
  const tokenLines = yml.split("\n").filter((l) => /^\s*TURBO_TOKEN:/.test(l));
  const cacheLines = yml.split("\n").filter((l) => /^\s*TURBO_CACHE:/.test(l));
  if (tokenLines.length === 0) problems.push("test.yml: no job sets TURBO_TOKEN (the cache is not wired — or this check is stale)");
  if (tokenLines.length !== cacheLines.length) problems.push(`test.yml: ${tokenLines.length} TURBO_TOKEN line(s) but ${cacheLines.length} TURBO_CACHE line(s)`);
  for (const l of tokenLines) {
    if (!/!startsWith\(github\.ref, 'refs\/tags\/'\)/.test(l)) problems.push(`test.yml: a TURBO_TOKEN does not withhold the token on a tag run: ${l.trim()}`);
    if (/TURBO_TOKEN_WRITE/.test(l) && !/github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && secrets\.TURBO_TOKEN_WRITE/.test(l)) {
      problems.push(`test.yml: the WRITE token is not limited to a push to main: ${l.trim()}`);
    }
  }
  for (const l of cacheLines) {
    if (!/startsWith\(github\.ref, 'refs\/tags\/'\) && 'local:rw'/.test(l)) problems.push(`test.yml: a TURBO_CACHE does not force local-only on a tag run: ${l.trim()}`);
  }

  const wfDir = join(root, ".github/workflows");
  for (const f of readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))) {
    const text = readFileSync(join(wfDir, f), "utf8");
    if (/^\s*(pull_request_target|issue_comment)\s*:/m.test(text) && /TURBO_/.test(text)) {
      problems.push(`${f}: a pull_request_target/issue_comment workflow references TURBO_ secrets`);
    }
  }
  return { problems };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = check(ROOT);
  if (r.unreadable) {
    console.error(`cannot check: ${r.unreadable}`);
    process.exit(2);
  }
  if (r.problems.length) {
    for (const p of r.problems) console.error(`  ✗ ${p}`);
    process.exit(1);
  }
  console.log("turbo cache rules: test never cached, signed artefacts, tag runs local-only, write token main-only, no secrets on stranger triggers");
}
