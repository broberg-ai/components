# @broberg/mail

The fleet's thin **Resend** send primitive — one consistent, dependency-free way
to send transactional mail across every `@broberg/*` app.

- **No SDK, no deps.** Raw POST to Resend's stable REST API, so it runs in Node,
  Bun and edge runtimes alike — and there's no SDK version-floor to chase.
- **Never throws.** Every send returns a typed `{ ok, id?, error?, skipped?, reason?, integrity? }`.
- **Ship-dark + allowlist.** No API key ⇒ a logged no-op (your dev/preview flows
  don't crash). A non-`live` mailer only delivers to allowlisted recipients —
  the fleet admins (`cb@webhouse.dk` …) are always reachable — so test mail never
  hits real users.
- **Delivery only.** HTML templates stay per-app (they diverge per brand). This
  package is the chokepoint every repo used to duplicate.

**Everything is not on the root entry.** Four subpaths (F005.14 — this list was missing, and a consumer concluded the features did not exist):

| import | what |
|---|---|
| `@broberg/mail/verify` | `verifySendingDomain` (are the DNS records there?) · `checkSendingPermission` / `checkResendDomain` (does Resend say the domain may SEND? — DNS ok is not enough) · `checkBrandReadiness` (BIMI) |

> **The verify functions never repeat what you pass them (0.26.1).** A wrong call — for example an options object where the domain string belongs — is answered with a message that names the TYPE (`expected a string, got object`), never the value; a string that is echoed is capped at 80 characters and anything key-shaped (`re_…`, `sk_…`, long tokens) becomes `[redacted]`. A mistaken call can no longer put an API key in a log.
| `@broberg/mail/webhook` | verify + parse Resend's delivery webhooks |
| `@broberg/mail/hono` · `@broberg/mail/next` | the webhook as a ready route |

```bash
pnpm add @broberg/mail
```

## BIMI readiness — `checkBrandReadiness()` (0.18.0, F005.26)

The owner's rule (26/10, D-b1f7f8): every repo that sends mail follows BIMI, so our logo can show beside our mails in Gmail, Apple Mail and Yahoo. `checkBrandReadiness(from)` (in `@broberg/mail/verify`) reports how far a sender is from that, in fix order. It only REPORTS — sending is never blocked by it.

```ts
import { checkBrandReadiness } from "@broberg/mail/verify";
const r = await checkBrandReadiness(process.env.MAIL_FROM!);
for (const w of r.warnings) console.warn("[mail] BIMI:", w);
// r.dmarc → { host, p, sp, pct, rua, adkim, aspf } | null | "unknown"
// r.bimi  → { host, l, a } | null | "unknown"
```

It names: no DMARC (with the first-step record), `p=none`, no `rua`, `pct<100`, relaxed alignment (fleet target `adkim=s; aspf=s`), no `default._bimi` record, a logo not on https, and no certificate (`a=` — Gmail and Apple need a VMC or CMC). A subdomain falls back to its organisational domain for both records. A DNS failure is `"unknown"`, never "missing".

**Order matters:** `p=none` + `rua` first, read the reports for at least two weeks, then `quarantine`, then `reject`. Going straight to `reject` can bounce your own mail from a sender that is not aligned yet. DNS changes go through cardmem. The full guide is on Discovery (infra «mail-brand»).

### The logo file — `validateBimiSvg()` (0.19.0, F005.27)

BIMI shows a logo only if it is **SVG Tiny PS**, and a wrong file is dropped without any error — the mail just arrives with initials. Check the file before the DNS record points at it:

```ts
import { readFileSync } from "node:fs";
import { validateBimiSvg } from "@broberg/mail/verify";
const problems = validateBimiSvg(readFileSync("brand/bimi.svg", "utf8"));
// [] = passes. Otherwise [{ rule, message }, …], rule ∈ size · root · version · base-profile ·
// view-box · square · root-position · title · script · event-handler · external-reference · image · foreign-object
```

Rules: root `<svg version="1.2" baseProfile="tiny-ps">`, a square `viewBox`, no `x=`/`y=` on the root, a non-empty `<title>`, no `<script>`, event handlers, `<image>`, `<foreignObject>` or external `href` (only `#id`), at most 32 KB. Measured: the owner-approved broberg.ai B mark and the live Jam logo both pass. A subdomain is judged by the organisation's `sp=` when it inherits the record (0.18.1).

## Usage

```ts
import { createMailerFromEnv } from "@broberg/mail";

// Reads RESEND_API_KEY, MAIL_FROM, MAIL_FROM_NAME,
//       MAIL_DISABLED, MAIL_LIVE, MAIL_ALLOWLIST (comma-separated).
const mailer = createMailerFromEnv();

const r = await mailer.send({
  to: "user@example.com",
  subject: "Booking confirmed",
  html: "<p>See you Tuesday.</p>",
  text: "See you Tuesday.",
});
// r: { ok: true, id: "…" } | { ok: false, error } | { ok: true, skipped: true, reason }
//    …and every one of them carries `integrity`, the report for THIS message
```

Explicit config instead of env:

```ts
import { createMailer } from "@broberg/mail";

const mailer = createMailer({
  apiKey: process.env.RESEND_API_KEY,
  from: "noreply@webhouse.dk",
  fromName: "Sanne Andersen", // composes "Sanne Andersen <noreply@webhouse.dk>"
  live: process.env.NODE_ENV === "production",
  allowlist: ["team@webhouse.dk"], // who gets real mail when not live
});
```

`send()` passes through `text`, `replyTo`, `cc`, `bcc`, `headers`, `tags`, and
`attachments` (byte content is base64-encoded for you; `contentId` enables inline
`cid:` images).

## Env vars

| Var | Purpose |
|---|---|
| `RESEND_API_KEY` | Resend key. **Absent ⇒ ship-dark** (logged no-op). |
| `MAIL_FROM` | Default sender — `"Name <email>"` or a bare address. |
| `MAIL_FROM_NAME` | Display name when `MAIL_FROM` is bare. |
| `MAIL_DISABLED` | `1`/`true` ⇒ hard kill-switch (every send a no-op). |
| `MAIL_LIVE` | `1`/`true` ⇒ deliver to anyone. **Default (0.3.0+): NOT live** — you must opt in explicitly, else only the allowlist + fleet admins receive mail (fail-safe; pre-0.3.0 it defaulted to live whenever a key was set). |
| `MAIL_ALLOWLIST` | Comma-separated recipients allowed when **not** live. |
| `MAIL_ID` | Per-project **cardmem MailID** stamped on every send (see below). |

## Project correlation — the cardmem MailID

Pass a per-project `mailId` (on the mailer config, or per `send()`) and a
discreet `Ref: <mailId>` footer is appended to **every** outbound mail — html
*and* text. cardmem watches `cb@webhouse.dk` for that code and auto-routes the
mail (and its quoted replies) into the right project's Inbox, and filters its own
E2E test mail by it.

```ts
const mailer = createMailer({ apiKey, from: "noreply@webhouse.dk", mailId: "CM-3k9f…" });
// every send now carries: <div style="…color:#9ca3af">Ref: CM-3k9f…</div>  (+ "Ref: CM-3k9f…" in text)
```

- The token is **read verbatim** — cardmem generates + owns it (project config
  `settings_json.mail_id`, format `CM-`+20 Crockford base32). This package never
  generates or reformats it.
- The footer is **real, faint text** — never `display:none`/white-on-white,
  which gets stripped on reply and hurts spam scoring. That's what lets it
  survive in a quoted reply.
- **Idempotent**: a body already carrying the token is not double-stamped.
- Absent `mailId` ⇒ no footer (backward compatible).

## `idempotencyKey` (v0.17.0) — a resumed queue never sends the same mail twice

```ts
await mailer.send({ to, subject, html, idempotencyKey: `campaign:${campaignId}:${subscriptionId}` });
```

Sent as the HTTP header `Idempotency-Key` on the provider request — not as a
mail header. Resend gives no new mail for the same key within 24 hours, so a
worker that died after the provider took the mail can safely send again.
The key is read verbatim; the package never makes one up. Absent ⇒ the request
is unchanged.

## `onResult` (v0.22.0, F005.6) — the send receipt survives the request that made it

```ts
const mailer = createMailerFromEnv({
  onResult: (e) => db.insert(mailLog).values(e), // { to, outcome, providerId?, reason?, tenant? }
});
await mailer.send({ to: member.email, subject, html, tenant: club.id });
```

Called **once per recipient**, for **every** outcome — `sent` (with the provider
id), `skipped` (with WHY: `not-live`, `no-key`, `disabled`) and `failed` (with
the provider's reason) — at the moment the outcome is known, **before** `send()`
returns. `reason` is required on `skipped` and `failed` by the type.

**The package persists nothing.** Write the entry to your own store. The reason
this exists: xrt81 sent a batch in a loop inside a request that timed out
midway; the mails that went had been sent, and nothing anywhere said which. A
receipt written per recipient as it happens survives that; a result returned at
the end of the loop does not.

**A sink cannot make a send worse:** it is called without being awaited, and a
sink that throws, rejects or never resolves neither fails nor delays the send.
`tenant` is carried onto the receipt only — it is never sent to the provider.
`send()`'s return value is unchanged.

## `mailer.mode` (v0.5.0) — assert at boot what the gate actually resolved to

```ts
const mailer = createMailer({ apiKey, live: isProd });

if (isDeployed && mailer.mode !== "live") {
  // throw ONLY if mail is the only way in — see below
  throw new Error(`mail gate is closed in production: ${mailer.mode}`);
}
```

**Throw or shout? It depends on whether mail is the ONLY way in.** Throwing is
right when a dead mailer means nobody can sign in at all — a magic-link-only app
is already down, and failing at boot makes that visible instead of mysterious.
Throwing is *wrong* when mail is one feature among many: a consumer with password
login beside magic link correctly refused this example, because crashing would
turn a **degraded** service into a **dead** one over a mail setting. They log a
loud line at startup instead. Pick the one that matches your blast radius; the
snippet above is an illustration, not a recommendation.

**Handle an unknown mode as unknown, never as live.** A lookup table beats a
chain of ifs here, and the fall-through must be the non-accepting answer — the
same rule as any other outcome union. Adding a fifth mode should never widen a
gate by landing in a permissive `default`.

`mode` is `"live" | "allowlist-only" | "disabled" | "no-key"`, resolved **once at
creation**.

**Why you need it even with a test.** A test proves your gate *logic*. Only a
startup check catches an **environment that lies** — a renamed base image, an
overridden variable, a typo in `NODE_ENV`. Filed by a repo doing exactly the
right thing: they set `live` explicitly, which is what v0.3.0 asks for, and
thereby opted out of the creation-time warning (it only fires when `live` is left
`undefined`). Their gate then hung on one env var with nothing checking it.

**Derive "am I deployed" from something you do not control.** The same consumer's
first attempt read *"are we in production?"* from `NODE_ENV` — **the very value
that opens the gate**. So the check read

```ts
NODE_ENV === "production" || isMailLive()   // can never be false
```

The complaint branch was not *hard* to reach, it was **unreachable**: the
condition and the gate consulted the same variable, so no environment could make
it fire. That is why you cannot find this by reading the code — it looks
perfectly sensible. They found it only when they sat down to write the test that
proves it complains, and could not construct a state where it did. **Trying to
write the failing test is the reliable way to detect this whole class.**

Prefer a platform-injected signal (`FLY_APP_NAME`, `K_SERVICE`, `DYNO`) that
survives exactly the drift you are hunting.

**Multi-tenant: read `mode` per send, not once at boot.** If each tenant resolves
its own API key at send time, key presence is *not* a boot property and your
startup check cannot know it — asserting it there would be false precision. Check
the platform signal against your own config at boot, and read `mailer.mode` per
mailer when you send. That second half catches **the one tenant whose key fell
out** — the only failure here that hits a single customer instead of all of them,
and the hardest to notice precisely because everyone else is fine.

**Why one field and not a boolean `live`.** Three separate conditions stop this
package from delivering — `live: false`, `disabled: true`, and a missing
`apiKey`. Until 0.14.0 all three returned the same success-shaped
`{ ok: true, skipped: true }`; they now carry `reason` (`"not-live"` /
`"disabled"` / `"no-key"`), so the per-send answer is readable too. `mode` is
still the right BOOT assertion, and the argument below is why.
A `live`-only readback would let you write `if (isProd && !mailer.live) throw`
and have it **pass** over a mailer with no API key at all. One field carrying the
reason means there is exactly one thing to assert on and no way to assert the
wrong one.

This is not theoretical. The first consumer to adopt `mode` had already derived
its own status from `RESEND_API_KEY` + `MAIL_LIVE`, and cross-checking it against
the package found a mismatch in under an hour:

```
no key                  no-key           their derivation: dark              ✓
key, MAIL_LIVE unset    allowlist-only   their derivation: allowlist-only    ✓
key + MAIL_LIVE=1       live             their derivation: live              ✓
MAIL_DISABLED=1         disabled         their derivation: LIVE              ✗
```

They did not know `MAIL_DISABLED` existed. Their gate asked two questions; three
things stop a mail. Their own field would have reported **"live"** for a service
sending nothing at all — the exact false green they had built it to prevent.
**Read `mode`; do not re-derive it from env vars.** The package knows all three
conditions and your derivation only knows the ones you remembered.

Precedence follows what happens at send time, not what reads nicely: `no-key` and
`disabled` beat `live`, because `send()` returns early on both before the
allowlist gate is consulted.

## Nothing broken leaves the house (v0.13.0)

`send()` now checks the finished message before it goes, and **blocks nothing
until you say so**.

```ts
const mailer = createMailer({ /* … */ integrity: "enforcing" });
mailer.integrity;   // "enforcing" | "report-only" | "not-configured"
```

Three defects reached a **paying customer** in two days, and none of them came
from a template — which is why the check lives here and not beside the HTML:

| what the customer saw | why a template check misses it |
|---|---|
| *"Den angivne fil blev ikke fundet"* in Outlook | `href="/da/shop/…"` is valid on a web page; in a mail there is no domain to resolve against. Click-throughs were lost for months. |
| the subject line `{{subject}}` | the template was fine — the **caller** never supplied the key |
| a broken square where the logo belongs | a script grabbed the transport directly and skipped the function that attaches the logo |

A **mistyped** content-id is caught too, not only a missing attachment: they
produce the identical broken square while the code reads as if everything is
wired.

> **The failure mode here is OVER-rejection.** A guard that rejects too much gets
> switched off, and then it protects nothing. `mailto:`, `tel:`, `sms:`,
> `#anchor`, `cid:`, `data:`, scheme-relative and absolute URLs are each asserted
> to pass **by name** — sanne shipped a guard that rewrote `mailto:` and `tel:`
> to `#`, breaking the two links a customer needs most.

**Report-only is the default on arrival, and that is not timidity.** `send()` is
the fleet's single mail chokepoint: a guard that is too strict here does not
break one app, it stops every app's mail at once. Enforcement is set **once** at
`createMailer` — not per call (25 call sites is 25 chances to forget) and not via
an env var (a mistyped value lands silently in the permissive state and looks
exactly like a working guard).

**`integrity` has three values because "nobody chose" must not render as
"report-only".** A consumer asserting `mailer.integrity === "enforcing"` before
deleting its own local guard is asking a question that can be answered wrongly in
exactly one direction.

**And the report separates "nothing wrong" from "could not check".** A message
with no HTML, or an `html` field with no markup in it, reports the link and
attachment checks as **not performed** — never as clean:

```ts
const r = checkMailIntegrity(message);   // exported; send() runs it anyway
r.findings;   // what is wrong
r.checked;    // which checks actually ran
r.skipped;    // which did NOT, and why  ← an empty `findings` here is not a pass
```

**0.23.0 (F005.22) adds five checks, each with its own name** — found by appkit (#2498) as
classic defects that reach a real inbox:

| `check` | catches | never flags |
|---|---|---|
| `template-literal` | `${user.name}` — a template literal never evaluated | — |
| `single-brace` | `{navn}` — a placeholder never filled | CSS in `<style>`, `{{x}}` (that is `placeholders`) |
| `undefined-value` | «Hej undefined,», `<b>undefined</b>`, `title="undefined"` | a sentence ABOUT undefined («returnerer undefined hvis …») |
| `object-value` | `[object Object]` | — |
| `images` | `<img src="/logo.png">` — no domain to load from | `https:`, `cid:`, `data:`, `//` |

**If you run `integrity: "enforcing"`,** a mail carrying one of these is now refused where 0.22 sent it.
That is the point — each is a broken mail — but read the report in report-only mode first.

## `gmailTransport()` (F005.20) — send AS the user, from their own Gmail

Resend sends from a service domain. Some mail must leave as the person: in their
Sent folder, in the right conversation, signed by their own domain. A transport
does that **behind the same chokepoint** — kill-switch, allowlist and integrity
all run first, so a new transport is never a way around them.

```ts
import { createMailer, gmailTransport } from "@broberg/mail";

const mailer = createMailer({
  transport: gmailTransport({ getAccessToken: () => myTokenFor(account) }),
  live: true,
  from: "Ejer <ejer@example.com>",
});
const r = await mailer.send({
  to: "kunde@example.com", subject: "Re: Møde", text: "Fredag passer fint.",
  threadId, inReplyTo: sourceMessageId, references: sourceReferences,
});
// r → { ok: true, id: "<gmail message id>", threadId }
```

- **Omitted `transport` ⇒ Resend, byte-identical** to before (tested). `threadId`,
  `inReplyTo` and `references` are ignored on the Resend path.
- **A transport is the credential**: no `apiKey` needed, so `mode` is not `no-key`.
- **The package never signs or stores a token.** `getAccessToken` is yours (a user's
  OAuth token with `gmail.send`/`gmail.compose`/`gmail.modify`, or a delegated one).
  The token never appears in `error`, in a log line or in the result — an error
  body that echoes it is redacted (tested), and a provider that throws reports
  only its error type.
- **A CR/LF in a raw header value is refused**, never stripped. Non-ASCII names and
  subjects are RFC 2047-encoded.
- **Not yet:** attachments (refused with a reason) and drafts (a separate decision).

## `lettermintTransport()` (0.27.0, F005.30) — an EU mail provider (Lettermint, Amsterdam)

Lettermint B.V. processes and stores mail data only in the EU (Amsterdam, backups in Germany). Owner,
18 Dec 2026: a **test at firstcoat**, not a fleet switch. Like Gmail, it sits behind every gate in
`send()` (kill-switch, not-live/allowlist, integrity).

```ts
import { createMailer, lettermintTransport, verifyLettermintWebhook, lettermintVerdict } from "@broberg/mail";

const mailer = createMailer({
  transport: lettermintTransport({ apiKey: process.env.LETTERMINT_TOKEN }), // PROJECT API token
  live: true,
  from: "FIRST COAT <hej@firstcoat.gallery>",
});
await mailer.send({ to, subject, html, idempotencyKey: `welcome:${userId}` });
```

- Sends `POST https://api.lettermint.co/v1/send` with header `x-lettermint-token`; `idempotencyKey`
  becomes `Idempotency-Key` (24 h). `to`/`cc`/`bcc`/`replyTo` become arrays, attachments are base64
  with `content_type`/`content_id`, the package's `tags` ride as Lettermint `metadata` (never mail
  headers). `route` picks a Lettermint route. The token never appears in an error.
- **A refusal says why (0.27.1, F005.31):** `error` reads `lettermint_http_<status>: <code>: <message>` from
  Lettermint's `{"error":{"code","message"}}` body, e.g. `lettermint_http_422: VALIDATION_ERROR: Recipient … is
  not a verified team member …`. 0.27.0 returned `[object Object]` there.
- **Status:** Lettermint has no per-message status endpoint for a project token, so `getStatus` /
  `deliveryStatus` (Resend) do not apply. The webhook is the status source:

```ts
// raw body — never re-serialised JSON
const v = await verifyLettermintWebhook(await req.text(), req.headers, process.env.LETTERMINT_WEBHOOK_SECRET!);
if (!v.ok) return new Response(v.reason, { status: 400 });
const verdict = lettermintVerdict(v.event); // delivered | failed | pending | unknown
```

- Verification as Lettermint documents it: `X-Lettermint-Signature: t=<unix>,v1=<hex>`, HMAC-SHA256
  over `${t}.${rawBody}` keyed with the **whole** `whsec_…` secret, ±300 s, and `X-Lettermint-Delivery`
  must equal `t`. Refusals name their reason (`bad_signature`, `stale`, `delivery_mismatch`, …).
- Verdicts: `message.delivered`/`opened`/`clicked`/`unsubscribed` → delivered; `hard_bounced`/`failed`/
  `suppressed`/`spam_complaint` → failed; `soft_bounced` → pending (Lettermint is still retrying).
- Domain checks (`verifySendingDomain`, `checkSendingPermission`) are Resend-shaped and do not cover
  Lettermint's DNS records yet.
- **Proven live by beacon** (22 Dec 2026, 0.27.1): real sends read over IMAP, and real `message.delivered` webhooks accepted by
  `verifyLettermintWebhook`. Lettermint's own test events for a hard bounce and a spam complaint verified too. **Not proven:** a
  bounce or complaint from a real mailbox. Those two events carry `data.message_id` and `data.recipient`, but no from address.

## `checkSendingPermission()` (0.25.0, F005.14) — may I send from this domain?

Correct DNS records are **necessary, not sufficient**: a domain can have SPF, DKIM and MX right and still sit at
`pending` in Resend, which then refuses to send. For multi-tenant onboarding, the domain is ready when Resend
says `verified`.

```ts
import { checkSendingPermission } from "@broberg/mail/verify";

const p = await checkSendingPermission("support.kunde.dk", { apiKey: process.env.RESEND_API_KEY });
p.maySend;   // "yes" only when Resend says verified · "no" · "unknown" (could not ask, or a status Resend added later)
p.dns;       // what the customer must create (missing records, with the fix)
p.resend;    // { ok:true, registered, status, knownStatus } | { ok:false, reason:"could_not_ask" }
```

- **A lookup we could not make is never a Resend status** — no key, a send-only key, a network error → `ok:false`,
  `maySend:"unknown"`; never `not_started` («the customer has not added records» when we never asked).
- **A status Resend adds later is kept verbatim and is `unknown`, never permission.** The decision lives in
  `maySendFromStatus`, once — do not write your own switch over Resend's statuses.

## `deliveryStatus()` (0.24.0, F005.23) — did my mail to this person arrive?

The pull half of the delivery question (the webhook is the push half). For a support case like
«the login code never came»:

```ts
import { deliveryStatus } from "@broberg/mail";

const r = await deliveryStatus({ to: "mette@example.dk", from: "login@fdaalborg.dk", since: new Date(Date.now() - 864e5) },
                               { apiKey: process.env.RESEND_API_KEY });
if (r.ok) r.mails;   // [{ id, createdAt, lastEvent: "delivered" | "bounced" | …, to, from, subject }], newest first
else r.reason;       // "read_not_permitted" (a send-only key) | "could_not_ask" (no key, network, provider error)
```

- **`to` is required, and only mails to that recipient come back.** The fleet's Resend key can list
  every project's mail; this function never hands that list over unfiltered.
- **A send-only key is `read_not_permitted`, never an empty list** — an empty list would read as
  «we sent this person nothing».
- Pages are followed until `since` is passed or the list ends (at most 20 pages; beyond that
  `truncated: true`).

## `verifySendingDomain()` (v0.6.0) — is the domain you send FROM able to deliver?

A **different question** from `mailer.mode`, and the difference is the whole reason this exists.

On 2026-08-22 Christian could not log in to moovyy.com. The magic-link mail never arrived. Every measurable link was green — token minted, `mode: 'live'`, `send()` → `{ok:true, id}`, Resend accepted it.

`mode` said `live` and **that was correct**. The mailer *was* live. It really did send. What was broken was the **sending domain**:

```
send.broberg.ai     DKIM ok   SPF MISSING   DKIM-only is not "configured"
send.webhouse.dk    SPF ok    MX ok         DKIM MISSING
```

Two fleet domains, both half-configured, in exactly opposite ways. Nobody knew. It was found by accident while looking at a login bug.

So `mode: 'live'` was **a green that was TRUE and still insufficient** — not a lie, an answer to a question nobody had thought to ask a second one alongside. The two answer different things:

| | question |
|---|---|
| `mailer.mode` | given how this mailer was **configured**, will it deliver? |
| `verifySendingDomain()` | is the domain it sends **from** able to deliver at all? |

```ts
import { verifySendingDomain } from "@broberg/mail/verify";

const r = await verifySendingDomain("send.broberg.ai", { region: "eu-west-1" });
if (!r.ok) console.warn("[mail]", r.summary, ...r.missing);
// send.broberg.ai: INCOMPLETE — deliverability is degraded (spam-folder risk), not necessarily blocked.
//   SPF — add TXT on send.broberg.ai: "v=spf1 include:amazonses.com ~all"
//   MX  — bounces cannot come back; add MX on send.broberg.ai: 10 feedback-smtp.eu-west-1.amazonses.com
```

**DMARC is checked as a POLICY, not as a name that answered (v0.12.0).** Up to
0.11.0 this function reasoned about DMARC *in a comment* and never looked it up.
Without a policy the **receiver** has no rule to fall back on, so a forged mail
from the customer's own domain has nothing stopping it — a security property, not
a deliverability nicety, for anything onboarding customer domains.

```ts
const r = await verifySendingDomain("support@support.fdsundhed.dk");
r.dmarc;          // 'ok' | 'missing' | 'unknown'
r.foundAt.dmarc;  // "_dmarc.support.fdsundhed.dk"
```

Three things the obvious implementation gets wrong, all of them measured:

- **A TXT at `_dmarc.<domain>` is not a policy.** The name can answer with a
  `google-site-verification` string. The record must **start with** `v=DMARC1`
  (case-insensitive) — `includes` would accept a TXT that merely mentions it,
  and RFC 7489 §6.4 requires the version tag first.
- **The chunks must be joined.** A policy carrying `rua`/`ruf` addresses passes
  255 bytes and arrives as *several strings in one record*. Matching per chunk
  misses it.
- **The organisational domain is the fallback**, because that is how a receiver
  resolves it. Measured 2026-09-10: `_dmarc.send.broberg.ai` is empty and
  `_dmarc.broberg.ai` carries the policy, so checking only the first name would
  report a domain that genuinely passes DMARC as having none. `foundAt.dmarc`
  names the host that answered. *(The org domain is taken as the last two
  labels, which is one level too high on a multi-part public suffix like
  `co.uk`. It cannot produce a false `ok` — nobody publishes DMARC on a public
  suffix — and the host is named so you can check.)*

> **The remedy proposes report-only mode, never a strict policy.** A new domain
> with no traffic history set to reject loses legitimate mail if any one link is
> wrong — invisible to the sender, visible to the customer's users. The fix line
> names exactly one policy value, and it is the safe one: a dangerous value
> written into an explanation is a copyable wrong answer sitting next to the
> right one.

> **A domain without DMARC now reports `ok: false`.** That is the check getting
> wider, not the domain getting worse — the same correction shape as v0.11.0.

**Three states, never two.** Each record is `ok` | `missing` | `unknown`. A DNS lookup that *failed* (timeout, SERVFAIL, no resolver) is **not** a record that is absent, and the two are decided on the error code — never on an empty result. Collapsing them turns a network hiccup into a confident false alarm about a domain that is fine, and a false alarm at boot is how a check gets switched off. Both absence codes are handled: `ENOTFOUND` (NXDOMAIN — the name does not exist) *and* `ENODATA` (NOERROR with no answer — the name exists, the record does not). The fleet's two domains produce one of each.

**It reports incompleteness, not failure.** `send.webhouse.dk` has no DKIM and still *passes* DMARC — relaxed alignment means SPF alone carries it. It is downweighted by Google, not rejected. A check that shouts "mail will not arrive" about that domain would be wrong, and over-harsh checks get disabled.

**Never throws, never blocks a send.** It is a report; you decide what to do with it. A repo that does not call it is unaffected; one that calls it on a broken resolver still boots.

**Node-only, on its own subpath.** The core entrypoint keeps zero dependencies and stays importable on edge/workers, where `node:dns` does not exist — same reason `./webhook` is separate.

**Where the records live is a NAMED layout, not a guess (v0.11.0).** Resend puts SPF and MX on `send.<domain>` and DKIM on `resend._domainkey.<domain>`. The shipped versions up to 0.10.1 looked SPF and MX up on the sender domain's own apex, so a Resend-*verified* domain was reported permanently broken — and `missing` told the customer to add a record at a place nothing reads. Both shapes exist in the wild for the same provider, so the check now reads an ordered list of candidate hostnames and `report.foundAt` names the one that carried each record.

```ts
import { verifySendingDomain, RESEND_LAYOUT, type ProviderLayout } from "@broberg/mail/verify";

const r = await verifySendingDomain("support@support.fdsundhed.dk");
r.foundAt; // { spf: "send.support.fdsundhed.dk", dkim: "resend._domainkey.support.fdsundhed.dk", mx: "send.support.fdsundhed.dk" }

// Another provider expresses its own shape rather than inheriting ours:
const postmark: ProviderLayout = {
  name: "postmark",
  spfHosts: (d) => [`pm-bounces.${d}`],
  mxHosts: (d) => [`pm-bounces.${d}`],
  dkimHosts: (d) => [`20260908._domainkey.${d}`],
  spfMechanisms: ["include:spf.mtasv.net"],
  mxSuffixes: ["pmtasv.net"],
};
await verifySendingDomain("x@example.com", { layout: postmark });
```

**SPF and MX are judged by VALUE, not presence (v0.11.0) — this one changes answers.** Up to 0.10.1, any MX at all counted as `ok`. A domain whose MX is Google Workspace was therefore told its SES bounces would come back; they do not. That is the exact property the MX check exists to report, and it cleared it. SPF had the same shape: only the `v=spf1` prefix was tested, so `v=spf1 include:_spf.google.com ~all` read as `ok` while every send failed SPF.

> **A domain may flip from `ok: true` to `ok: false` on this release.** That is a correction, not a regression — the old answer was wrong in the direction nobody notices. The remedy text distinguishes the two cases: a *missing* record says add it, a record that exists and does not authorise us says **edit** the one you have (a second SPF record is itself an SPF error).

**`dkimSelector` is provider-specific.** It defaults to `resend`. On another provider you would otherwise be told "DKIM missing" about a domain that is perfectly fine — another false alarm, another reason to switch the check off. Pass your own selector.

**`MAIL_FROM` is an ADDRESS, not a domain — pass it anyway (v0.7.0).** The check accepts a bare domain, `noreply@send.broberg.ai`, or `Moovyy <noreply@send.broberg.ai>`, and `senderDomain()` is exported if you want the parse on its own. It lives here because it is three lines every consumer writes identically, and the wrong version produces **no error** — only an alarm that looks right.

The normalisation is **never silent**: `report.domain` carries the domain actually looked up, not the string you passed. And unreadable input (`""`, a URL, a bare word) claims **nothing** — it reports `not a domain … NOTHING was checked` rather than inventing a plausible one. `senderDomain()` itself throws on those; `verifySendingDomain()` never throws, because a boot check that crashes the boot is worse than the problem it reports.

> Measured before fixing: `""` resolved as `ENODATA` and produced *"add TXT on ''"* instructions for a domain that does not exist — the real confident false alarm. `Moovyy <…>` resolved as `EBADNAME`, which the three-state design already handled as *unknown* rather than *missing*.

**The DNS error code is runtime-dependent — measured, not assumed.** Same machine, same inputs, node 25.7 vs bun 1.3.14:

| input | node | bun |
|---|---|---|
| `Moovyy <noreply@x.dev>` | `EBADNAME` → *unknown* | `ENOTFOUND` → *missing* |
| `""` | `ENODATA` | `ERR_INVALID_ARG_TYPE` |
| name exists, no record | `ENODATA` | `ENOTFOUND` |

Both absence codes are handled, so a genuinely missing record is classified correctly on either. But it is why `senderDomain()` **throws** rather than letting an unparsed string reach the lookup: on bun a malformed name reads as *absent*, which is a confident false alarm about a domain that is fine. Parsing first is the only deterministic path.

One caveat for anyone extending this: **bun cannot tell NXDOMAIN from NODATA** — both surface as `ENOTFOUND`. Harmless today (both mean absent), but do not build logic on that distinction; it will not survive a runtime change, and it will fail quietly.

**`region` is not guessed.** Without it the MX fix reads `feedback-smtp.<region>.amazonses.com` and says the region must be supplied. A confidently wrong region produces a record that looks right and routes bounces nowhere.

## `mailer.getStatus(id)` (v0.8.0) — did it actually arrive?

> **Upgrading from ≤0.7.x — one breaking TYPE change, my mistake in a minor.**
> 0.8.0 added `getStatus` as a **required** member of the published `Mailer`
> interface. Anything you hand-wrote and annotated `Mailer` — a test double, a
> mock, a wrapper — now fails to typecheck with *"Property 'getStatus' is missing
> …"*. The one-line fix is to type the double by what it actually provides:
>
> ```ts
> const fake: Pick<Mailer, "send"> = { send: async () => ({ ok: true }) };
> ```
>
> It is deliberately **not** made optional: `createMailer` always provides
> `getStatus`, so `getStatus?` would be a type that lies in the other direction
> and force every caller to handle a case that cannot happen. (fd-sundhed
> measured that this did not hit them — they never name the type — and their read
> is the right one: that was luck, not design.)


`send()` returning `{ ok: true, id }` means the provider **accepted** the mail.
It does not mean anyone received it. `getStatus` asks:

```ts
const sent = await mailer.send({ to, subject, html });
// ...later, from the id you stored
const s = await mailer.getStatus(sent.id);

switch (s.verdict) {
  case "delivered": break;                       // it reached them
  case "failed":    fixTheAddress(s.to); break;  // it did not, and will not
  case "pending":   break;                       // still moving; ask again later
  case "unknown":   console.warn(s.reason);      // WE COULD NOT LOOK — not a failure
}
```

### Four states, and the fourth is the one that matters

| verdict | means | provider events behind it |
|---|---|---|
| `delivered` | it reached the recipient | `delivered` `opened` `clicked` `complained` |
| `failed` | it did not, and will not | `bounced` `failed` `suppressed` |
| `pending` | still moving | `sent` `scheduled` `delivery_delayed` |
| `unknown` | **we could not look** | 401 · 404 · network · a shape we do not know · `received` |

Two rows are worth reading twice, because they are the ones a hand-rolled version
gets backwards:

- **`complained` counts as delivered.** The mail arrived; the recipient then
  pressed "spam". Filed under failure, you tell a customer their address is
  broken when it is fine.
- **`suppressed` counts as failed.** At least one recipient was skipped — an
  address on the suppression list. Filed under pending, you wait for a delivery
  that cannot come.

> ⚠️ **`last_event` is a MESSAGE status, not a RECIPIENT status — and this section
> said otherwise through 0.8.1** ("it was never attempted"). Measured by
> fd-sundhed against production on 2026-08-31, with a control and an independent
> witness:
>
> ```
> to: [cb@webhouse.dk, <a suppressed address>]   → suppressed
>     cb@webhouse.dk RECEIVED IT                   id 37a5ac15-d91c-49ac-a37e-d8a991096631
> to: [cb@webhouse.dk]            (control)      → delivered, received
>                                                  id 43a7af23-6670-4ebd-8f46-0aac8fa327a7
> ```
>
> (cardmem's mail watcher saw the first one land at 19:47:54, the same second
> Resend created it — so the delivery is not the reporter's own claim.)
>
> **So on a multi-recipient send, `suppressed` means SOME address was skipped;
> the rest are delivered.** If you have mail types with several recipients, a
> `failed` verdict alone will tell you "not delivered" about a mail that reached
> exactly the person it was about.
>
> **The verdict stays `failed` on purpose.** It is correct for a single
> recipient, and `failed` is the strict branch — loosening the default would
> widen the gate at every consumer that has not yet handled a new case. To
> separate "one of three was skipped" from "all three were", you need the
> suppression list itself — `getSuppressions()` (0.20.0, F005.12):
>
> ```ts
> import { getSuppressions } from "@broberg/mail";
> const r = await getSuppressions({ apiKey }, { limit: 100 });   // one page; follow hasMore with { after }
> if (!r.ok) keepFailed(r.detail);          // could_not_ask is NEVER «nobody is suppressed»
> else markSkipped(r.suppressions.map((s) => s.email));
> ```
>
> A lookup that could not run (no key, a send-only key's 401, 404, a network
> error, an unreadable body) returns `could_not_ask` with a reason and **no list
> at all** — so it can never be read as «nobody was suppressed, so everyone got it».
> The verdict mapping is **unchanged**: we have not measured a multi-recipient
> suppressed send ourselves, so `suppressed → failed` stays and the deciding is the
> consumer's, with this list as the evidence.
>
> **Resend does not document this behaviour anywhere.** The measurement above is
> the only evidence there is; it is not a quote from a spec.

> **And do not count recipients with `to.length` (v0.9.0).** The response carries
> `cc` and `bcc` too, so `to` is a **floor** — whatever the reason, and whether or
> not any given send actually uses them. cardmem shipped a guard on
> `to.length > 1` and killed it the same evening after measuring it.
> `getStatus` now returns `cc`, `bcc` and `recipientCount`. **Do not gate a
> delivery decision on the count either**: a `suppressed` mail is undecided
> whatever it says.
>
> Measured across six real sends (cardmem, 2026-08-31): **"no cc" comes back as
> `null`** — not `[]`, not an absent key. So `body.cc?.length ?? 0` yields `0` and
> looks like an answer; `Array.isArray` is what separates *none* from *not told*.
> This package uses the latter, and omits `recipientCount` entirely rather than
> reporting a number it cannot stand behind. **Still unmeasured:** whether the
> fields are POPULATED on a send that genuinely has a bcc — none of the six had
> one.


**`bounced` and `suppressed` share a verdict but are not the same event, and the
difference is what you tell a person.** A bounce is a *mailbox* rejecting us; a
suppression is *our own provider* refusing to try. `verdict` is the same for
both because neither arrived — but `providerStatus` keeps them apart, and you
should read it before writing to anyone. Telling someone their address bounced
when we never sent to it is a wrong answer that reads as a diagnosis. (cardmem
made this distinction in their own handler and it is the better call; keep it.)

**`unknown` is never `ok: false`, and never `failed`.** A send-only key answers
`401`, an id the provider does not have answers `404`, an unreachable network
answers nothing — and none of those is a delivery failure. Every `unknown`
carries a `reason` saying which one it was.

### The key right this needs

**`getStatus` requires a Resend key with read access.** A **send-only** key
answers `401`, which this reports as:

> `verdict: "unknown"` — *this API key is not authorised to read email status (a
> send-only key answers 401) — this is NOT a delivery failure*

Said out loud here because the failure mode is silent: without the distinction, a
key-permission problem reads as "not delivered" and the next thing that happens
is an email to a customer about an address that was never wrong.

**How to PROVE your key can read** — cardmem's check, and it takes one call:

```
a bogus id (negative control)   → HTTP 422  "must be a valid UUID"
a real id from your send log    → HTTP 200  last_event=delivered
```

**422 rather than 401 on the control is the whole point.** It separates *"the key
may not read"* from *"the key does not know that id"* — two answers that look
identical if you only ever try one id and it fails. Measure it against production
rather than trusting that read access was granted.

### The body is not returned unless you ask

The provider returns the **entire message** (`html`, `text`) on this endpoint,
and a status object is the first thing anyone logs. So it is dropped:

```ts
await mailer.getStatus(id);                        // no html/text keys at all
await mailer.getStatus(id, { includeBody: true }); // opt in explicitly
```

### Lookup or webhook? Both, and they answer different questions

|  | `getStatus(id)` | the webhook (below) |
|---|---|---|
| answers | what is the state of **this id**, now | what just happened, to anything |
| catches a bounce an hour later | only if you ask again | yes, when it happens |
| needs | a read-capable key | a public endpoint + the signing secret |

`getStatus` reports the provider's **latest** event, so it is a snapshot, not a
history — it cannot tell you a mail was delivered and complained about
afterwards; it shows the newest. Use the webhook as the record and `getStatus`
to answer a question about one message.

## API

- `createMailer(config?) → Mailer` — carries `.mode` and `.getStatus(id, opts?)` (above)
- `createMailerFromEnv(overrides?) → Mailer`
- `mailAllowed(to, { live?, allowlist? }) → boolean` — the pure recipient gate.
- `buildFrom(name, address) → "name <address>"`
- `ALWAYS_ALLOWED` — fleet admins always reachable through the gate.
- `verdictForEvent(event) → MailVerdict` — **total**: takes a plain string and
  answers `"unknown"` for anything outside the vocabulary. Through 0.9.1 it
  returned `undefined` for an event Resend adds next month while its type said
  it could not, so a consumer got a silent nothing where a verdict was promised
  (found by cardmem). The vocabulary has already gone stale once — Resend grew
  four types, two of which meant the mail did not arrive.

  **If you were casting to get past the old signature, delete the cast.** The
  0.9.1 parameter was `MailEventType`, so a consumer holding a wire string wrote
  `verdictForEvent(event as MailEventType)` — and that cast read as correct,
  because the type said it was enough. It was not: the cast silenced the compiler
  and the function still answered `undefined`. cardmem carried exactly that line
  for three weeks, with a `?? 'unknown'` behind it doing the work the signature
  claimed was unnecessary. **A signature that lies is worse than one that is
  strict**, because it removes the very question that would have caught it. The
  parameter is now `MailEventType | (string & {})`: pass the wire string, keep
  autocomplete on the 11 known events, and drop both the cast and the fallback.
- `verdictForEvent(event) → MailVerdict` · `MAIL_EVENT_TYPES` — the shared
  event vocabulary, so the webhook parser and `getStatus` cannot disagree.

Owned + published by [`broberg-ai/components`](https://github.com/broberg-ai/components)
(epic **F005**). MIT.

## Delivery webhook (v0.4.0) — the send response cannot tell you it arrived

> **v0.8.0 — four events used to be dropped on the floor, and `onEvent` now
> fires for them.** `parseMailEvent` refuses to guess at a type it does not know,
> which is right — but its list was written before Resend had
> `email.failed`, `email.received`, `email.scheduled` and `email.suppressed`,
> and it returned `null` for all four. **Two of them (`failed`, `suppressed`)
> mean the mail did not arrive**, so a consumer wired only to `onEvent` was
> losing exactly the events worth waking up for; a non-delivery nobody was told
> about looks identical to a webhook that never came. If your handler switches
> on `event.type`, add cases for the four — otherwise they fall through whatever
> your `default` does. A type Resend invents *tomorrow* still parses to `null`
> and still reaches `onIgnored` as `unknown_type`.

`send()` succeeding means the provider **accepted** the mail. Whether it landed
only ever appears on the webhook stream:

```ts
import { handleMailWebhook } from "@broberg/mail/webhook";

app.post("/api/mail/webhook", async (c) => {
  const raw = await c.req.text();          // RAW body — see the warning below
  const { status, body } = await handleMailWebhook(raw, c.req.raw.headers, {
    secret: process.env.RESEND_WEBHOOK_SECRET,
    onEvent: (e) => db.insert(deliveries).values({
      providerId: e.providerId, to: e.to[0], type: e.type, bounceType: e.bounceType, at: e.at,
    }),
  });
  return c.json(body, status);
});
```

`e.providerId` is the same id a successful `send()` returned, so a delivery joins
straight to the send that produced it.

**Why this exists.** A bounced onboarding mail looks exactly like a delivered one
the recipient ignored. One means *fix the address and resend*, the other means
*leave them alone* — and without the stream you either nag people who got it or
abandon people who didn't. `bounceType` is carried through for the same reason: a
hard bounce and a soft one call for opposite actions.

> **⚠️ Pass the RAW body.** A body that was JSON-parsed and re-stringified will
> not verify — key order and whitespace both change the signature — and the
> failure looks exactly like a wrong secret.

**Verification is not optional and cannot be skipped by accident.** With no
secret, every request is rejected (`no_secret`); the endpoint never runs
unverified. An open webhook is a write-surface where anyone can assert that
anything was delivered, which is *worse than having no delivery data*, because it
looks like evidence. Failures return a **reason** rather than a bare false —
`missing_headers`, `timestamp_out_of_tolerance`, `no_signature_match` — and reach
`onIgnored` so a misconfigured endpoint is visible instead of quietly silent.

Also handled: replay (timestamps outside ±5 min are rejected, in **both**
directions), secret rotation (several signatures in the header, any one may
match), and an unknown event type, which returns `null` from `parseMailEvent`
rather than being reshaped into a type we do model.

`verifyWebhook` and `parseMailEvent` are exported separately if you want to wire
your own handler. Zero dependencies — `node:crypto` only.

### Hono and Next adapters (v0.21.0, F005.7)

The same verified handler, wired for your framework. Neither adapter depends on
hono or next; both read the body as raw text, which is required for the signature
to verify.

```ts
// Hono
import { mailWebhook } from "@broberg/mail/hono";
app.post("/webhooks/mail", mailWebhook({ secret: env.RESEND_WEBHOOK_SECRET, onEvent }));

// Next.js App Router — app/api/webhooks/mail/route.ts
import { mailWebhookRoute } from "@broberg/mail/next";
export const POST = mailWebhookRoute({ secret: process.env.RESEND_WEBHOOK_SECRET, onEvent });
```

Without a secret, every request gets a 401 and `onEvent` is never called.
A tampered body is rejected before it is parsed. Any other framework can use
`mailWebhookFetchHandler(config)` from `@broberg/mail/webhook` (`Request → Response`).

## Webhook admin (v0.16.0, F005.21) — see what never reached you, and send it again

When your webhook endpoint was down or answered wrong, the delivery event was lost to you and your
`last_event` stayed wrong. Resend's headless webhook API (16/9 2026) lets you look and replay:

```ts
import { createWebhookAdmin, verifyWebhook } from "@broberg/mail/webhook";

const admin = createWebhookAdmin({ apiKey: process.env.RESEND_FULL_ACCESS_KEY, webhookId: "4dd369bc-…" });

const report = await admin.replayFailed({ max: 50 });   // { replayed, errors, scanned, complete, listError? }
await admin.listEvents({ limit: 20 });                   // newest first; status success | failed | attempting | pending
await admin.listAttempts(eventId);                       // what YOUR endpoint answered, each time
await admin.replay(eventId);                             // one more delivery now
```

- **The key must be FULL-ACCESS.** Resend has no read-only key; a send-only key answers 401, and
  that comes back as `could_not_ask` saying so — never as an empty list. Keep this key in the
  vault and use it from an ops job or an agent, not from the code that sends mail.
- `replayFailed` replays only `failed` events. `attempting` and `pending` are left alone, because
  the provider is still retrying those itself.
- Nothing throws. Results are `{ ok: true, value }`, or `{ ok: false, reason: "not_found" | "could_not_ask", detail }`.

**Rotating the signing secret without dropping events:**

```ts
const r = await admin.rotateSecret();                    // { signingSecret } — store it, never log it
// For 24 hours BOTH secrets sign every payload. Accept both, then drop the old one:
verifyWebhook(rawBody, headers, [oldSecret, newSecret]);
handleMailWebhook(rawBody, headers, { secret: [oldSecret, newSecret], onEvent });
```

An empty list is treated as no secret: refused, never accept-everything.
