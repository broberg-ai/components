import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createMailer } from "../src/index";
import { lettermintTransport, lettermintVerdict, verifyLettermintWebhook } from "../src/lettermint";

/**
 * F005.30 — Lettermint (EU) behind the same chokepoint, and its signed webhooks, as measured in
 * Lettermint's docs on 18 Dec 2026. Owner: a TEST at firstcoat.
 */

const TOKEN = "lm_project_SECRET-token-value";
type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
function fakeLettermint(o: { status?: number; body?: unknown } = {}) {
  const calls: Call[] = [];
  const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(o.body ?? { message_id: "lm-msg-1", status: "pending" }), { status: o.status ?? 202 });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

describe("lettermintTransport", () => {
  it("sends through every gate to POST /v1/send with x-lettermint-token, the measured body, and Idempotency-Key", async () => {
    const lm = fakeLettermint();
    const m = createMailer({ transport: lettermintTransport({ apiKey: TOKEN, route: "outgoing", fetch: lm.fetchFn }), live: true, from: "FIRST COAT <hej@firstcoat.gallery>" });
    const r = await m.send({
      to: "a@b.dk",
      cc: "c@b.dk",
      replyTo: "svar@firstcoat.gallery",
      subject: "Test",
      html: "<p>Hej</p>",
      text: "Hej",
      tags: [{ name: "kind", value: "test" }],
      headers: { "X-Campaign": "t1" },
      attachments: [{ filename: "a.txt", content: new TextEncoder().encode("abc"), contentType: "text/plain" }],
      idempotencyKey: "test:1",
    });
    expect(r).toMatchObject({ ok: true, id: "lm-msg-1" });
    expect(lm.calls).toHaveLength(1);
    const c = lm.calls[0]!;
    expect(c.url).toBe("https://api.lettermint.co/v1/send");
    expect(c.headers["x-lettermint-token"]).toBe(TOKEN);
    expect(c.headers["Idempotency-Key"]).toBe("test:1");
    expect(c.body).toEqual({
      from: "FIRST COAT <hej@firstcoat.gallery>",
      to: ["a@b.dk"],
      subject: "Test",
      cc: ["c@b.dk"],
      reply_to: ["svar@firstcoat.gallery"],
      html: "<p>Hej</p>",
      text: "Hej",
      headers: { "X-Campaign": "t1" },
      metadata: { kind: "test" },
      attachments: [{ filename: "a.txt", content: "YWJj", content_type: "text/plain" }],
      route: "outgoing",
    });
  });

  it("an error never carries the token, and a 422 is a failed send, not a throw", async () => {
    const lm = fakeLettermint({ status: 422, body: { message: `bad token ${TOKEN}` } });
    const r = await createMailer({ transport: lettermintTransport({ apiKey: TOKEN, fetch: lm.fetchFn }), live: true, from: "a@x.dk" }).send({ to: "b@y.dk", subject: "s", text: "t" });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(JSON.stringify(r)).toContain("lettermint_http_422");
  });

  it("Lettermint's nested {error:{code,message}} reaches the caller — never «[object Object]» (F005.31, beacon #95803)", async () => {
    const send = async (status: number, body: unknown) => {
      const lm = fakeLettermint({ status, body });
      const r = await createMailer({ transport: lettermintTransport({ apiKey: TOKEN, fetch: lm.fetchFn }), live: true, from: "a@x.dk" }).send({ to: "b@y.dk", subject: "s", text: "t" });
      expect(r.ok).toBe(false);
      return (r as { error: string }).error;
    };
    const measured = { error: { code: "VALIDATION_ERROR", message: "Recipient 'b@y.dk' is not a verified team member. Unverified teams can send mail only to team members." } };
    const e = await send(422, measured);
    expect(e).toBe("lettermint_http_422: VALIDATION_ERROR: Recipient 'b@y.dk' is not a verified team member. Unverified teams can send mail only to team members.");
    expect(e).not.toContain("[object Object]");
    // the token is redacted inside the nested message too
    expect(await send(401, { error: { code: "UNAUTHORIZED", message: `bad token ${TOKEN}` } })).not.toContain(TOKEN);
    // only one half present, a string error, an empty body
    expect(await send(422, { error: { message: "only message" } })).toBe("lettermint_http_422: only message");
    expect(await send(422, { error: { code: "ONLY_CODE" } })).toBe("lettermint_http_422: ONLY_CODE");
    expect(await send(400, { error: "plain string" })).toBe("lettermint_http_400: plain string");
    expect(await send(500, {})).toBe("lettermint_http_500: http_500");
    expect(await send(422, { error: { unexpected: 1 } })).toBe("lettermint_http_422: http_422");
  });

  it("every gate still stands in front of the transport: disabled, and not-live without an allowlisted recipient", async () => {
    const lm = fakeLettermint();
    const t = lettermintTransport({ apiKey: TOKEN, fetch: lm.fetchFn });
    expect(await createMailer({ transport: t, live: true, disabled: true, from: "a@x.dk" }).send({ to: "b@y.dk", subject: "s", text: "t" })).toMatchObject({ ok: true, skipped: true, reason: "disabled" });
    expect(await createMailer({ transport: t, from: "a@x.dk" }).send({ to: "stranger@y.dk", subject: "s", text: "t" })).toMatchObject({ ok: true, skipped: true, reason: "not-live" });
    expect(lm.calls).toHaveLength(0);
  });

  it("refuses to be built without a key", () => {
    expect(() => lettermintTransport({})).toThrow(/apiKey or getApiKey/);
  });
});

describe("verifyLettermintWebhook", () => {
  const SECRET = "whsec_test_abc123";
  const body = JSON.stringify({ id: "evt_1", event: "message.delivered", data: { message_id: "lm-msg-1" } });
  const now = 1_797_000_000;
  // Signed exactly as Lettermint documents: HMAC-SHA256(key = whole secret, `${t}.${rawBody}`), hex.
  const sign = (t: number, raw = body, secret = SECRET) => createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  const headersFor = (t: number, sig = sign(t), delivery: string | null = String(t)) => ({
    "X-Lettermint-Signature": `t=${t},v1=${sig}`,
    ...(delivery != null ? { "X-Lettermint-Delivery": delivery } : {}),
  });
  const at = () => now * 1000;

  it("a correctly signed body passes and returns the event", async () => {
    const r = await verifyLettermintWebhook(body, headersFor(now), SECRET, { now: at });
    expect(r).toMatchObject({ ok: true, event: "message.delivered" });
  });
  it("also takes a Headers object (as from a Request)", async () => {
    const r = await verifyLettermintWebhook(body, new Headers(headersFor(now)), SECRET, { now: at });
    expect(r.ok).toBe(true);
  });
  it("a tampered body is refused", async () => {
    const r = await verifyLettermintWebhook(body.replace("delivered", "failed"), headersFor(now), SECRET, { now: at });
    expect(r).toEqual({ ok: false, reason: "bad_signature" });
  });
  it("a body signed with the secret WITHOUT its whsec_ prefix is refused (the key is the whole secret)", async () => {
    const r = await verifyLettermintWebhook(body, headersFor(now, sign(now, body, "test_abc123")), SECRET, { now: at });
    expect(r).toEqual({ ok: false, reason: "bad_signature" });
  });
  it("a stale timestamp is refused; inside the window it passes", async () => {
    expect(await verifyLettermintWebhook(body, headersFor(now - 301), SECRET, { now: at })).toEqual({ ok: false, reason: "stale" });
    expect((await verifyLettermintWebhook(body, headersFor(now - 299), SECRET, { now: at })).ok).toBe(true);
  });
  it("a delivery header that differs from t is refused", async () => {
    expect(await verifyLettermintWebhook(body, headersFor(now, sign(now), String(now - 5)), SECRET, { now: at })).toEqual({ ok: false, reason: "delivery_mismatch" });
  });
  it("no signature header, or a malformed one, is refused", async () => {
    expect(await verifyLettermintWebhook(body, {}, SECRET, { now: at })).toEqual({ ok: false, reason: "missing_signature" });
    expect(await verifyLettermintWebhook(body, { "X-Lettermint-Signature": "nonsense" }, SECRET, { now: at })).toEqual({ ok: false, reason: "bad_format" });
  });
});

describe("lettermintVerdict", () => {
  it("maps the measured events; soft bounce is still pending; unknown is unknown", () => {
    expect(lettermintVerdict("message.delivered")).toBe("delivered");
    expect(lettermintVerdict("message.hard_bounced")).toBe("failed");
    expect(lettermintVerdict("message.failed")).toBe("failed");
    expect(lettermintVerdict("message.suppressed")).toBe("failed");
    expect(lettermintVerdict("message.spam_complaint")).toBe("failed");
    expect(lettermintVerdict("message.soft_bounced")).toBe("pending");
    expect(lettermintVerdict("toString")).toBe("unknown");
    expect(lettermintVerdict("message.something_new")).toBe("unknown");
  });
});
