#!/usr/bin/env node
// components-F120.2 — mutation pass for @broberg/test-waits: one mutation per rule in src/index.ts. Each must
// turn its own test red, and no two may produce the same red set. Harness shape from @broberg/mailbox.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// F081.1 — announce the mutated tree, and PROVE the restore took.
import { writeMarker, clearMarker, assertRestored } from "../../../scripts/mutation-marker.mjs";

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"]).toString().trim();
const PKG = join(REPO, "packages", "test-waits");
const SRC = join(PKG, "src", "index.ts");
const original = readFileSync(SRC, "utf8");

// No mutation drops the `Bun.sleep(N)` alternative from FIXED_WAIT: `\bsleep\(\d+\)` already matches inside
// `Bun.sleep(5)`, so that mutant is equivalent (measured 10 Dec 2026). It stays for readability.
const MUTATIONS = [
  { name: "the marker no longer needs a reason", find: "/\\/\\/\\s*fixed-wait:\\s*\\S/", replace: "/\\/\\/\\s*fixed-wait:/", expect: ["a marked one is allowed, but only with a reason"] },
  { name: "an un-awaited unregister is no longer flagged", find: "if (loose.length) report.push(", replace: "if (false) report.push(", expect: ["RED: an un-awaited unregister in a test file"] },
  { name: "the baseline allows one more than recorded", find: "const allowed = baseline[f] ?? 0;", replace: "const allowed = (baseline[f] ?? 0) + 1;", expect: ["RED: a new unmarked fixed wait", "one more is RED"] },
  { name: "a file below its baseline is not reported", find: "if ((counts[f] ?? 0) < n && !opts.write) {", replace: "if (false) {", expect: ["RED: a file below its baseline must lower it"] },
  { name: "--write may raise the baseline", find: "next[f] = Math.min(n, counts[f]!);", replace: "next[f] = Math.max(n, counts[f]!);", expect: ["--write lowers a count to today's, never raises it"] },
  { name: "--write adds files that were not in the baseline", find: "for (const [f, n] of Object.entries(baseline)) if ((counts[f] ?? 0) > 0)", replace: "for (const [f, n] of Object.entries({ ...counts, ...baseline })) if ((counts[f] ?? 0) > 0)", expect: ["--write never ADDS a file"] },
  { name: "a near-empty enumeration is accepted", find: "if (files.length < minFiles) {", replace: "if (false) {", expect: ["RED: a near-empty enumeration"] },
  { name: "excluded files are still read", find: ".filter((f) => !exclude.has(f));", replace: ";", expect: ["an excluded file"] },
  { name: "until() never gives up", find: "if (Date.now() >= deadline) throw", replace: "if (Date.now() >= deadline + 1e9) throw", expect: ["RED: rejects at the bound"] },
  { name: "until() accepts an unbounded wait", find: "if (!(timeoutMs > 0)) throw", replace: "if (false) throw", expect: ["refuses an unbounded wait"] },
];

const backup = mkdtempSync(join(tmpdir(), "testwaitsmut-"));
const safe = join(backup, "index.ts");
copyFileSync(SRC, safe);

let uncaught = 0;
const redSets = [];

// BEFORE the first mutation. Written after it, the marker would leave open the
// exact window it exists to close.
writeMarker({ harness: "@broberg/test-waits test/mutations.mjs", file: SRC });
try {
  for (const m of MUTATIONS) {
    if (!original.includes(m.find)) {
      console.log(`ANCHOR MISSING — ${m.name}\n  the substitution matched nothing, so this mutation was never applied`);
      uncaught++;
      continue;
    }
    const mutated = original.replace(m.find, m.replace);
    if (mutated === original) { console.log(`ANCHOR NO-OP — ${m.name}`); uncaught++; continue; }

    writeFileSync(SRC, mutated);
    let out = "";
    let died = false;
    try {
      execFileSync("pnpm", ["vitest", "run"], { cwd: PKG, stdio: "pipe" });
    } catch (e) {
      out = (e.stdout?.toString() ?? "") + (e.stderr?.toString() ?? "");
      died = true;
    }
    if (!died) {
      console.log(`UNCAUGHT — ${m.name}\n  the suite stayed GREEN with this mutation applied`);
      uncaught++;
      continue;
    }
    // STRIP ANSI FIRST. Under CI vitest keeps colour on (turbo sets FORCE_COLOR),
    // so a failing line arrives as "\u001b[31m×\u001b[39m name" and an anchored
    // /^\s*×/ matches nothing. Measured: this harness reported "2 mutations, 2
    // uncaught" on CI while both mutations had in fact been killed — it could not
    // READ the red it had caused. It failed in the safe direction, which is the
    // only reason it was merely noisy rather than a false all-clear.
    const clean = out.replace(/\u001B\[[0-9;]*m/g, "");
    const red = [...new Set(
      // STRIP THE DURATION (F080.4) — vitest appends "10ms", and the
      // identical-red-set check below compares these strings, so a collision
      // hid behind a millisecond. Measured in @broberg/mail.
      clean.split("\n").filter((l) => /^\s*(×|✕|FAIL)/.test(l)).map((l) => l.trim().replace(/\s+\d+(?:\.\d+)?m?s$/, "")),
    )];

    // "the suite died but I cannot see WHICH test" is a third state, and it must
    // not be reported as "the mutation survived". They are opposite facts.
    if (red.length === 0) {
      console.log(`UNREADABLE — ${m.name}`);
      console.log(`  the suite FAILED (so the mutation was caught) but no failing test line`);
      console.log(`  could be parsed from its output, so this harness cannot say WHICH test`);
      console.log(`  caught it. That is a defect in the harness, not evidence about the code.`);
      console.log(`  last output lines:`);
      clean.split("\n").filter(Boolean).slice(-6).forEach((l) => console.log(`     ${l.trim()}`));
      uncaught++;
      redSets.push(`unreadable:${m.name}`);
      continue;
    }

    const hit = m.expect.every((e) => red.some((l) => l.includes(e)));
    redSets.push(red.join("|"));
    console.log(`${hit ? "killed" : "WRONG RED"} — ${m.name}`);
    red.slice(0, 6).forEach((l) => console.log(`     ${l}`));
    if (!hit) {
      console.log(`     expected all of: ${m.expect.join(" · ")}`);
      uncaught++;
    }
  }
} finally {
  copyFileSync(safe, SRC);
  // The guard. A restore that FAILED is otherwise indistinguishable from one
  // that was not needed — which is how buddy's harness lost a file on
  // 2026-08-14 with a green run to show for it. Does not return on mismatch.
  assertRestored({ harness: "@broberg/test-waits test/mutations.mjs", file: SRC, expected: original });
  rmSync(backup, { recursive: true, force: true });
  clearMarker();
}

const identical = redSets.length !== new Set(redSets).size;
if (identical) console.log("\nWARNING: two mutations produced IDENTICAL red sets — one test may be carrying both");
console.log(`\n${MUTATIONS.length} mutations, ${uncaught} uncaught, ${identical ? 1 : 0} identical red sets`);
process.exit(uncaught === 0 && !identical ? 0 : 1);
