// components-F120.2 — every rule red AND green, against a real git checkout in a temp dir (the CLI reads
// `git ls-files`, so a fake file list would prove nothing about enumeration).
import { afterEach, describe, expect, test } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkTestWaits, unawaitedUnregister, unmarkedWaits, until } from "../src/index";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "test-waits.mjs");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function repo(files: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), "test-waits-"));
  dirs.push(d);
  execFileSync("git", ["init", "-q"], { cwd: d });
  for (const [f, src] of Object.entries(files)) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    writeFileSync(join(d, f), src);
  }
  execFileSync("git", ["add", "-A"], { cwd: d });
  return d;
}
const cli = (cwd: string, ...args: string[]) => spawnSync("node", [CLI, ...args], { cwd, encoding: "utf8" });

describe("which lines are fixed waits", () => {
  test("a literal-ms timer or sleep is a fixed wait", () => {
    expect(unmarkedWaits("await new Promise((r) => setTimeout(r, 50));")).toEqual([1]);
    expect(unmarkedWaits("await sleep(200);\nawait Bun.sleep(5);\nawait delay(10);")).toEqual([1, 2, 3]);
  });
  test("a marked one is allowed, but only with a reason", () => {
    expect(unmarkedWaits("await sleep(0); // fixed-wait: flush")).toEqual([]);
    expect(unmarkedWaits("await sleep(0); // fixed-wait:")).toEqual([1]);
  });
  test("a wait on a condition or a variable is not a fixed wait", () => {
    expect(unmarkedWaits("await until(() => done(), 3000);\nsetTimeout(r, ms);")).toEqual([]);
  });
  test("an un-awaited GlobalRegistrator.unregister is named, an awaited one is not", () => {
    expect(unawaitedUnregister("afterAll(() => { void GlobalRegistrator.unregister(); });")).toEqual([1]);
    expect(unawaitedUnregister("afterAll(async () => { await GlobalRegistrator.unregister(); });")).toEqual([]);
  });
});

describe("the gate on a repo", () => {
  test("RED: a new unmarked fixed wait in a test file — named by file and line", () => {
    const d = repo({ "a.test.ts": "test('x', async () => {\n  await sleep(50);\n});\n" });
    const r = checkTestWaits({ root: d });
    expect(r.ok).toBe(false);
    expect(r.report.join("\n")).toMatch(/a\.test\.ts: 1 fixed wait\(s\), 0 allowed — lines 2/);
    expect(cli(d).status).toBe(1);
  });
  test("GREEN: the same wait marked with a reason", () => {
    const d = repo({ "a.test.ts": "await sleep(200); // fixed-wait: proves no second call\n" });
    expect(checkTestWaits({ root: d }).ok).toBe(true);
    expect(cli(d).status).toBe(0);
  });
  test("GREEN: waiting for the condition with until()", () => {
    const d = repo({ "a.test.ts": "await until(() => store.synced, 3000);\n" });
    expect(checkTestWaits({ root: d }).ok).toBe(true);
  });
  test("RED: an un-awaited unregister in a test file", () => {
    const d = repo({ "dom.test.ts": "afterAll(() => { void GlobalRegistrator.unregister(); });\n" });
    const r = checkTestWaits({ root: d });
    expect(r.ok).toBe(false);
    expect(r.report.join("\n")).toMatch(/dom\.test\.ts: GlobalRegistrator\.unregister\(\) not awaited — lines 1/);
  });
  test("a file NOT matching the test patterns is not read", () => {
    const d = repo({ "a.test.ts": "ok();\n", "src/server.ts": "await sleep(50);\n" });
    expect(checkTestWaits({ root: d }).ok).toBe(true);
  });
  test("an existing wait within its baseline is allowed; one more is RED", () => {
    const d = repo({ "a.test.ts": "await sleep(5);\n", "test-waits-baseline.json": JSON.stringify({ "a.test.ts": 1 }) });
    expect(checkTestWaits({ root: d }).ok).toBe(true);
    writeFileSync(join(d, "a.test.ts"), "await sleep(5);\nawait sleep(6);\n");
    const r = checkTestWaits({ root: d });
    expect(r.ok).toBe(false);
    expect(r.report.join("\n")).toMatch(/2 fixed wait\(s\), 1 allowed/);
  });
  test("RED: a file below its baseline must lower it", () => {
    const d = repo({ "a.test.ts": "ok();\n", "test-waits-baseline.json": JSON.stringify({ "a.test.ts": 2 }) });
    const r = checkTestWaits({ root: d });
    expect(r.ok).toBe(false);
    expect(r.report.join("\n")).toMatch(/a\.test\.ts: baseline says 2, the file now has 0/);
  });
  test("--write lowers a count to today's, never raises it", () => {
    const d = repo({ "b.test.ts": "await sleep(1);\n", "test-waits-baseline.json": JSON.stringify({ "b.test.ts": 3 }) });
    checkTestWaits({ root: d, write: true });
    expect(JSON.parse(readFileSync(join(d, "test-waits-baseline.json"), "utf8"))).toEqual({ "b.test.ts": 1 });
  });
  test("--write never ADDS a file that is not in the baseline", () => {
    const d = repo({ "a.test.ts": "await sleep(1);\n", "test-waits-baseline.json": "{}" });
    checkTestWaits({ root: d, write: true });
    expect(JSON.parse(readFileSync(join(d, "test-waits-baseline.json"), "utf8"))).toEqual({});
    expect(checkTestWaits({ root: d }).ok).toBe(false);
  });
  test("RED: a near-empty enumeration is a broken list, not a clean repo", () => {
    const d = repo({ "a.test.ts": "ok();\n" });
    const r = checkTestWaits({ root: d, minFiles: 5 });
    expect(r.ok).toBe(false);
    expect(r.report[0]).toMatch(/enumerated only 1 test file/);
    expect(cli(d, "--min-files", "5").status).toBe(1);
  });
  test("an excluded file (a gate's own test quoting waits as data) is skipped", () => {
    const d = repo({ "gate.test.ts": "const sample = 'await sleep(50)';\nawait sleep(50);\n", "other.test.ts": "ok();\n" });
    expect(checkTestWaits({ root: d, exclude: ["gate.test.ts"] }).ok).toBe(true);
  });
  test("the CLI's --write exits 0 and lowers the baseline file", () => {
    const d = repo({ "a.test.ts": "ok();\n", "test-waits-baseline.json": JSON.stringify({ "a.test.ts": 2 }) });
    expect(cli(d, "--write").status).toBe(0);
    expect(JSON.parse(readFileSync(join(d, "test-waits-baseline.json"), "utf8"))).toEqual({});
  });
  test("an unknown CLI option is a usage error, never ignored", () => {
    const d = repo({ "a.test.ts": "ok();\n" });
    const r = cli(d, "--cwd", "/elsewhere");
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/unknown option --cwd/);
  });
});

describe("until()", () => {
  test("resolves as soon as the condition holds", async () => {
    let n = 0;
    await until(() => ++n >= 3, 1000, { interval: 1 });
    expect(n).toBe(3);
  });
  test("RED: rejects at the bound when the condition never holds", async () => {
    await expect(until(() => false, 30, { interval: 5 })).rejects.toThrow(/not met within 30 ms/);
  });
  test("refuses an unbounded wait", async () => {
    await expect(until(() => true, 0)).rejects.toThrow(/positive number/);
  });
});

describe("the baseline file", () => {
  test("no baseline file = nothing grandfathered (a new wait is red)", () => {
    const d = repo({ "a.test.ts": "await sleep(5);\n" });
    expect(checkTestWaits({ root: d }).ok).toBe(false);
  });
  test("a baseline that is not valid JSON is an error, never an empty baseline", () => {
    const d = repo({ "a.test.ts": "ok();\n", "test-waits-baseline.json": "{ not json" });
    expect(() => checkTestWaits({ root: d })).toThrow();
  });
});
