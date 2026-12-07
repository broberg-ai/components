// SimpelSMS (ProKom A/S, Hedensted) — the v1 REST API.
//
// F076.15. Built against their own API reference (app.simpelsms.dk → Dokumentation,
// read 2026-12-07) and probed with a real key (GET /v1/licenses → 200). Owner's order
// 7/12 2026, after the price research: ~13 øre per SMS ex VAT against GatewayAPI's 29,9.
//
// WHAT IS DIFFERENT HERE, and each one changes what a caller can rely on:
//
//   1. NO DELIVERY RECEIPT TODAY. Their words: `sent` is «Afsendelsen er bekræftet. Det
//      er ikke en kvittering for levering til telefonen», and `delivered` exists in
//      history but «nye afsendelser får ikke leveringskvitteringer i den nuværende
//      integration». So the best this provider reports is "handed to the network" —
//      mapped to `pending`, never to `delivered`.
//   2. DANISH NUMBERS ONLY. «SMS kan i øjeblikket kun sendes til danske numre med
//      landekoden +45», and one foreign recipient rejects the whole call. Refused here,
//      locally, before any HTTP call.
//   3. THE SENDER IS THE LICENSE, NOT THE REQUEST. A license carries one approved sender
//      name (≤ 9 letters or digits); the send body has no sender field. `from` is therefore
//      NOT sent — pick the sender with `licenseId`, and keep `from` equal to that license's
//      name so logs say what the recipient saw.
//   4. 402 IS NOT A PLAIN REFUSAL. insufficient_credits means the message was SAVED as
//      `waiting_credits` and is sent later if someone tops up and resumes it in their UI.
//      «Do not submit these messages again with new references.» So it is never retried
//      here, and the error says the message exists.
//   5. NO sendMany YET. POST /v1/messages/bulk exists (≤ 1,000), but its reply shape is not
//      in their reference, and a guessed batch mapping is an invoice, not a bug (F076.12).
//      Fan-out until a live bulk reply has been seen.

import { SmsUnknownError, gatewayRefusal, type SmsProvider } from '../index';
import type { DeliveryReport, DeliveryState } from '../delivery';

export interface SimpelSmsConfig {
  /** API key from app.simpelsms.dk → API-nøgler («ssms_live_…»). Restrict it to your servers' IPs there. */
  apiKey: string;
  /**
   * Which license (= which approved sender name and which credit pool) to send from.
   * Optional while the account has ONE active license; required by them once it has several.
   */
  licenseId?: string;
  /** Escape hatch for a test double or a proxy. */
  baseUrl?: string;
  /**
   * Abort after this many ms. A timeout does NOT mean the message was not sent —
   * see the error text.
   */
  timeoutMs?: number;
}

const DEFAULT_BASE = 'https://api.simpelsms.dk';

/** Their limit on the sender name a license carries. */
export const SIMPELSMS_SENDER_MAX = 9;

interface ErrorBody {
  error?: unknown;
  message?: unknown;
  messages?: Array<{ id?: unknown; status?: unknown }>;
}

export function simpelsms(config: SimpelSmsConfig): SmsProvider {
  const { apiKey, licenseId, baseUrl, timeoutMs = 15_000 } = config;

  if (!apiKey) {
    throw new Error(
      'simpelsms: apiKey is empty. Ship-dark by passing NO provider to createSms() ' +
        '(mode becomes "no-key"); a provider holding an empty key would fail on every send instead.',
    );
  }

  const url = `${trimSlashes(baseUrl ?? DEFAULT_BASE)}/v1/messages`;

  return {
    name: 'simpelsms',

    async send({ to, text }) {
      // Refused locally: they reject the WHOLE call for a foreign number, and there is
      // no reason to spend a request learning that.
      if (!/^\+45\d{8}$/.test(to)) {
        throw new Error(
          `simpelsms: ${JSON.stringify(to)} is not a Danish +45 number — SimpelSMS only sends to Denmark today. Nothing was sent.`,
        );
      }

      const body: Record<string, unknown> = { to, body: text };
      if (licenseId) body.license_id = licenseId;

      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        throw new SmsUnknownError(
          timedOut
            ? `simpelsms: no response within ${timeoutMs}ms. THE MESSAGE MAY OR MAY NOT HAVE BEEN SENT ` +
                `— and may already have been billed. Do NOT retry blindly; check the history first.`
            : `simpelsms: could not reach ${url} — ${err instanceof Error ? err.message : String(err)}. ` +
                `The request may still have arrived; do NOT retry blindly.`,
        );
      }

      const raw = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        // Unreadable + accepted is unknown; unreadable + refused is a refusal.
        throw res.ok
          ? new SmsUnknownError(
              `simpelsms: accepted with ${res.status} but the body was not JSON, so we cannot tell what happened ` +
                `— do NOT retry blindly: ${raw.slice(0, 160)}`,
            )
          : gatewayRefusal(res.status, `simpelsms ${res.status}: ${raw.slice(0, 200)}`, res.headers);
      }

      if (res.ok) {
        const id = typeof parsed.id === 'string' ? parsed.id : undefined;
        if (!id) {
          throw new SmsUnknownError(
            `simpelsms: ${res.status} without a message id, so the outcome is unknown — do NOT retry blindly: ${raw.slice(0, 200)}`,
          );
        }
        return { id };
      }

      const e = parsed as ErrorBody;
      const code = typeof e.error === 'string' ? e.error : '';
      const message = typeof e.message === 'string' ? e.message : raw.slice(0, 200);

      if (res.status === 402 && code === 'insufficient_credits') {
        const saved = (e.messages ?? []).map((m) => m.id).filter((v): v is string => typeof v === 'string');
        // NOT retryable and NOT a plain refusal: the message EXISTS on their side as
        // waiting_credits and goes out if someone tops up and resumes it.
        throw new Error(
          `simpelsms 402 insufficient_credits: the license has no credits. The message was SAVED` +
            (saved.length ? ` (${saved.join(', ')})` : '') +
            ` as waiting_credits and is sent only if the license is topped up and the message is resumed in ` +
            `app.simpelsms.dk. Do NOT resend it — that would create a second copy.`,
        );
      }

      // 429/5xx are branded retryable by gatewayRefusal; everything else is a refusal.
      throw gatewayRefusal(res.status, `simpelsms ${res.status}${code ? ` ${code}` : ''}: ${message}`, res.headers);
    },
  };
}

// ── Delivery status ──────────────────────────────────────────────────────────

/**
 * Their statuses → ours. `sent` is NOT delivered (their own words), so it is `pending`:
 * handed to the network, outcome on the handset not reported. A status not listed here
 * becomes `unknown` — never guessed into delivered or failed.
 */
export const SIMPELSMS_STATES: Record<string, DeliveryState> = {
  queued: 'pending',
  waiting_credits: 'pending',
  sent: 'pending',
  delivered: 'delivered',
  failed: 'failed',
  cancelled: 'failed',
};

const s = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** One message object — from GET /v1/messages/{id} (snake_case) or a webhook's `data` (some camelCase). */
export function parseSimpelSmsMessage(m: unknown): DeliveryReport | null {
  if (!m || typeof m !== 'object') return null;
  const r = m as Record<string, unknown>;
  const id = s(r.id);
  if (!id) return null;
  const raw = s(r.status) ?? '';
  const sent = n(r.sent_segments) ?? n(r.sentSegments);
  const error = s(r.error) ?? s(r.error_code) ?? s(r.errorCode);
  const at = s(r.sent_at) ?? s(r.sentAt) ?? s(r.updated_at) ?? s(r.created_at);
  const iso = at && !Number.isNaN(new Date(at).getTime()) ? new Date(at).toISOString() : undefined;
  return {
    provider: 'simpelsms',
    id,
    state: SIMPELSMS_STATES[raw] ?? 'unknown',
    raw,
    ...(s(r.to) ? { recipient: s(r.to) } : {}),
    ...(iso ? { at: iso } : {}),
    ...(error ? { error } : {}),
    // «Kun dele bekræftet sendt bruger SMS-kreditter» — sent segments are what was billed.
    ...(sent !== undefined ? { charged: sent > 0, segments: sent } : n(r.segments) !== undefined ? { segments: n(r.segments) } : {}),
    ...(s(r.reference) ? { reference: s(r.reference) } : {}),
  };
}

/**
 * Parse a SimpelSMS webhook body: `{ event, data: { id, status, … } }`.
 *
 * THE WEBHOOK IS NOT SIGNED — their reference documents no signature or secret. Anyone who
 * learns the URL can post to it. So: put an unguessable token in the URL path, treat this
 * report as a HINT, and confirm with fetchSimpelSmsMessage(id) before acting on it. They
 * retry once and may repeat an event — dedupe on id + status (F076.7).
 */
export function parseSimpelSmsWebhook(body: unknown): DeliveryReport | null {
  if (!body || typeof body !== 'object') return null;
  return parseSimpelSmsMessage((body as Record<string, unknown>).data);
}

/** The current status of one message — repeatable, and the authority behind a webhook hint. */
export async function fetchSimpelSmsMessage(opts: {
  apiKey: string;
  id: string;
  baseUrl?: string;
  timeoutMs?: number;
}): Promise<DeliveryReport | null> {
  const { apiKey, id, baseUrl = DEFAULT_BASE, timeoutMs = 15_000 } = opts;
  const res = await fetch(`${trimSlashes(baseUrl)}/v1/messages/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await res.text();
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`simpelsms ${res.status}: ${raw.slice(0, 200)}`);
  try {
    return parseSimpelSmsMessage(JSON.parse(raw));
  } catch {
    throw new Error(`simpelsms ${res.status} but the body was not JSON: ${raw.slice(0, 160)}`);
  }
}

/** Strip trailing slashes in one linear pass (a /\/+$/ regex is quadratic on a long run of '/' — CodeQL js/polynomial-redos). */
function trimSlashes(v: string): string {
  let e = v.length;
  while (e > 0 && v[e - 1] === '/') e--;
  return v.slice(0, e);
}
