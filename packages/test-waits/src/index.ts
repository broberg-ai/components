// @broberg/test-waits — no test waits on the clock (components-F120.2).
//
// Ported from cardmem's deploy gate (scripts/ci/test-waits.ts, cardmem-F485.17, 9 Dec 2026): a test that
// starts background work, sleeps a fixed N ms and then asserts is green on a fast machine and red on a busy
// one, with the same code. On 9 Dec that stopped four cardmem deploy trains on CIrkus runners. This gate
// refuses a NEW unmarked fixed wait in any test file. Rules: the fleet's test-runbook skill.
//
// A fixed wait passes only with `// fixed-wait: <reason>` on its line — for the two waits that are right:
// a 0 ms flush, or a negative wait proving NOTHING happens within N ms. Everything else waits for its
// CONDITION, bounded — `until()` below — so it still fails when the thing never happens.
//
// Existing sites live in a baseline (file -> count) that may only SHRINK: a file may not gain an unmarked
// wait, and a file that drops below its baseline must lower it in the same change.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A fixed wait: a timer or sleep given a literal number of milliseconds. */
export const FIXED_WAIT =
  /setTimeout\(\s*[A-Za-z_$][\w$]*\s*,\s*\d+\s*\)|\b(?:later|sleep|wait|delay|pause)\(\s*\d+\s*\)|Bun\.sleep(?:Sync)?\(\s*\d+\s*\)/;

/** The marker that makes a fixed wait deliberate. It must carry a reason. */
export const MARKER = /\/\/\s*fixed-wait:\s*\S/;

/** Unmarked fixed waits in one file's source, as 1-based line numbers. */
export function unmarkedWaits(src: string): number[] {
  const out: number[] = [];
  src.split("\n").forEach((line, i) => {
    if (FIXED_WAIT.test(line) && !MARKER.test(line)) out.push(i + 1);
  });
  return out;
}

/**
 * Lines where GlobalRegistrator.unregister() is fired without being awaited. An un-awaited unregister
 * restores the real globals (fetch, window, document) in the middle of the NEXT file — the real cause of a
 * flake cardmem hunted for hours on 9 Dec (7b4c9bb7c). It is always awaited.
 */
export function unawaitedUnregister(src: string): number[] {
  const out: number[] = [];
  src.split("\n").forEach((line, i) => {
    if (/\bvoid\s+GlobalRegistrator\.unregister\(/.test(line)) out.push(i + 1);
  });
  return out;
}

export interface UntilOptions {
  /** How often the condition is polled, in ms. Default 10. */
  interval?: number;
  /** Text for the error when the bound is reached. */
  message?: string;
}

/**
 * Wait for a CONDITION, bounded: resolves as soon as `cond()` is truthy (it may be async), and rejects
 * once `timeoutMs` has passed without it — so a bug still fails the test instead of hanging it.
 *
 *   await until(() => store.synced, 3000);
 */
export async function until(cond: () => unknown, timeoutMs: number, opts: UntilOptions = {}): Promise<void> {
  if (!(timeoutMs > 0)) throw new RangeError("until(): timeoutMs must be a positive number — an unbounded wait turns a bug into a hang");
  const interval = opts.interval ?? 10;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await cond()) return;
    if (Date.now() >= deadline) throw new Error(opts.message ?? `until(): condition not met within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, interval)); // fixed-wait: the poll interval of the bounded wait itself
  }
}

export interface CheckOptions {
  /** Repo root (a git checkout). */
  root: string;
  /** Baseline JSON path, relative to root. Default `test-waits-baseline.json`. */
  baseline?: string;
  /** Rewrite the baseline to today's counts — it only ever LOWERS. */
  write?: boolean;
  /** git pathspecs of test files. Default *.test.{ts,tsx,js,jsx,mjs,cjs}. */
  patterns?: string[];
  /** Files skipped (e.g. a gate's own test that quotes waits as data). Repo-relative. */
  exclude?: string[];
  /** Fail when fewer test files than this are found — a near-empty list is a broken enumeration, not a clean repo. Default 1. */
  minFiles?: number;
}

export interface CheckResult {
  ok: boolean;
  report: string[];
  /** Unmarked fixed waits found across all files. */
  total: number;
  /** Test files that were read. */
  files: number;
}

export const DEFAULT_PATTERNS = ["*.test.ts", "*.test.tsx", "*.test.js", "*.test.jsx", "*.test.mjs", "*.test.cjs"];

function testFiles(root: string, patterns: string[]): string[] {
  const out = execFileSync("git", ["ls-files", "--", ...patterns], { cwd: root, encoding: "utf8" });
  return out.split("\n").filter(Boolean);
}

/** No baseline file = nothing grandfathered. Read directly (no existsSync first — a check-then-use race, CodeQL js/file-system-race); any error other than «not there» is thrown. */
function readBaseline(path: string): Record<string, number> {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
  return JSON.parse(raw) as Record<string, number>;
}

export function checkTestWaits(opts: CheckOptions): CheckResult {
  const root = opts.root;
  const baselinePath = join(root, opts.baseline ?? "test-waits-baseline.json");
  const exclude = new Set(opts.exclude ?? []);
  const minFiles = opts.minFiles ?? 1;
  const baseline = readBaseline(baselinePath);
  const files = testFiles(root, opts.patterns ?? DEFAULT_PATTERNS).filter((f) => !exclude.has(f));
  const report: string[] = [];
  if (files.length < minFiles) {
    report.push(`enumerated only ${files.length} test file(s) — expected at least ${minFiles}. A near-empty list is a broken enumeration, not a clean repo.`);
    return { ok: false, report, total: 0, files: files.length };
  }
  const counts: Record<string, number> = {};
  let total = 0;
  for (const f of files) {
    const src = readFileSync(join(root, f), "utf8");
    const loose = unawaitedUnregister(src);
    if (loose.length) report.push(`${f}: GlobalRegistrator.unregister() not awaited — lines ${loose.join(", ")}. Use afterAll(async () => { await GlobalRegistrator.unregister(); })`);
    const lines = unmarkedWaits(src);
    if (!lines.length) continue;
    counts[f] = lines.length;
    total += lines.length;
    const allowed = baseline[f] ?? 0;
    if (lines.length > allowed) {
      report.push(
        `${f}: ${lines.length} fixed wait(s), ${allowed} allowed — lines ${lines.join(", ")}.\n` +
          `  Wait for the CONDITION instead (bounded, e.g. await until(() => done(), 3000)), or, if the fixed\n` +
          `  wait is right (a 0 ms flush, or proving that NOTHING happens), mark it: // fixed-wait: <reason>`,
      );
    }
  }
  for (const [f, n] of Object.entries(baseline)) {
    if ((counts[f] ?? 0) < n && !opts.write) {
      report.push(`${f}: baseline says ${n}, the file now has ${counts[f] ?? 0} — lower it: test-waits --write`);
    }
  }
  if (opts.write) {
    // Only ever lowers: a file not in the baseline is never added by --write.
    const next: Record<string, number> = {};
    for (const [f, n] of Object.entries(baseline)) if ((counts[f] ?? 0) > 0) next[f] = Math.min(n, counts[f]!);
    writeFileSync(baselinePath, JSON.stringify(next, null, 2) + "\n");
  }
  return { ok: report.length === 0, report, total, files: files.length };
}
