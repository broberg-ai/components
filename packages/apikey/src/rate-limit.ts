/**
 * Sliding-window rate limiter over a pluggable store. In-memory by default
 * (single-machine repos: cardmem / upmetrics / vn / sanne / cms); supply a
 * shared store (Turso/Redis) for stateless multi-machine fleets (trail) so the
 * window doesn't leak per machine. Never hardcodes a backend.
 */

export interface RateLimitResult {
  allowed: boolean;
  /** Requests left in the current window after this hit (>= 0). */
  remaining: number;
  /** Epoch ms when the oldest in-window hit ages out (when the window frees up). */
  resetAt: number;
  /**
   * The cap actually applied to THIS check — the per-check `max` override when
   * one was passed, otherwise the limiter's default. `remaining` is
   * uninterpretable without it (remaining of *what*?), and with per-route caps
   * the answer varies per request, so the result is the only place that can
   * report it honestly.
   */
  limit: number;
}

/**
 * What an adapter's `keyFn` may return. A bare string is the bucket key and
 * uses the limiter's default cap; the object form adds a per-request `max`, so
 * ONE limiter can enforce different caps per route (admin 600/min, write
 * 300/min) instead of forcing a limiter instance per cap.
 */
export type RateLimitKey = string | { key: string; max?: number };

/** Normalise either `keyFn` return shape. */
export function resolveRateLimitKey(k: RateLimitKey): { key: string; max?: number } {
  return typeof k === "string" ? { key: k } : k;
}

export interface RateLimitStore {
  /**
   * Record a hit for `key` at `now` and return the count of hits within the
   * trailing `windowMs` (including this one) plus the oldest in-window timestamp.
   */
  hit(key: string, now: number, windowMs: number): Promise<{ count: number; oldest: number }>;
  /**
   * OPTIONAL, read-only: the in-window count for `key` at `now` WITHOUT
   * recording a hit, plus `retryAt` — the epoch ms at which the in-window count
   * drops below `max` (so a hit would be allowed again); `now` when it already
   * is. Required by {@link SlidingWindowRateLimiter.peek}.
   */
  peek?(
    key: string,
    now: number,
    windowMs: number,
    max: number,
  ): Promise<{ count: number; oldest: number | undefined; retryAt: number }>;
}

/** Answer of {@link SlidingWindowRateLimiter.peek} — nothing was recorded. */
export interface RateLimitPeekResult {
  /** True when a hit recorded now would be refused. */
  limited: boolean;
  /** Ms until a hit would be allowed again; 0 when not limited. */
  retryAfterMs: number;
  /** Hits a caller may still record in the current window (>= 0). */
  remaining: number;
  /** Epoch ms when the oldest in-window hit ages out (`now` when there is none). */
  resetAt: number;
  /** The cap applied to this peek (per-call `max` or the limiter's default). */
  limit: number;
}

/** Thrown by `peek()` when the injected store has no read-only `peek` method. */
export class RateLimitPeekUnsupportedError extends Error {
  constructor() {
    super(
      "SlidingWindowRateLimiter.peek: the injected RateLimitStore has no peek() method — implement RateLimitStore.peek to read without recording",
    );
    this.name = "RateLimitPeekUnsupportedError";
  }
}

export interface MemoryRateLimitStoreOptions {
  /** How often expired keys are swept (default 60 000 ms). */
  pruneEveryMs?: number;
  /**
   * Most keys (clients) held at once. When a NEW key arrives at the cap,
   * expired keys are dropped first, then the least recently active ones.
   * Default: unbounded.
   */
  maxKeys?: number;
}

function assertMaxKeys(maxKeys: number | undefined): void {
  if (maxKeys !== undefined && (!Number.isInteger(maxKeys) || maxKeys <= 0)) {
    throw new Error("MemoryRateLimitStore: maxKeys must be a positive integer");
  }
}

/**
 * Default in-memory store: a trailing log per key, pruned best-effort. Map
 * insertion order is recency — every hit moves its key to the back — so the
 * first key is always the least recently active one.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private hits = new Map<string, number[]>();
  private windows = new Map<string, number>();
  private timer?: ReturnType<typeof setInterval>;
  private readonly maxKeys?: number;

  /** A bare number is `pruneEveryMs` (back-compat). */
  constructor(opts: number | MemoryRateLimitStoreOptions = {}) {
    const o = typeof opts === "number" ? { pruneEveryMs: opts } : opts;
    assertMaxKeys(o.maxKeys);
    this.maxKeys = o.maxKeys;
    this.timer = setInterval(() => this.prune(), o.pruneEveryMs ?? 60_000);
    // Never hold the process open for a rate limiter.
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Keys currently held. */
  get size(): number {
    return this.hits.size;
  }

  async hit(key: string, now: number, windowMs: number): Promise<{ count: number; oldest: number }> {
    const cutoff = now - windowMs;
    const existing = this.hits.get(key);
    if (!existing) this.makeRoom(now);
    const arr = (existing ?? []).filter((t) => t > cutoff);
    arr.push(now);
    // delete + set moves the key to the back: most recently active.
    this.hits.delete(key);
    this.hits.set(key, arr);
    this.windows.set(key, windowMs);
    return { count: arr.length, oldest: arr[0] };
  }

  async peek(
    key: string,
    now: number,
    windowMs: number,
    max: number,
  ): Promise<{ count: number; oldest: number | undefined; retryAt: number }> {
    const cutoff = now - windowMs;
    const arr = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    // A hit is allowed once fewer than `max` remain in the window: the hit at
    // index count - max must age out (denied hits are recorded too, so the
    // oldest alone is not enough when count > max).
    const retryAt = arr.length < max ? now : arr[arr.length - max] + windowMs;
    return { count: arr.length, oldest: arr[0], retryAt };
  }

  /** Before a NEW key is stored at the cap: drop expired keys, then the least recently active. */
  private makeRoom(now: number): void {
    if (this.maxKeys === undefined || this.hits.size < this.maxKeys) return;
    this.prune(now);
    for (const key of this.hits.keys()) {
      if (this.hits.size < this.maxKeys) break;
      this.hits.delete(key);
      this.windows.delete(key);
    }
  }

  private prune(now = Date.now()): void {
    for (const [key, arr] of this.hits) {
      const windowMs = this.windows.get(key) ?? 60_000;
      const kept = arr.filter((t) => t > now - windowMs);
      if (kept.length) {
        this.hits.set(key, kept);
      } else {
        this.hits.delete(key);
        this.windows.delete(key);
      }
    }
  }

  destroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.hits.clear();
    this.windows.clear();
  }
}

export class SlidingWindowRateLimiter {
  private store: RateLimitStore;
  private readonly ownsStore: boolean;
  private readonly windowMs: number;
  private readonly max: number;

  constructor(opts: {
    windowMs: number;
    max: number;
    store?: RateLimitStore;
    /** Cap on keys held by the DEFAULT in-memory store (ignored with an injected store). */
    maxKeys?: number;
  }) {
    if (opts.windowMs <= 0) throw new Error("SlidingWindowRateLimiter: windowMs must be > 0");
    if (opts.max <= 0) throw new Error("SlidingWindowRateLimiter: max must be > 0");
    this.windowMs = opts.windowMs;
    this.max = opts.max;
    this.store = opts.store ?? new MemoryRateLimitStore({ maxKeys: opts.maxKeys });
    this.ownsStore = !opts.store;
  }

  /**
   * Record a hit for `key` and decide. The second argument is either a `now`
   * timestamp (back-compat) or `{ now?, max? }` — a per-check `max` override lets
   * ONE limiter serve keys with different caps (e.g. cardmem's per-key
   * rateLimitPerHour), so a consumer needn't keep one limiter instance per cap.
   */
  async check(
    key: string,
    opts: number | { now?: number; max?: number } = {},
  ): Promise<RateLimitResult> {
    const o = typeof opts === "number" ? { now: opts } : opts;
    const now = o.now ?? Date.now();
    const max = o.max ?? this.max;
    const { count, oldest } = await this.store.hit(key, now, this.windowMs);
    return {
      allowed: count <= max,
      remaining: Math.max(0, max - count),
      resetAt: (oldest ?? now) + this.windowMs,
      limit: max,
    };
  }

  /**
   * Record a hit and decide — the same as {@link check}, under the name that
   * pairs with {@link peek}: peek first, hit only for what should count (e.g.
   * a WRONG gift-card code).
   */
  hit(key: string, opts: number | { now?: number; max?: number } = {}): Promise<RateLimitResult> {
    return this.check(key, opts);
  }

  /**
   * Read-only: would a hit for `key` be refused right now, and for how long?
   * Records nothing. Throws {@link RateLimitPeekUnsupportedError} when an
   * injected store does not implement `peek`.
   */
  async peek(key: string, opts: { now?: number; max?: number } = {}): Promise<RateLimitPeekResult> {
    if (!this.store.peek) throw new RateLimitPeekUnsupportedError();
    const now = opts.now ?? Date.now();
    const max = opts.max ?? this.max;
    const { count, oldest, retryAt } = await this.store.peek(key, now, this.windowMs, max);
    const limited = count >= max;
    return {
      limited,
      retryAfterMs: limited ? Math.max(0, retryAt - now) : 0,
      remaining: Math.max(0, max - count),
      resetAt: oldest === undefined ? now : oldest + this.windowMs,
      limit: max,
    };
  }

  /** Tear down the default in-memory store's prune timer (no-op for an injected store). */
  destroy(): void {
    if (this.ownsStore && this.store instanceof MemoryRateLimitStore) this.store.destroy();
  }
}
