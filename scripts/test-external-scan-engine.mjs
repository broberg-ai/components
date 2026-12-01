#!/usr/bin/env node
// F118.1 — the external scan's decisions (external-scan/engine.mjs). BID #58726 rules.
import assert from "node:assert/strict";
import { parseTargets, inWindow, observatoryVerdict, tlsVerdict, severityVerdict, targetVerdict, worst, DEFAULTS } from "../external-scan/engine.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`  ✓ ${name}`); };
const TH = DEFAULTS.thresholds;
const BID = { url: "https://id.broberg.ai/", max_rps: 2, concurrency: 1, methods: ["GET", "HEAD"], window: "02:00-05:00" };
const at = (iso) => new Date(iso);

t("invalid targets input is refused with the reason (a red run, never a silent skip)", () => {
  assert.equal(parseTargets("not json").ok, false);
  assert.match(parseTargets("[]").errors[0], /non-empty/);
  assert.match(parseTargets('[{"url":"nope"}]').errors[0], /url/);
  assert.match(parseTargets('[{"url":"https://x.example","methods":["POST"]}]').errors[0], /methods/);
  assert.match(parseTargets('[{"url":"https://x.example","max_rps":50}]').errors[0], /max_rps/);
  const ok = parseTargets(JSON.stringify([BID]));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.targets[0].nuclei_exclude_tags, ["brute-force", "default-login", "fuzz", "dos"]);
});

t("time window is Europe/Copenhagen, incl. one crossing midnight", () => {
  assert.equal(inWindow("02:00-05:00", at("2026-12-02T02:30:00Z")), true);   // 03:30 CET
  assert.equal(inWindow("02:00-05:00", at("2026-12-02T04:30:00Z")), false);  // 05:30 CET
  assert.equal(inWindow("02:00-05:00", at("2026-07-02T00:30:00Z")), true);   // 02:30 CEST
  assert.equal(inWindow("23:00-01:00", at("2026-12-01T23:30:00Z")), true);   // 00:30 CET
  assert.equal(inWindow(null, at("2026-12-01T12:00:00Z")), true);
});

t("outside the window the target is SKIPPED — never green", () => {
  const r = targetVerdict({ ...DEFAULTS, ...BID }, {}, { now: at("2026-12-01T12:00:00Z") });
  assert.equal(r.outcome, "skipped");
});

t("a 429 stops the target and makes it yellow, with no other checks run", () => {
  const r = targetVerdict({ ...DEFAULTS, ...BID, window: null }, { rateLimited: "nuclei" });
  assert.equal(r.outcome, "yellow");
  assert.equal(r.checks.length, 1);
  assert.match(r.checks[0].finding, /429/);
});

t("observatory: below threshold red, drop vs previous yellow, no baseline stated, failure error", () => {
  assert.equal(observatoryVerdict({ score: 30, grade: "D" }, TH).outcome, "red");
  assert.equal(observatoryVerdict({ score: 100, grade: "A+" }, TH, 110).outcome, "yellow");
  assert.equal(observatoryVerdict({ score: 108, grade: "A+" }, TH, 110).outcome, "green");
  assert.match(observatoryVerdict({ score: 110, grade: "A+" }, TH).finding, /no baseline/);
  assert.equal(observatoryVerdict(undefined, TH).outcome, "error");
  assert.equal(observatoryVerdict({ error: "timeout" }, TH).outcome, "error");
});

t("tls: <30 days yellow, ≤7 days red, HIGH finding red, missing output error", () => {
  assert.equal(tlsVerdict({ daysToExpiry: 60, severe: [] }, TH).outcome, "green");
  assert.equal(tlsVerdict({ daysToExpiry: 20, severe: [] }, TH).outcome, "yellow");
  assert.equal(tlsVerdict({ daysToExpiry: 5, severe: [] }, TH).outcome, "red");
  assert.equal(tlsVerdict({ daysToExpiry: 60, severe: ["heartbleed"] }, TH).outcome, "red");
  assert.equal(tlsVerdict({}, TH).outcome, "error");
});

t("nuclei/zap: high/critical red, medium yellow, low green, no list error", () => {
  assert.equal(severityVerdict("nuclei", { findings: [{ id: "x", severity: "high" }] }).outcome, "red");
  assert.equal(severityVerdict("zap", { findings: [{ name: "y", severity: "Medium" }] }).outcome, "yellow");
  assert.equal(severityVerdict("zap", { findings: [{ name: "z", severity: "low" }] }).outcome, "green");
  assert.equal(severityVerdict("nuclei", null).outcome, "error");
});

t("a target is its worst check; error outranks yellow, red outranks error; one tool failing never reads green", () => {
  assert.equal(worst(["green", "yellow", "error"]), "error");
  assert.equal(worst(["error", "red"]), "red");
  const good = { observatory: { score: 110, grade: "A+" }, tls: { daysToExpiry: 80, severe: [] }, nuclei: { findings: [] }, zap: { findings: [] } };
  assert.equal(targetVerdict({ ...DEFAULTS, ...BID, window: null }, good).outcome, "green");
  assert.equal(targetVerdict({ ...DEFAULTS, ...BID, window: null }, { ...good, zap: undefined }).outcome, "error");
});

console.log(`\nexternal-scan engine: ${n} checks passed`);
