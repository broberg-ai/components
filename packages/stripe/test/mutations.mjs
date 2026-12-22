#!/usr/bin/env node
// F053.10 — mutation pass for the two field reads.
//
// The defect class this package is answering fails in the GREEN direction: a
// field moves, the read returns undefined, and the branch quietly does not run.
// So the suite has to be shown failing, not shown passing — a green test on a
// payload that never had the problem is exactly what both outages already had.
//
// THREE PROPERTIES, and each of them has cost the fleet an hour at some point:
//   · every mutation ASSERTS ITS ANCHOR APPLIED. A substitution that matched
//     nothing reads identically to a surviving mutant, and that is the one lie
//     a mutation harness must not tell.
//   · no two mutations may produce the SAME red set. A mutation that reddens
//     everything proves the suite runs, not that it discriminates.
//   · it REFUSES to run on an uncommitted file. `finally` does not run on a
//     kill, and mutated source on disk reads exactly like working source.
//
//   node test/mutations.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// F081.1 — announce the mutated tree, and PROVE the restore took.
import { writeMarker, clearMarker, assertRestored } from "../../../scripts/mutation-marker.mjs";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
// F053.12 — the harness was pinned to ONE file, so a decision in src/probe.ts
// could not be defended by it at all. Each mutation now names its own file and
// defaults to fields.ts, so the existing entries are untouched.
const FILES = {
  "src/fields.ts": join(PKG, "src/fields.ts"),
  "src/probe.ts": join(PKG, "src/probe.ts"),
  "src/spec-drift.ts": join(PKG, "src/spec-drift.ts"),
  "src/index.ts": join(PKG, "src/index.ts"),
};
const DEFAULT_REL = "src/fields.ts";
const relOf = (m) => m.file ?? DEFAULT_REL;
const absOf = (m) => FILES[relOf(m)];

const MUTATIONS = [
  // ---- F053.20, refundDirectCharge idempotency (src/index.ts) ------------------
  {
    file: "src/index.ts",
    name: "the direct refund is sent without its idempotency key (a retry refunds twice)",
    from: "    { stripeAccount: params.account, idempotencyKey: params.idempotencyKey },\n  );\n}",
    to: "    { stripeAccount: params.account },\n  );\n}",
  },
  {
    file: "src/index.ts",
    name: "a missing idempotency key on a direct refund is no longer refused",
    from: "  if (typeof params.idempotencyKey !== \"string\" || params.idempotencyKey.trim() === \"\") {\n    throw new Error(\"refundDirectCharge:",
    to: "  if (false) {\n    throw new Error(\"refundDirectCharge:",
  },
  // ---- F053.19, refundApplicationFee + listConnectCharges (src/index.ts) -------
  {
    file: "src/index.ts",
    name: "the fee refund is sent with the clinic's stripeAccount instead of on the platform",
    from: "      { idempotencyKey: params.idempotencyKey },\n    );\n    return { status: \"refunded\", refund };",
    to: "      { idempotencyKey: params.idempotencyKey, stripeAccount: \"acct_clinic\" },\n    );\n    return { status: \"refunded\", refund };",
  },
  {
    file: "src/index.ts",
    name: "every fee-refund error is swallowed as already_refunded",
    from: "    if (fee && fee.refunded === true) return { status: \"already_refunded\", fee };",
    to: "    if (fee) return { status: \"already_refunded\", fee };",
  },
  {
    file: "src/index.ts",
    name: "listConnectCharges forgets the connected account",
    from: "{ created: { gte, lt }, limit: 100, expand: [\"data.payment_intent\"] }, { stripeAccount: params.account })",
    to: "{ created: { gte, lt }, limit: 100, expand: [\"data.payment_intent\"] })",
  },
  {
    file: "src/index.ts",
    name: "the charge kind ignores the PaymentIntent's metadata",
    from: "const kind = piObj?.metadata?.kind ?? c.metadata?.kind ?? null;",
    to: "const kind = c.metadata?.kind ?? null;",
  },
  // ---- F053.17, createConnectPaymentIntent (src/index.ts) --------------------
  {
    file: "src/index.ts",
    name: "the PaymentIntent is created on the PLATFORM account, not the clinic's",
    from: "  return stripe.paymentIntents.create(body, {\n    stripeAccount: params.account,",
    to: "  return stripe.paymentIntents.create(body, {",
  },
  {
    file: "src/index.ts",
    name: "a missing application fee is silently defaulted instead of refused",
    from: "  if (!isUnitAmount(params.applicationFeeAmount) || params.applicationFeeAmount > params.amount) {",
    to: "  if (params.applicationFeeAmount === undefined) params.applicationFeeAmount = 0;\n  if (false) {",
  },
  {
    file: "src/index.ts",
    name: "on_behalf_of leaks into a direct-charge PaymentIntent",
    from: "    application_fee_amount: params.applicationFeeAmount,\n    ...(params.metadata",
    to: "    application_fee_amount: params.applicationFeeAmount,\n    on_behalf_of: params.account,\n    ...(params.metadata",
  },
  {
    file: "src/index.ts",
    name: "cancel runs on the platform account",
    from: "  return stripe.paymentIntents.cancel(params.paymentIntent, {}, { stripeAccount: params.account });",
    to: "  return stripe.paymentIntents.cancel(params.paymentIntent, {}, {});",
  },
  // ---- F053.21, reserve then capture (src/index.ts) --------------------------
  {
    file: "src/index.ts",
    name: "captureMethod manual is dropped — the customer is charged at order",
    from: `    ...(params.captureMethod === "manual" ? { capture_method: "manual" as const } : {}),\n`,
    to: ``,
  },
  {
    file: "src/index.ts",
    name: "a misspelt captureMethod is accepted and charges at once",
    from: `  if (params.captureMethod !== undefined && params.captureMethod !== "automatic" && params.captureMethod !== "manual") {`,
    to: `  if (false) {`,
  },
  {
    file: "src/index.ts",
    name: "capture runs on the platform account",
    from: "stripe.paymentIntents.capture(params.paymentIntent, {}, { stripeAccount: params.account, idempotencyKey",
    to: "stripe.paymentIntents.capture(params.paymentIntent, {}, { idempotencyKey",
  },
  {
    file: "src/index.ts",
    name: "capture is sent without its idempotency key",
    from: "paymentIntents.capture(params.paymentIntent, {}, { stripeAccount: params.account, idempotencyKey: params.idempotencyKey });",
    to: "paymentIntents.capture(params.paymentIntent, {}, { stripeAccount: params.account });",
  },
  {
    file: "src/index.ts",
    name: "the charge list reports a reservation as captured",
    from: "        captured: c.captured,",
    to: "        captured: true,",
  },
  // ---- F053.16, buildCheckout (src/index.ts) --------------------------------
  {
    file: "src/index.ts",
    name: "buildCheckout's Connect-field refusal is removed — a platform sale can carry a transfer",
    from: "      if (obj && f in obj) throw new Error(`@broberg/stripe: buildCheckout refuses Connect field",
    to: "      if (false) throw new Error(`@broberg/stripe: buildCheckout refuses Connect field",
  },
  {
    file: "src/index.ts",
    name: "buildCheckout no longer checks subscription_data — a subscription can carry a fee",
    from: `    ["subscription_data", base.subscription_data],\n`,
    to: ``,
  },
  {
    file: "src/index.ts",
    name: "an empty idempotencyKey is accepted",
    from: `params.idempotencyKey.trim() === ""`,
    to: `false`,
  },
  {
    file: "src/index.ts",
    name: "idempotencyKey is dropped instead of sent as the request option",
    from: "stripe.checkout.sessions.create(base, { idempotencyKey: params.idempotencyKey })",
    to: "stripe.checkout.sessions.create(base)",
  },
  // ---- readSubscriptionId: each fallback branch, removed in turn ----------
  {
    name: "the parent.subscription_details branch is removed",
    from: "  const fromParent = asId(f.parent?.subscription_details?.subscription);",
    to: "  const fromParent = null;",
  },
  {
    name: "the invoice-LINE scan is removed",
    from: "  const lines = Array.isArray(f.lines?.data) ? f.lines.data : [];",
    to: "  const lines = [];",
  },
  {
    name: "the REMOVED legacy field is no longer read (a webhook replay breaks)",
    from: "  return asId(f.subscription);",
    to: "  return null;",
  },
  {
    // The precedence, not the presence. Only visible where both are populated
    // and disagree — every single-source case answers the same either way.
    name: "precedence swapped: the stale legacy field is read FIRST",
    from: "  const fromParent = asId(f.parent?.subscription_details?.subscription);",
    to: "  const fromParent = asId(f.subscription) ?? asId(f.parent?.subscription_details?.subscription);",
  },
  {
    // sanne's original. Kept as a mutation rather than a comment, so the
    // difference stays visible if someone ever "simplifies" it back.
    name: "back to lines.data[0] only (a proration-first invoice resolves to nothing)",
    from: "  for (const line of lines) {",
    to: "  for (const line of lines.slice(0, 1)) {",
  },
  // ---- readPeriod ---------------------------------------------------------
  {
    name: "the subscription ITEM is no longer read (the F098.4 defect, restored)",
    from: "  const item = (Array.isArray(items) ? items[0] : null) as WithPeriod | null;",
    to: "  const item = null as WithPeriod | null;",
  },
  {
    name: "the top-level fallback is removed (an older stored payload loses its dates)",
    from: "  const start = asSeconds(item?.current_period_start) ?? asSeconds(top.current_period_start);\n  const end = asSeconds(item?.current_period_end) ?? asSeconds(top.current_period_end);",
    to: "  const start = asSeconds(item?.current_period_start);\n  const end = asSeconds(item?.current_period_end);",
  },
  {
    name: "period precedence swapped: the top level wins over the item",
    from: "  const end = asSeconds(item?.current_period_end) ?? asSeconds(top.current_period_end);",
    to: "  const end = asSeconds(top.current_period_end) ?? asSeconds(item?.current_period_end);",
  },
  // ---- F053.12, the PUBLISHED-SPEC check (src/spec-drift.ts) ---------------
  {
    file: "src/spec-drift.ts",
    name: "a FALLBACK going missing counts as drift — the check reddens on a change in our favour",
    from: `  const drifted = findings.some((f) => f.role === "primary" && !f.present);`,
    to: `  const drifted = findings.some((f) => !f.present);`,
    // Both fallbacks are absent in the REAL spec today, so this turns the
    // everyday state into a permanent red — the fastest way to get it ignored.
  },
  {
    file: "src/spec-drift.ts",
    name: "a document that is not the spec is treated as ok instead of unknown",
    from: `  if (!schemas || typeof schemas !== "object") {`,
    to: `  if (false) {`,
  },
  {
    file: "src/spec-drift.ts",
    name: "a fetch failure is reported as DRIFT — a GitHub outage becomes a Stripe alarm",
    from: `      status: "unknown",
      specVersion: null,
      findings: [],
      reason: \`could not read the Stripe spec: \${e instanceof Error ? e.message : String(e)}\`,`,
    to: `      status: "drift",
      specVersion: null,
      findings: [],
      reason: "x",`,
  },

  // ---- F053.12, the scheduled shape probe (src/probe.ts) -------------------
  {
    file: "src/probe.ts",
    name: "the LIVE-KEY guard is removed — the probe would create and delete on a real account",
    from: `  if (!apiKey.startsWith("sk_test_") && !apiKey.startsWith("rk_test_")) throw new LiveKeyRefused();`,
    to: `  void apiKey;`,
  },
  {
    file: "src/probe.ts",
    name: "a network failure is reported as DRIFT — an outage wakes someone for our readers",
    from: `    if (isNetworkish(e)) {`,
    to: `    if (false) {`,
  },
  {
    file: "src/probe.ts",
    name: "DRIFT ignores WHICH location resolved — the early warning is gone",
    from: `    const drifted = readers.some((r) => !r.skipped && (!r.resolved || r.from !== "current"));`,
    to: `    const drifted = readers.some((r) => !r.skipped && !r.resolved);`,
  },
  {
    file: "src/probe.ts",
    name: "a failed cleanup is swallowed instead of reported as a leak",
    from: '        leaked.push(`${c.kind}:${c.id}`);',
    to: '        void c;',
  },
  {
    // F053.11 AC#4. THE mutation for this card: collapse the discriminated union
    // back to the 0.3.x shape, where "could not read it" and "no expiry" arrive
    // as the same value. Every other mutation here proves a READING is right;
    // this one proves the SHAPE is, and the shape is the whole release.
    //
    // It must redden `ok:false has NO end property` — an absence check, and an
    // absence check is worth nothing until it has been seen to fail.
    name: "the union is collapsed back to { start, end: null } — F098.4's colliding value, restored",
    from: '  if (end === null) return { ok: false, reason: "no-period-field" };',
    to: '  if (end === null) return { ok: false, reason: "no-period-field", start: null, end: null };',
  },
  {
    name: "seconds are returned as seconds (the caller reads 1970)",
    // F053.11 moved this line when readPeriod became a discriminated union. The
    // harness caught it as ANCHOR MISSING rather than reporting a kill it had
    // not performed — which is the whole reason the anchor count is asserted.
    from: "  return { ok: true, start: start === null ? null : start * 1000, end: end * 1000 };",
    to: "  return { ok: true, start: start === null ? null : start * 1000, end };",
  },
  {
    name: "zero counts as a date (an epoch-0 timestamp becomes a real period)",
    from: "  return typeof v === \"number\" && Number.isFinite(v) && v > 0 ? v : null;",
    to: "  return typeof v === \"number\" && Number.isFinite(v) ? v : null;",
  },
  {
    name: "an empty-string id counts as an id",
    from: "  if (typeof v === \"string\") return v || null;",
    to: "  if (typeof v === \"string\") return v;",
  },
  {
    // The whole no-throw contract. Inside a webhook a throw means the event is
    // never acknowledged and Stripe retries it forever.
    name: "the foreign-input guard is dropped from readSubscriptionId",
    from: "  if (!invoice || typeof invoice !== \"object\") return null;",
    to: "  if (false) return null;",
  },
  // ---- F053.14: direct charges + the webhook's account gate -----------------
  {
    file: "src/index.ts",
    name: "the allowedAccounts check is removed (a stranger's event is processed)",
    from: "    if (config.allowedAccounts && event.account != null && !config.allowedAccounts.includes(event.account)) {",
    to: "    if (false) {",
  },
  {
    file: "src/index.ts",
    name: "direct charge created on the PLATFORM (stripeAccount dropped)",
    from: "    return stripe.checkout.sessions.create(base, { stripeAccount: params.destination });",
    to: "    return stripe.checkout.sessions.create(base);",
  },
  {
    file: "src/index.ts",
    name: "direct payment keeps on_behalf_of (the platform still pays the fee)",
    from: "        ...params.paymentIntentData,\n        ...(params.applicationFeeAmount != null",
    to: "        ...params.paymentIntentData,\n        on_behalf_of: params.destination,\n        ...(params.applicationFeeAmount != null",
  },
  {
    file: "src/index.ts",
    name: "a direct refund keeps the platform's application fee",
    from: "      refund_application_fee: true,",
    to: "      refund_application_fee: false,",
  },
  {
    file: "src/index.ts",
    name: "only the FIRST secret is tried (the Connect endpoint's events 400)",
    from: "      for (const secret of secrets) {",
    to: "      for (const secret of secrets.slice(0, 1)) {",
  },
  {
    // F053.15 — the worker build (what Bun/edge load) refuses sync verification.
    file: "src/index.ts",
    name: "back to the SYNC constructEvent (every webhook under Bun is a 400 again)",
    from: "          verified = await config.stripe.webhooks.constructEventAsync(rawBody, signature, secret);",
    to: "          verified = config.stripe.webhooks.constructEvent(rawBody, signature, secret);",
  },
];

function redSet() {
  let out = "";
  let died = false;
  try {
    // EVERY test file, never a hand-written list: a new file left off it makes its own mutations look
    // uncaught (F053.21, 22 Dec 2026). Before that it ran fields.test.ts alone, so every decision in src/probe.ts
    // was undefended by construction — four probe mutations came back UNCAUGHT
    // on their first run, and the harness was right to say so. A harness that
    // runs a subset of the tests reports on the subset.
    execFileSync("npx", ["vitest", "run"], {
      cwd: PKG,
      stdio: "pipe",
    });
  } catch (e) {
    out = (e.stdout?.toString() ?? "") + (e.stderr?.toString() ?? "");
    died = true;
  }
  if (!died) return { red: [], died: false };
  // STRIP ANSI FIRST — vitest keeps colour on under CI (turbo sets FORCE_COLOR),
  // so a failing line arrives as "<esc>[31m×<esc>[39m name" and an anchored /^\s*×/
  // matches nothing. A harness that cannot READ the red it caused reports a
  // killed mutation as uncaught.
  const ESC = String.fromCharCode(27);
  const clean = out.replace(new RegExp(ESC + "\\[[0-9;]*m", "g"), "");
  const red = [
    // STRIP THE DURATION (F080.4, F081.8) — vitest appends "11ms", so two mutations caught by the SAME test
    // looked different until the test happened to take equally long both times. That is a red gate by chance.
    ...new Set(clean.split("\n").filter((l) => /^\s*(×|✕|FAIL)/.test(l)).map((l) => l.trim().replace(/\s+\d+(?:\.\d+)?m?s$/, ""))),
  ].sort();
  return { red, died: true };
}

{
  const dirty = execFileSync("git", ["status", "--porcelain", "--", ...Object.keys(FILES)], {
    cwd: PKG,
    encoding: "utf8",
  }).trim();
  if (dirty) {
    console.error(
      `::error::refusing to mutate an uncommitted file — commit first.\n  ${dirty}\n` +
        `  A kill skips the restore, and mutated source reads exactly like working source.`,
    );
    process.exit(1);
  }
}

console.log("baseline (unmutated) …");
const base = redSet();
if (base.died) {
  console.error(`::error::the suite already fails before any mutation:\n  ${base.red.join("\n  ")}`);
  process.exit(1);
}
console.log("  0 failures — so every red below is the mutation\n");

const originals = Object.fromEntries(
  Object.entries(FILES).map(([rel, abs]) => [rel, readFileSync(abs, "utf8")]),
);
const seen = new Map();
let problems = 0;

// BEFORE the first mutation. Written after it, the marker would leave open the
// exact window it exists to close.
// ONE marker naming EVERY file this run may touch. Writing one per file
// overwrote the entry (they share a pid), so the marker named whichever came
// LAST — telling a human who falls over it to check the wrong file. Caught by
// scripts/test-mutation-marker.mjs, which asserts the mutated file is named.
writeMarker({
  harness: "@broberg/stripe test/mutations.mjs",
  file: Object.values(FILES).join(", "),
});
try {
for (const m of MUTATIONS) {
  const REL = relOf(m);
  const ABS = absOf(m);
  const original = originals[REL];
  if (!original.includes(m.from)) {
    console.log(`ANCHOR MISSING — ${m.name}\n    the substitution matched nothing, so this mutation never applied`);
    problems++;
    continue;
  }
  const mutated = original.replace(m.from, m.to);
  if (mutated === original) {
    console.log(`ANCHOR NO-OP — ${m.name}`);
    problems++;
    continue;
  }
  writeFileSync(ABS, mutated);
  let r;
  try {
    r = redSet();
  } finally {
    writeFileSync(ABS, original);
    // The guard. A restore that FAILED is otherwise indistinguishable from one
    // that was not needed — which is how buddy's harness lost a file on
    // 2026-08-14 with a green run to show for it. Does not return on mismatch.
    assertRestored({ harness: "@broberg/stripe test/mutations.mjs", file: ABS, expected: original });
  }
  if (!r.died) {
    console.log(`  UNCAUGHT  ${m.name}\n            the suite stayed GREEN — this decision is undefended.`);
    problems++;
    continue;
  }
  if (r.red.length === 0) {
    // "it failed but I cannot see WHICH test" is a third state, and it is the
    // opposite fact from "it survived". Never merge the two.
    console.log(`  UNREADABLE ${m.name}\n            the suite FAILED (so it was caught) but no failing test line could be`);
    console.log(`            parsed. That is a defect in this harness, not evidence about the code.`);
    problems++;
    continue;
  }
  const key = r.red.join("|");
  if (seen.has(key)) {
    console.log(`  DUPLICATE ${m.name}\n            identical red set to "${seen.get(key)}" — one test carries both claims.`);
    problems++;
    continue;
  }
  seen.set(key, m.name);
  console.log(`  killed    ${m.name}  → ${r.red.length} red`);
  for (const t of r.red.slice(0, 2)) console.log(`              · ${t}`);
}

} finally {
  clearMarker();
}

console.log("");
if (problems) {
  console.error(`::error::${problems} mutation(s) uncaught, indistinguishable or never applied.`);
  process.exit(1);
}
console.log(`✓ ${MUTATIONS.length} mutations, 0 uncaught, 0 identical red sets.`);
