/**
 * @broberg/mail — the fleet's thin Resend send primitive.
 *
 * One consistent way to send transactional mail across every @broberg/* app:
 *  - a lazy, dependency-free client (raw POST to Resend's stable REST API, so it
 *    runs in Node, Bun and edge runtimes alike — no SDK, no version-floor),
 *  - a dev kill-switch + recipient allowlist so test/preview sends never reach
 *    real users (the fleet admins stay reachable for dev),
 *  - a typed { ok, id?, error?, skipped? } return that NEVER throws.
 *
 * SUBPATHS — the capabilities that do not live on this root entry (F005.14: they were invisible here):
 *  - @broberg/mail/verify   verifySendingDomain (DNS records), checkSendingPermission /
 *                           checkResendDomain (does Resend say the domain may SEND?), and the BIMI logo readiness report
 *  - @broberg/mail/webhook  verify + parse Resend's delivery webhooks (delivered/bounced/complained …)
 *  - @broberg/mail/hono, @broberg/mail/next   the webhook as a ready route for Hono / Next.js
 *
 * It owns DELIVERY only. HTML templates stay per-app (they diverge per brand;
 * see F023). Lift the four-line `lazy init → allow-guard → send → {ok,error}`
 * chokepoint every repo currently duplicates into this one place.
 */

import { MAIL_EVENT_TYPES, verdictForEvent, type MailEventType, type MailVerdict } from "./events";
import { checkMailIntegrity, describeIntegrity } from "./integrity.js";
import type { IntegrityReport } from "./integrity.js";

/**
 * The integrity check, exported so a consumer can run it BEFORE handing us a
 * message — a preview screen, a template linter, a test. send() runs it anyway;
 * this is for the caller who wants the finding earlier than the send.
 */
export { checkMailIntegrity, describeIntegrity } from "./integrity.js";
// F005.23 — read delivery status of mails already sent (the pull half of F005.7).
export { deliveryStatus, DELIVERY_MAX_PAGES } from "./delivery.js";
export type { DeliveryQuery, DeliveryRecord, DeliveryLookup } from "./delivery.js";
export type {
  IntegrityCheck,
  IntegrityFinding,
  IntegrityReport,
  IntegritySkip,
} from "./integrity.js";

export type { MailEventType, MailVerdict } from "./events";
export { MAIL_EVENT_TYPES, verdictForEvent } from "./events";
export { gmailTransport, type GmailTransportOptions } from "./gmail.js";
// F005.30 — Lettermint (EU) transport + signed-webhook verification.
export { lettermintTransport, verifyLettermintWebhook, lettermintVerdict, LETTERMINT_API } from "./lettermint.js";
export type { LettermintTransportOptions, LettermintEventType, LettermintWebhookResult } from "./lettermint.js";

const RESEND_ENDPOINT = "https://api.resend.com/emails";

/**
 * Fleet admins always permitted as recipients, even when the allowlist gate is
 * active (dev/staging) — so a developer can always receive their own test mail.
 * The mirror of @broberg/lens's never-cb guard: there cb must never be the
 * principal; here cb must always be reachable.
 */
export const ALWAYS_ALLOWED = [
  "cb@webhouse.dk",
  "christian@broberg.ai",
  "christian@broberg.dk",
] as const;

export interface MailAttachment {
  filename: string;
  /** Raw bytes (base64-encoded for you) or an already-base64 string. */
  content: string | Uint8Array;
  contentType?: string;
  /** For inline images referenced as cid:<contentId> in the HTML. */
  contentId?: string;
}

export interface MailMessage {
  to: string | string[];
  /**
   * F005.6 — which tenant this mail is for, carried onto the `onResult` receipt
   * only. Never sent to the provider.
   */
  tenant?: string;
  subject: string;
  html?: string;
  text?: string;
  /** Overrides the mailer's default sender. "Name <email>" or a bare address. */
  from?: string;
  replyTo?: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  attachments?: MailAttachment[];
  headers?: Record<string, string>;
  tags?: { name: string; value: string }[];
  /**
   * Per-project correlation code (the cardmem MailID, e.g. "CM-<20×base32>").
   * When set, a discreet "Ref: <mailId>" footer line is appended to the html +
   * text body so cardmem can route the mail — and its quoted replies — to the
   * right project. Read VERBATIM from project-config; @broberg/mail never
   * generates it. Overrides MailerConfig.mailId for this one send.
   */
  mailId?: string;
  /**
   * F005.24 — sent as the HTTP header `Idempotency-Key` on the provider request
   * (NOT a mail header): the same key within 24 hours gives no new mail. Lets a
   * queue that died between "the provider took it" and "we saved the answer"
   * send again without sending twice. Read verbatim; never generated here.
   */
  idempotencyKey?: string;
  /**
   * F005.20 — reply threading, honoured by a transport that sends AS the user
   * (`gmailTransport`): `threadId` puts the mail in that conversation, and
   * `inReplyTo`/`references` become the RFC 5322 headers that thread it for the
   * recipient. The default Resend path ignores all three — unchanged behaviour.
   */
  threadId?: string;
  inReplyTo?: string;
  references?: string | string[];
}

/**
 * F005.20 — where a delivered mail actually goes. Omitted ⇒ Resend, exactly as
 * before. A transport sits BEHIND every gate in `send()`: kill-switch,
 * allowlist and integrity run first, so a new transport cannot be a way round
 * them. It receives the finished message (Ref footer already stamped).
 */
export interface MailTransport {
  /** Shown in logs and on the result, e.g. "gmail". */
  readonly name: string;
  send(request: MailTransportRequest): Promise<MailTransportResult>;
}

export interface MailTransportRequest {
  from: string;
  message: MailMessage;
  /** The bodies as they will be sent — the Ref footer is already in them. */
  html?: string;
  text?: string;
}

export type MailTransportResult =
  | { ok: true; id?: string; threadId?: string }
  | { ok: false; error: string };

/**
 * WHY a send was not delivered (F005.18).
 *
 * Three different situations used to answer with one indistinguishable object,
 * and two of them shared a single `return` — only the log line told them apart.
 * `not-live` is the dangerous one: a key IS configured, so the caller believes
 * mail is on, and every message quietly reaches the allowlist instead of the
 * customer. sanne measured exactly that on an upgrade — booking confirmations,
 * Stripe receipts and magic links all stopping at once, each answering
 * `{ ok: true, skipped: true }`. cms hit the mirror image (F005.8).
 *
 * `mailer.mode` already answers this at BOOT and stays. It is not enough: a key
 * that falls out for ONE tenant is a per-send fact, and the other ninety-nine
 * look healthy from boot.
 */
export type MailSkipReason = "disabled" | "no-key" | "not-live";

export interface MailResult {
  ok: boolean;
  /** Provider message id on a real send (Resend's, or Gmail's with a transport). */
  id?: string;
  /** F005.20 — the conversation the mail landed in, when the transport reports one (Gmail). */
  threadId?: string;
  error?: string;
  /** True when the send was intentionally NOT delivered (disabled / no key / not allowlisted). */
  skipped?: boolean;
  /** WHICH of the three no-op causes. Present exactly when `skipped` is true. */
  reason?: MailSkipReason;
  /**
   * The integrity report for this message — present on SKIPS too, which is the
   * whole of F005.18. Before it, the check ran only after the skip gates, so it
   * never fired in dev, in CI, or for a non-allowlisted recipient: the three
   * environments where a broken template is cheap to find and free to fix.
   */
  integrity?: IntegrityReport;
}

/**
 * F005.6 — one receipt per RECIPIENT, for every outcome INCLUDING success.
 *
 * The send response lives as long as the request that made it. xrt81 lost a
 * batch's outcomes when the surrounding request timed out mid-loop: the mails
 * that went had been sent, and nothing anywhere said which. This is the hook a
 * consumer writes to its OWN store. The package persists nothing itself.
 *
 * `reason` is REQUIRED on `skipped` and `failed` — enforced by the type. A skip
 * that cannot say which skip it was asks for the wrong response: xrt81 has two
 * that demand opposite ones (never-send-tenant vs not-allowlisted).
 */
export type MailOutcomeEntry =
  | { to: string; outcome: "sent"; providerId?: string; tenant?: string }
  | { to: string; outcome: "skipped"; reason: string; tenant?: string }
  | { to: string; outcome: "failed"; reason: string; tenant?: string };

export interface MailerConfig {
  /**
   * F005.6 — called once per recipient with the outcome, at the moment it is
   * known and BEFORE send() returns. Fire-and-forget: a sink that throws or
   * hangs never fails or delays the send (a logging failure must not make the
   * send worse). Write the entry to your own store; see the README.
   */
  onResult?: (entry: MailOutcomeEntry) => void | Promise<void>;
  /** Resend API key. Absent ⇒ ship-dark: every send is a logged no-op ({ ok: true, skipped: true }). */
  apiKey?: string;
  /**
   * F005.20 — deliver through something other than Resend (e.g.
   * `gmailTransport`). Omitted ⇒ Resend with `apiKey`, byte-identical to before.
   * With a transport, `apiKey` is not needed: the transport owns its credential,
   * so the mailer is not "no-key". Every gate still applies.
   */
  transport?: MailTransport;
  /** Default sender — "Name <email>" or a bare address (composed with fromName). */
  from?: string;
  /** Display name used when `from` is a bare address. */
  fromName?: string;
  /**
   * When true, deliver to ANY recipient. Default **false** — you must EXPLICITLY
   * opt in (live:true / MAIL_LIVE=true) to reach non-allowlisted (real) users.
   * (Before 0.3.0 this defaulted to `!!apiKey`, so any env with a key — including
   * staging/preview — silently mass-sent to real users. Fail-safe now: a forgotten
   * config delivers ONLY to the allowlist + fleet admins, never to everyone.)
   */
  live?: boolean;
  /** Recipients permitted when !live. ALWAYS_ALLOWED are added automatically. */
  allowlist?: string[];
  /** Hard kill-switch: every send is a logged no-op ({ ok: true, skipped: true }). */
  disabled?: boolean;
  /** Injectable fetch (tests / custom runtimes). Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** Dev log sink for skipped/failed sends. Defaults to console.warn. */
  logger?: (message: string, meta?: unknown) => void;
  /**
   * Default per-project correlation code stamped on every send (see
   * MailMessage.mailId). The cardmem-owned project MailID; absent ⇒ no footer
   * is added (backward compatible). A per-message mailId wins over this.
   */
  mailId?: string;
  /**
   * What happens when a mail fails the integrity check (F005.16).
   *
   *   omitted        report-only, and `mailer.integrity` reads "not-configured"
   *   "report-only"  the check runs, the finding is logged, the mail is SENT
   *   "enforcing"    the mail is refused: { ok: false, error: "integrity: …" }
   *
   * SET ONCE, HERE — deliberately not per call and deliberately not an env var.
   * sanne has ~25 call sites, so a per-call flag is 25 chances to forget; and an
   * env var fails the way this package already learned the hard way, where a
   * mistyped value lands silently in the permissive state and looks exactly like
   * a working guard.
   *
   * REPORT-ONLY IS THE DEFAULT ON ARRIVAL, and that is not timidity: send() is
   * the fleet's single mail chokepoint, so a guard that is too strict here does
   * not break one app — it stops every app's mail at once, at whatever hour the
   * release lands. sanne's own first run is the argument: red on two templates,
   * and both turned out to be unrealistic test FIXTURES rather than customer
   * defects. An integrity check cannot tell those apart; only a human reading
   * the output can, and only if the output exists before the blocking does.
   */
  integrity?: "report-only" | "enforcing";
}

/**
 * What a mailer will ACTUALLY do, resolved once at creation.
 *
 *   live            delivers to any recipient
 *   allowlist-only  a key is present, but `live` was not opted into — only the
 *                   allowlist + fleet admins are reachable
 *   disabled        the kill-switch is on; every send is a no-op
 *   no-key          no Resend key; every send is a no-op (ship-dark)
 *
 * ONE field, carrying the reason, because THREE different conditions stop this
 * package from delivering and all three return the same success-shaped
 * `{ ok: true, skipped: true }`. A boolean `live` readback would let a consumer
 * write
 *
 *     if (isProd && !mailer.live) throw new Error("gate closed")
 *
 * and have it PASS on a mailer with no API key at all — a false green inside the
 * readback added to prevent false greens. With one field there is exactly one
 * thing to assert on and no way to assert the wrong one.
 *
 * Precedence follows what happens at SEND time rather than what reads nicely:
 * `no-key` and `disabled` beat `live`, because send() returns early on both
 * before the allowlist gate is ever consulted.
 */
export type DeliveryMode = "live" | "allowlist-only" | "disabled" | "no-key";

/** What `getStatus` asks the provider for beyond the verdict. */
export interface MailStatusOptions {
  /**
   * Include the message BODY (`html` / `text`) in the result. Default **false**,
   * and deliberately so: the provider returns the entire message on this
   * endpoint, and a status object is the first thing a consumer logs. Asking
   * "did it arrive?" must not quietly hand back what was said.
   */
  includeBody?: boolean;
}

/** The answer to "what became of this mail?". */
export interface MailStatus {
  /** The decision. Switch on THIS, never on `providerStatus`. */
  verdict: MailVerdict;
  /** The provider's own latest event, verbatim, for a reader who needs the
   *  detail. Absent when we could not look. */
  providerStatus?: MailEventType | string;
  /** Why the verdict is `unknown`. Present ONLY on `unknown`, and always then —
   *  a third state with no reason is a shrug wearing a type. */
  reason?: string;
  id?: string;
  /**
   * ⚠️ **NOT the recipient count.** The provider also returns `cc` and `bcc`,
   * so `to.length` is a FLOOR. Measured by cardmem on 2026-08-31 after they
   * shipped a guard on `to.length > 1` and it fired on almost nothing: the house
   * rule is that every letter leaving the house is cc'd to the owner, so a
   * customer letter reads as ONE recipient through `to` and really has two.
   * Use `recipientCount`, or read `cc`/`bcc` yourself.
   */
  to?: string[];
  cc?: string[];
  bcc?: string[];
  /**
   * `to` + `cc` + `bcc`, when the provider returned them.
   *
   * Informational — do NOT gate a delivery decision on it. A `suppressed` mail is
   * undecided whatever this says (see `verdictForEvent`), and this number is
   * itself only as complete as the provider's response: if it omits a field, the
   * count is a floor and not a total. It exists so a consumer does not reach for
   * `to.length` and get a smaller number that looks like an answer.
   */
  recipientCount?: number;
  from?: string;
  subject?: string;
  /** Provider timestamp for the send, ISO-8601, as sent. */
  at?: string;
  /** Only when `includeBody` was passed. */
  html?: string;
  /** Only when `includeBody` was passed. */
  text?: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<MailResult>;
  /**
   * Ask the provider what became of a mail you sent, by the id `send()`
   * returned.
   *
   *     const s = await mailer.getStatus(id);
   *     if (s.verdict === "failed") fixTheAddress();
   *     if (s.verdict === "unknown") console.warn(s.reason);   // do NOT treat as failure
   *
   * FOUR STATES, AND THE FOURTH IS THE ONE THAT MATTERS. `unknown` means WE
   * COULD NOT LOOK — a send-only key (401), an id the provider does not have
   * (404), a network that did not answer. None of those is a delivery failure,
   * and a consumer that collapses them into one tells a customer their address
   * is wrong when the real problem is our own key.
   *
   * THIS IS A SNAPSHOT, NOT A HISTORY. It reports the provider's LATEST event,
   * so it cannot tell you a mail was delivered and complained about later — it
   * shows the newest. The webhook stream (`@broberg/mail/webhook`) is the
   * history; this is the question you ask about one id, now.
   */
  getStatus(providerId: string, options?: MailStatusOptions): Promise<MailStatus>;
  /**
   * What this mailer resolved to at creation. Assert it at boot:
   *
   *     if (isProd && mailer.mode !== "live")
   *       throw new Error(`mail gate is closed in production: ${mailer.mode}`);
   *
   * A test proves your gate LOGIC; only a startup check catches an environment
   * that lies about itself — a renamed base image, an overridden variable, a
   * typo in NODE_ENV. Filed by cms, who set `live` explicitly (the right thing)
   * and thereby opted out of the creation-time warning, which only fires when
   * `live` was left undefined.
   */
  readonly mode: DeliveryMode;
  /**
   * Whether the integrity check will BLOCK, read back at boot the same way
   * `mode` is.
   *
   * THREE VALUES, and the third is the point: "not-configured" means nobody
   * chose, which behaves as report-only but must never RENDER as it. A consumer
   * asserting `mailer.integrity === "enforcing"` before deleting its own local
   * guard is asking a question that can be answered wrongly in exactly one
   * direction, and this is what makes it checkable rather than assumed.
   */
  readonly integrity: IntegrityEnforcement;
}

/** What a mailer will do with an integrity finding. */
export type IntegrityEnforcement = "enforcing" | "report-only" | "not-configured";

const list = (v: string | string[] | undefined): string[] =>
  v == null ? [] : Array.isArray(v) ? v : [v];

/** buildFrom("Sanne Andersen", "noreply@webhouse.dk") → "Sanne Andersen <noreply@webhouse.dk>". */
export function buildFrom(name: string | undefined, address: string): string {
  return name ? `${name} <${address}>` : address;
}

/**
 * Pure recipient gate. Returns true when EVERY recipient may be delivered to:
 * a live mailer passes unconditionally; otherwise each recipient must be in the
 * allowlist (or ALWAYS_ALLOWED). An empty recipient list ⇒ false.
 */
export function mailAllowed(
  to: string | string[],
  opts: { live?: boolean; allowlist?: string[] } = {},
): boolean {
  if (opts.live) return true;
  const recipients = list(to);
  if (recipients.length === 0) return false;
  const allowed = new Set(
    [...ALWAYS_ALLOWED, ...(opts.allowlist ?? [])].map((e) => e.toLowerCase()),
  );
  return recipients.every((r) => allowed.has(r.toLowerCase()));
}

function resolveFrom(config: MailerConfig, message: MailMessage): string | undefined {
  if (message.from) return message.from;
  if (!config.from) return undefined;
  // A configured `from` that already carries a display name is used verbatim.
  return config.from.includes("<") ? config.from : buildFrom(config.fromName, config.from);
}

function toBase64(content: string | Uint8Array): string {
  if (typeof content === "string") return content;
  if (typeof Buffer !== "undefined") return Buffer.from(content).toString("base64");
  let binary = "";
  for (const byte of content) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Append a discreet correlation footer ("Ref: <mailId>") to a mail body so
 * cardmem can route the mail — and its quoted replies — to the right project.
 * The line is REAL, faint text: never display:none / white-on-white, which gets
 * stripped on reply AND hurts spam scoring. Idempotent — if the token is
 * already present (e.g. a template rendered it), the body is returned unchanged
 * so the mail is never double-stamped.
 */
function appendRefHtml(html: string, mailId: string): string {
  if (html.includes(mailId)) return html;
  const line = `<div style="margin-top:24px;font-size:11px;line-height:1.5;color:#9ca3af">Ref: ${mailId}</div>`;
  const end = html.lastIndexOf("</body>");
  return end === -1 ? html + line : html.slice(0, end) + line + html.slice(end);
}

function appendRefText(text: string, mailId: string): string {
  if (text.includes(mailId)) return text;
  return `${text}\n\nRef: ${mailId}`;
}

export function createMailer(config: MailerConfig = {}): Mailer {
  const doFetch = config.fetch ?? globalThis.fetch?.bind(globalThis);
  const log =
    config.logger ?? ((m: string, meta?: unknown) => console.warn(`[@broberg/mail] ${m}`, meta ?? ""));
  // Fail-safe (0.3.0): `live` requires an EXPLICIT opt-in. It used to default to
  // !!config.apiKey, which silently mass-sent to real users from any env with a
  // key (two repos hit this). Now a forgotten `live` delivers ONLY to the
  // allowlist + fleet admins.
  const live = config.live === true;
  // Surface the behaviour change exactly where it bites: a key is present but
  // `live` was never set, so real recipients are now being held back.
  if ((config.apiKey || config.transport) && config.live === undefined && !config.disabled) {
    log(
      "live not set — delivering ONLY to the allowlist + fleet admins. Set live:true / MAIL_LIVE=true to send to real recipients.",
    );
  }

  // Resolved ONCE, here, in the same order send() short-circuits in — so the
  // readback describes the observable outcome rather than restating the config.
  const hasCredential = !!config.transport || !!config.apiKey;
  const mode: DeliveryMode = config.disabled
    ? "disabled"
    : !hasCredential
      ? "no-key"
      : live
        ? "live"
        : "allowlist-only";

  const unknown = (reason: string, providerStatus?: string): MailStatus =>
    providerStatus === undefined
      ? { verdict: "unknown", reason }
      : { verdict: "unknown", reason, providerStatus };

  // Absent means NOBODY CHOSE, and that is a third state rather than a synonym
  // for report-only: it behaves the same and must not read the same.
  const integrity: IntegrityEnforcement = config.integrity ?? "not-configured";

  return {
    mode,
    integrity,

    async getStatus(providerId: string, options?: MailStatusOptions): Promise<MailStatus> {
      // Every branch below returns `unknown` WITH A REASON rather than throwing
      // or answering "failed". The whole value of this function is that the
      // caller can tell "it did not arrive" from "I could not find out".
      if (!config.apiKey) {
        return unknown("no API key on this mailer, so the provider was never asked");
      }
      if (!doFetch) {
        return unknown("no fetch available (no global fetch; pass MailerConfig.fetch)");
      }
      if (!providerId) {
        return unknown("no provider id given");
      }

      let res: Response;
      try {
        res = await doFetch(`${RESEND_ENDPOINT}/${encodeURIComponent(providerId)}`, {
          headers: { Authorization: `Bearer ${config.apiKey}` },
        });
      } catch (err) {
        return unknown(
          `could not reach the provider: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (res.status === 401 || res.status === 403) {
        // The case that made this whole story necessary. A send-only key answers
        // 401 here, and reading that as a bounce is how a repo ends up telling a
        // real customer their address is broken.
        return unknown(
          "this API key is not authorised to read email status (a send-only key answers 401) — " +
            "this is NOT a delivery failure",
        );
      }
      if (res.status === 404) {
        return unknown("the provider has no email with that id");
      }
      if (!res.ok) {
        return unknown(`the provider answered HTTP ${res.status}`);
      }

      let body: Record<string, unknown>;
      try {
        body = (await res.json()) as Record<string, unknown>;
      } catch {
        return unknown("the provider's response was not JSON");
      }
      if (!body || typeof body !== "object") {
        return unknown("the provider's response was not an object");
      }

      const last = body.last_event;
      if (typeof last !== "string") {
        return unknown("the provider's response carried no last_event");
      }
      if (!MAIL_EVENT_TYPES.includes(last as MailEventType)) {
        // A type the provider grew after this version shipped. Reported as
        // unknown WITH the raw value, never reshaped into a status we do know —
        // guessing here is how a new failure mode reads as a delivery.
        return unknown(
          `the provider reported an event this version does not know: ${last}`,
          last,
        );
      }

      const to = body.to;
      const status: MailStatus = {
        verdict: verdictForEvent(last as MailEventType),
        providerStatus: last as MailEventType,
      };
      // `received` is INBOUND mail and answers `unknown` — so it needs a reason
      // like every other unknown, or the field's own invariant breaks.
      if (status.verdict === "unknown") {
        status.reason =
          "the provider reported an INBOUND event (email.received), which says nothing " +
          "about an outbound mail";
      }
      if (typeof body.id === "string") status.id = body.id;
      if (Array.isArray(to)) status.to = to.filter((x): x is string => typeof x === "string");
      else if (typeof to === "string") status.to = [to];
      const strings = (v: unknown): string[] | undefined =>
        Array.isArray(v)
          ? v.filter((x): x is string => typeof x === "string")
          : typeof v === "string"
            ? [v]
            : undefined;
      const cc = strings(body.cc);
      const bcc = strings(body.bcc);
      if (cc) status.cc = cc;
      if (bcc) status.bcc = bcc;
      // A floor, and said so on the field. Only counted when the provider
      // actually returned something — an absent field must not read as zero.
      if (status.to || cc || bcc) {
        status.recipientCount = (status.to?.length ?? 0) + (cc?.length ?? 0) + (bcc?.length ?? 0);
      }
      if (typeof body.from === "string") status.from = body.from;
      if (typeof body.subject === "string") status.subject = body.subject;
      if (typeof body.created_at === "string") status.at = body.created_at;
      // The body is DROPPED unless asked for. The provider sends the whole
      // message on this endpoint, and a status object is the first thing a
      // consumer logs.
      if (options?.includeBody) {
        if (typeof body.html === "string") status.html = body.html;
        if (typeof body.text === "string") status.text = body.text;
      }
      return status;
    },

    async send(message: MailMessage): Promise<MailResult> {
      const result = await deliver(message);
      emitOutcomes(message, result);
      return result;
    },
  };

  // F005.6 — every outcome becomes one receipt per recipient. Called without
  // awaiting and inside a catch, so a throwing or hanging sink cannot touch the
  // send.
  function emitOutcomes(message: MailMessage, result: MailResult): void {
    const sink = config.onResult;
    if (!sink) return;
    const tenant = message.tenant;
    const base = tenant !== undefined ? { tenant } : {};
    for (const to of Array.isArray(message.to) ? message.to : [message.to]) {
      const entry: MailOutcomeEntry = result.skipped
        ? { to, outcome: "skipped", reason: result.reason ?? "skipped", ...base }
        : result.ok
          ? { to, outcome: "sent", ...(result.id ? { providerId: result.id } : {}), ...base }
          : { to, outcome: "failed", reason: result.error ?? "send_failed", ...base };
      try {
        const p = sink(entry);
        if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => {});
      } catch {
        // A logging failure must never make the send worse (F005.6 AC#5).
      }
    }
  }

  async function deliver(message: MailMessage): Promise<MailResult> {
      // F005.16 — the integrity check looks at the FINISHED content and the real
      // attachments together. A per-template check cannot see any of the three
      // defects that reached a paying customer: two were the CALLER's doing and
      // one was a script that skipped the function that attaches the logo.
      //
      // F005.18 — AND IT RUNS FIRST, BEFORE ANY GATE CAN RETURN. It used to sit
      // below both skip gates, and the comment here claimed it "runs on every
      // send". It did not: it ran on every send that got PAST two gates, so it
      // never fired without an API key (dev, CI) or for a recipient off the
      // allowlist (staging) — the three places a broken template is cheapest to
      // find and free to fix. sanne had to set a key, `live` and a stubbed fetch
      // in every test just to make it run at all, and a test without a key got
      // `{ ok: true, skipped: true }` for a BROKEN mail, proving nothing.
      //
      // The report now travels on every result, skips included. ENFORCEMENT does
      // not move: see below.
      const integrityReport = checkMailIntegrity(message);

      // Dev kill-switch / ship-dark: never crash a flow when mail is off.
      if (config.disabled || !hasCredential) {
        const reason: MailSkipReason = config.disabled ? "disabled" : "no-key";
        log(`send skipped (${config.disabled ? "disabled" : "no RESEND key"})`, {
          to: message.to,
          subject: message.subject,
        });
        // A SKIP IS NEVER REFUSED, not even under `enforcing`. Turning a dev
        // no-op into `{ ok: false }` would land in every consumer at once and be
        // a worse outage than the one this card fixes. Signal where it is cheap,
        // enforcement where it matters.
        return { ok: true, skipped: true, reason, integrity: integrityReport };
      }
      // F114.1 — a mail with no recipient is a caller bug, never a send. It used
      // to go out and answer `ok: true`. Checked before the allowlist gate so a
      // staging mailer refuses it too, instead of reporting a harmless skip.
      const recipients = (Array.isArray(message.to) ? message.to : [message.to]).filter(
        (x) => typeof x === "string" && x.trim() !== "",
      );
      if (recipients.length === 0) {
        log("send REFUSED (no recipient)", { subject: message.subject });
        return { ok: false, error: "no recipient", integrity: integrityReport };
      }
      // Dev/staging allowlist gate — keep test mail off real users.
      // `mailAllowed` returns true outright when `live`, so reaching here means
      // live is false: the reason is never "this recipient", it is "not live".
      if (!mailAllowed(message.to, { live, allowlist: config.allowlist })) {
        log("send skipped (recipient not in allowlist; mailer not live)", { to: message.to });
        return { ok: true, skipped: true, reason: "not-live", integrity: integrityReport };
      }

      // From here the mail IS being delivered, which is the only place a finding
      // may block. The report is the point of report-only mode: a finding nobody
      // can read before enforcement is turned on is a guard nobody can trust
      // turning on.
      if (integrityReport.findings.length > 0) {
        const detail = describeIntegrity(integrityReport);
        if (integrity === "enforcing") {
          log("send REFUSED (integrity)", { to: message.to, subject: message.subject, detail });
          return { ok: false, error: `integrity: ${detail}`, integrity: integrityReport };
        }
        log(`integrity: ${integrityReport.findings.length} finding(s) — NOT blocked (${integrity})`, {
          to: message.to,
          subject: message.subject,
          detail,
        });
      }

      const from = resolveFrom(config, message);
      if (!from) return { ok: false, error: "no_from (set MailerConfig.from or message.from)", integrity: integrityReport };
      if (!doFetch && !config.transport) return { ok: false, error: "no_fetch (no global fetch; pass MailerConfig.fetch)", integrity: integrityReport };

      const payload: Record<string, unknown> = {
        from,
        to: message.to,
        subject: message.subject,
      };
      // Stamp the per-project correlation code (cardmem MailID) onto every
      // outbound body — templated and ad-hoc alike, since the sender is the one
      // point all mail passes through. Read verbatim; never generated here.
      const mailId = message.mailId ?? config.mailId;
      const html = mailId && message.html != null ? appendRefHtml(message.html, mailId) : message.html;
      const text = mailId && message.text != null ? appendRefText(message.text, mailId) : message.text;
      if (config.transport) {
        // F005.20 — every gate above has already run; the transport only delivers.
        // A transport that throws is a failed send, never an exception into the caller.
        try {
          const r = await config.transport.send({ from, message, ...(html != null ? { html } : {}), ...(text != null ? { text } : {}) });
          if (!r.ok) {
            log(`send failed (${config.transport.name}): ${r.error}`);
            return { ok: false, error: r.error, integrity: integrityReport };
          }
          return { ok: true, ...(r.id ? { id: r.id } : {}), ...(r.threadId ? { threadId: r.threadId } : {}), integrity: integrityReport };
        } catch (err) {
          return { ok: false, error: `${config.transport.name}: transport threw (${err instanceof Error ? err.name : "error"})`, integrity: integrityReport };
        }
      }
      if (html != null) payload.html = html;
      if (text != null) payload.text = text;
      if (message.replyTo != null) payload.reply_to = message.replyTo;
      if (message.cc != null) payload.cc = message.cc;
      if (message.bcc != null) payload.bcc = message.bcc;
      if (message.headers) payload.headers = message.headers;
      if (message.tags) payload.tags = message.tags;
      if (message.attachments?.length) {
        payload.attachments = message.attachments.map((a) => ({
          filename: a.filename,
          content: toBase64(a.content),
          ...(a.contentType ? { content_type: a.contentType } : {}),
          ...(a.contentId ? { content_id: a.contentId } : {}),
        }));
      }

      try {
        const res = await doFetch(RESEND_ENDPOINT, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            "content-type": "application/json",
            ...(message.idempotencyKey ? { "Idempotency-Key": message.idempotencyKey } : {}),
          },
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => ({}))) as {
          id?: string;
          message?: string;
          name?: string;
        };
        if (!res.ok) {
          const error = body.message ?? body.name ?? `resend_http_${res.status}`;
          log(`send failed: ${error}`, { status: res.status });
          return { ok: false, error, integrity: integrityReport };
        }
        // The report travels on a DELIVERED mail too, so a consumer reading
        // `integrity` never has to ask whether its absence meant "clean" or
        // "this path does not carry it".
        return { ok: true, id: body.id, integrity: integrityReport };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "send_failed", integrity: integrityReport };
      }
  }
}

/**
 * Build a mailer from environment variables — the one-call setup for most apps:
 *   RESEND_API_KEY, MAIL_FROM, MAIL_FROM_NAME,
 *   MAIL_DISABLED (1/true), MAIL_LIVE (1/true), MAIL_ALLOWLIST (comma-separated),
 *   MAIL_ID (per-project cardmem correlation code — wired from project-config)
 * Pass overrides to win over the environment.
 */
export function createMailerFromEnv(overrides: Partial<MailerConfig> = {}): Mailer {
  const env = (typeof process !== "undefined" ? process.env : {}) as Record<
    string,
    string | undefined
  >;
  const allowlist = env.MAIL_ALLOWLIST?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return createMailer({
    apiKey: env.RESEND_API_KEY,
    from: env.MAIL_FROM,
    fromName: env.MAIL_FROM_NAME,
    disabled: env.MAIL_DISABLED === "1" || env.MAIL_DISABLED === "true",
    live: env.MAIL_LIVE != null ? env.MAIL_LIVE === "true" || env.MAIL_LIVE === "1" : undefined,
    allowlist,
    mailId: env.MAIL_ID,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// INBOUND — the letter the webhook does NOT carry
// ---------------------------------------------------------------------------

const RESEND_INBOUND_ENDPOINT = "https://api.resend.com/emails/receiving";

/**
 * One inbound mail, as the provider holds it.
 *
 * EVERY ADDRESS FIELD IS A LIST, with no convenience string, and that is the
 * one design decision worth defending. helpdesk measured the alternative in
 * production on 2026-09-17: their code read the webhook's `to` as a string, a
 * string-reader answers `""` for an array, and every single inbound mail was
 * then rejected as "unknown recipient domain" — HTTP 202, with a correctly
 * worded reason, on mail that was addressed perfectly. It failed GREEN, and it
 * looked like a problem at the provider. A type that offers a string fallback
 * invites that bug back.
 *
 * NAMES ARE TRANSLATED AT THE BOUNDARY. The provider writes `message_id` and
 * `received_for`; this interface writes `messageId` and `receivedFor`, like the
 * rest of the package. A field that is named ALMOST right is worse than one
 * that is missing — it reads as `undefined` once and is never noticed.
 */
export interface InboundEmail {
  id: string;
  /** Always a list. Never a string — see the note above. */
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  /** The address the mail was actually accepted FOR. Also always a list. */
  receivedFor: string[];
  from?: string;
  subject?: string;
  /** RFC Message-ID. The intake key for de-duplication — mail is delivered more
   *  than once as ordinary operation, not as a fault. */
  messageId?: string;
  text?: string;
  html?: string;
  /** Lower-cased header names. `in-reply-to` and `references` live HERE and
   *  nowhere else in the inbound story — threading depends on this field. */
  headers: Record<string, string>;
  /** Provider timestamp, ISO-8601, as sent. */
  at?: string;
}

/**
 * The answer to "give me that inbound mail".
 *
 * THREE OUTCOMES, AND THE SPLIT BETWEEN THE LAST TWO IS THE WHOLE POINT.
 * `not_found` means the provider looked and has nothing; `could_not_ask` means
 * WE never got an answer — a send-only key (401), no key at all, a network that
 * did not reply. Collapsing them is how a repo tells a person their message was
 * lost when the real problem is our own credential.
 *
 * Same shape of honesty as `getStatus`'s fourth state, in the form a lookup
 * wants: a discriminated union rather than a nullable, so a caller cannot reach
 * the mail without having decided what to do about the other two.
 */
export type InboundLookup =
  | { ok: true; mail: InboundEmail }
  | { ok: false; reason: "not_found"; detail: string }
  | { ok: false; reason: "could_not_ask"; detail: string };

const strList = (v: unknown): string[] => {
  if (typeof v === "string") return v.trim() ? [v] : [];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string" && x.trim() !== "");
  return [];
};

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** Lower-cases header names so a caller never has to guess the provider's casing. */
function headerBag(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === "string") out[k.toLowerCase()] = val;
  }
  return out;
}

/** Shapes one provider response. Exported for tests and for replaying a body. */
export function toInboundEmail(body: Record<string, unknown>): InboundEmail {
  const mail: InboundEmail = {
    id: str(body.id) ?? "",
    to: strList(body.to),
    cc: strList(body.cc),
    bcc: strList(body.bcc),
    replyTo: strList(body.reply_to ?? body.replyTo),
    receivedFor: strList(body.received_for ?? body.receivedFor),
    headers: headerBag(body.headers),
  };
  const from = str(body.from);
  if (from !== undefined) mail.from = from;
  const subject = str(body.subject);
  if (subject !== undefined) mail.subject = subject;
  const messageId = str(body.message_id ?? body.messageId);
  if (messageId !== undefined) mail.messageId = messageId;
  const text = str(body.text);
  if (text !== undefined) mail.text = text;
  const html = str(body.html);
  if (html !== undefined) mail.html = html;
  const at = str(body.created_at ?? body.createdAt);
  if (at !== undefined) mail.at = at;
  return mail;
}

/**
 * Fetch one inbound mail by the `emailId` its `email.received` webhook carried.
 *
 * ═══ WHY THIS FUNCTION HAS TO EXIST ═══
 *
 * **The `email.received` webhook does not carry the letter.** Measured by
 * helpdesk against the live API on 2026-09-17, on a real mail sent to their own
 * support address. The entire `data` object:
 *
 *     attachments · bcc · cc · created_at · email_id · from
 *     message_id · received_for · subject · to
 *
 * No `text`. No `html`. No `headers`. The provider's own receiving
 * documentation does not say this. So a consumer that trusts the webhook alone
 * creates one EMPTY case per incoming mail — it has a subject and a sender and
 * says nothing — and threading is blind on top, because `in-reply-to` and
 * `references` only appear in this lookup.
 *
 *     const r = await mailer.getInboundEmail(event.raw.data.email_id);
 *     if (r.ok) store(r.mail.text, r.mail.headers["in-reply-to"]);
 *     else if (r.reason === "could_not_ask") retryLater(r.detail);  // OUR fault
 *     else dropIt(r.detail);                                        // provider has nothing
 *
 * ═══ A LOOKUP, NEVER A PARSE ═══
 *
 * Kept separate from `parseInboundMail` (in `@broberg/mail/webhook`) on purpose:
 * parsing a webhook body is free and synchronous, this costs a network round
 * trip and a key. One function doing both would force a lookup on a caller who
 * only wanted to route on the recipient.
 */
export async function getInboundEmail(
  emailId: string,
  config: { apiKey?: string; fetch?: typeof fetch } = {},
): Promise<InboundLookup> {
  const doFetch = config.fetch ?? (typeof fetch === "function" ? fetch : undefined);
  if (!config.apiKey) {
    return { ok: false, reason: "could_not_ask", detail: "no API key, so the provider was never asked" };
  }
  if (!doFetch) {
    return { ok: false, reason: "could_not_ask", detail: "no fetch available (pass config.fetch)" };
  }
  if (!emailId) {
    return { ok: false, reason: "could_not_ask", detail: "no email id given" };
  }

  let res: Response;
  try {
    res = await doFetch(`${RESEND_INBOUND_ENDPOINT}/${encodeURIComponent(emailId)}`, {
      headers: { Authorization: `Bearer ${config.apiKey}` },
    });
  } catch (err) {
    return {
      ok: false,
      reason: "could_not_ask",
      detail: `could not reach the provider: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // 404 is the ONLY "there is nothing". Everything else is us failing to ask —
  // including 401, which a send-only key answers, and which reads exactly like
  // a missing mail unless it is kept apart.
  if (res.status === 404) {
    return { ok: false, reason: "not_found", detail: "the provider has no inbound email with that id" };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      reason: "could_not_ask",
      detail:
        "this API key is not authorised to read inbound mail (a send-only key answers 401) — " +
        "this is NOT a missing message",
    };
  }
  if (!res.ok) {
    return { ok: false, reason: "could_not_ask", detail: `the provider answered HTTP ${res.status}` };
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, reason: "could_not_ask", detail: "the provider's response was not JSON" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, reason: "could_not_ask", detail: "the provider's response was not an object" };
  }
  return { ok: true, mail: toInboundEmail(body as Record<string, unknown>) };
}

// ─── F005.12 — the suppression list ─────────────────────────────────────────

const RESEND_SUPPRESSIONS_ENDPOINT = "https://api.resend.com/suppressions";

/** One address the provider will not send to, and why it is there. */
export interface Suppression {
  id: string;
  email: string;
  /** "bounce" | "complaint" | "manual", or a value this version does not know (kept verbatim). */
  origin: string;
  /** The send that put the address on the list, when the provider says. */
  sourceId?: string;
  /** Provider timestamp, ISO-8601, as sent. */
  createdAt?: string;
}

export interface SuppressionQuery {
  /** 1–100, the provider's page size. */
  limit?: number;
  /** Cursor: the id of the last suppression on the previous page. */
  after?: string;
  /** Cursor: the id of the first suppression on the next page. */
  before?: string;
  origin?: "bounce" | "complaint" | "manual";
}

/**
 * The answer to "who will the provider not send to?".
 *
 * ═══ A FAILED LOOKUP IS NEVER AN EMPTY LIST ═══
 *
 * `last_event` is a MESSAGE status (F005.12): `suppressed` on a multi-recipient
 * send means AT LEAST ONE address was skipped. This list is how a consumer finds
 * out WHICH — and the trap is in the failure: a lookup that could not run, read
 * as `[]`, concludes «nobody was suppressed, so everyone got it». That is the
 * green direction to fail in, so it has no shape here. `could_not_ask` carries
 * the reason; `suppressions` exists only on `ok: true`.
 *
 *     const r = await getSuppressions({ apiKey, fetch });
 *     if (!r.ok) keepTheStricterVerdict(r.detail);   // do NOT treat as "none"
 */
export type SuppressionLookup =
  | { ok: true; suppressions: Suppression[]; hasMore: boolean }
  | { ok: false; reason: "could_not_ask"; detail: string };

/** Lists ONE page of the provider's suppression list (GET /suppressions). */
export async function getSuppressions(
  config: { apiKey?: string; fetch?: typeof fetch } = {},
  query: SuppressionQuery = {},
): Promise<SuppressionLookup> {
  const fail = (detail: string): SuppressionLookup => ({ ok: false, reason: "could_not_ask", detail });
  const doFetch = config.fetch ?? (typeof fetch === "function" ? fetch : undefined);
  if (!config.apiKey) return fail("no API key, so the provider was never asked");
  if (!doFetch) return fail("no fetch available (pass config.fetch)");
  if (query.limit !== undefined && (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100)) {
    return fail(`limit must be an integer from 1 to 100 (got ${String(query.limit)})`);
  }

  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.after) params.set("after", query.after);
  if (query.before) params.set("before", query.before);
  if (query.origin) params.set("origin", query.origin);
  const qs = params.toString();

  let res: Response;
  try {
    res = await doFetch(`${RESEND_SUPPRESSIONS_ENDPOINT}${qs ? `?${qs}` : ""}`, {
      headers: { Authorization: `Bearer ${config.apiKey}` },
    });
  } catch (err) {
    return fail(`could not reach the provider: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (res.status === 401 || res.status === 403) {
    return fail(
      "this API key is not authorised to read the suppression list (a send-only key answers 401) — " +
        "this does NOT mean nobody is suppressed",
    );
  }
  if (res.status === 404) return fail("the provider has no suppressions endpoint at that URL (404) — not an empty list");
  if (!res.ok) return fail(`the provider answered HTTP ${res.status}`);

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return fail("the provider's response was not JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray((body as { data?: unknown }).data)) {
    return fail("the provider's response carried no data array — refusing to read that as an empty list");
  }

  const suppressions: Suppression[] = [];
  for (const raw of (body as { data: unknown[] }).data) {
    if (!raw || typeof raw !== "object") return fail("a suppression entry was not an object");
    const r = raw as Record<string, unknown>;
    if (typeof r.email !== "string" || !r.email) return fail("a suppression entry carried no email");
    const s: Suppression = { id: typeof r.id === "string" ? r.id : "", email: r.email, origin: typeof r.origin === "string" ? r.origin : "" };
    if (typeof r.source_id === "string") s.sourceId = r.source_id;
    if (typeof r.created_at === "string") s.createdAt = r.created_at;
    suppressions.push(s);
  }
  return { ok: true, suppressions, hasMore: (body as { has_more?: unknown }).has_more === true };
}
