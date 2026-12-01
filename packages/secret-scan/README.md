# @broberg/secret-scan

Pure, dependency-free **secret/credential redaction** for the broberg.ai fleet.
Catch leaked API keys and tokens at your write + egress boundaries so a key never
lands in a database, a chat answer, a search result, or a shared knowledge base.

Lifted from [`broberg/trail` F197](https://github.com/broberg-ai/trail) — the
second-brain safeguard that found 9 real leaked keys already sitting in a shared
KB. `components` owns + publishes it; every repo consumes the same canonical
pattern set, so detection never drifts.

**AWS, in one line, because a reader scans this far and no further:** an access
key id is caught on shape and labelled by kind (`AKIA…` long-term — rotate it;
`ASIA…` temporary — it may already have expired); the **secret access key and
session token** are caught next to their field name, at any length from 20 and
in **any alphabet**, so every S3-compatible provider is covered (Tigris, R2,
MinIO — not only AWS's 40 base64); and a 40-char value **within 80 characters of
an id** is caught as its pair. Deliberately **not** caught: a bare string with no
field name and no id nearby (the shape of every git hash), and a value that is a
*reference* to a secret rather than one (`process.env.AWS_SECRET_ACCESS_KEY`).
[Details](#aws-the-id-was-never-the-credential-v080).

```bash
npm i @broberg/secret-scan
```

## Usage

```ts
import { redactSecrets, hasSecret } from "@broberg/secret-scan";

const { redacted, findings } = redactSecrets("the key is sk-ant-api03-… use it");
// redacted → "the key is [REDACTED:anthropic-api-key] use it"
// findings → [{ label: "anthropic-api-key", count: 1, confidence: "format" }]

hasSecret("nothing here"); // false
```

## CLI — `secret-scan --stdin` (v0.16.1)

For a git hook or a CI step, without embedding a script:

```bash
git diff --cached | npx secret-scan --stdin
```

Prints `<label> line <n>` for each finding — **never the value** — and exits
**1** on a finding, **0** when nothing was found, **2** when it could not scan.
A secret spanning lines (a PEM key) is reported as `(spans several lines)`.
Same pattern set and defaults as `redactSecrets(text)` (format axis only).

v0.16.1 also adds `bearer-token` and `labeled-token-param` (`token=`, `key=`,
`secret=` …): a value of 24+ characters mixing letters and digits, so
`Bearer <token>`, `${TOKEN}` and plain words are left alone; and `upmetrics-key`
now takes 32–64 alphanumerics after `uk_`. The fleet gitleaks config
(`secret-gate/gitleaks.toml`) carries the same fleet formats (F090.6).

v0.16.5 stops two false positives that blocked real commits at the fleet
pre-commit: an env READ after an AWS secret label —
`secretAccessKey = env.X?.trim()`, `process.env.X!`, `import.meta.env.X` — is
not a key (F035.24), and a storage PATH behind `key=`/`token=` — a value with
`/` that ends in `.<ext>`, e.g. `key=meetings/<id>/video/3.webm` — is not a
token (F090.15, the same rule `secret-gate/gitleaks.toml` has since
`secret-gate-v2.2`, so the commit layer and CI agree). A real 40-character AWS
key and a real `token=` value are still caught.

`redactSecrets` is **pure + deterministic**: clean input returns byte-identical
with `findings: []`. It replaces every detected secret with `[REDACTED:<label>]`
and never blocks the write — the surrounding knowledge survives.

> ### ⚠️ `redactSecrets(text)` does **not** catch an announced secret
>
> ```ts
> redactSecrets("Adgangskode: hunter2")
> // → { redacted: "Adgangskode: hunter2", findings: [] }   ← password intact
> ```
>
> There are **two detection axes** and only the format one is on by default.
> `findings: []` here does not mean "clean" — it means the announced axis was
> never examined.
>
> **Since 0.3.0 you can check that instead of remembering it.** Every result
> carries `scanned` — which axes the call actually examined:
>
> ```ts
> redactSecrets("Adgangskode: hunter2").scanned              // ["format"]
> redactSecrets(body, { announced: true }).scanned           // ["format", "announced"]
>
> const r = redactSecrets(body, { announced: true });
> if (!r.scanned.includes("announced")) throw new Error("announced axis not scanned");
> ```
>
> It is computed from the **options**, not from what was found, so a clean scan
> and an unscanned one never look alike. **Honest limit:** this does not
> *prevent* the mistake — someone who forgets the flag can equally forget to
> check `scanned`. It makes the mistake **detectable** rather than merely
> documented, which is the difference between a check and an agreement.
>
> Gating untrusted inbound text? Use **`hasAnnouncedSecret(text)`**, or pass
> `{ announced: true }`. Do not treat an empty `findings` as safe.
>
> buddy came within one message of reporting this package as broken: their probe
> used the defaults, so it could not see the axis they were testing. The
> behaviour is correct — the **names** are the trap. Two functions that sound
> interchangeable, one of which is only complete with a flag.

## Announced secrets — when the label is the only evidence (v0.2.0, opt-in)

`Adgangskode: hunter2` has **no format to match.** Everything above recognises a
key by its *shape* (`sk-ant-…`, `ghp_…`, `AKIA…`); here the value is arbitrary
human text and the only signal is that someone wrote the word "password" next to
it. cardmem found exactly this as the **first line of an ingested mail**, and
`redactSecrets()` passed it through unchanged.

```ts
redactSecrets("Adgangskode: hunter2");                      // ← UNCHANGED. Off by default.
redactSecrets("Adgangskode: hunter2", { announced: true });
// redacted → "Adgangskode: [REDACTED:announced-secret]"   ← the label is kept on purpose
// findings → [{ label: "announced-secret", count: 1, confidence: "announced" }]
```

Findings now carry `confidence`, so you can tell the two axes apart: `"format"`
(the value identifies itself — safe anywhere) vs `"announced"` (a label claims
the next word is a credential).

### Why it is opt-in — the measurement, not a hunch

> Measured **2026-08-14** against this repo: **548 tracked files, 544 readable as
> text**, containing essentially no real secrets. The shipped pattern matched
> **97 times, all of them noise.** Per label: `secret` **61**, `api key` **33**,
> `password` **4**, every Danish label **0**.

So 94 of the 97 come from the two words that are also ordinary **identifiers in
source code** — `secret: config.secret`, `apiKey: Record<…>`. That is the real
finding, and it is sharper than "the pattern is noisy": **its precision depends
entirely on what you are scanning.** In an inbound mail body `Adgangskode:` is a
strong signal; in a TypeScript file it is a variable name. The package cannot
know which corpus it is looking at — **only you can** — so you make the call, and
the default cannot be on.

That is the opposite of this repo's usual defaults-ON stance (webpush F067.1,
lens-engine F065). The numbers above are the reason, and they are why tuning is
not the answer either: a broader label+separator+value pattern measured **305**
on the same corpus, and refining it only reached **202**. A template/env-guard
(`${FOO}`, `<your-key>`) was written and then dropped — it changed the count by
**exactly 0**, because the noise here is identifiers, not templates.

### Scanning source code? `{ announced: 'code' }` (v0.12.0)

The rule above reads **prose**, and in source code it is wrong both ways (filed
by pitch, whose GitGuardian scan flagged a line this package passed):

```ts
const line = "JSON.stringify({ currentPassword: 'a', newPassword: 'abcdefgh' })";
redactSecrets(line, { announced: true }).findings;    // []  ← compound identifier, digit-free value
redactSecrets(line, { announced: 'code' }).redacted;
// "JSON.stringify({ currentPassword: 'a', newPassword: '[REDACTED:announced-secret]' })"

redactSecrets("apiKey: nanoid(32)", { announced: true }).findings.length;   // 1  ← an expression
redactSecrets("apiKey: nanoid(32)", { announced: 'code' }).findings;        // []
hasAnnouncedSecret(line, 'code');                                           // true
```

`'code'` flags a **quoted string literal** (4+ chars, no whitespace, no `${`)
assigned with `:` or `=` to an identifier that **contains** a credential word
(`newPassword`, `DB_PASSWORD`, `clientSecret`, `apiKey`, `KODEORD`). Unquoted
values are calls, variables or env references, so they are never flagged.

Measured 1/10 2026 over 2,848 TS/JS files in 13 fleet repos: most hits are test
fixtures (`apiKey: "re_x"`), which is exactly GitGuardian's class. The noise
shapes are refused by name: `password: "Adgangskode"` (an i18n label),
`PASSWORD_TOO_SHORT: "password_too_short"`, `secretPath: "…"`, a ternary
branch, a `type X = '…' | '…'` union. **Not caught:** `.env` files (their values
are unquoted; use `announced: true` there), comparisons (`password === 'x'`).
It costs about as much as the format pass: ~2 s per MB, linear.

### `hasAnnouncedSecret` — for when the right answer is to refuse

```ts
import { hasAnnouncedSecret } from "@broberg/secret-scan";

if (hasAnnouncedSecret(mailBody)) return; // don't send this to a model at all
```

A boolean, with no redaction built. For **untrusted inbound text heading to an
LLM**, refusing beats redacting: a false positive costs a slightly worse
classification, a false negative costs a leak. (buddy's reasoning, F035.8 — and
it is the better half of this feature.)

It fires on `Password: hunter2` and **not** on `"I forgot my password"` — a
label with no separator and value is prose, not a credential. Beware the
tempting-but-wrong version: a bare "3–32 alphanumerics on the first line" regex
matches `Hej`, `Tak` and `FYI`. Harmless where a non-match costs nothing,
dangerous in anything that redacts.

### Bare `kode` is not in the list (v0.4.0)

**In Danish, `kode` mostly means SOURCE CODE.** The credential words are
`kodeord` and `adgangskode`, and both are still matched. Until 0.4.0 the bare
form was included and fired on ordinary technical prose — measured by buddy over
**82,662 lines of real Danish transcription**:

```
"Det er min kode: se linje 40"      "Kode: const x = 1"
"Merge-kode: konflikten er løst"    "QR-kode: scan den"
```

And the old behaviour was **arbitrary**, which is what settled it: `\b` meant
`Landekode:` / `Postkode:` / `Fejlkode:` never matched (no word boundary inside
the word) while `QR-kode:` did (a hyphen *is* one). Whether a compound got
flagged came down to whether someone happened to type a hyphen.

**The cost, stated rather than hidden:** `Her er min kode: hunter2` is no longer
detected, and that is a real Danish way to announce a password. Deliberate — a
token that means "source code" half the time is noise in every corpus, not just
buddy's. There is a test pinning the miss, so if it ever comes back it comes back
as a decision. Need it? File it; don't re-add it locally.

**A label needs something to follow it.** `Password:` on its own is `false`; the
value must actually be there. buddy found this the sharp way after adopting
0.2.0 — their own patch keyed on *label + separator* and flagged an ordinary
mail that merely said "I forgot my password". That is the line between a guard
and a noise source.

**A value on the next line still counts.** `Adgangskode:\nhunter2` fires, because
mail wraps and a wrapped secret is still a secret.

⚠️ **It CAN be a silent miss, and this sentence used to say otherwise.** Since
0.6.0 the candidate must be plausible — any digit, or 16+ characters — so a
wrapped line whose next word is ordinary prose is left untouched with no marker
and no finding:

```ts
redactSecrets('Adgangskode:\nJeg glemte den', { announced: true })
// -> unchanged, findings: []
```

That is the trade this axis makes: it stopped eating prose and gained a way to
miss. `Adgangskode: correcthorse` is not detected either. Both halves are tested,
so neither is an accident of the regex — but do not read this axis as a
guarantee.

**Detection order is load-bearing.** The announced pass runs *last* and refuses a
value that already contains a redaction marker, so `API key: sk-ant-…` still
redacts as `anthropic-api-key` rather than flattening to a generic
`announced-secret`.

Before 0.7.0 that guard tested only the FIRST character of the value, so a
**quoted** key was flattened and the redacted text stopped saying what kind of
key it had been. It now tests for the marker anywhere in the value, which is why
quotes, brackets and parentheses all behave the same.

## Classify a single token — `classify`

The inverse of redaction: given a **single pasted token**, tell the caller what
kind of secret it is. Backs a "paste a key → detect its type" UI so every
consumer shares one classification (not just one redaction).

```ts
import { classify } from "@broberg/secret-scan";

classify("sk-ant-api03-…"); // → { label: "anthropic-api-key", description: "Anthropic API key (sk-ant-…)" }
classify("npm_" + "…");      // → { label: "npm-token", description: "npm publish/automation token (npm_ + 36 base62)" }
classify("just some text");  // → null
```

**First-match-wins** over the same ordered `SECRET_PATTERNS`, so `sk-ant-…` is
`anthropic-api-key`, never the generic `openai-api-key`. Input is trimmed;
empty / whitespace-only / no-match → `null`. It honours `extraPatterns` too
(`classify(value, { extraPatterns })`), with canonical attribution still winning.

Field-anchored patterns (`mistral` / `vimeo` / `cloudflare-api-token` /
`labeled-hex-secret` / the `deepseek` fallback) only classify when the pasted
value includes their `NAME=value` context — a bare provider token classifies via
its prefix, and a prefix-less bare token (e.g. an OLD raw Mistral key) is genuinely
unidentifiable and returns `null`. Mistral's newer `mstrl_…` keys carry a prefix
and classify from the value alone (v0.14.0).

### A `null` has two meanings — check the length floor first

Every token pattern carries a **minimum length** (typically `{20,}`). So a
`null` from `classify()` means **either** of two things, and they are
indistinguishable from the return value alone:

1. no pattern matches this string; **or**
2. a pattern exists, but your sample was **shorter than its floor**.

```ts
classify("rk_live_51ABCdef");                 // → null   (8 chars after the prefix — under the floor)
classify("rk_live_51" + "A".repeat(90));      // → { label: "stripe-secret-key", … }
```

**Before you report a missing pattern, re-probe with a realistic-length value.**
Two gap reports in two days were both this, and both were withdrawn: a short
sample measured the *floor* and was read as missing *coverage*.

The floor is deliberate and load-bearing. Without it the literal string
`sk_live_` in prose, a doc or a code comment would be flagged — and a redactor
that fires on prose gets switched off within a week, after which it protects
nothing. Do not lower it.

**And measure the version you actually run.** Patterns are added over time
(`whsec_` landed in **0.4.0**), and a caret on a `0.x` version locks the minor —
`^0.1.7` can never resolve `0.4.0`, so a consumer never picks these up by
itself. Check the **installed** version, not the source tree and not the roster,
before concluding a pattern is absent.

## Personal data — CPR, phone numbers, email (v0.13.0)

For a write that must never carry personal data (scout guards every write to
Trail with it):

```ts
import { hasPersonalData, findPersonalData, redactPersonalData } from '@broberg/secret-scan';

if (hasPersonalData(candidate)) refuse();
findPersonalData('tlf 20304050') // → [{ kind: 'phone', start: 4, end: 12 }]
redactPersonalData('Anne 010190-1234') // → { redacted: 'Anne [REDACTED:cpr]', findings: [{ kind: 'cpr', count: 1 }], scanned: ['cpr', 'phone', 'email'], notExamined: ['names', 'addresses', 'health-details'] }
```

**Both results say what they NEVER look at (0.15.0, F079.6).** `redactSecrets(...).notExamined`
is always `['personal-data']`: it scans secrets only, and a message full of CPR numbers
returns `findings: []` from it — correct, and indistinguishable from "clean" until this
field existed. `redactPersonalData(...).notExamined` is `['names', 'addresses',
'health-details']`: «Anne» stays in the example above, because a name cannot be told from
a word by its shape. **Upgrading:** a consumer that compares the whole result with deep
equality sees one new field.

- **CPR**: `ddmmyy-xxxx` and `ddmmyyxxxx`, only on a real date. The century
  comes from the 7th digit, so `290200-4xxx` (2000) matches and `290200-1xxx`
  (1900) does not. There is no modulus-11 check, because CPR numbers issued
  since 2007 do not satisfy it.
- **Phone**: Danish 8 digits starting 2–9 (contiguous, `20 30 40 50`,
  `2030 4050`, with or without `+45`/`0045`), and E.164 (`+14155552671`).
- **Email**: `local@domain.tld`.

**It fails CLOSED on phone numbers, on purpose.** Any 8-digit number starting
2–9 counts, order numbers included, and so does a longer grouped run. For a
"must never reach the knowledge base" gate, a refused write is the cheap error
and a leaked phone number is the expensive one. Do not tighten it into a leak.

Names are not detected; a name list is app data, so the consumer checks it.

## Two recommended integration shapes

1. **Write boundary (ingest gate)** — redact before you persist, so secrets never
   enter storage:
   ```ts
   await db.insert({ content: redactSecrets(content).redacted });
   ```
2. **Egress guardrail** — scrub before a value leaves to a user or an LLM. The
   highest-value guard is scrubbing retrieved context before it enters a prompt,
   so the model can never see (and never echo) a secret that predates the gate.

## Custom / per-tenant patterns

Add your own patterns on top of the canonical set — they run **after** the
canonical patterns, so canonical attribution always wins:

```ts
redactSecrets(text, {
  extraPatterns: [{ label: "acme-key", description: "ACME key", regex: /\bACME-[0-9]{6}\b/g }],
});
```

## What it detects

A curated, **ordered** set (`SECRET_PATTERNS`) of named, low-false-positive
regexes — most-specific first so attribution is correct:

- **LLM:** Anthropic (`sk-ant-…`, incl. `oat01-`), OpenAI (`sk-`/`sk-proj-`),
  OpenRouter (`sk-or-v1-`), ElevenLabs, fal.ai, Google/Gemini (`AIza…`),
  Google OAuth (`GOCSPX-`), Mistral (`mstrl_…` from v0.14.0; older
  prefix-less keys field-anchored).
- **Cloud / infra:** AWS (access key id `AKIA…`/`ASIA…`, **secret access key**,
  **session token** — see below), GitHub, GitLab, Slack, Stripe live, Resend,
  Fly.io, Cloudflare (global key · API token via field-context · Turnstile secret),
  Supabase (`sbp_` / `sb_secret_`), npm (`npm_…`), UpCloud (`ucat_` + 26
  Crockford base32, v0.10.1), Cloudflare user token (`cfut_`), Runpod (`rpa_`),
  Hugging Face (`hf_`/`api_org_`), Tailscale (`tskey-`), Tigris (`tsec_`), Slack
  app tokens (`xapp-`), Aiven/UpCloud managed-DB passwords (`AVNS_`) — v0.11.0.
- **Connection strings (v0.11.0):** the PASSWORD inside a `postgres://`, `mysql://`,
  `mongodb(+srv)://`, `redis(s)://` or `amqp(s)://` URL. Only the password is
  redacted, so the URL still says which database it is. A password needs a digit
  or 12+ characters, so README placeholders (`user:password@`) are left alone.
- **Fleet:** upmetrics (`uk_`), cardmem (`pa_/pi_/pk_`, `piw_`), cms (`wh_`),
  HelpDesk (`hd_live_` + 64 hex — the shorter `hd_live_f4b4cf` PREVIEW is
  deliberately **not** matched, see below),
  trail (`trail_`), cronjobs (`cj_` + 43 base64url), and — from the vault survey
  of 30 Sep 2026 (v0.11.0) — BID app keys (`bidk_`), beacon (`bcn_`), mailworker
  (`mw_`) and upmetrics remediation (`umrt_`) tokens.
- **Generic:** JWT (`eyJ…` — also Turso + Supabase service_role tokens), PEM
  private-key blocks, Discord bot/MFA tokens, and `labeled-hex-secret` (a 40+ hex
  value assigned to a `secret`/`token`/`password`/`api-key`-named field).
- **Field-anchored (context-only, to avoid FP on bare tokens):** Cloudflare API
  token, Mistral, Vimeo — matched only next to their env-var name.

### AWS: the id was never the credential (v0.8.0)

Up to 0.7.2 this package shipped exactly one AWS pattern, `AKIA[0-9A-Z]{16}`.
An access key **id** alone is useless to an attacker; the **secret** access key
is the credential. So the output masked the half that does not matter and left
the live one beside it — under a `[REDACTED:…]` marker, which tells the reader
the text was cleaned:

```
aws_access_key_id=[REDACTED:aws-access-key-id]
aws_secret_access_key=<the live 40-character secret>     ← still there
```

> The value is written as a placeholder rather than quoted. Our own commit gate
> refused this section twice while it was being written — first with AWS's full
> published specimen, then with a shortened form that still matched. A README
> about a secret-scanner is exactly the file that should not carry one.

Three patterns now cover the pair, and **two of them are complements, not
alternatives**:

| label | fires on |
|---|---|
| `aws-secret-access-key` | a `(aws-)secret-access-key`-named field + 20 or more non-delimiter chars, any alphabet |
| `aws-session-token` | a `(aws-)session-token`-named field + 100+ base64 |
| `aws-secret-access-key-paired` | a 40-char base64 value **within 80 characters of an `AKIA`/`ASIA` id** |

A bare 40-character base64 string **cannot** be matched on shape — it is every
git object hash and base64 body in every repo we own — so the field-anchored
rule is the primary one. The paired rule exists because a real pair is often
under a name we did not anticipate: Terraform spells it `secret_key`, which the
field rule deliberately does **not** match (too broad on its own) and the pair
rule catches because the id is 18 characters away.

**The 80-character window is measured, and both sides of it are pinned by a
fixture.** Gap between the end of the id and the start of the secret, in the six
formats these actually arrive in:

```
console CSV row            1     terraform provider block   18
sts assume-role JSON      21     aws CLI credentials file   25
env export pair           30     docker-compose env         30
```

80 is the largest real case plus room for one intervening line. A threshold
nothing can move is a magic number wearing a measurement's clothes.

**An `AWS_*` variable name does not mean an AWS key (v0.8.1).** cardmem measured
their own production environment after 0.8.0 was tagged: all four `AWS_*`-named
variables on Fly are **Tigris** (Fly's S3-compatible store) — a 54-character
`tid_` id and a 75-character secret. Every S3-compatible service (Tigris, R2,
MinIO, Backblaze) reuses AWS's variable *names* with its own key format.

0.8.0 required exactly 40 base64, so the field said `AWS_SECRET_ACCESS_KEY`, the
value did not look like AWS, and a live credential stayed in the clear with no
marker anywhere near it — this card's own defect, in a new provider. **The length
is now a floor (20+), not AWS's 40.** Pinning the exact shape put a second
signal on top of a name anchor, and the field name being the signal is the whole
design of every context-only pattern here.

The paired rule keeps its exact 40, because it is shape-based by necessity and
anchored to an AWS access key id.

**False-positive cost, measured across this repo's own 907 tracked files: zero.**
The paired rule fires nowhere, because it requires the id to be present. The
negative fixtures are real shapes pulled from this repo — a commit sha, a pnpm
integrity digest, JWT segments, a base64 body — not invented ones, since an
invented negative is chosen by the same author who chose the pattern.

> **Output changes for real text on this release.** A consumer who has been
> storing or logging AWS pairs will see previously-visible values start coming
> back redacted. That is the fix working, not the package becoming noisy.

### HelpDesk: the preview must stay readable (v0.9.0)

`hd_live_` followed by **exactly 64 lowercase hex**. HelpDesk mints through
`@broberg/apikey`, which is ours — `generateKey(prefix, 32)` returns
`${prefix}_${randomBytes(32).toString("hex")}` — so the length is a fact about
our own minter, not a guess. The test generates its fixture by calling the real
`generateKey`, so it cannot drift from what HelpDesk actually issues.

**The exact length is the load-bearing part.** HelpDesk shows a preview —
`hd_live_f4b4cf`, prefix plus 6 hex — on purpose, in their UI and their logs, so
a human can see *which* key was revoked. It is not a secret. Redact it and a
value designed to be read stops doing its job.

> If you are reading this because you want to catch shortened keys too: that is
> the one change this pattern must not take. A named test asserts
> `classify('hd_live_f4b4cf') === null`, and loosening `{64}` reddens it.

This is the mirror of the AWS seal above:

| | the risk | what the mutation proves |
|---|---|---|
| AWS | a pattern that can only be **too narrow** | widening it reddens a false-positive test |
| HelpDesk | a pattern that can only be **too broad** | loosening `{64}` reddens the preview test |

**No publishable variant, measured not assumed.** HelpDesk is headless and its
console is a client of the same API using a session token; `grep -c "hd_"` in the
deployed bundle returns 0. No key reaches a browser, so Stripe's `pk_live_` trap
has no counterpart here — re-check if that ever changes.

**What generalises:** every fleet key minted through `@broberg/apikey` has a
64-hex tail, so the next prefix needs no measurement — only the prefix. What does
**not** generalise is a single `<prefix>_[0-9a-f]{64}` rule: a 64-hex tail is also
a sha256, so `etag_<sha256>` and every content-addressed identifier would match.
Per-prefix stays.

### Deliberately NOT detected

- **Stripe publishable keys (`pk_live_` / `pk_test_`).** These are *publishable*
  by design — they ship in browser bundles and in setup instructions. They are
  not a leak risk, and redacting one would corrupt copy-pasted setup docs for no
  gain. This is a **decided scope boundary, not a gap**: a secret-scanner that
  masks a public value trains people to ignore it. Requested and declined,
  2026-08-25.

- **A bare Hue application key sitting in free text** (40 mixed-case chars with
  no field name near it). `hue-application-key` is **context-only**: it fires on
  a `hue`/`bridge`-named field, not on the shape alone.

  This is the same trade as above, and it was paid for. Until 0.5.1 the pattern
  matched on shape, and the shape of a Hue key is also the shape of a
  40-character window inside an npm integrity digest:

  ```
  resolution: {integrity: sha512-ABkD1WhyfPZprKRQI3bhATjeiFuNWC9PXhfGWqL+sg/…}
                                  ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^ matched
  ```

  33 hits in one real `pnpm-lock.yaml`. Any repo running this package as a
  pre-commit gate could no longer commit a lockfile change — so no dependency
  update at all. **A gate nobody can satisfy is a gate someone switches off**,
  and then the other 38 patterns protect nothing either. Do not remove the
  anchor to "improve coverage": that is the change that breaks everything.

  **`classify()` is unaffected** and still names a bare key. It answers a
  different question — its caller has already said "this is a secret, what
  kind?", so there is no surrounding text to corrupt and no checksum to confuse
  it with. Same value, two questions, two evidence bars.

### Design notes

- **Pattern-based, not entropy** — a redacted *real* fact corrupts knowledge, so
  we accept missing an exotic token over false-positiving.
- **Never a bare hex pattern** — it would hit git shas/hashes. Prefix-less service
  secrets are caught only via the `labeled-hex-secret` name-context rule.
- **Order is API** — specific patterns run before generic ones (`sk-ant-` before
  `sk-`); a test asserts it.
- **`hue-application-key` is the one unprefixed shape, and it runs LAST.** A Hue
  v2 key is 40 chars of `[A-Za-z0-9-]` with nothing to anchor on, so the regex
  carries a negative lookahead — `\b(?![0-9a-f]{40}\b)[A-Za-z0-9-]{40}\b` — that
  excludes **git commit SHAs**. This is not an optimisation: telemetry and error
  output are full of SHAs, and a redactor that mangles commit hashes gets turned
  off within a week, after which it protects nothing. Hue keys are mixed-case,
  SHAs are lowercase hex. Do not "simplify" the lookahead away; `test/hue-key.test.ts`
  asserts real SHAs stay untouched, standalone and in prose.

## API

```ts
interface SecretPattern { label: string; description: string; regex: RegExp; }
type SecretConfidence = "format" | "announced";
interface RedactionFinding { label: string; count: number; confidence: SecretConfidence; }
interface RedactionResult {
  redacted: string;
  findings: RedactionFinding[];
  scanned: readonly SecretConfidence[];   // 0.3.0 — which axes were examined
}
interface RedactOptions { extraPatterns?: SecretPattern[]; announced?: boolean; }
interface ClassifyResult { label: string; description: string; }

const SECRET_PATTERNS: SecretPattern[];
const ANNOUNCED_LABEL: string;                   // "announced-secret"
function redactSecrets(text: string, opts?: RedactOptions): RedactionResult;
function hasSecret(text: string, opts?: RedactOptions): boolean; // honours opts.announced
function hasAnnouncedSecret(text: string): boolean;              // the refuse-path
function classify(value: string, opts?: RedactOptions): ClassifyResult | null; // single-token type detection
function redactionMarker(label: string): string; // `[REDACTED:${label}]`
```

## Upgrading to 0.7.0

**One breaking change, and it is in `classify`.** The value-only axis — shapes
named from the value alone, with no field name beside them — is now **opt-in**:

```ts
classify(bareHueKey)                        // -> null      (was: hue-application-key)
classify(bareHueKey, { valueOnly: true })   // -> hue-application-key
```

*Why:* the decision to accept a weak signal belongs to whoever can **render** the
uncertainty. A surface that shows a credential's type as a chip, with nowhere to
say "low confidence", must not be handed guesses — a guess it accepts silently
becomes an assertion. Callers who *can* carry that (a log redactor, where a false
positive costs a masked word and a false negative costs the key) opt in and get
it, including inside free text:

```ts
redactSecrets(text, { valueOnly: true })    // also masks bare 40-char Hue keys
```

`^0.6.0` will not resolve this release — a caret locks the minor on a 0.x
version — which is the intended outcome for a behaviour change.

**Fixes, no action needed:**

- A **quoted** announcement is now caught. `{"password": "hunter2"}` passed
  through 0.6.0 untouched and `hasAnnouncedSecret` answered `false`. JSON is how
  a machine writes a credential, and it was the one shape the pattern missed.
- **Wrapping delimiters survive.** `config(password='hunter2')` used to lose its
  closing quote and paren; a trailing comma or backtick went the same way. If you
  re-redact a stored corpus, do it on 0.7.0 — 0.6.0 returns syntactically broken
  text.
- **Exported regexes are no longer global.** All 39 carried `/g`, so `lastIndex`
  persisted between calls and `pattern.regex.test(x)` answered `true`, then
  `false`, for the same input. `SECRET_PATTERNS` now holds stateless copies, and
  `VALUE_ONLY_PATTERNS` is exported so the roster describes everything `classify`
  can return.

**Unchanged on purpose:** the digit branch still has no length floor, so
`Kodeord: 2` is still redacted. Measured over 41,095 texts: an 11-character
Danish password sits in the same length band as unambiguous prose, and no form
rule separates them. The noise is kept because the alternative leaks a password.

## Upgrading to 0.4.0

Two changes from buddy, measured against a real Danish corpus and their own DB:

- **Added** `whsec_` (Stripe webhook signing secret) to the format axis. Clean
  gap, no trade-off — they found real ones sitting in plaintext because their
  scrub runs the format axis only, so a prefixed secret we miss is a secret
  nobody catches.
- **Removed** bare `kode` from the announced axis (see above). If you relied on
  it, `kodeord` and `adgangskode` still work.

## Upgrading to 0.3.0

`RedactionResult` gained a required `scanned` field. Additive for anyone reading
`redacted` / `findings` — **but a deep-equality assertion on the whole result
object will fail**, e.g. `expect(redactSecrets("")).toEqual({ redacted: "", findings: [] })`.
That is exactly the one test in this package's own suite that broke, and it was
kept as a whole-object compare rather than loosened, because it is the only
thing that shows a consumer what they will feel.

MIT · part of the [`@broberg/*`](https://github.com/broberg-ai/components) shared-library family.
