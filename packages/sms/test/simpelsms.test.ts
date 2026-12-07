// F076.15 — the SimpelSMS adapter, against the shapes in their own API reference
// (app.simpelsms.dk → Dokumentation, read 2026-12-07). Live proof waits for an
// approved license and a paid package on the account.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  createSms,
  simpelsms,
  parseSimpelSmsWebhook,
  parseSimpelSmsMessage,
  fetchSimpelSmsMessage,
  isRetryableSendError,
} from '../src/index';

type Capture = { url: string; init: any; body: Record<string, unknown> | null };

function stubFetch(status: number, body: string, headers: Record<string, string> = {}) {
  const calls: Capture[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : null });
      return new Response(body, { status, headers });
    }),
  );
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

const client = (extra: Record<string, unknown> = {}, from = 'WebHouse') =>
  createSms({ provider: simpelsms({ apiKey: 'ssms_live_test', ...extra }), from, live: true });

// Their documented 202 reply for a single message, verbatim.
const ACCEPTED_202 = JSON.stringify({
  id: 'a4f9c1b2-7d3e-4f1a-9c2b-1e6d5a8f0b3c',
  license_id: '11111111-1111-4111-8111-111111111111',
  to: '+4512345678',
  sender: 'SimpelSMS',
  status: 'queued',
  segments: 1,
  sent_segments: 0,
  error: null,
  error_code: null,
  next_attempt_at: null,
  reference: 'ordre-123',
  cost: 0.166667,
  created_at: '2026-06-01T09:24:11Z',
});
// Their documented 402, verbatim.
const NO_CREDITS_402 = JSON.stringify({
  error: 'insufficient_credits',
  message: "Insufficient SMS credits. The messages have been saved. Messages with status 'waiting_credits' will not be sent until you top up the affected license and select them for resumption.",
  saved: true,
  queued: 0,
  waiting_credits: 1,
  messages: [{ id: 'a4f9c1b2-7d3e-4f1a-9c2b-1e6d5a8f0b3c', status: 'waiting_credits', error_code: 'SMS_CREDITS_REQUIRED', reference: 'ordre-123' }],
});

describe('simpelsms — send', () => {
  it('POSTs /v1/messages with Bearer, to + body (+ license_id), and returns their id', async () => {
    const calls = stubFetch(202, ACCEPTED_202);
    const r = await client({ licenseId: 'lic-1' }).send({ to: '+4512345678', text: 'Hej Peter' });
    expect(r.ok).toBe(true);
    expect(r.id).toBe('a4f9c1b2-7d3e-4f1a-9c2b-1e6d5a8f0b3c');
    expect(calls[0].url).toBe('https://api.simpelsms.dk/v1/messages');
    expect(calls[0].init.headers.Authorization).toBe('Bearer ssms_live_test');
    expect(calls[0].body).toEqual({ to: '+4512345678', body: 'Hej Peter', license_id: 'lic-1' });
  });

  it('does not send `from` — the sender is the license (their body has no sender field)', async () => {
    const calls = stubFetch(202, ACCEPTED_202);
    await client().send({ to: '+4512345678', text: 'Hej' });
    expect(Object.keys(calls[0].body!)).toEqual(['to', 'body']);
  });

  it('refuses a non-Danish number locally — no HTTP call, nothing billed', async () => {
    const calls = stubFetch(202, ACCEPTED_202);
    const r = await client().send({ to: '+4612345678', text: 'Hej' });
    expect(r.ok).toBe(false);
    expect(r.outcome).toBe('refused');
    expect(r.error).toMatch(/only sends to Denmark/);
    expect(calls).toHaveLength(0);
  });

  it('402 insufficient_credits: refused, NOT retryable, and the error says the message was saved', async () => {
    stubFetch(402, NO_CREDITS_402);
    const r = await client().send({ to: '+4512345678', text: 'Hej' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/SAVED \(a4f9c1b2-7d3e-4f1a-9c2b-1e6d5a8f0b3c\) as waiting_credits/);
    expect(r.error).toMatch(/Do NOT resend/);
  });

  it('429 and 5xx are retryable; a 409 opt-out is a plain refusal', async () => {
    const p = simpelsms({ apiKey: 'k' });
    stubFetch(429, JSON.stringify({ error: 'rate_limited', message: 'For mange forespørgsler' }), { 'retry-after': '2' });
    await expect(p.send({ to: '+4512345678', text: 'x', from: 'W' })).rejects.toSatisfy(isRetryableSendError);
    stubFetch(500, JSON.stringify({ error: 'internal_error', message: 'Uventet fejl' }));
    await expect(p.send({ to: '+4512345678', text: 'x', from: 'W' })).rejects.toSatisfy(isRetryableSendError);
    stubFetch(409, JSON.stringify({ error: 'recipient_opted_out', message: 'Modtageren har afmeldt' }));
    const err = await p.send({ to: '+4512345678', text: 'x', from: 'W' }).catch((e) => e);
    expect(isRetryableSendError(err)).toBe(false);
    expect(String(err.message)).toMatch(/409 recipient_opted_out/);
  });

  it('a timeout is UNKNOWN, not failed — the message may have been sent', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }));
    const r = await client().send({ to: '+4512345678', text: 'Hej' });
    expect(r.outcome).toBe('unknown');
    expect(r.error).toMatch(/MAY OR MAY NOT HAVE BEEN SENT/);
  });

  it('a 2xx without an id is UNKNOWN, never ok', async () => {
    stubFetch(202, JSON.stringify({ status: 'queued' }));
    const r = await client().send({ to: '+4512345678', text: 'Hej' });
    expect(r.outcome).toBe('unknown');
  });

  it('an empty key fails at construction (ship dark by passing no provider instead)', () => {
    expect(() => simpelsms({ apiKey: '' })).toThrow(/apiKey is empty/);
  });

  it('fans out: no sendMany until a live bulk reply has been seen', () => {
    expect(simpelsms({ apiKey: 'k' }).sendMany).toBeUndefined();
  });
});

describe('simpelsms — delivery status', () => {
  it('`sent` is PENDING, never delivered (their own words: not a delivery receipt)', () => {
    const r = parseSimpelSmsWebhook({ event: 'message.sent', data: { id: 'm1', to: '+4512345678', status: 'sent', segments: 1, sentSegments: 1, reference: 'ordre-123', error: null, error_code: null } });
    expect(r).toEqual({ provider: 'simpelsms', id: 'm1', state: 'pending', raw: 'sent', recipient: '+4512345678', charged: true, segments: 1, reference: 'ordre-123' });
  });
  it('maps failed and cancelled to failed, delivered to delivered, and anything else to unknown', () => {
    expect(parseSimpelSmsMessage({ id: 'a', status: 'failed', error_code: 'SMS_RECIPIENT_INVALID', sent_segments: 0 })).toMatchObject({ state: 'failed', error: 'SMS_RECIPIENT_INVALID', charged: false });
    expect(parseSimpelSmsMessage({ id: 'b', status: 'cancelled' })?.state).toBe('failed');
    expect(parseSimpelSmsMessage({ id: 'c', status: 'delivered' })?.state).toBe('delivered');
    expect(parseSimpelSmsMessage({ id: 'd', status: 'something_new' })?.state).toBe('unknown');
  });
  it('a body without an id is null, not a half-built report', () => {
    expect(parseSimpelSmsWebhook({ event: 'message.sent', data: { status: 'sent' } })).toBeNull();
    expect(parseSimpelSmsWebhook('nonsense')).toBeNull();
  });
  it('fetchSimpelSmsMessage GETs /v1/messages/{id} and parses it; 404 is null', async () => {
    const calls = stubFetch(200, ACCEPTED_202);
    const r = await fetchSimpelSmsMessage({ apiKey: 'k', id: 'a4f9c1b2-7d3e-4f1a-9c2b-1e6d5a8f0b3c' });
    expect(calls[0].url).toBe('https://api.simpelsms.dk/v1/messages/a4f9c1b2-7d3e-4f1a-9c2b-1e6d5a8f0b3c');
    expect(r).toMatchObject({ provider: 'simpelsms', state: 'pending', raw: 'queued', segments: 0, charged: false });
    stubFetch(404, JSON.stringify({ error: 'not_found' }));
    expect(await fetchSimpelSmsMessage({ apiKey: 'k', id: 'x' })).toBeNull();
  });
});
