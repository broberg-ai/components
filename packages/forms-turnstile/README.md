# @broberg/forms-turnstile

Spam-protected **public form** primitives for the broberg.ai fleet: honeypot detection, an in-process IP rate limiter, Cloudflare Turnstile server-side verification, and **ALTCHA** checked on your own server with no third party (`/altcha`, 0.5.0) — plus a Preact widget hook and a Hono middleware. Extracted from `webhouse/cms`'s form pipeline (headless core) cross-checked against `xrt81`'s lead form (Preact/Hono e2e).

```bash
npm i @broberg/forms-turnstile      # exact-pin for prod-auth deps
```

## Core (`@broberg/forms-turnstile` / `@broberg/forms-turnstile/server`)

Framework-agnostic, `node:crypto` only.

```ts
import { applySpamGauntlet, hashIp, getSitekeyResponse } from "@broberg/forms-turnstile/server";

const ipHash = hashIp(clientIp); // GDPR-friendly — never store the raw IP

const result = await applySpamGauntlet({
  honeypot: { body },                                          // omit to skip this layer
  rateLimit: { ipHash, formName: "contact", maxPerHour: 5 },    // omit to skip this layer
  turnstile: { token: body.token, secret: env.TURNSTILE_SECRET_KEY, remoteip: clientIp },
});
if (result.blocked) {
  // result.reason: "honeypot" | "rate-limit" | "turnstile"
}
```

Each layer is **opt-in** — pass only the options key for the checks you want; they run fail-fast in the order honeypot → rate-limit → Turnstile.

The individual checks are exported too (`isHoneypotTriggered`, `isRateLimited`, `validateTurnstile`, `HONEYPOT_FIELD`) if you'd rather call them yourself.

### "You are a bot" and "we could not ask" are different answers (v0.3.0)

`verifyTurnstile()` returns **three** outcomes, because three things can happen:

```ts
import { verifyTurnstile } from "@broberg/forms-turnstile/server";

const r = await verifyTurnstile(token, secret, { remoteip, timeoutMs: 10_000 });
// { ok: true }
// { ok: false, reason: "rejected",    errorCodes: [...] }   ← Cloudflare said no
// { ok: false, reason: "unavailable", detail: "…" }         ← we never got an answer
```

It **never throws** — a 5xx, an HTML error page, a dropped connection and a
timeout all come back as `unavailable` with a readable detail.

**Why this exists.** Before v0.3.0, `unavailable` reached callers on *two
different channels depending on the shape of Cloudflare's failure*: a non-JSON
body **threw**, while a JSON body without a `success` field returned **`false`**.
No caller could handle it consistently — and the `false` branch was the harmful
one. It became `reason: "turnstile"`, which renders as *"you failed the bot
check"*: a real person told she is not human, with "try again" as her only
option and nothing wrong with her token. The log said `turnstile` too, naming
the wrong cause.

Measured in production. It is the same defect [v0.2.0 fixed on the browser
side](#gate-the-submit-button-on-status-not-on-token-v020) — when a client/server
pair has this bug in one half, check the other half first.

**Absence of a verdict is not a verdict.**

#### Choosing the policy

`applySpamGauntlet` defaults to **fail-closed**:

```ts
await applySpamGauntlet({ turnstile: { token, secret } });
// Cloudflare unreachable → THROWS. An unguarded route 500s. Nothing gets through.
```

That is deliberate: it preserves what this package already did for the dominant
outage shape, so upgrading never silently converts somebody's 500 into a 400 that
accuses a human. To decide for yourself instead:

```ts
const r = await applySpamGauntlet({
  turnstile: { token, secret, onUnavailable: "block" },
});
if (r.blocked && r.reason === "turnstile-unavailable") {
  // Say what is true: "We can't check that right now — try shortly, or call us."
  // NOT "you failed the bot check".
}
```

`turnstile-unavailable` is a distinct member of `SpamBlockReason`, so a
`switch` over it will tell you at compile time that you have a new case to
handle. Both options are also on the Hono middleware (`timeoutMs`,
`onUnavailable`).

**There is now a timeout** (default 10s). Without one, a hung Cloudflare
connection holds the request until the platform kills the invocation — worse on
Fly/serverless than locally, and the user just watches a spinner.

**`validateTurnstile()` is deprecated but unchanged.** It is lossy — it cannot
tell the two failures apart, and still splits them across a return value and a
throw. Its exact behaviour is pinned by test so existing callers see no change on
upgrade. Migrate to `verifyTurnstile` when you touch the call-site.

**Rate limiter caveat:** in-process only (a `Map`, swept lazily) — protects a single-instance deployment (Fly single machine, one Bun worker) but each instance has its own counters, so it does **not** protect multi-instance/serverless. For a shared, pluggable-store limiter (Turso/Redis-backed), reach for `@broberg/apikey`'s `SlidingWindowRateLimiter` instead.

> **Measure your instance count, then write it next to the constant.** With N
> instances the effective ceiling is `maxPerHour × N`, not `maxPerHour` — so the
> number in your code is a lie for whoever reads it next unless the comment says
> so. `flyctl scale show -a <app>` answers it in one line. fd-sundhed measured 2
> machines against `maxPerHour: 5` and documented the real limit as 10 **at the
> constant**, not in a commit message, which is the right place for it.
>
> This is a brake on repetition, not a door. Honeypot and Turnstile carry the
> protection; if the rate limit is the layer you are relying on, you need a
> shared store.

### Local dev / CI — no real keys needed

```ts
import { TURNSTILE_TEST_SITE_KEY, TURNSTILE_TEST_SECRET_KEY } from "@broberg/forms-turnstile/server";
```

Cloudflare's official **always-pass** test keys — safe to commit, safe default so the flow works end-to-end without a real Turnstile widget.

> #### ⚠️ Do not E2E-assert the *unsolved* state against the test keys
>
> They solve **almost instantly**. So a check like *"the submit button is
> disabled before the user solves the challenge"* is racing the widget: the
> state you are trying to prove exists for under a second.
>
> fd-sundhed hit this on adoption — the same assertion passed on one page and
> failed on the other, **not because the app behaved differently, but because
> the assert raced**. They deleted the check rather than adding a wait, which is
> the right call: a test that passes or fails on timing proves nothing in either
> direction. It is not a flaky test, it is a test of a state the test keys do not
> hold still for.
>
> Assert the states that persist instead — `solved` after solving, `failed` with
> its `error` when you block the script. And note this trap is one *we* built,
> by shipping always-pass keys as the default: the convenience and the race are
> the same feature.

### Runtime site-key delivery

```ts
// GET /config route — serves the (public) site key at runtime so rotating it
// is a secret change, never a rebuild.
app.get("/config", (c) => c.json(getSitekeyResponse(env.TURNSTILE_SITE_KEY)));
```

## Widget hook — React (`/react`) or Preact (`/preact`)

Lazy-loads the Turnstile script (cached + deduped) and renders the widget once a
site key is available. **Both adapters are the same implementation** — they
differ only in which package the hooks come from, so a fix reaches both.

```tsx
import { useTurnstile } from "@broberg/forms-turnstile/react";   // or /preact

function ContactForm() {
  const { widgetRef, token, status, error, reset } = useTurnstile(siteKey);

  return (
    <form onSubmit={onSubmit}>
      {/* ...fields... */}
      <div ref={widgetRef} data-testid="contact-form-captcha" />
      <button type="submit" disabled={status !== "solved"}>Send</button>
      {status === "failed" && <p role="alert">Spam-tjekket kunne ikke indlæses. {error}</p>}
    </form>
  );
}
```

`siteKey` may be `null`/`undefined` while a runtime `/config` fetch is in
flight — that reads as `loading`.

### A low-key box — render options (v0.4.0)

```tsx
useTurnstile(siteKey, { appearance: "interaction-only", theme: "light", size: "flexible" });
```

Passed unchanged to `turnstile.render`: `appearance` (`"always" | "execute" |
"interaction-only"`), `theme` (`"light" | "dark" | "auto"`), `size` (`"normal" |
"flexible" | "compact"`), `language`. With `"interaction-only"` the box only
appears when Cloudflare actually wants a click; otherwise `status` goes straight
to `solved` with nothing visible. Options cannot replace the site key or the
hook's callbacks. Without options the widget renders exactly as in 0.3.0.

### Gate the submit button on `status`, not on `token` (v0.2.0)

| `status` | meaning |
| --- | --- |
| `loading` | no site key yet, or the script is still loading |
| `ready` | the widget is up and waiting for the user |
| `solved` | `token` is valid — this is the only state you should submit in |
| `failed` | it will not work without intervention; `error` says why |

**Why this matters.** Before v0.2.0 the hook exposed only `token`, and an empty
token had two causes: *the user has not solved it yet*, and *this will never
work*. A form gating on `!token` therefore showed a submit button that never
enabled, with nothing anywhere saying why. Turnstile is blocked by ordinary
privacy extensions often enough that this is a normal user's experience, not an
edge case.

Three distinct paths used to end in that same silence — a script that failed to
load, a script that **loaded** while `window.turnstile` never appeared, and a
`widgetRef` that was never attached. All three now end in `failed` with a
distinct `error`. Raised by fd-sundhed, who found the first of the three by
reading the tarball.

`reset()` returns a solved widget to `ready`. It will **not** move a `failed`
widget out of `failed` — resetting a widget that never loaded cannot repair it,
and laundering that into a hopeful state would erase the only evidence of the
real problem.

### React notes

`react` is an optional peer (`>=18`). The bundle carries `"use client"`, so a
Next.js App Router project can import it from a client component without
marking anything extra — and only the React bundles carry it; `/server` and
`/hono` stay server-safe.

## Hono middleware (`@broberg/forms-turnstile/hono`)

Reads the JSON body itself (to inspect the honeypot field + Turnstile token), runs the gauntlet, and short-circuits with a `400` on block. On pass, the parsed body is stashed on the context as `spamCheckedBody` so your handler doesn't re-read the (already consumed) request stream.

```ts
import { honoTurnstileMiddleware } from "@broberg/forms-turnstile/hono";

app.post(
  "/api/contact",
  honoTurnstileMiddleware({ secret: env.TURNSTILE_SECRET_KEY, formName: "contact", maxPerHour: 5 }),
  (c) => {
    const body = c.get("spamCheckedBody");
    // ...persist + notify...
    return c.json({ ok: true });
  },
);
```

## ALTCHA — a bot check without Cloudflare (`@broberg/forms-turnstile/altcha`, 0.5.0, F024.11)

Turnstile sends every visitor's browser to Cloudflare, and the server calls Cloudflare to check the token. [ALTCHA](https://altcha.org) (MIT, BAU Software s.r.o., CZ) does neither: **your** server hands out a signed proof-of-work challenge, the visitor's browser spends about a second finding the answer, and **your** server checks it. Nothing leaves your process — a test stubs `fetch` to throw and the whole path still passes.

**Server (Hono):**

```ts
import { altchaChallengeRoute, honoTurnstileMiddleware } from "@broberg/forms-turnstile/hono";

const hmacKey = env.ALTCHA_HMAC_KEY; // openssl rand -hex 32 — .env + cardmem vault

app.get("/api/altcha", altchaChallengeRoute({ hmacKey }));
app.post(
  "/api/contact",
  honoTurnstileMiddleware({ formName: "contact", maxPerHour: 5, altcha: { hmacKey } }), // no `secret` → Cloudflare is never asked
  (c) => c.json({ ok: true }),
);
```

Any other server: `createAltchaChallenge({ hmacKey })` answers the GET; `verifyAltcha(body.altcha, hmacKey)` returns `{ ok: true }` or `{ ok: false, reason: "malformed" | "invalid" | "expired" | "replayed" }`; or pass `altcha: { payload, hmacKey }` to `applySpamGauntlet` (blocks with `reason: "altcha"` and `detail`).

**Browser:** install the widget from npm and serve it yourself — no CDN:

```bash
npm i altcha
```
```ts
import "altcha";
import "altcha/i18n/da"; // Danish strings
```
```html
<altcha-widget challenge="/api/altcha" language="da"></altcha-widget>
```

The widget (v3) reads the challenge URL from the `challenge` attribute — **not** `challengeurl`, which v1/v2 docs show. It puts the solved payload in a hidden field named `altcha`, which is what the middleware reads (`altcha.field` to change it).

**What to know:**

- **Keep the honeypot and the rate limit.** A public ALTCHA solver exists and ALTCHA has no behavioural signals: it makes each submission cost CPU, it is not a gate on its own.
- **Replay:** ALTCHA accepts the same solved payload until it expires; this package refuses a second use. The default memory is per process (two machines = one use per machine within the 10-minute expiry). Pass `replayStore: { setIfAbsent(id, expiresAtMs) }` for a shared one.
- **Difficulty is measured, not copied.** altcha-lib's README example (PBKDF2 cost 5 000, counter 5 000–10 000) took 20–27 s to solve on an M-series Mac. The default here (cost 1 000, counter 1 000–2 000) solves in about 1 s on a desktop (Lens). **Not measured on a slow phone** — expect several times longer there; raise the difficulty only with that measurement.
- Only self-hosted payloads are accepted. A payload from ALTCHA's hosted «Sentinel» service is refused as `malformed` — verifying one would mean calling their API.
- `altcha-lib` is pinned exactly (it has had three fixed CVEs); updates come through Dependabot.
- Runnable example: `examples/altcha` (`ALTCHA_HMAC_KEY=$(openssl rand -hex 32) bun run server.ts`).

**No naked cutover:** Turnstile stays in this package. Move a site to ALTCHA, prove it live there, then remove Turnstile from that site.
