/**
 * F005.30 — Lettermint (Lettermint B.V., Amsterdam; data processed and stored only in the EU) as a
 * transport, plus verification of its signed webhooks.
 *
 *     const mailer = createMailer({ transport: lettermintTransport({ apiKey: env.LETTERMINT_TOKEN }), live: true, from });
 *
 * The transport sits BEHIND every gate in `send()` (kill-switch, allowlist, integrity) — it only
 * delivers. Owner 18 Dec 2026: a TEST at firstcoat, not a fleet switch.
 *
 * Measured from Lettermint's docs on 18 Dec 2026 (lettermint.co/docs): POST
 * https://api.lettermint.co/v1/send, header `x-lettermint-token` (a PROJECT API token), optional
 * `Idempotency-Key` (24 h); 202 → { message_id, status: "pending" }. Webhooks are signed
 * `X-Lettermint-Signature: t=<unix>,v1=<hex>` = HMAC-SHA256 over `${t}.${rawBody}` keyed with the
 * whole `whsec_…` secret, 300 s tolerance, `X-Lettermint-Delivery` equal to t.
 *
 * There is NO per-message status endpoint for a project token (only the Team API manages messages),
 * so the webhook is the status source; nothing here pretends otherwise.
 */
import type { MailTransport, MailTransportResult } from "./index.js";
import type { MailVerdict } from "./events.js";

export const LETTERMINT_API = "https://api.lettermint.co/v1";

export interface LettermintTransportOptions {
  /** Project API token. Give this OR getApiKey. */
  apiKey?: string;
  /** Returns the project API token; called once per send. */
  getApiKey?: () => Promise<string> | string;
  /** Lettermint route (e.g. a transactional vs broadcast route), when the project has several. */
  route?: string;
  /** Injectable fetch (tests / custom runtimes). Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
}

const list = (v: string | string[] | undefined): string[] | undefined => (v == null ? undefined : Array.isArray(v) ? v : [v]);

function toBase64(content: string | Uint8Array): string {
  if (typeof content === "string") return content; // documented: an already-base64 string
  if (typeof Buffer !== "undefined") return Buffer.from(content).toString("base64");
  let bin = "";
  for (const byte of content) bin += String.fromCharCode(byte);
  return btoa(bin);
}

type LettermintBody = {
  message_id?: string;
  message?: string;
  error?: string | { code?: unknown; message?: unknown };
};

/**
 * F005.31 — why Lettermint refused. Its error body is {"error":{"code","message"}}
 * (measured by beacon, 18 Dec 2026); 0.27.0 read `error` as a string and returned
 * «[object Object]». Code and message both kept; strings only, never an object.
 */
function lettermintReason(out: LettermintBody, status: number): string {
  const e = out.error;
  if (typeof e === "string" && e) return e;
  if (e && typeof e === "object") {
    const parts = [e.code, e.message].filter((p): p is string => typeof p === "string" && p !== "");
    if (parts.length) return parts.join(": ");
  }
  if (typeof out.message === "string" && out.message) return out.message;
  return `http_${status}`;
}

export function lettermintTransport(options: LettermintTransportOptions): MailTransport {
  if (!options.apiKey && !options.getApiKey) throw new Error("lettermintTransport: apiKey or getApiKey is required");
  return {
    name: "lettermint",
    async send(req): Promise<MailTransportResult> {
      const doFetch = options.fetch ?? globalThis.fetch?.bind(globalThis);
      if (!doFetch) return { ok: false, error: "lettermint: no fetch available" };

      let token: string;
      try {
        token = options.apiKey ?? (await options.getApiKey!());
      } catch (e) {
        // The caller's own error may carry the credential; only its type leaves here.
        return { ok: false, error: `lettermint: no api key (${e instanceof Error ? e.name : "error"})` };
      }
      if (!token) return { ok: false, error: "lettermint: no api key" };
      const redact = (s: string) => s.split(token).join("[redacted]");

      const m = req.message;
      const body: Record<string, unknown> = {
        from: req.from,
        to: list(m.to),
        subject: m.subject,
        ...(m.cc != null ? { cc: list(m.cc) } : {}),
        ...(m.bcc != null ? { bcc: list(m.bcc) } : {}),
        ...(m.replyTo != null ? { reply_to: list(m.replyTo) } : {}),
        ...(req.html != null ? { html: req.html } : {}),
        ...(req.text != null ? { text: req.text } : {}),
        ...(m.headers && Object.keys(m.headers).length ? { headers: m.headers } : {}),
        // Lettermint's tag object schema is not documented on the page we measured; the package's
        // name/value tags ride as metadata (never sent as mail headers), which is documented.
        ...(m.tags?.length ? { metadata: Object.fromEntries(m.tags.map((t) => [t.name, t.value])) } : {}),
        ...(m.attachments?.length
          ? {
              attachments: m.attachments.map((a) => ({
                filename: a.filename,
                content: toBase64(a.content),
                ...(a.contentType ? { content_type: a.contentType } : {}),
                ...(a.contentId ? { content_id: a.contentId } : {}),
              })),
            }
          : {}),
        ...(options.route ? { route: options.route } : {}),
      };

      try {
        const res = await doFetch(`${LETTERMINT_API}/send`, {
          method: "POST",
          headers: {
            "x-lettermint-token": token,
            "content-type": "application/json",
            accept: "application/json",
            ...(m.idempotencyKey ? { "Idempotency-Key": m.idempotencyKey } : {}),
          },
          body: JSON.stringify(body),
        });
        const out = (await res.json().catch(() => ({}))) as LettermintBody;
        if (!res.ok) {
          return { ok: false, error: redact(`lettermint_http_${res.status}: ${lettermintReason(out, res.status)}`) };
        }
        return { ok: true, ...(out.message_id ? { id: out.message_id } : {}) };
      } catch (e) {
        return { ok: false, error: redact(`lettermint: ${e instanceof Error ? e.message : "send_failed"}`) };
      }
    },
  };
}

// ── Webhooks ────────────────────────────────────────────────────────────────

/** Lettermint's delivery/engagement events (measured 18 Dec 2026). */
export type LettermintEventType =
  | "message.delivered"
  | "message.hard_bounced"
  | "message.soft_bounced"
  | "message.failed"
  | "message.suppressed"
  | "message.opened"
  | "message.clicked"
  | "message.unsubscribed"
  | "message.spam_complaint";

/**
 * ONE table from Lettermint's events to the package's verdicts — a missing key is a compile error.
 * A soft bounce is still being retried by Lettermint, so it is `pending`, never `failed`.
 * A spam complaint means the mail DID arrive (the recipient marked it), but a consumer must stop
 * mailing that address; it reads as `failed` here because the mail did not do its job — the same
 * reading as `suppressed`.
 */
const LETTERMINT_VERDICT: Record<LettermintEventType, MailVerdict> = {
  "message.delivered": "delivered",
  "message.opened": "delivered",
  "message.clicked": "delivered",
  "message.unsubscribed": "delivered",
  "message.hard_bounced": "failed",
  "message.failed": "failed",
  "message.suppressed": "failed",
  "message.spam_complaint": "failed",
  "message.soft_bounced": "pending",
};

/** What a Lettermint event means for «did it arrive?». Unknown events answer `unknown`, never a guess. */
export function lettermintVerdict(event: string): MailVerdict {
  return Object.prototype.hasOwnProperty.call(LETTERMINT_VERDICT, event) ? LETTERMINT_VERDICT[event as LettermintEventType] : "unknown";
}

export type LettermintWebhookResult =
  | { ok: true; event: string; payload: Record<string, unknown> }
  | { ok: false; reason: "missing_signature" | "bad_format" | "stale" | "delivery_mismatch" | "bad_signature" | "bad_json" };

type HeaderSource = Headers | Record<string, string | null | undefined>;
const header = (h: HeaderSource, name: string): string | null => {
  if (typeof (h as Headers).get === "function") return (h as Headers).get(name);
  const rec = h as Record<string, string | null | undefined>;
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? (rec[key] ?? null) : null;
};

async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time over equal lengths; unequal lengths are refused without comparing. */
function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verify a Lettermint webhook against the RAW request body (read it with `await req.text()` —
 * never re-serialise parsed JSON). The secret is used whole, `whsec_` prefix included, as
 * Lettermint documents. Returns the parsed payload only after the signature holds.
 */
export async function verifyLettermintWebhook(
  rawBody: string,
  headers: HeaderSource,
  secret: string,
  opts: { toleranceSec?: number; now?: () => number } = {},
): Promise<LettermintWebhookResult> {
  if (!secret) throw new Error("verifyLettermintWebhook: secret is required");
  const sigHeader = header(headers, "x-lettermint-signature");
  if (!sigHeader) return { ok: false, reason: "missing_signature" };
  const parts = new Map<string, string[]>();
  for (const piece of sigHeader.split(",")) {
    const i = piece.indexOf("=");
    if (i <= 0) continue;
    const k = piece.slice(0, i).trim();
    parts.set(k, [...(parts.get(k) ?? []), piece.slice(i + 1).trim()]);
  }
  const t = parts.get("t")?.[0];
  const v1s = parts.get("v1") ?? [];
  if (!t || !/^\d+$/.test(t) || v1s.length === 0) return { ok: false, reason: "bad_format" };

  const tolerance = opts.toleranceSec ?? 300;
  const nowSec = Math.floor((opts.now?.() ?? Date.now()) / 1000);
  if (Math.abs(nowSec - Number(t)) > tolerance) return { ok: false, reason: "stale" };

  const delivery = header(headers, "x-lettermint-delivery");
  if (delivery != null && delivery !== t) return { ok: false, reason: "delivery_mismatch" };

  const expected = await hmacHex(secret, `${t}.${rawBody}`);
  if (!v1s.some((v) => sameHex(v.toLowerCase(), expected))) return { ok: false, reason: "bad_signature" };

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "bad_json" };
  }
  const event = typeof payload.event === "string" ? payload.event : header(headers, "x-lettermint-event") ?? "";
  return { ok: true, event, payload };
}
