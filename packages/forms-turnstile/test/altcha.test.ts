import { afterEach, describe, expect, it, vi } from "vitest";
import { solveChallenge, type Challenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { createAltchaChallenge, createMemoryReplayStore, verifyAltcha } from "../src/altcha";
import { Hono } from "hono";
import { applySpamGauntlet, _resetRateLimiter } from "../src/server";
import { altchaChallengeRoute, honoTurnstileMiddleware } from "../src/hono";

const KEY = "test-hmac-key-0123456789abcdef";
// Cheap difficulty so the suite stays fast; the protocol is identical.
const EASY = { counter: { min: 10, max: 50 }, cost: 10 };

async function solved(ch: Challenge): Promise<string> {
  const solution = await solveChallenge({ challenge: ch, deriveKey });
  if (!solution) throw new Error("not solved");
  return btoa(JSON.stringify({ challenge: { parameters: ch.parameters, signature: ch.signature }, solution }));
}

afterEach(() => vi.unstubAllGlobals());

describe("ALTCHA on our own server (F024.11)", () => {
  it("a challenge solved by ALTCHA's own solver passes — once", async () => {
    const store = createMemoryReplayStore();
    const payload = await solved(await createAltchaChallenge({ hmacKey: KEY, ...EASY }));
    expect(await verifyAltcha(payload, KEY, { replayStore: store })).toEqual({ ok: true });
    expect(await verifyAltcha(payload, KEY, { replayStore: store })).toEqual({ ok: false, reason: "replayed" });
  });

  it("the challenge carries a signature and an expiry, never the key", async () => {
    const ch = await createAltchaChallenge({ hmacKey: KEY, ...EASY });
    expect(ch.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(ch.parameters.expiresAt).toBeGreaterThan(Date.now() / 1000);
    expect(JSON.stringify(ch)).not.toContain(KEY);
  });

  it("a wrong key, a tampered answer and a tampered challenge are invalid", async () => {
    const ch = await createAltchaChallenge({ hmacKey: KEY, ...EASY });
    const payload = await solved(ch);
    const store = () => ({ replayStore: createMemoryReplayStore() });
    expect(await verifyAltcha(payload, "another-key", store())).toEqual({ ok: false, reason: "invalid" });

    const p = JSON.parse(atob(payload));
    // The proof is the derived key (signed by us in the challenge), so that is what a forger changes.
    const flipped = p.solution.derivedKey.replace(/^./, (c: string) => (c === "0" ? "1" : "0"));
    const forged = btoa(JSON.stringify({ ...p, solution: { ...p.solution, derivedKey: flipped } }));
    expect(await verifyAltcha(forged, KEY, store())).toEqual({ ok: false, reason: "invalid" });

    const easier = btoa(JSON.stringify({ ...p, challenge: { ...p.challenge, parameters: { ...p.challenge.parameters, cost: 1 } } }));
    expect(await verifyAltcha(easier, KEY, store())).toEqual({ ok: false, reason: "invalid" });
  });

  it("an expired challenge is expired, not invalid", async () => {
    const past = Date.now() - 60 * 60_000;
    const ch = await createAltchaChallenge({ hmacKey: KEY, ...EASY, now: () => past, expiresInMs: 60_000 });
    expect(await verifyAltcha(await solved(ch), KEY, { replayStore: createMemoryReplayStore() })).toEqual({ ok: false, reason: "expired" });
  });

  it("garbage and hosted-service (Sentinel) payloads are malformed", async () => {
    for (const bad of [undefined, "", "not base64!", btoa("[]"), btoa("{}"), btoa(JSON.stringify({ challenge: {} })), 42]) {
      expect(await verifyAltcha(bad, KEY)).toEqual({ ok: false, reason: "malformed" });
    }
    const sentinel = btoa(JSON.stringify({ algorithm: "SHA-256", signature: "x", verificationData: "verified=true", verified: true }));
    expect(await verifyAltcha(sentinel, KEY)).toEqual({ ok: false, reason: "malformed" });
  });

  it("refuses to run without a key", async () => {
    await expect(createAltchaChallenge({ hmacKey: "" })).rejects.toThrow(/hmacKey/);
    await expect(verifyAltcha("x", "")).rejects.toThrow(/hmacKey/);
  });

  it("makes no network call at all — creating, solving and verifying", async () => {
    const fetchSpy = vi.fn(() => { throw new Error("network is forbidden here"); });
    vi.stubGlobal("fetch", fetchSpy);
    const payload = await solved(await createAltchaChallenge({ hmacKey: KEY, ...EASY }));
    expect(await verifyAltcha(payload, KEY, { replayStore: createMemoryReplayStore() })).toEqual({ ok: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the memory replay store forgets an id once its challenge has expired", () => {
    let t = 1_000;
    const s = createMemoryReplayStore(() => t);
    expect(s.setIfAbsent("a", 2_000)).toBe(true);
    expect(s.setIfAbsent("a", 2_000)).toBe(false);
    t = 2_001;
    expect(s.setIfAbsent("a", 3_000)).toBe(true);
  });
});


describe("ALTCHA in the gauntlet and the Hono middleware (F024.11)", () => {
  afterEach(() => _resetRateLimiter());

  it("applySpamGauntlet blocks with reason altcha + the named detail, and passes a solved payload", async () => {
    const replayStore = createMemoryReplayStore();
    const payload = await solved(await createAltchaChallenge({ hmacKey: KEY, ...EASY }));
    expect(await applySpamGauntlet({ altcha: { payload, hmacKey: KEY, replayStore } })).toEqual({ blocked: false });
    expect(await applySpamGauntlet({ altcha: { payload, hmacKey: KEY, replayStore } })).toEqual({ blocked: true, reason: "altcha", detail: "replayed" });
    expect(await applySpamGauntlet({ altcha: { payload: "junk", hmacKey: KEY } })).toEqual({ blocked: true, reason: "altcha", detail: "malformed" });
    // honeypot still runs first
    expect(await applySpamGauntlet({ honeypot: { body: { _hp_email: "bot@x" } }, altcha: { payload, hmacKey: KEY } })).toEqual({ blocked: true, reason: "honeypot" });
  });

  it("the whole Hono path — challenge route, widget solve, form POST — works with Cloudflare never asked", async () => {
    const fetchSpy = vi.fn(() => { throw new Error("network is forbidden here"); });
    vi.stubGlobal("fetch", fetchSpy);
    const replayStore = createMemoryReplayStore();
    const app = new Hono<{ Variables: { spamCheckedBody: Record<string, unknown> } }>();
    app.get("/api/altcha", altchaChallengeRoute({ hmacKey: KEY, ...EASY }));
    app.post("/api/contact", honoTurnstileMiddleware({ formName: "contact", altcha: { hmacKey: KEY, replayStore } }), (c) => c.json({ ok: true, body: c.get("spamCheckedBody") }));

    const res = await app.request("/api/altcha");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const payload = await solved((await res.json()) as Challenge);

    const post = (body: unknown) => app.request("/api/contact", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const ok = await post({ altcha: payload, name: "Test" });
    expect(ok.status).toBe(200);
    expect((await ok.json()).body).toMatchObject({ name: "Test" });
    expect((await post({ altcha: payload, name: "Again" })).status).toBe(400);
    expect((await post({ name: "No check" })).status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("onBlocked hears reason altcha; neither secret nor altcha is refused loudly", async () => {
    const app = new Hono();
    app.post("/f", honoTurnstileMiddleware({ formName: "f", altcha: { hmacKey: KEY }, onBlocked: (c, reason) => c.json({ reason }, 422) }), (c) => c.json({ ok: true }));
    const r = await app.request("/f", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ altcha: "junk" }) });
    expect(r.status).toBe(422);
    expect(await r.json()).toEqual({ reason: "altcha" });

    const bare = new Hono();
    bare.post("/f", honoTurnstileMiddleware({ formName: "f" }), (c) => c.json({ ok: true }));
    expect((await bare.request("/f", { method: "POST", body: "{}" })).status).toBe(500);
  });
});
