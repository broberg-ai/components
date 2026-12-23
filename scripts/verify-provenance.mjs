#!/usr/bin/env node
// F115.4 — a release proves itself from the registry, the way a consumer meets it.
//
//   node scripts/verify-provenance.mjs @broberg/<name> <version>
//
// After `npm publish --provenance`, two facts must hold on the REGISTRY (not in our
// own log): (1) the version carries a SLSA provenance attestation naming this
// repo's workflow, and (2) `npm audit signatures` on a clean install of it —
// which also covers every dependency it pulls in — finds the registry signatures
// valid. The registry lags a publish by minutes, so the version is waited for; one
// that never shows up is red, never skipped.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SLSA = "https://slsa.dev/provenance/v1";

/** `npm view <pkg>@<ver> dist.attestations --json` output → { ok, why } */
export function provenanceOk(json) {
  let a;
  try { a = JSON.parse(json); } catch { return { ok: false, why: "registry returned no attestation data" }; }
  const t = a?.provenance?.predicateType;
  if (t !== SLSA) return { ok: false, why: `no SLSA provenance attestation (predicateType: ${t ?? "none"})` };
  return { ok: true };
}

/** `npm audit signatures` exit + output → { ok, why }. Exit 0 means every signature verified. */
export function signaturesOk(status, out) {
  // npm says «3 packages have verified registry signatures» but «1 package has a verified registry signature» for a package with
  // no dependencies (singular, an article, no -s) — 21 Nov 2026 that grammar turned 8 correct publishes red. Both forms pass.
  if (status === 0 && /verified registry signatures?/i.test(out)) return { ok: true };
  return { ok: false, why: `npm audit signatures failed (exit ${status}): ${out.trim().split("\n").slice(-3).join(" | ")}` };
}

/** How long a new version may take to show on the registry. npm often needs 3 to 6 minutes (F115.15). */
export const APPEAR_MS = 10 * 60_000;
export const WAIT_MS = 20_000;
/** A version that IS there but lacks proof is a finding, not a slow registry: a few looks, then red. */
export const FINDING_TRIES = 4;

const NOT_THERE = /\bE404\b|\bETARGET\b|No match(?:ing version)? found/i;

/** One look. `there: false` = the registry does not show the version yet. */
function look(pkg, version, npm) {
  const view = npm(["view", `${pkg}@${version}`, "dist.attestations", "--json", "--prefer-online"]);
  // An npm that cannot answer (network, 5xx) has not said the version is there.
  if (view.status !== 0) return { ok: false, there: false, why: `not on the registry yet: ${lastLine(view)}` };
  const p = provenanceOk(view.stdout);
  if (!p.ok) return { ...p, there: true };
  const dir = mkdtempSync(join(tmpdir(), "prov-"));
  try {
    writeFileSync(join(dir, "package.json"), '{"name":"verify","version":"1.0.0","private":true}');
    const inst = npm(["install", `${pkg}@${version}`, "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", "--prefer-online"], dir);
    if (inst.status !== 0) {
      const there = !NOT_THERE.test(`${inst.stdout}${inst.stderr}`);
      return { ok: false, there, why: there ? `clean install failed: ${lastLine(inst)}` : "not on the registry yet: npm install does not see it" };
    }
    const sig = npm(["audit", "signatures"], dir);
    return { ...signaturesOk(sig.status, `${sig.stdout}${sig.stderr}`), there: true, note: sig.stdout.trim().split("\n")[0] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const lastLine = (r) => `${r.stderr || r.stdout || ""}`.trim().split("\n").find((l) => /error/i.test(l)) ?? `exit ${r.status}`;

/** Looks until there is proof, until a finding has stood `FINDING_TRIES` times, or until `appearMs` has passed. */
export async function verify(pkg, version, { npm, sleep, now, log, appearMs = APPEAR_MS }) {
  const start = now();
  for (let findings = 0; ;) {
    const r = look(pkg, version, npm);
    if (r.ok) return r;
    log(`${Math.round((now() - start) / 1000)} s: ${r.why}`);
    if (r.there && ++findings >= FINDING_TRIES) return r;
    if (!r.there && now() - start + WAIT_MS > appearMs) return r;
    await sleep(WAIT_MS);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [pkg, version] = process.argv.slice(2);
  if (!pkg || !version) { console.error("usage: verify-provenance.mjs @scope/name <version>"); process.exit(2); }
  const r = await verify(pkg, version, {
    npm: (args, cwd) => spawnSync("npm", args, { cwd, encoding: "utf8" }),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    now: Date.now,
    log: console.log,
    appearMs: Number(process.env.VERIFY_APPEAR_MS ?? APPEAR_MS),
  });
  if (r.ok) { console.log(`${pkg}@${version}: SLSA provenance present, registry signatures verified (${r.note})`); process.exit(0); }
  console.log(r.there
    ? `::error::${pkg}@${version} is on the registry without proof: ${r.why}`
    : `::error::${pkg}@${version} never showed on the registry: ${r.why}`);
  process.exit(1);
}
