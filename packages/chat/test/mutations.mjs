#!/usr/bin/env node
// F079.15.1 — mutation pass for @broberg/chat's no-persona rule and honesty floor.
// Same harness as packages/legal/test/mutations.mjs: each anchor must apply, the original is
// restored and PROVEN restored, and no two mutations may share a red set.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeMarker, clearMarker, assertRestored } from "../../../scripts/mutation-marker.mjs";

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"]).toString().trim();
const PKG = join(REPO, "packages", "chat");
const CORE = join(PKG, "src", "index.ts");
const TIME = join(PKG, "src", "time.ts");
const FILES = join(PKG, "src", "attachments.ts");
const OFFICE = join(PKG, "src", "office.ts");
const originals = { [CORE]: readFileSync(CORE, "utf8"), [TIME]: readFileSync(TIME, "utf8"), [FILES]: readFileSync(FILES, "utf8"), [OFFICE]: readFileSync(OFFICE, "utf8") };

const MUTATIONS = [
  {
    name: "a closing cell tag with no open cell reads the last value again (security review 2026-W53)",
    file: OFFICE,
    find: "if (!open) return;",
    replace: "",
    expect: ["a closing cell tag with no open cell does nothing"],
  },
  {
    name: "default Aidan — the package names a persona again",
    file: CORE,
    find: 'export const DEFAULT_BOT_NAME = "Assistant";',
    replace: 'export const DEFAULT_BOT_NAME = "Aidan";',
    expect: ["defaults to the neutral", "no marker appears"],
  },
  {
    name: "one persona marker in src",
    file: CORE,
    find: 'export const DEFAULT_BOT_NAME = "Assistant";',
    replace: 'export const DEFAULT_BOT_NAME = "Assistant";\nexport const GREETING = "Henvendelse fra";',
    expect: ["no marker appears"],
  },
  {
    name: "the consumer's prompt can replace the honesty floor",
    file: CORE,
    find: "const system = [corePrompt(name), opts.systemPrompt?.trim()].filter(Boolean).join(\"\\n\\n\");",
    replace: "const system = opts.systemPrompt?.trim() || corePrompt(name);",
    expect: ["the model is told corePrompt, then the consumer's prompt"],
  },
  {
    name: "a window ending at midnight includes the next day (the 5/10 «6. oktober» bug)",
    file: TIME,
    find: 'if ((b[4] ?? "00") === "00" && (b[5] ?? "00") === "00") {',
    replace: "if (false) {",
    expect: ["is ONE day", "the last day included", "a 25-hour day", "a 23-hour day"],
  },
  {
    name: "the clock is read in the server's zone, not the reader's",
    file: TIME,
    find: "const opts: Intl.DateTimeFormatOptions = { timeZone,",
    replace: "const opts: Intl.DateTimeFormatOptions = { timeZone: \"UTC\",",
    expect: ["winter time: 23:30Z", "summer time: 22:30Z"],
  },
  // ---- F079.16, attachments ----
  {
    name: "a file of any size is read",
    file: FILES,
    find: 'if (bytes.byteLength > (opts.maxBytes ?? ATTACHMENT_MAX_BYTES)) return no("too_large");',
    replace: "",
    expect: ["over maxBytes is refused"],
  },
  {
    name: "a zip bomb is unpacked in full",
    file: OFFICE,
    find: "if (size > max) {",
    replace: "if (false) {",
    expect: ["unpacks to more than a document can be"],
  },
  {
    name: "a reader that fails takes the answer with it",
    file: FILES,
    find: 'return no(error instanceof Refused ? error.reason : "unreadable", error);',
    replace: "if (error instanceof Refused) return no(error.reason, error); throw error;",
    expect: ["no function: no_reader"],
  },
  {
    name: "a file can end its own section and speak as the user",
    file: FILES,
    find: "? closed(result.text) +",
    replace: "? result.text +",
    expect: ["neither a file's text nor its name"],
  },
  {
    name: "a Danish CSV from Excel comes out with broken æøå",
    file: FILES,
    find: 'new TextDecoder("windows-1252").decode(b)',
    replace: 'new TextDecoder("utf-8").decode(b)',
    expect: ["UTF-8 with and without"],
  },
  {
    name: "something that only calls itself a PDF is sent to the paid reader",
    file: FILES,
    find: "if (!startsWith(bytes, [0x25, 0x50, 0x44, 0x46]))",
    replace: "if (false)",
    expect: ["only calls itself a PDF"],
  },
  // ---- F079.17, Excel and PowerPoint ----
  {
    name: "a date is given as Excel's serial number",
    file: OFFICE,
    find: 'return day ? (clock ? "datetime" : "date") : clock ? "time" : "number";',
    replace: 'return "number";',
    expect: ["dates in the formats Excel writes"],
  },
  {
    name: "the 1904 date system is ignored (four years off)",
    file: OFFICE,
    find: "(from1904 ? 1462 : n < 60 ? 1 : 0)",
    replace: "(n < 60 ? 1 : 0)",
    expect: ["the first days of 1900, the 1904 system"],
  },
  {
    name: "a sheet is cut without a word",
    file: OFFICE,
    find: "...(missing ? [",
    replace: "...(false ? [",
    expect: ["a long sheet is cut at a whole row"],
  },
  {
    name: "a hidden sheet is not marked",
    file: OFFICE,
    find: '${tab.hidden ? " (hidden in Excel)" : ""}',
    replace: "",
    expect: ["a real file: names, æøå", "a very hidden sheet"],
  },
  {
    name: "the unpack cap counts each part on its own",
    file: OFFICE,
    find: "left -= bytes.byteLength;",
    replace: "",
    expect: ["the cap on unpacking holds for all parts"],
  },
  {
    name: "the first long sheet takes the whole budget",
    file: OFFICE,
    find: "Math.floor(left / (sheets.length - i))",
    replace: "maxChars",
    expect: ["leaves room for the ones after it"],
  },
  {
    name: "a formula without a saved result looks like an empty cell",
    file: OFFICE,
    find: 'if (formula !== null && !hasValue && type !== "str")',
    replace: "if (false)",
    expect: ["formulas show the saved result"],
  },
  {
    name: "a few cells spread over many columns become a grid of millions",
    file: OFFICE,
    find: "if (kept.length * used.size > room.cells)",
    replace: "if (false)",
    expect: ["few cells spread over many columns"],
  },
  {
    name: "one long shared string is counted once, however many cells it stands in",
    file: OFFICE,
    find: "if (rowSize > room.chars)",
    replace: "if (false)",
    expect: ["one long shared string used again"],
  },
  {
    name: "the rows given as data stop where the text stops",
    file: OFFICE,
    find: "if (all || size <= maxChars) {",
    replace: "if (size <= maxChars) {",
    expect: ["sheets: true has every row when the text is cut"],
  },
  {
    name: "slides come in the order they are stored, not shown",
    file: OFFICE,
    find: "  let text = \"\", shown = 0;\n  for (const id of order) {",
    replace: "  let text = \"\", shown = 0;\n  for (const id of [...order].sort((x, y) => (parts.get(x)?.target ?? \"\").localeCompare(parts.get(y)?.target ?? \"\"))) {",
    expect: ["a real file: the order it is shown in"],
  },
];

const backup = mkdtempSync(join(tmpdir(), "chatmut-"));
for (const f of Object.keys(originals)) copyFileSync(f, join(backup, f.split("/").pop()));

let uncaught = 0;
const redSets = [];

// BEFORE the first mutation. Written after it, the marker would leave open the
// exact window it exists to close.
writeMarker({ harness: "@broberg/chat test/mutations.mjs", file: Object.keys(originals).join(", ") });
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
  for (const [f, text] of Object.entries(originals)) assertRestored({ harness: "@broberg/chat test/mutations.mjs", file: f, expected: text });
  rmSync(backup, { recursive: true, force: true });
  clearMarker();
}

const identical = redSets.length !== new Set(redSets).size;
if (identical) console.log("\nWARNING: two mutations produced IDENTICAL red sets — one test may be carrying both");
console.log(`\n${MUTATIONS.length} mutations, ${uncaught} uncaught, ${identical ? 1 : 0} identical red sets`);
process.exit(uncaught === 0 && !identical ? 0 : 1);
