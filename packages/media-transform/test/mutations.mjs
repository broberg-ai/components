#!/usr/bin/env node
// F042.6, F042.7 — mutation pass for the heif-convert decoder and the limits in @broberg/media-transform. Every one of these is
// caught by the stand-in tests, so it holds on a machine without heif-convert too.
// Same harness as packages/chat/test/mutations.mjs: each anchor must apply, the original is restored and
// PROVEN restored, and no two mutations may share a red set.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeMarker, clearMarker, assertRestored } from "../../../scripts/mutation-marker.mjs";

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"]).toString().trim();
const PKG = join(REPO, "packages", "media-transform");
const HEIF = join(PKG, "src", "heif-convert.ts");
const TRANSFORM = join(PKG, "src", "transform.ts");
const LIMITS = join(PKG, "src", "limits.ts");
const originals = { [LIMITS]: readFileSync(LIMITS, "utf8"), [HEIF]: readFileSync(HEIF, "utf8"), [TRANSFORM]: readFileSync(TRANSFORM, "utf8") };

const MUTATIONS = [
  { name: "a Photoshop file is read without being asked for (F042.7)", file: LIMITS, find: 'allow("psd");', replace: "", expect: ["Photoshop and SVG are refused"] },
  { name: "a Photoshop file's size is not read from its header", file: LIMITS, find: "if (buf.length >= 22) checkSize(", replace: "if (false) checkSize(", expect: ["over the default"] },
  { name: "a HEIC over the limit is unpacked before it is refused", file: LIMITS, find: "checkSize(meta.width, meta.height, maxPixels);", replace: "", expect: ["refused without starting the program"] },
  { name: "a HEIC is believed about its own size", file: TRANSFORM, find: 'if ("width" in meta) checkSize(meta.width, meta.height, maxPixels);', replace: "", expect: ["unpacks to more than its header said"] },
  { name: "one failed picture stops every one after it", file: LIMITS, find: "queue = mine.catch(() => undefined);", replace: "queue = mine; mine.catch(() => undefined);", expect: ["the next starts when the one before is done"] },
  {
    name: "the tag heif-convert leaves behind turns the picture a second time",
    file: HEIF,
    find: "return withoutExif(jpeg);",
    replace: "return jpeg;",
    expect: ["turned once, not twice"],
  },
  {
    name: "all photos are decoded at once",
    file: HEIF,
    find: "const job = queue.then(() => decode(heic, timeoutMs));",
    replace: "const job = decode(heic, timeoutMs);",
    expect: ["one photo at a time"],
  },
  {
    name: "a failure falls back to the built-in decoder without a word (the outage again)",
    file: TRANSFORM,
    find: "? await heifConvert(buf, heicTimeoutMs)",
    replace: '? await heifConvert(buf, heicTimeoutMs).catch(async () => Buffer.from(await convert({ buffer: buf, format: "JPEG", quality: 0.92 })))',
    expect: ["fails: says why", "over the time limit", "not installed"],
  },
  {
    name: "one failed photo stops every photo after it",
    file: HEIF,
    find: "queue = job.catch(() => undefined);",
    replace: "queue = job; job.catch(() => undefined);",
    expect: ["the photo after a failed one"],
  },
  {
    name: "the photo is left in the temporary folder",
    file: HEIF,
    find: "await rm(dir, { recursive: true, force: true });",
    replace: "",
    expect: ["turned once, not twice", "over the time limit"],
  },
  {
    name: "a photo that never finishes is waited for",
    file: HEIF,
    find: "timeout: timeoutMs, ",
    replace: "",
    expect: ["over the time limit"],
  },
];

const backup = mkdtempSync(join(tmpdir(), "mtmut-"));
for (const f of Object.keys(originals)) copyFileSync(f, join(backup, f.split("/").pop()));

let uncaught = 0;
const redSets = [];

// BEFORE the first mutation. Written after it, the marker would leave open the
// exact window it exists to close.
writeMarker({ harness: "@broberg/media-transform test/mutations.mjs", file: Object.keys(originals).join(", ") });
try {
  for (const m of MUTATIONS) {
    for (const [f, text] of Object.entries(originals)) writeFileSync(f, text);
    const original = originals[m.file];
    if (!original.includes(m.find)) {
      console.log(`ANCHOR MISSING — ${m.name}\n  the substitution matched nothing, so this mutation was never applied`);
      uncaught++;
      continue;
    }
    const mutated = original.replace(m.find, m.replace);
    if (mutated === original) { console.log(`ANCHOR NO-OP — ${m.name}`); uncaught++; continue; }

    writeFileSync(m.file, mutated);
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
  for (const f of Object.keys(originals)) copyFileSync(join(backup, f.split("/").pop()), f);
  // The guard. A restore that FAILED is otherwise indistinguishable from one
  // that was not needed — which is how buddy's harness lost a file on
  // 2026-08-14 with a green run to show for it. Does not return on mismatch.
  for (const [f, text] of Object.entries(originals)) assertRestored({ harness: "@broberg/media-transform test/mutations.mjs", file: f, expected: text });
  rmSync(backup, { recursive: true, force: true });
  clearMarker();
}

const identical = redSets.length !== new Set(redSets).size;
if (identical) console.log("\nWARNING: two mutations produced IDENTICAL red sets — one test may be carrying both");
console.log(`\n${MUTATIONS.length} mutations, ${uncaught} uncaught, ${identical ? 1 : 0} identical red sets`);
process.exit(uncaught === 0 && !identical ? 0 : 1);
