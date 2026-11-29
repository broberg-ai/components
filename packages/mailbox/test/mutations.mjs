#!/usr/bin/env node
// components-F114.1 — mutation pass for @broberg/mailbox: ONE mutation per contract
// rule (R1–R16) in the in-memory reference provider. Each must turn its own rule red,
// and no two may produce the same red set — otherwise one test carries two rules.
// Harness shape from @broberg/seal (copy, marker, proven restore).

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// F081.1 — announce the mutated tree, and PROVE the restore took.
import { writeMarker, clearMarker, assertRestored } from "../../../scripts/mutation-marker.mjs";

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"]).toString().trim();
const PKG = join(REPO, "packages", "mailbox");
const SRC = join(PKG, "src", "memory.ts");
const original = readFileSync(SRC, "utf8");

const MUTATIONS = [
  {
    name: "R1 broken in the memory provider",
    find: "const changes: Change[] = slice.map(",
    replace: "const changes: Change[] = slice.slice(1).map(",
    expect: ["R1 "],
  },
  {
    name: "R2 broken in the memory provider",
    find: "const pending = log.filter((l) => l.seq > at);",
    replace: "const pending = log.filter((l) => l.seq >= at);",
    expect: ["R2 "],
  },
  {
    name: "R3 broken in the memory provider",
    find: "const last = page.length ? page[page.length - 1]!.seq : at;",
    replace: "const last = page.length ? page[page.length - 1]!.seq : at;\n      floor = Math.max(floor, last);",
    expect: ["R3 "],
  },
  {
    name: "R4 broken in the memory provider",
    find: "cursor: more ? `full:${epoch}:${from + pageSize}:${startSeq}` : `inc:${epoch}:${startSeq}` };",
    replace: "cursor: more ? `full:${epoch}:${from + pageSize}:${startSeq}` : `inc:${epoch}:${seq}` };",
    expect: ["R4 "],
  },
  {
    name: "R5 broken in the memory provider",
    find: "deleteOnServer: (id) => { if (messages.delete(id)) record({ kind: 'remove', id }); },",
    replace: "deleteOnServer: (id) => { messages.delete(id); },",
    expect: ["R5 "],
  },
  {
    name: "R6 broken in the memory provider",
    find: "if (kind !== 'inc' || Number(e) !== epoch || at < floor) {",
    replace: "if (kind !== 'inc') {",
    expect: ["R6 "],
  },
  {
    name: "R7 broken in the memory provider",
    find: "{ ...meta(m), text: null, html: null }",
    replace: "{ ...meta(m), text: m.text, html: null }",
    expect: ["R7 "],
  },
  {
    name: "R8 broken in the memory provider",
    find: "if (!m) return { id: o.id, op: o.op, status: 'not_found', reason: 'Message no longer exists.' };",
    replace: "if (!m) throw new MailProviderError('not_found', 'gone');",
    expect: ["R8 "],
  },
  {
    name: "R9 broken in the memory provider",
    find: "        touch(m);\n        return { id: o.id, op: o.op, status: 'ok' };",
    replace: "        return { id: o.id, op: o.op, status: 'ok' };",
    expect: ["R9 "],
  },
  {
    name: "R10 broken in the memory provider",
    find: "setLabels(m, mode === 'folder' ? [LABELS.archive] : m.labels.filter((l) => l !== LABELS.inbox)); break;",
    replace: "break;",
    expect: ["R10 "],
  },
  {
    name: "R11 broken in the memory provider",
    find: "inReplyTo: parent?.rfcMessageId ?? null,",
    replace: "inReplyTo: null,",
    expect: ["R11 "],
  },
  {
    name: "R12 broken in the memory provider",
    find: "if (d.replyTo && !parent) throw new MailProviderError('not_found', `Cannot reply: message ${d.replyTo} no longer exists.`);",
    replace: "",
    expect: ["R12 "],
  },
  {
    name: "R13 broken in the memory provider",
    find: "      if (existing) {",
    replace: "      if (false) {",
    expect: ["R13 "],
  },
  {
    name: "R14 broken in the memory provider",
    find: "return async () => { watchers.delete(onWake); };",
    replace: "return async () => {};",
    expect: ["R14 "],
  },
  {
    name: "R15 broken in the memory provider",
    find: "if (revoked) throw new MailProviderError('auth_revoked', 'Access was revoked; reconnect the account.');",
    replace: "if (revoked) throw new MailProviderError('transient', 'Access was revoked; reconnect the account.');",
    expect: ["R15 "],
  },
  {
    name: "R16 broken in the memory provider",
    find: "throw new MailProviderError('rate_limited', 'Too many requests.', { retryAfterMs: ms });",
    replace: "throw new MailProviderError('rate_limited', 'Too many requests.');",
    expect: ["R16 "],
  },
];

const backup = mkdtempSync(join(tmpdir(), "mailboxmut-"));
const safe = join(backup, "memory.ts");
copyFileSync(SRC, safe);

let uncaught = 0;
const redSets = [];

// BEFORE the first mutation. Written after it, the marker would leave open the
// exact window it exists to close.
writeMarker({ harness: "@broberg/mailbox test/mutations.mjs", file: SRC });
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
  assertRestored({ harness: "@broberg/mailbox test/mutations.mjs", file: SRC, expected: original });
  rmSync(backup, { recursive: true, force: true });
  clearMarker();
}

const identical = redSets.length !== new Set(redSets).size;
if (identical) console.log("\nWARNING: two mutations produced IDENTICAL red sets — one test may be carrying both");
console.log(`\n${MUTATIONS.length} mutations, ${uncaught} uncaught, ${identical ? 1 : 0} identical red sets`);
process.exit(uncaught === 0 && !identical ? 0 : 1);
