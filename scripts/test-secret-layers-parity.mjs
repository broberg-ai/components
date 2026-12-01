#!/usr/bin/env node
// F090.15 — the commit layer (@broberg/secret-scan) and the CI layer
// (secret-gate/gitleaks.toml) must give the SAME answer on the same input.
// F090.14 fixed storage paths in gitleaks and left secret-scan refusing them, so an
// agent was blocked locally for what CI called clean. This keeps them together.
//
// Needs packages/secret-scan/dist (built in CI for check-committed-secrets) and
// gitleaks on PATH. Without gitleaks it SAYS it skipped — it never reports a pass.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"]).toString().trim();
const { redactSecrets } = await import(join(REPO, "packages/secret-scan/dist/index.js"));
const CONFIG = join(REPO, "secret-gate/gitleaks.toml");

if (spawnSync("gitleaks", ["version"]).status !== 0) {
  console.log("secret layers parity: SKIPPED — gitleaks is not on PATH here (run it where gitleaks is installed)");
  process.exit(0);
}

// Split so this file is not itself credential-shaped.
const T = "tok" + "en=";
const K = "k" + "ey=";
const CASES = [
  ["storage path .webm", `const url = "/api/files?${K}meetings/01hq3x9k2m4n5p6q7r8s9t0vwx/video/123.webm"`, false],
  ["storage path .png", `fetch('https://cdn.example/get?${K}uploads/2026/11/Ab3dE5fG7hJ9kL1mN3pQ/avatar-4821.png')`, false],
  ["storage path .csv", `${T}exports/a1b2c3d4e5f6/report-Q9wErTy7UiOp3AsD.csv`, false],
  ["real-shaped token=", `url = https://x.example/hook?${T}Z9aB3dE5fG7hJ9kL1mN3pQ5rS7tV9wX1`, true],
  ["token with / but no extension", `${T}Ab3dE5fG7hJ9kL1mN3pQ5rS/7tV9wX1yZ`, true],
];

const dir = mkdtempSync(join(tmpdir(), "f090-15-"));
let fail = 0;
try {
  for (const [name, line, want] of CASES) {
    const scan = redactSecrets(line).findings.some((f) => f.label === "labeled-token-param");
    const file = join(dir, "case.txt"), rep = join(dir, "r.json");
    writeFileSync(file, line + "\n");
    spawnSync("gitleaks", ["dir", file, "--config", CONFIG, "--no-banner", "--redact", "--report-format", "json", "--report-path", rep, "--exit-code", "0"]);
    const gl = JSON.parse(readFileSync(rep, "utf8") || "[]").some((f) => f.RuleID === "fleet-labeled-token-param");
    const ok = scan === want && gl === want;
    if (!ok) fail++;
    console.log(`  ${ok ? "ok  " : "FAIL"} ${name}: secret-scan=${scan} gitleaks=${gl} want=${want}`);
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
if (fail) { console.log(`::error::the commit layer and the CI layer disagree on ${fail} case(s)`); process.exit(1); }
console.log("secret layers parity: secret-scan and gitleaks.toml agree on every case");
