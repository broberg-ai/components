#!/usr/bin/env node
// F005.11 - mutation pass for the status primitive.
//
// Two properties: no mutation may go UNCAUGHT, and no two may produce the SAME
// red set - a mutation that reddens everything proves the suite runs, not that
// it discriminates.
//
// Carried over from @broberg/secret-scan's harness, including the three things
// a naive one gets wrong:
//   - it REFUSES to run on an uncommitted source file. `finally` does not run
//     on a kill, and a killed run leaves the source mutated, which reads exactly
//     like working source.
//   - it asserts every mutation's ANCHOR applied. A substitution that silently
//     matched nothing reads exactly like a surviving mutant.
//   - it STRIPS ANSI before parsing the failing lines. Under CI vitest keeps
//     colour on, so an anchored /^\s*x/ matches nothing and a caught mutation
//     is reported as uncaught - a harness that cannot read the red it caused.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
// F081.1 — announce the mutated tree, and PROVE the restore took.
import { writeMarker, clearMarker, assertRestored } from "../../../scripts/mutation-marker.mjs";
import { fileURLToPath } from "node:url";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = {
  index: join(PKG, "src", "index.ts"),
  events: join(PKG, "src", "events.ts"),
  verify: join(PKG, "src", "verify.ts"),
  integrity: join(PKG, "src", "integrity.ts"),
  webhook: join(PKG, "src", "webhook.ts"),
  webhookAdmin: join(PKG, "src", "webhook-admin.ts"),
  delivery: join(PKG, "src", "delivery.ts"),
  gmail: join(PKG, "src", "gmail.ts"),
  lettermint: join(PKG, "src", "lettermint.ts"),
};

// A mutant left on disk by a killed run is indistinguishable from real source.
for (const [name, file] of Object.entries(FILES)) {
  const dirty = execFileSync("git", ["status", "--porcelain", "--", file], { cwd: PKG })
    .toString()
    .trim();
  if (dirty) {
    console.error(
      `refusing to mutate an uncommitted file (src/${name}.ts).\n` +
        `  Commit first: a killed run skips the restore, and mutated source then\n` +
        `  reads exactly like working source.`,
    );
    process.exit(1);
  }
}

const MUTATIONS = [
  // ---- F005.30, Lettermint (src/lettermint.ts) -------------------------------
  {
    name: "the webhook HMAC is keyed without the whsec_ prefix",
    file: "lettermint",
    from: "  const expected = await hmacHex(secret, `${t}.${rawBody}`);",
    to: "  const expected = await hmacHex(secret.replace(/^whsec_/, \"\"), `${t}.${rawBody}`);",
    expect: ["a correctly signed body passes and returns the event"],
  },
  {
    name: "the webhook signature is never compared",
    file: "lettermint",
    from: "  if (!v1s.some((v) => sameHex(v.toLowerCase(), expected))) return { ok: false, reason: \"bad_signature\" };",
    to: "",
    expect: ["a tampered body is refused"],
  },
  {
    name: "the API token rides under the wrong header name",
    file: "lettermint",
    from: "            \"x-lettermint-token\": token,",
    to: "            authorization: `Bearer ${token}`,",
    expect: ["sends through every gate to POST /v1/send"],
  },
  {
    // F005.6 — the outcome that used to emit nothing: success.
    name: "onResult is not called on a successful send",
    file: "index",
    from: "    const sink = config.onResult;\n    if (!sink) return;\n",
    to: "    const sink = config.onResult;\n    if (!sink || (result.ok && !result.skipped)) return;\n",
    expect: ["fires on SUCCESS — the outcome that used to emit nothing"],
  },
  {
    // F005.6 AC#5 — a logging failure must never make the send worse.
    name: "a throwing onResult sink fails the send",
    file: "index",
    from: "      } catch {\n        // A logging failure must never make the send worse (F005.6 AC#5).\n      }",
    to: "      } catch (e) {\n        throw e;\n      }",
    expect: ["a sink that THROWS does not fail the send"],
  },
  {
    // F005.12 — the green direction: a send-only key's 401 read as «nobody is suppressed».
    name: "a failed suppression lookup returns an empty list (everyone looks delivered)",
    file: "index",
    from: '    return fail(\n      "this API key is not authorised to read the suppression list (a send-only key answers 401) — " +\n        "this does NOT mean nobody is suppressed",\n    );\n',
    to: "    return { ok: true, suppressions: [], hasMore: false };\n",
    expect: ["NO failure ever yields a list: 401, 403, 404, 500, network, not-JSON, no data array, a malformed entry, no key"],
  },
  {
    // F005.24 — the key dropped: a resumed queue would send the same mail twice.
    name: "the Idempotency-Key header is not sent (a resumed queue sends twice)",
    file: "index",
    from: '            ...(message.idempotencyKey ? { "Idempotency-Key": message.idempotencyKey } : {}),\n',
    to: "",
    expect: ["goes out as the HTTP header Idempotency-Key, verbatim, and never into the mail itself"],
  },
  {
    // F005.18 — THE DEFECT, RESTORED: the check back below the skip gates, where
    // it never runs without an API key (dev, CI) or off the allowlist (staging).
    // Those are the three places a broken template is cheapest to find, and the
    // three places it was silent. Filed by sanne out of a real cutover.
    name: "the integrity check moves back BELOW the skip gates (dev and CI go blind)",
    file: "index",
    from: "      const integrityReport = checkMailIntegrity(message);\n\n      // Dev kill-switch / ship-dark: never crash a flow when mail is off.",
    to: "      const integrityReport = { findings: [], checked: [], skipped: [] };\n\n      // Dev kill-switch / ship-dark: never crash a flow when mail is off.",
    expect: ["a mailer with NO key still reports the finding"],
  },
  {
    // The OTHER half, and it must redden a DIFFERENT test: one answer for three
    // states is what let a silent outage read as success at ~25 call sites.
    name: "the skip reason collapses to one value (three causes, one answer again)",
    file: "index",
    from: '        const reason: MailSkipReason = config.disabled ? "disabled" : "no-key";',
    to: '        const reason: MailSkipReason = "no-key";',
    expect: ["THREE CAUSES, THREE REASONS"],
  },
  {
    // The rule that keeps the fix from being worse than the bug. A skip turning
    // into { ok:false } would land in every consumer at once.
    name: "a SKIP is refused under enforcing (a dev no-op becomes a hard error)",
    file: "index",
    from: '        return { ok: true, skipped: true, reason, integrity: integrityReport };',
    to: '        return integrity === "enforcing" && integrityReport.findings.length > 0\n          ? { ok: false, error: "integrity", integrity: integrityReport }\n          : { ok: true, skipped: true, reason, integrity: integrityReport };',
    expect: ["A SKIP IS NEVER REFUSED"],
  },
  {
    // F005.13 — the defect, restored: an event outside the vocabulary returns
    // undefined while the signature promises a MailVerdict.
    name: "the off-vocabulary fall-through is dropped (undefined for a new event)",
    file: "events",
    from: "  return Object.prototype.hasOwnProperty.call(VERDICT, event as string)\n    ? VERDICT[event as MailEventType]\n    : 'unknown';",
    to: "  return VERDICT[event as MailEventType];",
    expect: ["answers \"unknown\", never undefined"],
  },
  {
    // ...and the OTHER direction, which looks like a fix and is not: answer
    // 'unknown' for everything. Every off-vocabulary test still passes.
    name: "everything answers unknown (the fix that stops discriminating)",
    file: "events",
    from: "  return Object.prototype.hasOwnProperty.call(VERDICT, event as string)\n    ? VERDICT[event as MailEventType]\n    : 'unknown';",
    to: "  return 'unknown';",
    expect: ["every documented event still maps exactly as it did", "NEGATIVE CONTROL"],
  },
  {
    // The own-property check removed: an object literal inherits
    // Object.prototype, so verdictForEvent('toString') hands back a FUNCTION.
    name: "the own-property check is dropped (an inherited member is returned)",
    file: "events",
    from: "  return Object.prototype.hasOwnProperty.call(VERDICT, event as string)\n    ? VERDICT[event as MailEventType]\n    : 'unknown';",
    to: "  return (VERDICT[event as MailEventType] ?? 'unknown') as MailVerdict;",
    expect: ["not a function, not an object"],
  },
  {
    // THE DEFECT THIS STORY EXISTS TO PREVENT. If "we could not look" renders as
    // "it failed", a consumer writes to a customer to say their address is wrong
    // when the real problem is our own API key.
    name: "unknown collapses into failed (a 401 reads as a bounce)",
    file: "index",
    from: `      ? { verdict: "unknown", reason }`,
    to: `      ? { verdict: "failed", reason }`,
    expect: ["could-not-look is never reported as failure"],
  },
  {
    // The privacy guard. The provider returns the entire message body on this
    // endpoint, and a status object is the first thing a consumer logs.
    name: "the body is returned whether or not the caller asked",
    file: "index",
    from: `      if (options?.includeBody) {`,
    to: `      if (true) {`,
    expect: ["is absent by default, even though the provider sent it"],
  },
  {
    // The mapping nobody gets right by intuition, in the direction that hurts.
    name: "complained is filed under failure (it ARRIVED)",
    file: "events",
    // Anchor updated with F005.13: the switch became a Record, so the same
    // decision now lives on one line. The decision is unchanged — a complaint
    // means the mail ARRIVED and the reader disliked it.
    from: "  complained: 'delivered',",
    to: "  complained: 'failed',",
    expect: ["complained is DELIVERED"],
  },
  {
    // One of the four events that used to be dropped, taken back out.
    name: "email.suppressed is dropped again (a non-delivery goes silent)",
    file: "events",
    from: `  'suppressed',\n];`,
    to: `];`,
    expect: ["email.suppressed"],
  },
  {
    // F005.15, DEFECT 1 RESTORED. Resend puts SPF on send.<domain>; looking at
    // the apex called helpdesk's verified domain broken for three months.
    name: "SPF is looked up on the apex only (one level beside where it lives)",
    file: "verify",
    from: "  spfHosts: (d) => [`send.${d}`, d],",
    to: "  spfHosts: (d) => [d],",
    expect: ["support.fdsundhed.dk reports ok"],
  },
  {
    name: "MX is looked up on the apex only",
    file: "verify",
    from: "  mxHosts: (d) => [`send.${d}`, d],",
    to: "  mxHosts: (d) => [d],",
    expect: ["says WHICH hostname carried each record"],
  },
  {
    // F005.15, DEFECT 2 RESTORED — the false green, and the worse of the two.
    // Any MX at all was accepted, so a Google-hosted domain was told its SES
    // bounces would come back.
    name: "MX is judged by presence again (a Google MX clears the SES check)",
    file: "verify",
    from: "      (mx) => mx.some((r) => matchesSuffix(r.exchange, layout.mxSuffixes)),",
    to: "      (mx) => mx.length > 0,",
    expect: ["a Google MX does not carry SES bounces"],
  },
  {
    // The same shape on SPF: prefix accepted, authorisation never checked.
    name: "SPF is judged by its v=spf1 prefix again (include: is never checked)",
    file: "verify",
    from: "        return record.startsWith('v=spf1')\n          && layout.spfMechanisms.some((m) => record.includes(m.toLowerCase()));",
    to: "        return record.startsWith('v=spf1');",
    expect: ["an SPF record that does not authorise the provider is not ok"],
  },
  {
    // More hostnames means more ways to fail silently. A failed lookup must not
    // decay into a confident "the record is absent".
    name: "a failed lookup decays into missing (a resolver hiccup becomes a false alarm)",
    file: "verify",
    from: "  return sawUnknown ? { state: 'unknown' } : { state: 'missing', presentButUnmatched };",
    to: "  return { state: 'missing', presentButUnmatched };",
    expect: ["keeps the record unknown, never missing"],
  },
  {
    // "spf: ok" without the hostname is a claim a reader cannot re-run.
    name: "the record no longer says where it was found",
    file: "verify",
    from: "  if (spf === 'ok') foundAt.spf = spfProbe.host;",
    to: "  if (spf === 'ok') foundAt.spf = undefined;",
    expect: ["says WHICH hostname carried each record"],
  },
  {
    // F005.17 — the lookup removed entirely: back to reasoning about DMARC in a
    // comment and never asking.
    name: "the DMARC lookup is dropped (the policy is reasoned about, never resolved)",
    file: "verify",
    from: "  const dmarcState = dmarcProbe.state;",
    to: "  const dmarcState = 'ok';",
    expect: ["a TXT that is NOT a policy yields missing"],
  },
  {
    // THE ONE THAT MATTERS: "the name answered" accepted as "there is a policy".
    // A google-site-verification at _dmarc.<domain> would clear the check.
    name: "the policy check is loosened to 'a TXT exists' (a non-policy passes)",
    file: "verify",
    from: "  return parts.join('').trim().toLowerCase().startsWith('v=dmarc1');",
    to: "  return parts.join('').trim().length > 0;",
    expect: ["a TXT that is NOT a policy yields missing"],
  },
  {
    // includes instead of startsWith — RFC 7489 requires the version tag first,
    // so a TXT merely MENTIONING the string is not a policy.
    name: "startsWith becomes includes (a record that mentions v=DMARC1 passes)",
    file: "verify",
    from: "startsWith('v=dmarc1')",
    to: "includes('v=dmarc1')",
    expect: ["does not START with it is not a policy"],
  },
  {
    // The case-insensitive fold dropped: a valid v=dmarc1 reads as missing —
    // a confident false alarm about a domain that is fine.
    name: "the prefix match becomes case-SENSITIVE (a valid v=dmarc1 reads as missing)",
    file: "verify",
    from: "  return parts.join('').trim().toLowerCase().startsWith('v=dmarc1');",
    to: "  return parts.join('').trim().startsWith('v=DMARC1');",
    expect: ["CASE-INSENSITIVE"],
  },
  {
    // The organisational-domain fallback removed: send.broberg.ai reports no
    // policy while a receiver would find one. F005.15's defect, one record over.
    name: "the org-domain fallback is dropped (a domain that passes DMARC reports missing)",
    file: "verify",
    from: "  for (let i = 0; i <= labels.length - 2; i++) hosts.push(`_dmarc.${labels.slice(i).join('.')}`);",
    to: "  hosts.push(`_dmarc.${domain}`);",
    expect: ["falls back to the ORGANISATIONAL domain"],
  },
  {
    // The FIRST version of this function, restored. It jumped straight to the
    // last two labels, so `send.example.co.uk` never asked `_dmarc.example.co.uk`
    // and a UK customer with a correct policy was told to create it again.
    // Found reviewing this card's own code, not by a consumer.
    name: "back to the last-two-labels rule (a four-label name skips its real org domain)",
    file: "verify",
    from: "  for (let i = 0; i <= labels.length - 2; i++) hosts.push(`_dmarc.${labels.slice(i).join('.')}`);",
    to: "  hosts.push(`_dmarc.${domain}`); if (labels.length > 2) hosts.push(`_dmarc.${labels.slice(-2).join('.')}`);",
    expect: ["asks the real organisational domain under a multi-part suffix"],
  },
  {
    // The floor removed — the walk goes all the way to the bare TLD. A policy
    // published at `_dmarc.dk` would then be reported as every .dk domain's own:
    // a false `ok` on a security property, worse than the miss the walk fixes.
    name: "the two-label floor is dropped (a TLD's policy reads as ours)",
    file: "verify",
    from: "  for (let i = 0; i <= labels.length - 2; i++) hosts.push(`_dmarc.${labels.slice(i).join('.')}`);",
    to: "  for (let i = 0; i <= labels.length - 1; i++) hosts.push(`_dmarc.${labels.slice(i).join('.')}`);",
    expect: ["NEVER asks a bare TLD"],
  },
  {
    // The other direction: the policy location follows SPF/MX under send.
    name: "the DMARC lookup moves under the send subdomain (it is fixed by RFC, not by provider)",
    file: "verify",
    // RE-ANCHORED with the walk-up rewrite. The old `from` was the array
    // initialiser that rewrite deleted, so this stopped applying — and the
    // harness said so, loudly: "ANCHOR MISSING — the substitution matched
    // nothing, so this mutation was never applied", counted as uncaught. That
    // is the contract earning its keep: a mutation that does not apply reads
    // exactly like one that survived, and only the anchor check tells them
    // apart. TWO anchors went stale in that rewrite; I re-anchored one and
    // missed this one, and the harness found what I did not.
    from: "  for (let i = 0; i <= labels.length - 2; i++) hosts.push(`_dmarc.${labels.slice(i).join('.')}`);",
    to: "  for (let i = 0; i <= labels.length - 2; i++) hosts.push(`_dmarc.send.${labels.slice(i).join('.')}`);",
    expect: ["the lookup is _dmarc.<domain>"],
  },
  {
    // F005.16 — the link check removed: a relative href goes back out to a
    // paying customer, where Outlook reads it as a file path.
    name: "the relative-link check is dropped (a /da/shop href reaches the customer)",
    file: "integrity",
    from: "      if (!href || SAFE_LINK.test(href)) continue;",
    to: "      continue;",
    expect: ["a relative href"],
  },
  {
    // THE ONE THAT MATTERS, and it is the opposite direction. sanne shipped a
    // guard that rewrote mailto: and tel: to `#`, breaking the two links a
    // customer needs most. Over-rejection is the failure mode here.
    name: "mailto: and tel: are no longer safe (the guard breaks the links that matter)",
    file: "integrity",
    from: "const SAFE_LINK = /^(?:https?:|mailto:|tel:|sms:|cid:|data:|#|\\/\\/)/i;",
    to: "const SAFE_LINK = /^(?:https?:|#)/i;",
    expect: ["mailto: passes untouched"],
  },
  {
    name: "the placeholder check is dropped (the subject arrives as {{subject}})",
    file: "integrity",
    from: "    for (const [where, body] of [",
    to: "    for (const [where, body] of [] as Array<['subject' | 'html' | 'text', string]>) if (false) for (const _ of [",
    expect: ["the customer received the SUBJECT LINE"],
  },
  {
    name: "a mistyped content-id is accepted (the identical broken square, unreported)",
    file: "integrity",
    from: "      if (ids.has(id)) continue;",
    to: "      if (ids.size > 0) continue;",
    expect: ["a MISTYPED content-id is caught"],
  },
  {
    // "could not look" collapsed into "found nothing" — this package's own
    // recurring defect, in the report that exists to prevent it.
    name: "a check that did not RUN is reported as clean",
    file: "integrity",
    from: '    skipped.push({ check: "links", reason: "no html body — there are no links to read" });',
    to: "    checked.push(\"links\");",
    expect: ["NOT PERFORMED"],
  },
  {
    // F115.2 — the placeholder scan is a linear indexOf loop now (the regex was polynomial:
    // CodeQL js/polynomial-redos). A failed "{{" must resume AFTER the "}" it ran into; resuming one
    // character on rescans the same stretch for every "{{" — quadratic. The suite's assertion is a
    // TIME, because the property is "it terminates"; this mutation proves it can fail.
    name: "a failed {{ restarts the scan one character on, so many {{ and one stray } is quadratic again",
    file: "integrity",
    from: "else i = e + 1;",
    to: "else i = s + 1;",
    expect: ["no rescan per start"],
  },
  {
    // F005.21 — replaying an event the provider already delivered, or is still
    // retrying, sends it twice; replayFailed must touch ONLY failed ones.
    name: "replayFailed replays every event, not only the failed ones",
    file: "webhookAdmin",
    from: '          if (e.status !== "failed") continue;\n',
    to: "",
    expect: ["replays every failed event across pages, and nothing else"],
  },
  {
    // F005.7 AC1 — a no-op verifier: every signature "matches". The tampered-body
    // case must go red, or the forged-body test proves nothing.
    name: "verifyWebhook accepts any signature (a no-op verifier)",
    file: "webhook",
    from: "  return { ok: false, reason: 'no_signature_match' };\n}\n",
    to: "  return { ok: true };\n}\n",
    expect: ["a forged body with a valid-looking signature is rejected", "valid-looking JSON whose bytes differ from what was signed is refused before parsing"],
  },
  {
    // F005.7 AC6 — the handler parses and delivers without honouring the verdict.
    name: "handleMailWebhook ignores a failed verification",
    file: "webhook",
    from: "  if (!verified.ok) {\n",
    to: "  if (false) {\n",
    expect: ["401s an unverified request and never calls onEvent", "hono: a missing secret answers 401 and never calls onEvent"],
  },
  {
    // F005.21 — a rotation list that ends up empty must still mean "no secret",
    // never fall through to a verifier with nothing to compare against.
    name: "an empty secret list is no longer refused as no_secret",
    file: "webhook",
    from: "  if (secrets.length === 0) return { ok: false, reason: 'no_secret' };\n",
    to: "",
    expect: ["an empty list is no secret"],
  },
  {
    // F005.26 — p=none passes as if it were enforced: BIMI would be promised on a domain that cannot show it.
    name: "a non-enforcing DMARC policy is accepted for BIMI",
    file: "verify",
    from: "    if (p !== 'quarantine' && p !== 'reject') {\n",
    to: "    if (false) {\n",
    expect: ["p=none and a missing rua are each named"],
  },
  {
    // F005.27 — the square rule dropped: a 2:1 banner logo passes, and Gmail shows initials instead.
    name: "a non-square BIMI logo passes the check",
    file: "verify",
    from: "    else if (parts[2] !== parts[3]) add('square'",
    to: "    else if (false) add('square'",
    expect: ["a non-square viewBox is named; a missing one is named differently"],
  },
  {
    // F005.27 — any href accepted: an external reference (a tracking pixel, a remote file) passes.
    name: "an external href passes the BIMI logo check",
    file: "verify",
    from: "    if (!m[1]!.startsWith('#')) {",
    to: "    if (false) {",
    expect: ["an external href is named; a same-file #id is fine"],
  },
  {
    // F005.26 (review) — sp= ignored: `p=reject; sp=none` would promise BIMI on send.<domain>, which enforces nothing.
    name: "a subdomain is judged by the organisation's p= instead of sp=",
    file: "verify",
    from: "    const tag = viaOrg && t.sp !== undefined ? 'sp' : 'p';\n",
    to: "    const tag = 'p';\n",
    expect: ["a subdomain under the organisational record is judged by sp=, not p= (p=reject; sp=none is NOT enforced)"],
  },
  {
    // F005.26 — a DNS failure reported as "missing" sends people to add records that may already exist.
    name: "a DNS failure is reported as absent",
    file: "verify",
    from: "      if (!ABSENT_CODES.has((err as { code?: string }).code ?? '')) unknown = true;\n",
    to: "",
    expect: ["a DNS failure is \"unknown\", never \"missing\""],
  },
  {
    // F005.22 — removing a rule must turn its test red.
    name: "the template-literal rule is gone",
    file: "integrity",
    from: "      { check: \"template-literal\", re: TEMPLATE_LITERAL, consequence: \"the recipient receives the code itself \u2014 a template literal was never evaluated\" },\n",
    to: "",
    expect: ["${x}: a template literal that was never evaluated"],
  },
  {
    // F005.22 — removing a rule must turn its test red.
    name: "the single-brace rule is gone",
    file: "integrity",
    from: "      { check: \"single-brace\", re: SINGLE_BRACE, consequence: \"the recipient receives the placeholder itself \u2014 the value was never filled in\" },\n",
    to: "",
    expect: ["{x}: a single-brace placeholder"],
  },
  {
    // F005.22 — removing a rule must turn its test red.
    name: "the undefined-value rule is gone",
    file: "integrity",
    from: "      { check: \"undefined-value\", re: UNDEFINED_TEXT, html: UNDEFINED_HTML, consequence: \"the recipient reads \u00abundefined\u00bb where a value belongs \u2014 it was missing when the mail was built\" },\n",
    to: "",
    expect: ["\u00abundefined\u00bb where a value belongs"],
  },
  {
    // F005.22 — removing a rule must turn its test red.
    name: "the object-value rule is gone",
    file: "integrity",
    from: "      { check: \"object-value\", re: OBJECT_OBJECT, consequence: \"the recipient reads \u00ab[object Object]\u00bb \u2014 an object was put where text belongs\" },\n",
    to: "",
    expect: ["\u00ab[object Object]\u00bb anywhere"],
  },
  {
    // F005.32
    name: "an image is given the src of a later tag",
    file: "integrity",
    from: "    if (e && e.index < s.index) i = e.index + 1;",
    to: "    if (false) i = e!.index + 1;",
    expect: ["finds what the patterns it replaced found"],
  },
  {
    // F005.22 — a relative image passes as if it could load.
    name: "relative images are let through",
    file: "integrity",
    from: "      if (SAFE_IMG.test(src)) continue;\n",
    to: "      continue;\n",
    expect: ["an image with no domain to load from"],
  },
  {
    // F005.23
    name: "another project's mail is returned (no recipient filter)",
    file: "delivery",
    from: "      if (!rcpts.some((r) => addr(r) === to)) continue;\n",
    to: "",
    expect: ["returns exactly the mails to that recipient"],
  },
  {
    // F005.23
    name: "a send-only key reads as an empty list",
    file: "delivery",
    from: "      return { ok: false, reason: \"read_not_permitted\"",
    to: "      return { ok: true, mails: [], truncated: false }; return { ok: false, reason: \"read_not_permitted\"",
    expect: ["a send-only key (401 or 403) is read_not_permitted"],
  },
  {
    // F005.23
    name: "only the first page is read",
    file: "delivery",
    from: "    after = last.id;\n",
    to: "    return { ok: true, mails, truncated: false };\n",
    expect: ["across two pages"],
  },
  {
    // F005.23
    name: "paging continues past since",
    file: "delivery",
    from: "    if (passedSince || !body.has_more",
    to: "    if (!body.has_more",
    expect: ["paging STOPS once since is passed"],
  },
  {
    // F005.14
    name: "an unknown Resend status is permission",
    file: "verify",
    from: "    default:\n      // A status Resend added after this release.",
    to: "    default:\n      return 'yes';\n      // A status Resend added after this release.",
    expect: ["a status we invent"],
  },
  {
    // F005.14
    name: "could-not-ask is reported as not_started",
    file: "verify",
    from: "  if (!config.apiKey) return fail('no API key, so Resend was never asked');\n",
    to: "  if (!config.apiKey) return { ok: true, domain, registered: true, status: 'not_started', knownStatus: true, maySend: 'no' };\n",
    expect: ["could-not-ask is ok:false"],
  },
  {
    // F005.14
    name: "DNS ok decides permission",
    file: "verify",
    from: "  return { domain: dns.domain, dns, resend, maySend: resend.maySend };",
    to: "  return { domain: dns.domain, dns, resend, maySend: dns.ok ? 'yes' : resend.maySend };",
    expect: ["DNS all ok + Resend pending"],
  },
  {
    // F005.20 — a transport is a credential: without this the mailer reads no-key.
    name: "a transport does not count as a credential",
    file: "index",
    from: "const hasCredential = !!config.transport || !!config.apiKey;",
    to: "const hasCredential = !!config.apiKey;",
    expect: ["a transport makes the mailer live without a Resend key"],
  },
  {
    // F005.20 — the gates stand IN FRONT of the transport: move it above the allowlist.
    name: "the transport is reached before the allowlist gate",
    file: "index",
    from: "      if (!mailAllowed(message.to, { live, allowlist: config.allowlist })) {",
    to: "      if (!config.transport && !mailAllowed(message.to, { live, allowlist: config.allowlist })) {",
    expect: ["not live and not allowlisted"],
  },
  {
    // F005.20 — the token must never reach an error string.
    name: "the Gmail error is not redacted",
    file: "gmail",
    from: 'const redact = (s: string) => s.split(token).join("[redacted]");',
    to: "const redact = (s: string) => s;",
    expect: ["an error body that echoes the token is redacted"],
  },
  {
    // F005.20 — a CR/LF in a raw header value must be refused, not passed through.
    name: "header line breaks pass through",
    file: "gmail",
    from: "if (/[\\r\\n]/.test(value) || /[\\r\\n:]/.test(name)) throw new HeaderInjection(name);",
    to: "",
    expect: ["a line break in a raw header value is refused"],
  },
  {
    // F005.20 — In-Reply-To is what threads the reply for the recipient.
    name: "In-Reply-To is dropped",
    file: "gmail",
    from: '  if (m.inReplyTo) lines.push(header("In-Reply-To", m.inReplyTo));\n',
    to: "",
    expect: ["threads: In-Reply-To + References"],
  },
  // F005.29 — a diagnostic must never repeat the caller's input (mailworker measured an API key in `summary`).
  {
    name: "key-shaped strings are repeated unredacted",
    file: "verify",
    from: "const redacted = raw.slice(0, 2000).replace(KEY_SHAPED, '[redacted]');",
    to: "const redacted = raw.slice(0, 2000);",
    expect: ["a string that IS a key"],
  },
  {
    name: "a long string is repeated in full (no cap)",
    file: "verify",
    from: "return redacted.length > ECHO_MAX ? `${redacted.slice(0, ECHO_MAX)}\u2026` : redacted;",
    to: "return redacted;",
    expect: ["a very long string"],
  },
  {
    name: "a non-string is serialised back to the caller instead of named by its type",
    file: "verify",
    from: "if (typeof raw !== 'string') return `<${typeName(raw)}, not a string>`;",
    to: "if (typeof raw !== 'string') return JSON.stringify(raw);",
    expect: ["an object carrying an API key"],
  },
  {
    name: "senderDomain no longer rejects a non-string with a typed error",
    file: "verify",
    from: "  if (from !== undefined && from !== null && typeof from !== 'string') {\n    throw new TypeError(`senderDomain: expected a string, got ${typeName(from)} \u2014 pass a domain, an address, or \"Name <address>\".`);\n  }\n",
    to: "",
    expect: ["a non-string is named by its TYPE"],
  },
  {
    name: "verifySendingDomain echoes its raw input in domain",
    file: "verify",
    from: "      domain: echoSafe(rawFrom),\n      spf: 'unknown',",
    to: "      domain: rawFrom as string,\n      spf: 'unknown',",
    expect: ["verifySendingDomain: an object carrying an API key"],
  },
  {
    name: "checkBrandReadiness echoes its raw input in domain",
    file: "verify",
    from: "return { domain: echoSafe(rawFrom), dmarc: 'unknown'",
    to: "return { domain: rawFrom as string, dmarc: 'unknown'",
    expect: ["checkBrandReadiness: an object carrying an API key"],
  },
  {
    name: "checkResendDomain echoes its raw input in domain",
    file: "verify",
    from: "domain: echoSafe(rawFrom ?? ''), reason: 'could_not_ask'",
    to: "domain: String(rawFrom ?? ''), reason: 'could_not_ask'",
    expect: ["checkResendDomain: a string that IS a key"],
  },
  {
    name: "a mail with no recipient is sent again (F114.1)",
    file: "index",
    from: "      if (recipients.length === 0) {",
    to: "      if (false) {",
    expect: ["is refused and nothing is sent: to=[]", "a mailer that is not live refuses it too"],
  },
  {
    name: "a whitespace-only recipient counts as a recipient (F114.1)",
    file: "index",
    from: "typeof x === \"string\" && x.trim() !== \"\"",
    to: "typeof x === \"string\" && x !== \"\"",
    expect: ["is refused and nothing is sent: to=\"   \""],
  },
];


const backup = mkdtempSync(join(tmpdir(), "mailmut-"));
const originals = {};
for (const [name, file] of Object.entries(FILES)) {
  originals[name] = readFileSync(file, "utf8");
  copyFileSync(file, join(backup, `${name}.ts`));
}

// Built from a char code so no literal escape byte lives in this file.
const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g");

let uncaught = 0;
const redSets = [];

// BEFORE the first mutation. Written after it, the marker would leave open the
// exact window it exists to close. The file named is the first of the several
// this harness rotates through; it is updated per mutation below.
writeMarker({ harness: "@broberg/mail test/mutations.mjs", file: Object.values(FILES)[0] });
try {
  for (const m of MUTATIONS) {
    const file = FILES[m.file];
    const original = originals[m.file];
    if (!original.includes(m.from)) {
      console.log(`ANCHOR MISSING - ${m.name}`);
      console.log("  the substitution matched nothing, so this mutation was never applied");
      uncaught++;
      continue;
    }
    const mutated = original.replace(m.from, m.to);
    if (mutated === original) {
      console.log(`ANCHOR NO-OP - ${m.name}`);
      uncaught++;
      continue;
    }

    // This harness rotates across several files, so the marker has to name the
    // one that is broken RIGHT NOW — a reader who opens it wants that file, not
    // the first one the run happened to touch.
    writeMarker({ harness: "@broberg/mail test/mutations.mjs", file });
    writeFileSync(file, mutated);
    let out = "";
    let died = false;
    try {
      execFileSync("pnpm", ["exec", "vitest", "run"], { cwd: PKG, stdio: "pipe" });
    } catch (e) {
      out = (e.stdout?.toString() ?? "") + (e.stderr?.toString() ?? "");
      died = true;
    } finally {
      writeFileSync(file, original);
      // The guard. A restore that FAILED is otherwise indistinguishable from one
      // that was not needed — which is how buddy's harness lost a file on
      // 2026-08-14 with a green run to show for it. Does not return on mismatch.
      assertRestored({ harness: "@broberg/mail test/mutations.mjs", file, expected: original });
    }

    if (!died) {
      console.log(`UNCAUGHT - ${m.name}`);
      console.log("  the suite stayed GREEN with this mutation applied");
      uncaught++;
      continue;
    }

    const clean = out.replace(ANSI, "");
    const red = [
      ...new Set(
        clean
          .split("\n")
          .filter((l) => /^\s*(\u00d7|\u2715|FAIL)/.test(l))
          // STRIP THE DURATION. vitest appends "10ms" / "1ms" / "2s" to each
          // failing line, and the identical-red-set check below compares these
          // strings. With the timing left in, two mutations that redden exactly
          // the SAME tests still compare unequal whenever one run was a
          // millisecond slower — so the discrimination check passed by accident.
          // Measured 2026-09-10: this harness reported "0 identical red sets"
          // locally and "1" in CI, same 24 mutations, same red counts. The CI
          // answer was the true one. A check whose verdict depends on how fast
          // the machine is, is not a check.
          .map((l) => l.trim().replace(/\s+\d+(?:\.\d+)?m?s$/, "")),
      ),
    ];

    // "the suite died but I cannot see WHICH test" is a third state, and it must
    // not be reported as "the mutation survived". They are opposite facts.
    if (red.length === 0) {
      console.log(`UNREADABLE - ${m.name}`);
      console.log("  the suite FAILED (so the mutation WAS caught) but no failing test");
      console.log("  line could be parsed, so this harness cannot say which test caught");
      console.log("  it. That is a defect in the harness, not evidence about the code.");
      clean.split("\n").filter(Boolean).slice(-6).forEach((l) => console.log(`     ${l.trim()}`));
      uncaught++;
      redSets.push(`unreadable:${m.name}`);
      continue;
    }

    const hit = m.expect.every((e) => red.some((l) => l.includes(e)));
    redSets.push(red.join("|"));
    console.log(`  ${hit ? "caught   " : "WRONG RED"} ${m.name}  -> ${red.length} red`);
    red.slice(0, 3).forEach((l) => console.log(`               . ${l}`));
    if (!hit) {
      console.log(`     expected all of: ${m.expect.join(" . ")}`);
      uncaught++;
    }
  }
} finally {
  for (const [name, file] of Object.entries(FILES)) {
    copyFileSync(join(backup, `${name}.ts`), file);
    assertRestored({ harness: "@broberg/mail test/mutations.mjs", file, expected: originals[name] });
  }
  rmSync(backup, { recursive: true, force: true });
  clearMarker();
}

// NAME THE PAIR. "two mutations produced identical red sets" sends the reader to
// re-run 24 mutations by hand to find out which two; the harness already knows.
const collisions = [];
{
  const seen = new Map();
  redSets.forEach((sig, i) => {
    if (seen.has(sig)) collisions.push([MUTATIONS[seen.get(sig)].name, MUTATIONS[i].name, sig]);
    else seen.set(sig, i);
  });
}
const identical = collisions.length > 0;
if (identical) {
  console.log("\nIDENTICAL RED SETS - one test is carrying both mutations, so only one of them is proven:");
  for (const [a, b, sig] of collisions) {
    console.log(`  . ${a}`);
    console.log(`  . ${b}`);
    sig.split("|").forEach((l) => console.log(`      both reddened: ${l}`));
  }
}
console.log(
  `\n${identical || uncaught ? "FAIL" : "OK"} - ${MUTATIONS.length} mutations, ${uncaught} uncaught, ${identical ? 1 : 0} identical red sets.`,
)
process.exit(uncaught === 0 && !identical ? 0 : 1);
