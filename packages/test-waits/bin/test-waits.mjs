#!/usr/bin/env node
// Thin CLI over checkTestWaits: parse flags, print the report, set the exit code. The judgement lives in
// the library so a repo can also call it from its own test suite and get the same verdict.
//
//   test-waits [--write] [--baseline <file>] [--min-files <n>] [--exclude <file>]… [--pattern <glob>]…
//
// Run from the repo root. Exit 0 = no new unmarked fixed wait; 1 = a violation (or a broken enumeration);
// 2 = bad usage. An unknown flag is an error, never ignored.
import { checkTestWaits } from "../dist/index.js";

const argv = process.argv.slice(2);
const opts = { root: process.cwd(), exclude: [], patterns: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const val = () => {
    const v = argv[++i];
    if (v === undefined || v.startsWith("--")) usage(`${a} needs a value`);
    return v;
  };
  if (a === "--write") opts.write = true;
  else if (a === "--baseline") opts.baseline = val();
  else if (a === "--min-files") {
    const n = Number(val());
    if (!Number.isInteger(n) || n < 1) usage("--min-files needs a whole number >= 1");
    opts.minFiles = n;
  } else if (a === "--exclude") opts.exclude.push(val());
  else if (a === "--pattern") opts.patterns.push(val());
  else if (a === "-h" || a === "--help") { help(console.log); process.exit(0); }
  else usage(`unknown option ${a}`);
}
if (!opts.patterns.length) delete opts.patterns;

function help(out) {
  out("test-waits — refuses a NEW unmarked fixed wait (setTimeout/sleep with a literal ms) in a test file.");
  out("  --write            lower the baseline to today's counts (it never grows)");
  out("  --baseline <file>  baseline JSON, repo-relative (default test-waits-baseline.json)");
  out("  --min-files <n>    fail if fewer test files are found (default 1)");
  out("  --exclude <file>   skip a file (repeatable), e.g. a gate's own test");
  out("  --pattern <glob>   git pathspec for test files (repeatable; default *.test.{ts,tsx,js,jsx,mjs,cjs})");
  out("A right fixed wait (0 ms flush, or proving nothing happens) is marked: // fixed-wait: <reason>");
}
function usage(msg) {
  console.error(`test-waits: ${msg}`);
  help(console.error);
  process.exit(2);
}

let r;
try {
  r = checkTestWaits(opts);
} catch (e) {
  console.error(`test-waits: could not check — ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
for (const line of r.report) console.error(line);
console.log(`test-waits: ${r.files} test file(s), ${r.total} unmarked fixed wait(s) in the baseline${r.ok ? " — OK" : ""}`);
process.exit(r.ok || opts.write ? 0 : 1);
