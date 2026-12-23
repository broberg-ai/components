#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { provenanceOk, signaturesOk, SLSA, verify, APPEAR_MS, WAIT_MS, FINDING_TRIES } from "./verify-provenance.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log(`  ✓ ${name}`); };

await t("a SLSA provenance attestation is accepted", () => assert.equal(provenanceOk(JSON.stringify({ provenance: { predicateType: SLSA } })).ok, true));
await t("no attestation, the wrong predicate, empty and garbage are all refused", () => {
  for (const j of ["", "not json", "{}", JSON.stringify({ url: "x" }), JSON.stringify({ provenance: { predicateType: "https://example/other" } })])
    assert.equal(provenanceOk(j).ok, false, j);
});
// 21 Nov 2026 — the first real publish run of 17 packages: every package with NO dependencies (mail-core, cron, chat, media,
// sms, seti-client, secret-scan, deploy-core) was published with provenance and then reported RED here, because `npm audit
// signatures` on a clean install of one package says «1 package has a verified registry signature» — singular — and the
// check only knew the plural. A correct answer was refused; the check is now grammar-proof, and still refuses everything else.
await t("signatures: the SINGULAR line npm prints for one package (a package with no dependencies) passes", () => {
  assert.equal(signaturesOk(0, "audited 1 package in 1s\n\n1 package has a verified registry signature\n\n1 package has a verified attestation").ok, true);
  assert.equal(signaturesOk(0, "1 package has a verified registry signature").ok, true);
});
await t("signatures: an INVALID or MISSING singular line is still refused (the fix does not loosen the check)", () => {
  assert.equal(signaturesOk(1, "1 package has an invalid registry signature").ok, false);
  assert.equal(signaturesOk(1, "1 package has a verified registry signature").ok, false); // exit 1 wins over a friendly line
  assert.equal(signaturesOk(0, "1 package has a missing registry signature").ok, false);
  assert.equal(signaturesOk(0, "audited 1 package").ok, false);
});
await t("signatures: exit 0 with the verified line passes; non-zero or a silent exit 0 does not", () => {
  assert.equal(signaturesOk(0, "audited 3 packages\n3 packages have verified registry signatures").ok, true);
  assert.equal(signaturesOk(1, "1 package has an invalid registry signature").ok, false);
  assert.equal(signaturesOk(0, "").ok, false);
});
// F115.15 — a stand-in npm and a clock that only moves when the script waits: ten minutes pass in no time.
const run = async (npm) => {
  let ms = 0; const calls = { view: 0 };
  const r = await verify("@x/y", "1.0.0", {
    npm: (args) => { if (args[0] === "view") calls.view++; return npm(args, ms); },
    sleep: async (d) => { ms += d; }, now: () => ms, log: () => {},
  });
  return { ...r, ms, views: calls.view };
};
const notYet = { status: 1, stdout: "", stderr: "npm error code E404\nnpm error 404 No match found for version 1.0.0" };
const proof = { status: 0, stdout: JSON.stringify({ provenance: { predicateType: SLSA } }), stderr: "" };
const good = { view: proof, install: { status: 0, stdout: "", stderr: "" }, audit: { status: 0, stdout: "1 package has a verified registry signature", stderr: "" } };
await t("npm is slow: a version that shows after 8 minutes is green, and is waited for no longer than that", async () => {
  const r = await run((a, ms) => (a[0] === "view" && ms < 8 * 60_000 ? notYet : good[a[0]]));
  assert.equal(r.ok, true); assert.equal(r.ms, 8 * 60_000);
});
await t("npm is fast: one look, no wait", async () => {
  const r = await run((a) => good[a[0]]);
  assert.deepEqual([r.ok, r.ms, r.views], [true, 0, 1]);
});
await t("never there: red after the full wait, never skipped", async () => {
  const r = await run(() => notYet);
  assert.equal(r.ok, false); assert.match(r.why, /not on the registry/); assert.ok(r.ms >= APPEAR_MS - WAIT_MS && r.ms <= APPEAR_MS, `${r.ms}`);
});
await t("shown to `npm view` but not yet to `npm install`: still only slow", async () => {
  const etarget = { status: 1, stdout: "", stderr: "npm error code ETARGET\nnpm error notarget No matching version found for @x/y@1.0.0." };
  const r = await run((a, ms) => (a[0] === "install" && ms < 6 * 60_000 ? etarget : good[a[0]]));
  assert.equal(r.ok, true);
});
await t("there, but WITHOUT provenance, or with a bad signature: red after a short retry, not ten minutes", async () => {
  for (const [bad, why] of [[{ view: { status: 0, stdout: "", stderr: "" } }, /attestation/], [{ audit: { status: 1, stdout: "1 package has an invalid registry signature", stderr: "" } }, /signatures failed/]]) {
    const r = await run((a) => ({ ...good, ...bad })[a[0]]);
    assert.equal(r.ok, false); assert.match(r.why, why); assert.equal(r.ms, (FINDING_TRIES - 1) * WAIT_MS);
  }
});
await t("the wait fits inside the publish jobs' own limit, with 5 minutes left for the rest of the job", () => {
  const limits = [...readFileSync(".github/workflows/publish.yml", "utf8").split(/\n  (?=publish-[\w-]+:\n)/).slice(1)].map((j) => Number(/timeout-minutes: (\d+)/.exec(j)?.[1]));
  assert.ok(limits.length > 50); for (const m of limits) assert.ok(m * 60_000 >= APPEAR_MS + 5 * 60_000, `${m} min`);
});
await t("the CLI is red for a version that does not exist (and exits 2 without arguments)", () => {
  const run = (...a) => { try { execFileSync("node", ["scripts/verify-provenance.mjs", ...a], { stdio: "pipe", env: { ...process.env, VERIFY_APPEAR_MS: "0" } }); return 0; } catch (e) { return e.status; } };
  assert.equal(run("@broberg/call", "99.99.99"), 1); assert.equal(run(), 2);
});
console.log(`\n${n} passed`);
