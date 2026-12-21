import { describe, expect, it } from "vitest";
import {
  SlidingWindowRateLimiter,
  MemoryRateLimitStore,
  RateLimitPeekUnsupportedError,
  type RateLimitStore,
} from "../src/index";

const T = 10_000_000;

describe("peek — read-only, records nothing (F010.10)", () => {
  it("answers not limited on an unseen key", async () => {
    const rl = new SlidingWindowRateLimiter({ windowMs: 1000, max: 3 });
    expect(await rl.peek("k", { now: T })).toEqual({
      limited: false,
      retryAfterMs: 0,
      remaining: 3,
      resetAt: T,
      limit: 3,
    });
    rl.destroy();
  });

  it("never changes the count, however often it is called", async () => {
    const rl = new SlidingWindowRateLimiter({ windowMs: 1000, max: 2 });
    for (let i = 0; i < 10; i++) await rl.peek("k", { now: T });
    expect((await rl.hit("k", { now: T })).remaining).toBe(1);
    expect((await rl.peek("k", { now: T + 1 })).remaining).toBe(1);
    expect((await rl.hit("k", { now: T + 2 })).allowed).toBe(true);
    rl.destroy();
  });

  it("is limited once max hits are in the window, with the exact wait", async () => {
    const rl = new SlidingWindowRateLimiter({ windowMs: 1000, max: 2 });
    await rl.hit("k", { now: T });
    expect((await rl.peek("k", { now: T + 50 })).limited).toBe(false);
    await rl.hit("k", { now: T + 100 });
    const p = await rl.peek("k", { now: T + 200 });
    expect(p.limited).toBe(true);
    expect(p.remaining).toBe(0);
    // the hit at T ages out at T+1000 → 800 ms from T+200
    expect(p.retryAfterMs).toBe(800);
    expect(p.resetAt).toBe(T + 1000);
    // and at that moment a hit IS allowed
    expect((await rl.peek("k", { now: T + 1000 })).limited).toBe(false);
    expect((await rl.hit("k", { now: T + 1000 })).allowed).toBe(true);
    rl.destroy();
  });

  it("retryAfterMs is exact when more hits than max are in the window (denied hits count)", async () => {
    const rl = new SlidingWindowRateLimiter({ windowMs: 1000, max: 2 });
    for (const dt of [0, 100, 200, 300]) await rl.hit("k", { now: T + dt });
    const p = await rl.peek("k", { now: T + 400 });
    // 4 in window, max 2: index count-max = 2 → the hit at T+200 must age out
    expect(p.retryAfterMs).toBe(T + 200 + 1000 - (T + 400));
    expect((await rl.hit("k", { now: T + 1199 })).allowed).toBe(false);
    rl.destroy();
  });

  it("honours a per-call max", async () => {
    const rl = new SlidingWindowRateLimiter({ windowMs: 1000, max: 10 });
    await rl.hit("k", { now: T });
    const p = await rl.peek("k", { now: T + 1, max: 1 });
    expect(p.limited).toBe(true);
    expect(p.limit).toBe(1);
    rl.destroy();
  });

  it("an injected store without peek is refused by name, never guessed", async () => {
    const store: RateLimitStore = { hit: async (_k, now) => ({ count: 1, oldest: now }) };
    const rl = new SlidingWindowRateLimiter({ windowMs: 1000, max: 1, store });
    await expect(rl.peek("k")).rejects.toBeInstanceOf(RateLimitPeekUnsupportedError);
  });

  it("hit() answers exactly like check()", async () => {
    const a = new SlidingWindowRateLimiter({ windowMs: 1000, max: 2 });
    const b = new SlidingWindowRateLimiter({ windowMs: 1000, max: 2 });
    for (const dt of [0, 10, 20]) {
      expect(await a.hit("k", { now: T + dt })).toEqual(await b.check("k", { now: T + dt }));
    }
    a.destroy();
    b.destroy();
  });
});

describe("MemoryRateLimitStore maxKeys (F010.10)", () => {
  it("never holds more than maxKeys; evicts the least recently ACTIVE key", async () => {
    const s = new MemoryRateLimitStore({ maxKeys: 2 });
    await s.hit("a", T, 10_000);
    await s.hit("b", T + 1, 10_000);
    await s.hit("a", T + 2, 10_000); // a is now more recent than b
    await s.hit("c", T + 3, 10_000); // full → b goes
    expect(s.size).toBe(2);
    expect((await s.peek("b", T + 4, 10_000, 5)).count).toBe(0);
    expect((await s.peek("a", T + 4, 10_000, 5)).count).toBe(2);
    expect((await s.peek("c", T + 4, 10_000, 5)).count).toBe(1);
    s.destroy();
  });

  it("drops EXPIRED keys before evicting an active one", async () => {
    const now = Date.now();
    // "live" is the least recent in order, "old" more recent but already expired
    const s2 = new MemoryRateLimitStore({ maxKeys: 2 });
    await s2.hit("live", now - 10, 10_000);
    await s2.hit("old", now - 5_000, 1_000); // more recent in order, but expired
    await s2.hit("new", now, 10_000);
    expect(s2.size).toBe(2);
    expect((await s2.peek("live", now, 10_000, 5)).count).toBe(1); // kept: active
    expect((await s2.peek("new", now, 10_000, 5)).count).toBe(1);
    s2.destroy();
  });

  it("an existing key at the cap evicts nobody", async () => {
    const s = new MemoryRateLimitStore({ maxKeys: 1 });
    await s.hit("a", T, 10_000);
    await s.hit("a", T + 1, 10_000);
    expect(s.size).toBe(1);
    expect((await s.peek("a", T + 2, 10_000, 5)).count).toBe(2);
    s.destroy();
  });

  it("the limiter forwards maxKeys to its default store", async () => {
    const rl = new SlidingWindowRateLimiter({ windowMs: 10_000, max: 1, maxKeys: 1 });
    await rl.hit("a", { now: T });
    expect((await rl.peek("a", { now: T + 1 })).limited).toBe(true);
    await rl.hit("b", { now: T + 2 }); // evicts a
    expect((await rl.peek("a", { now: T + 3 })).limited).toBe(false);
    rl.destroy();
  });

  it("refuses an invalid maxKeys", () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => new MemoryRateLimitStore({ maxKeys: bad })).toThrow(/maxKeys/);
      expect(() => new SlidingWindowRateLimiter({ windowMs: 1, max: 1, maxKeys: bad })).toThrow(/maxKeys/);
    }
  });

  it("the numeric constructor argument still means pruneEveryMs", async () => {
    const s = new MemoryRateLimitStore(30_000);
    await s.hit("a", T, 1000);
    expect(s.size).toBe(1);
    s.destroy();
  });
});
