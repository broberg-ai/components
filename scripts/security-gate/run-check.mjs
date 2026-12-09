#!/usr/bin/env node
// F427.1 — run one (or all) of the fleet security checks on a directory and decide.
//
//   node scripts/security-gate/run-check.mjs <deps|sast|workflows|install|all> [--dir .] [--ack .github/security-ack.json]
//        [--exclude a/,b/] [--skip-importers examples/] [--sast-exclude x/,y/] [--sast-baseline <sha>] [--today YYYY-MM-DD] [--out result.json]
//
// --sast-baseline (F485.6): Semgrep reports only findings that are NEW since that commit (its --baseline-commit) — the
// daytime, diff-aware scan. Without it the whole tree is scanned (the nightly run). A baseline Semgrep cannot use (the
// commit is not in the checkout) gives no JSON, which is «could not check» = RED, never a silent fall back to clean.
//
// The reusable workflow's jobs call this, and so does the selftest — so the selftest exercises the real path, not
// a copy of it. Exit: 0 every requested check green · 1 any check red or could-not-check · 2 bad usage.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, dirname, sep, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureDeps } from "./deps.mjs";
import { SUPPORTED } from "./lockfiles.mjs";
import { swallowing } from "./pipes.mjs";
import { parseGateConfig } from "./config.mjs";
import { decideDeps, decideSast, decideWorkflows, decideInstall, validateAcks, overall, render } from "./decide.mjs";

// ONE source for the rule packs — change a pack here and every repo in the fleet follows at the next engine tag.
export const RULE_PACKS = ["p/security-audit", "p/owasp-top-ten", "p/javascript", "p/typescript", "p/nodejs"];
// SECURITY_GATE_PACKS (comma list) replaces them — for the selftest, which must prove that an unreachable pack goes RED.
// F485.7 — the fleet's own rules (security-gate/rules) are ALWAYS added: the public packs know Express but not Hono/Bun,
// and found nothing in a Hono handler doing exec(c.req.query(...)). A missing rules directory makes Semgrep exit
// non-zero = «could not check» = RED, never a quiet scan without them.
export const FLEET_RULES = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "security-gate", "rules");
const ALWAYS_EXCLUDE = ["node_modules", ".git", "dist", "build", ".next", ".turbo", ".claude", "coverage"];

const arg = (name, d) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const list = (s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : []);

function runTool(bin, args, opts = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", maxBuffer: 256e6, ...opts });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
}

// ------------------------------------------------------------------ sast
const underPrefix = (path, prefixes) => prefixes.some((e) => path === e || path.startsWith(e + "/"));
const hasComponent = (path, names) => path.split("/").some((c) => names.includes(c));
export function runSemgrep(dir, extraExclude, baseline = "") {
  const bin = process.env.SEMGREP_BIN ?? "semgrep";
  const packs = process.env.SECURITY_GATE_PACKS ? process.env.SECURITY_GATE_PACKS.split(",").map((x) => x.trim()).filter(Boolean) : RULE_PACKS;
  const args = ["scan", "--json", "--metrics=off", "--quiet", "--disable-version-check", "--timeout", "30"];
  for (const p of packs) args.push("--config", p);
  args.push("--config", FLEET_RULES);
  // Semgrep matches --exclude against the ABSOLUTE path, so a prefix that merely appears in a parent directory of the checkout
  // (`security-gate/fixtures` in the selftest's own target) excluded the WHOLE scan — a scan of nothing that read as clean. Only
  // two bare names, which cost real time to descend into, are handed to Semgrep; every path-style exclusion (and dist, build …)
  // is applied to the FINDINGS by their path relative to the scanned directory, which cannot be fooled by where it is checked out.
  for (const e of ["node_modules", ".git"]) args.push("--exclude", e);
  if (baseline) args.push("--baseline-commit", baseline);
  args.push(".");
  const r = runTool(bin, args, { cwd: resolve(dir) });
  if (r.error) return null; // it could not even be started
  let json;
  try { json = JSON.parse(r.stdout); } catch { return null; } // no JSON = it did not produce a result = «could not check»
  // Build-output directory NAMES match anywhere in the tree; a configured exclusion is a PATH PREFIX from the repo root.
  const names = ALWAYS_EXCLUDE.filter((x) => !["node_modules", ".git"].includes(x));
  const prefixes = extraExclude.filter(Boolean).map((x) => x.replace(/\/+$/, ""));
  const keep = (path) => { if (!path) return true; const p = String(path).replace(/^\.\//, ""); return !hasComponent(p, names) && !underPrefix(p, prefixes); };
  if (Array.isArray(json.results)) json.results = json.results.filter((x) => keep(x.path));
  // Semgrep names a LOCAL rule after the path of its file (`Users.cb…security-gate.rules.<id>` here,
  // `home.runner…` in CI). An ack is keyed on the id, so it must not depend on where the engine is checked out.
  if (Array.isArray(json.results)) for (const x of json.results) if (typeof x.check_id === "string") x.check_id = x.check_id.replace(/^.*?security-gate\.rules\./, "fleet.");
  if (Array.isArray(json.errors)) json.errors = json.errors.filter((e) => keep(e.path ?? e.spans?.[0]?.file));
  return { json, status: r.status };
}

// ------------------------------------------------------------------ workflows
export function runZizmor(dir, exclude = []) {
  const bin = process.env.ZIZMOR_BIN ?? "zizmor";
  const wf = join(dir, ".github", "workflows");
  if (!existsSync(wf)) return []; // no workflows → nothing to harden (a fact, not a failure)
  // With a token zizmor also asks GitHub (known-vulnerable actions, impostor commits); without one it stays offline.
  // An EMPTY token variable is worse than none (zizmor tries to use it), so it is removed, not passed on.
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
  const env = { ...process.env };
  delete env.GH_TOKEN; delete env.GITHUB_TOKEN;
  if (token) env.GH_TOKEN = token;
  // --exclude is honoured here too: only the workflow files that are NOT excluded are handed to zizmor.
  const ex = exclude.map((e) => e.replace(/\/+$/, "")).filter(Boolean);
  const files = readdirSync(wf).filter((f) => /\.ya?ml$/.test(f)).filter((f) => !ex.some((e) => `.github/workflows/${f}` === e || `.github/workflows/${f}`.startsWith(e + "/") || ".github/workflows" === e));
  if (files.length === 0) return [];
  const args = ["--format", "json", "--no-progress", ...(token ? [] : ["--offline"]), ...files.map((f) => join(wf, f))];
  const r = runTool(bin, args, { env });
  // zizmor prints `[]` when it found nothing. NO stdout at all means it did not run — that is «could not check»,
  // never «clean» (the selftest caught this: an empty answer was read as an empty finding list).
  if (r.error || !r.stdout.trim()) return null;
  try { const j = JSON.parse(r.stdout); return Array.isArray(j) ? j : null; } catch { return null; }
}

/** Steps that pipe a check into `tee` without pipefail — they turn a red check green. null = could not read the workflows. */
export async function runPipes(dir, exclude = []) {
  const wf = join(dir, ".github", "workflows");
  if (!existsSync(wf)) return [];
  const { parse } = await import("yaml");
  const out = [];
  try {
    for (const f of readdirSync(wf).filter((x) => /\.ya?ml$/.test(x))) {
      const rel = `.github/workflows/${f}`;
      if (exclude.some((e) => rel.startsWith(e.replace(/\/+$/, "")))) continue;
      for (const b of swallowing(parse(readFileSync(join(wf, f), "utf8")))) out.push({ id: "pipe-swallows-failure", path: rel, summary: `${b.job} › ${b.step}: ${b.why}` });
    }
  } catch { return null; }
  return out;
}

// ------------------------------------------------------------------ install
function packageJsonDirs(root, exclude) {
  const out = [];
  const ex = exclude.map((e) => e.replace(/\/+$/, ""));
  const skip = new Set(ALWAYS_EXCLUDE);
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (skip.has(name)) continue;
      const abs = join(d, name);
      const rel = relative(root, abs).split(sep).join("/");
      if (ex.some((e) => rel === e || rel.startsWith(e + "/"))) continue;
      let st; try { st = statSync(abs); } catch { continue; }
      if (st.isDirectory()) walk(abs);
      else if (name === "package.json") out.push(relative(root, d).split(sep).join("/"));
    }
  };
  walk(root);
  return out;
}

const FROZEN = {
  pnpm: { lock: "pnpm-lock.yaml", bin: "pnpm", args: ["install", "--frozen-lockfile", "--lockfile-only", "--ignore-scripts"] },
  bun: { lock: "bun.lock", bin: "bun", args: ["install", "--frozen-lockfile", "--ignore-scripts", "--dry-run"] },
  npm: { lock: "package-lock.json", bin: "npm", args: ["ci", "--dry-run", "--ignore-scripts"] },
};

/** The lines of a failed install that say WHY (not the «complete log is at …» boilerplate). */
const errorLines = (text) => text.split("\n").filter((l) => /err|frozen|lockfile|sync|outdated/i.test(l) && !/(?:complete log)|(?:debug-0)|(?:\.log$)/i.test(l)).slice(0, 2).join(" | ").trim() || text.trim().split("\n").slice(-1)[0];

export function runInstallCheck(root, exclude) {
  const dirs = packageJsonDirs(root, exclude).sort();
  const hasLock = (d) => Object.values(FROZEN).some((m) => existsSync(join(root, d, m.lock)));
  // A project = a directory with its own lockfile, or the topmost package.json (workspace members share the root's lock).
  const isAncestor = (o, d) => o !== d && (o === "" || d.startsWith(o + "/"));
  const projects = dirs.filter((d) => hasLock(d) || !dirs.some((o) => isAncestor(o, d)));
  const result = [];
  for (const d of projects) {
    const manager = Object.keys(FROZEN).find((k) => existsSync(join(root, d, FROZEN[k].lock)));
    if (!manager) { result.push({ dir: d, manager: null, lockfile: false, frozen: "skipped" }); continue; }
    const m = FROZEN[manager];
    // A pnpm project that is not itself a workspace root (no pnpm-workspace.yaml) is standalone: without --ignore-workspace
    // pnpm walks UP, finds a parent workspace and judges the wrong lockfile (or none).
    const args = manager === "pnpm" && !existsSync(join(root, d, "pnpm-workspace.yaml")) ? [...m.args, "--ignore-workspace"] : m.args;
    const r = runTool(m.bin, args, { cwd: join(root, d) });
    const ok = r.status === 0 && !r.error;
    result.push({ dir: d, manager, lockfile: true, frozen: ok ? "ok" : "failed", detail: ok ? "" : (r.error ? `${m.bin} not runnable: ${r.error.code}` : errorLines(`${r.stderr}\n${r.stdout}`)) });
  }
  return { projects: result };
}

// ------------------------------------------------------------------ main
async function main() {
  const which = process.argv[2];
  const valid = ["deps", "sast", "workflows", "install", "all"];
  if (!valid.includes(which)) { console.error(`usage: run-check.mjs <${valid.join("|")}> [--dir .] [--ack file] …`); process.exit(2); }
  const dir = arg("dir", ".");
  const ackPath = arg("ack", join(dir, ".github", "security-ack.json"));
  // Per-repo exceptions live IN the repo (.github/security-gate.json), each with a written reason, and are printed below.
  const cfgPath = join(dir, ".github", "security-gate.json");
  let cfgRaw;
  if (existsSync(cfgPath)) {
    try { cfgRaw = JSON.parse(readFileSync(cfgPath, "utf8")); } catch (e) { console.log(`::error::[config] ${cfgPath} is not JSON: ${e.message}`); process.exit(1); }
  }
  const cfg = parseGateConfig(cfgRaw);
  for (const e of cfg.errors) console.log(`::error::[config] ${e}`);
  if (cfg.errors.length) process.exit(1);
  for (const n of cfg.notes) console.log(`::notice::[config] excluded from the gate — ${n}`);
  // security-gate/fixtures holds the engine's OWN planted findings; no consumer repo has that path, so it is always skipped.
  const exclude = [...list(arg("exclude", "")), ...cfg.exclude, "security-gate/fixtures"];
  const today = arg("today", new Date().toISOString().slice(0, 10));
  let ackRaw;
  if (existsSync(ackPath)) {
    try { ackRaw = JSON.parse(readFileSync(ackPath, "utf8")); } catch (e) { console.log(`::error::[ack] ${ackPath} is not JSON: ${e.message}`); process.exit(1); }
  }
  const { valid: acks, rejected } = validateAcks(ackRaw, today);
  const verdicts = [];
  const want = (n) => which === "all" || which === n;
  if (want("deps")) {
    const { parseAllDocuments } = await import("yaml");
    // pnpm 11/12 writes pnpm-lock.yaml as TWO YAML documents (`---`); `parse` refuses that, so every document is read.
    const yamlParse = (text) => parseAllDocuments(text).map((d) => { if (d.errors.length) throw new Error(d.errors[0].message); return d.toJS(); });
    verdicts.push(...decideDeps(await measureDeps(dir, { exclude, skipImporters: [...list(arg("skip-importers")), ...cfg.skipImporters], yamlParse }), acks));
  }
  if (want("sast")) verdicts.push(decideSast(runSemgrep(dir, [...exclude, ...list(arg("sast-exclude")), ...cfg.sastExclude], arg("sast-baseline", "")), acks));
  if (want("workflows")) verdicts.push(decideWorkflows(runZizmor(dir, exclude), acks, await runPipes(dir, exclude)));
  if (want("install")) verdicts.push(decideInstall(runInstallCheck(dir, exclude), acks));
  const text = render(verdicts, rejected);
  console.log(text);
  const out = arg("out");
  if (out) writeFileSync(out, JSON.stringify({ overall: overall(verdicts), verdicts, rejectedAcks: rejected, today }, null, 2));
  process.exit(overall(verdicts) === "green" ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
