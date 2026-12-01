// F035.11 — the mutation pass for the announced axis.
//
// Two properties: no mutation may go UNCAUGHT, and no two may produce the SAME
// red set — a mutation that reddens everything proves the suite runs, not that
// it discriminates.
//
// THREE THINGS THIS HARNESS DOES THAT A NAIVE ONE DOES NOT, all learned the
// expensive way on 2026-08-29 in @broberg/theme:
//   · it REFUSES to run on an uncommitted file — `finally` does not run on a
//     kill, and a killed run leaves the source mutated, which reads exactly like
//     working source;
//   · it deletes the report before each run, so a stale one cannot stand in for
//     a fresh pass;
//   · it keeps the EXIT CODE. vitest writes `success: true` even when the
//     process dies, so a crashed suite otherwise reads as "nothing failed" and a
//     load-bearing guard gets reported as undefended.
//
// WHAT THIS HARNESS CANNOT MUTATE, so nobody wastes an hour on a false uncaught:
// anything whose test reads `dist/`. It rewrites src and re-runs vitest WITHOUT
// rebuilding, so test/shipped-types.test.ts (which asserts on the published
// .d.ts) would read the previous build and stay green — reported as UNCAUGHT
// while the seal is in fact working. That seal's red was proven directly
// instead: see 0.7.1, where it caught the fix's own first draft.
//
//   node test/mutations.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// F081.1 — announce the mutated tree, and PROVE the restore took.
import { writeMarker, clearMarker, assertRestored } from '../../../scripts/mutation-marker.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(HERE, 'src/index.ts');
const SRC_FOR_GUARD = 'src';
// A mutation may name another source file (F079.6: the personal-data patterns).
const fileOf = (m) => (m.file ? join(HERE, m.file) : SRC);

const MUTATIONS = [
  // F035.23 — the left boundary removed: "klassisk-…" in a URL is an OpenAI key again.
  {
    name: 'openai sk- matches in the middle of a word (F035.23, restored)',
    from: '    regex: /\\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,',
    to: '    regex: /sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,',
  },
  // The whole defect, restored: every candidate is plausible again.
  {
    name: 'the plausibility test always says yes (the 0.5.1 defect, restored)',
    from: '  return /\\d/.test(candidate) || candidate.length >= 16;',
    to: '  return candidate.length >= 0;',
  },
  // The opposite failure, and it is just as bad: the axis stops protecting.
  {
    name: 'the plausibility test always says no (the axis is silently useless)',
    from: '        if (!core || !plausibleSecretValue(core)) return match;',
    to: '        if (true) return match;',
  },
  // Only the digit half. `hunter2` still goes; a long digit-free password stays.
  {
    name: 'only the digit rule survives (length alone no longer qualifies)',
    from: '  return /\\d/.test(candidate) || candidate.length >= 16;',
    to: '  return /\\d/.test(candidate);',
  },
  // Only the length half. A long value goes; `hunter2` — the documented case —
  // is silently left in the text.
  {
    name: 'only the length rule survives (the documented hunter2 case leaks)',
    from: '  return /\\d/.test(candidate) || candidate.length >= 16;',
    to: '  return candidate.length >= 16;',
  },
  // THE THRESHOLD ITSELF. Measured before the boundary fixtures existed: this
  // exact mutation left all 178 tests green, so the 16 could have sat anywhere
  // in a nine-character window unnoticed.
  {
    name: 'the digit-free floor moves by one (16 -> 17)',
    from: '  return /\\d/.test(candidate) || candidate.length >= 16;',
    to: '  return /\\d/.test(candidate) || candidate.length >= 17;',
  },
  // The two entry points disagree about the same input.
  {
    name: 'hasAnnouncedSecret stops agreeing with redactSecrets',
    from: '    if (core && plausibleSecretValue(core)) {',
    to: '    if (true) {',
  },
  // ---- F035.12 -----------------------------------------------------------
  // D1: the delimiters go back to being swallowed into the replaced span.
  {
    name: 'D1 restored — a wrapping delimiter is deleted by the redaction',
    from: "        return prefix + lead + redactionMarker(ANNOUNCED_LABEL) + trail;",
    to: "        return prefix + redactionMarker(ANNOUNCED_LABEL);",
  },
  // D2: the quote between the label and the separator blocks the match again,
  // so a JSON-shaped announcement passes untouched. This is the LEAK.
  {
    name: 'D2 restored — a quoted key is never matched (the JSON leak)',
    from: "|apinøgle|secret|pwd)[\"'`\\]]?\\s*[:=]\\s*)(\\S+)/gi;",
    to: "|apinøgle|secret|pwd)\\s*[:=]\\s*)(\\S+)/gi;",
  },
  // The marker guard: a format-recognised key inside delimiters is flattened to
  // the generic label and the text stops saying what kind of key it was.
  {
    name: 'the already-redacted guard is dropped — a quoted format key is flattened',
    from: '        if (value.includes(MARKER_PREFIX)) return match;',
    to: '        if (false) return match;',
  },
  // THE FLOOR MUTATION, and it exists to keep a fix OUT rather than in.
  // buddy measured the digit branch over 41,095 texts: Sommer2026! is 11
  // characters, and prose in the same band cannot be separated by form. So the
  // branch stays conservative ON PURPOSE. Anyone who "tidies" this by adding a
  // floor gets a red test instead of a leaked password.
  {
    name: 'a floor is introduced on the digit branch (leaks Sommer2026!)',
    from: '  return /\\d/.test(candidate) || candidate.length >= 16;',
    to: '  return (/\\d/.test(candidate) && candidate.length >= 12) || candidate.length >= 16;',
  },
  // valueOnly stops being opt-in: every caller receives the weak guesses,
  // including the surfaces that cannot render uncertainty.
  {
    name: 'the valueOnly gate is removed from classify (guesses become defaults)',
    from: '  if (!opts?.valueOnly) return null;',
    to: '  if (false) return null;',
  },
  // ...and the other direction: the option is accepted and ignored, so beacon
  // opts in and still leaks. A success-shaped non-answer.
  {
    name: 'valueOnly is accepted and IGNORED in redactSecrets',
    from: '  if (opts?.valueOnly) {',
    to: '  if (false) {',
  },
  // The exported regexes go back to carrying /g, so measuring one corrupts it.
  {
    name: 'exported patterns are global again — inspecting one changes its answer',
    from: "      Object.freeze({ ...p, regex: new RegExp(p.regex.source, p.regex.flags.replace('g', '')) }),",
    to: "      Object.freeze({ ...p, regex: new RegExp(p.regex.source, p.regex.flags) }),",
  },
  // DELIBERATELY ABSENT, recorded rather than left as a gap: "a rejected
  // candidate is rebuilt as `prefix + value` instead of returned as `match`".
  // It cannot be killed because it is EQUIVALENT BY CONSTRUCTION — the two
  // capture groups together ARE the whole match, so the two expressions produce
  // the same string for every input. An unkillable mutation is not a hole in the
  // suite; reporting it as UNCAUGHT would be the suite lying about itself. The
  // reason `return match` is still written that way is in a comment beside it.
  // ── F035.13 ────────────────────────────────────────────────────────────
  {
    // THE DEFECT, RESTORED: no secret-key pattern at all. 0.7.2 redacted the
    // access key id and left the credential beside it, under a marker that told
    // the reader the text had been cleaned.
    name: 'the AWS secret-key field pattern is gone (only the harmless half is redacted)',
    from: "[^\\s\"'`,;]{20,}/gi,",
    to: "[A-Za-z0-9/+=]{40}/gi,",
    _placeholder: true,
    to: "    regex: /\\bthis-field-name-cannot-occur\\b/gi,",
  },
  {
    // The pair rule removed: a credential whose field name we did not
    // anticipate — Terraform's `secret_key` — goes back to the clear.
    name: 'the paired rule is gone (a secret under an unanticipated field name survives)',
    from: "    label: 'aws-secret-access-key-paired',",
    to: "    label: 'aws-secret-access-key-paired-disabled',",
  },
  {
    // The anchor removed — the crying-wolf direction. Any 40-char base64 string
    // becomes a secret, so git hashes and integrity digests start being
    // redacted, and a scanner that cries wolf gets switched off.
    name: 'the paired rule loses its id anchor (every base64 string becomes a secret)',
    from: "    regex: /(?<![A-Za-z0-9/+])(?=[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=]))(?<=(?:AKIA|ASIA)[0-9A-Z]{16}[\\s\\S]{0,80})[A-Za-z0-9/+=]{40}/g,",
    to: "    regex: /(?<![A-Za-z0-9/+])(?=[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=]))(?<=[\\s\\S]{0,80})[A-Za-z0-9/+=]{40}/g,",
  },
  {
    // F035.18 — the 0.11.0 ordering restored: the 100-char id search runs at
    // every position before the cheap guards. Same matches, and 400 KB of text
    // without whitespace takes 30+ seconds again. Only the timing test sees it.
    name: 'the paired rule runs its expensive lookbehind first again (long input hangs)',
    from: "    regex: /(?<![A-Za-z0-9/+])(?=[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=]))(?<=(?:AKIA|ASIA)[0-9A-Z]{16}[\\s\\S]{0,80})[A-Za-z0-9/+=]{40}/g,",
    to: "    regex: /(?<=(?:AKIA|ASIA)[0-9A-Z]{16}[\\s\\S]{0,80})(?<![A-Za-z0-9/+])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/g,",
  },
  {
    // ASIA taken back out: an assumed-role dump reads as clean again.
    name: 'temporary STS credentials are unmatched again (ASIA dropped)',
    from: "    regex: /\\bASIA[0-9A-Z]{16}\\b/g,",
    to: "    regex: /\\bASIA-cannot-occur[0-9A-Z]{16}\\b/g,",
  },
  {
    // The two AWS id kinds collapsed back into one label: a reader can no
    // longer tell a key that must be rotated from one that may have expired.
    name: 'ASIA and AKIA share one label again (the response differs and the marker stops saying which)',
    from: "    label: 'aws-temporary-access-key-id',",
    to: "    label: 'aws-access-key-id',",
  },
  {
    // cardmem's finding, restored: pinning AWS's exact 40 puts a shape
    // assumption on top of a name anchor, so a Tigris/R2/MinIO secret under a
    // variable literally named AWS_SECRET_ACCESS_KEY stays in the clear.
    name: 'the field rule demands AWS\'s exact 40 again (an S3-compatible secret survives)',
    from: "(?=[\\s\"'`,;)]|$))[^\\s\"'`,;]{20,}/gi,",
    to: "(?=[\\s\"'`,;)]|$))[A-Za-z0-9/+=]{40}/gi,",
  },
  {
    // The alphabet guess, restored: base64url only, so a Tigris/R2 secret
    // containing `+` walks straight past a field named aws_secret_access_key.
    name: "the value class goes back to a guessed alphabet (a `+` in the key defeats it)",
    from: "(?=[\\s\"'`,;)]|$))[^\\s\"'`,;]{20,}/gi,",
    to: "(?=[\\s\"'`,;)]|$))[A-Za-z0-9_-]{20,}/gi,",
  },
  {
    // The pattern removed: HelpDesk keys go back to standing in every log.
    name: "the HelpDesk pattern is gone (a live flagship's keys are unredacted again)",
    from: "    label: 'helpdesk-api-key',",
    to: "    label: 'helpdesk-api-key-disabled',",
  },
  {
    // THE ONE THAT MATTERS. The well-meaning loosening — "catch the shortened
    // ones too" — redacts the PREVIEW, a value HelpDesk shows on purpose so a
    // human can see which key was revoked. F035.13's seal guards a pattern that
    // can only be too narrow; this guards the opposite.
    name: "{64} loosened to {6,} (the deliberately-readable preview is redacted)",
    from: "regex: /\\bhd_live_[0-9a-f]{64}(?![0-9a-fA-F])/g,",
    to: "regex: /\\bhd_live_[0-9a-f]{6,}/g,",
  },
  {
    // The trailing lookahead dropped: a 65-hex string reports a key in its
    // first 64 characters, i.e. a match where there is nothing to match.
    name: "the trailing lookahead is dropped (65 hex reports a key)",
    from: "regex: /\\bhd_live_[0-9a-f]{64}(?![0-9a-fA-F])/g,",
    to: "regex: /\\bhd_live_[0-9a-f]{64}/g,",
  },
  // ---- F035.19 — announced: 'code' -------------------------------------
  {
    // The whole point: unquoted values (calls, env refs) become candidates.
    name: "code rule accepts an unquoted value (apiKey: nanoid(32) is flagged again)",
    from: "    '([\"\\'`])((?:(?!\\\\4)\\\\S)*)\\\\4(?!\\\\s*[|&])',",
    to: "    '([\"\\'`]?)([^\"\\'`\\\\s,;]*)\\\\4(?!\\\\s*[|&])',",
  },
  {
    name: "code rule excludes every quote kind from the value again (0.12.0: \"ab'cd99\" leaks)",
    from: "    '([\"\\'`])((?:(?!\\\\4)\\\\S)*)\\\\4(?!\\\\s*[|&])',",
    to: "    '([\"\\'`])([^\"\\'`\\\\s]*)\\\\4(?!\\\\s*[|&])',",
  },
  {
    name: "code rule forgets the 4-char floor (currentPassword: 'a' is flagged)",
    from: "  if (value.length < 4 || value.includes('${') || value.includes(MARKER_PREFIX)) return false;",
    to: "  if (value.length < 1 || value.includes('${') || value.includes(MARKER_PREFIX)) return false;",
  },
  {
    name: "code rule no longer requires a credential word in the label",
    from: "  if (end < 0) return false;",
    to: "  if (end < 0) end = label.length;",
  },
  {
    name: "code rule drops the descriptor guard (secretPath is flagged)",
    from: "  if (CODE_DESCRIPTOR_SUFFIX.test(label.slice(end))) return false;",
    to: "  if (false) return false;",
  },
  {
    name: "code rule drops the i18n-word guard (password: \"Adgangskode\" is flagged)",
    from: "  if (CREDENTIAL_WORD_ONLY.test(value.replace(/[\\s_-]/g, ''))) return false;",
    to: "  if (false) return false;",
  },
  {
    name: "code rule drops the label==value guard (PASSWORD_TOO_SHORT is flagged)",
    from: "  if (squash(value) === squash(label)) return false;",
    to: "  if (false) return false;",
  },
  {
    name: "code rule drops the ternary lookbehind",
    from: "  '(?<![\\\\w$])(?<!\\\\?\\\\s{0,3}[\"\\'`]?)(?<!\\\\btype\\\\s{1,3})' +",
    to: "  '(?<![\\\\w$])(?<!\\\\btype\\\\s{1,3})' +",
  },

  {
    name: "code-mode hasAnnouncedSecret stops using the shared predicate",
    from: "      if (codeCandidateOk(m[3] ?? '', m[5] ?? '')) return true;",
    to: "      return true;",
  },
  {
    name: "F035.22 apikey-prefixed key loses its right-hand boundary (65 hex would match)",
    from: "regex: /(?<![A-Za-z0-9_])[a-z][a-z0-9]{1,15}_[0-9a-f]{64}(?![A-Za-z0-9_])/g,",
    to: "regex: /(?<![A-Za-z0-9_])[a-z][a-z0-9]{1,15}_[0-9a-f]{64}/g,",
  },
  {
    name: "F035.22 apikey-prefixed key pattern disabled",
    from: "regex: /(?<![A-Za-z0-9_])[a-z][a-z0-9]{1,15}_[0-9a-f]{64}(?![A-Za-z0-9_])/g,",
    to: "regex: /(?!)/g,",
  },
  // components-F079.6 — the result must say what it never examines.
  {
    name: 'notExamined dropped from the result (F079.6: "nothing found" = "never looked" again)',
    from: '  return { redacted, findings, scanned, notExamined };',
    to: '  return { redacted, findings, scanned, notExamined: [] };',
  },
  // components-F079.6 — the CPR pattern's boundaries ARE the guard. Without them
  // a personnummer inside a longer digit run is half-redacted: remnants that
  // still identify and LOOK redacted (helpdesk's measurement).
  {
    name: 'CPR: the leading boundary removed (a CPR is found inside a longer digit run)',
    file: 'src/personal-data.ts',
    from: 'const CPR = /(?<![\\d+])(\\d{2})',
    to: 'const CPR = /(\\d{2})',
  },
  {
    name: 'CPR: the trailing boundary removed',
    file: 'src/personal-data.ts',
    from: '(\\d)(\\d{3})(?![\\d])/g;',
    to: '(\\d)(\\d{3})/g;',
  },
  // ...and the ORDER is NOT a guard: collection order does not matter because the
  // spans are sorted before overlaps are resolved. helpdesk measured the same
  // reordering GREEN in their redactor. A mutation that cannot fail is not
  // evidence, so this one is expected to SURVIVE — and the harness fails if a
  // test ever starts depending on the order.
  {
    name: 'phone patterns collected BEFORE CPR (order is not a guard — must SURVIVE)',
    file: 'src/personal-data.ts',
    from: `  const out: PersonalDataMatch[] = [];
  for (const m of text.matchAll(CPR)) {`,
    to: `  const out: PersonalDataMatch[] = [];
  for (const re of [PHONE_DK, PHONE_E164]) {
    for (const m of text.matchAll(re)) out.push({ kind: 'phone', start: m.index!, end: m.index! + m[0].length });
  }
  for (const m of text.matchAll(CPR)) {`,
    survives: true,
  },
  // F090.6 — the fleet git gate's gaps, each one restored.
  {
    name: 'uk_ shrinks back to the one 48-hex generator (cardmem\'s 40-mixed slips through)',
    from: String.raw`regex: /\buk_[A-Za-z0-9]{32,64}(?![A-Za-z0-9])/g,`,
    to: String.raw`regex: /\buk_[0-9a-f]{48}(?![A-Za-z0-9])/g,`,
  },
  {
    name: 'Bearer no longer demands a digit (a long word after Bearer is redacted)',
    from: String.raw`/\bBearer\s+(?=[A-Za-z0-9._~+\/-]*\d)`,
    to: String.raw`/\bBearer\s+`,
  },
  {
    name: 'token=/key= loses its left boundary (monkey= reads as key=)',
    from: String.raw`/(?<![A-Za-z0-9_])(?:access_token|api_key`,
    to: String.raw`/(?:access_token|api_key`,
  },
  // F035.24 — the env-chain exclusion narrowed back: `env.X?.trim()` is an AWS secret again.
  {
    name: 'aws-secret-access-key: env read with ?./call counts as a key again (F035.24, restored)',
    from: String.raw`(?:\??\.[A-Za-z_$][A-Za-z0-9_$]*(?:\([^()\s"'${'`'}]*\))?)+!?)(?=[\s"'${'`'},;)]|$))`,
    to: String.raw`(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+!?)(?=[\s"'${'`'},;]|$))`,
  },
  // F090.15 — the storage-path exclusion removed: key=<path>.webm is a token again.
  {
    name: 'labeled-token-param: a storage path counts as a token again (F090.15, restored)',
    from: String.raw`=(?!(?=[A-Za-z0-9._~+-]*\/)[A-Za-z0-9._~+\/-]*?\.[A-Za-z][A-Za-z0-9]{0,7}(?![A-Za-z0-9._~+\/-]))(?=[A-Za-z0-9._~+\/-]*\d)`,
    to: String.raw`=(?=[A-Za-z0-9._~+\/-]*\d)`,
  },
];

function redSet() {
  const out = join(HERE, 'node_modules/.mutation-report.json');
  rmSync(out, { force: true });
  let code = 0;
  try {
    execFileSync('npx', ['vitest', 'run', '--reporter=json', '--outputFile', out], {
      cwd: HERE,
      stdio: 'pipe',
    });
  } catch (err) {
    code = typeof err?.status === 'number' ? err.status : 1;
  }
  if (!existsSync(out)) return [`<the suite wrote no report at all — exit ${code}>`];
  const report = JSON.parse(readFileSync(out, 'utf8'));
  const failed = [];
  for (const suite of report.testResults ?? []) {
    for (const t of suite.assertionResults ?? []) if (t.status === 'failed') failed.push(t.fullName);
  }
  if (!failed.length && code !== 0) failed.push(`<the suite did not complete — exit ${code} (crash, OOM or hang)>`);
  return failed.sort();
}

{
  const dirty = execFileSync('git', ['status', '--porcelain', '--', SRC_FOR_GUARD], {
    cwd: HERE,
    encoding: 'utf8',
  }).trim();
  if (dirty) {
    console.error(
      `::error::refusing to mutate an uncommitted file — commit first.\n  ${dirty}\n` +
        `  A kill skips the restore, and mutated source reads exactly like working source.`,
    );
    process.exit(1);
  }
}

console.log('baseline (unmutated) …');
const baseline = redSet();
if (baseline.length) {
  console.error(`::error::${baseline.length} tests already fail before any mutation:\n  ${baseline.join('\n  ')}`);
  process.exit(1);
}
console.log('  0 failures — a clean baseline, so every red below is the mutation\n');

const seen = new Map();
let problems = 0;
// BEFORE the first mutation. Written after it, the marker would leave open the
// exact window it exists to close.
writeMarker({ harness: '@broberg/secret-scan test/mutations.mjs', file: SRC });
try {
for (const m of MUTATIONS) {
  const FILE = fileOf(m);
  if (FILE !== SRC) writeMarker({ harness: '@broberg/secret-scan test/mutations.mjs', file: FILE });
  const original = readFileSync(FILE, 'utf8');
  if (!original.includes(m.from)) {
    console.error(`::error::mutation "${m.name}" did not match its target — the source moved.`);
    problems++;
    continue;
  }
  writeFileSync(FILE, original.replace(m.from, m.to));
  let red;
  try {
    red = redSet();
  } finally {
    writeFileSync(FILE, original);
    // The guard. A restore that FAILED is otherwise indistinguishable from one
    // that was not needed — which is how buddy's harness lost a file on
    // 2026-08-14 with a green run to show for it. Does not return on mismatch.
    assertRestored({ harness: '@broberg/secret-scan test/mutations.mjs', file: FILE, expected: original });
  }
  const key = red.join('|');
  if (m.survives) {
    if (red.length === 0) console.log(`  survives  ${m.name}  (expected — not a guard)`);
    else {
      console.log(`  CAUGHT?   ${m.name}\n            expected to survive, but ${red.length} test(s) went red — a test now depends on it: ${red[0]}`);
      problems++;
    }
    continue;
  }
  if (red.length === 0) {
    console.log(`  UNCAUGHT  ${m.name}\n            nothing failed — this decision is undefended.`);
    problems++;
  } else if (seen.has(key)) {
    console.log(`  DUPLICATE ${m.name}\n            identical red set to "${seen.get(key)}".`);
    problems++;
  } else {
    seen.set(key, m.name);
    console.log(`  caught    ${m.name}  → ${red.length} red`);
    for (const t of red.slice(0, 2)) console.log(`              · ${t}`);
  }
}
} finally {
  clearMarker();
}

console.log('');
if (problems) {
  console.error(`::error::${problems} mutation(s) uncaught or indistinguishable.`);
  process.exit(1);
}
console.log(`✓ ${MUTATIONS.length} mutations (${MUTATIONS.filter((m) => m.survives).length} expected to survive), 0 uncaught, 0 identical red sets.`);
