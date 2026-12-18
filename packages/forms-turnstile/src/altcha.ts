/**
 * @broberg/forms-turnstile/altcha — a form bot check that never leaves your server (F024.11).
 *
 * Owner 18 Dec 2026: «Gør det med ALTCHA først» — out of Cloudflare Turnstile. ALTCHA is a
 * proof-of-work check: YOUR server hands out a signed challenge, the visitor's browser (the
 * self-hosted `altcha` web component) spends a moment of CPU finding the answer, and YOUR server
 * checks the answer. No third party is called — not on the way out, not on the way in.
 *
 * Built on `altcha-lib` (MIT, the reference implementation), so the widget and the server agree
 * on the format. Only self-hosted payloads are accepted: a payload of ALTCHA's hosted «Sentinel»
 * service is refused as malformed — verifying one would mean calling their API.
 *
 * REPLAY: ALTCHA itself accepts the same solved payload again until it expires. This module
 * refuses a second use. The default store is a map IN THIS PROCESS — two machines are two
 * stores, so a payload could be used once per machine within its expiry (the same honesty as
 * isRateLimited). Pass `replayStore` for a shared one.
 *
 * The HMAC key: random (`openssl rand -hex 32`), in the app's .env and the cardmem vault.
 */

import { createChallenge, randomInt, verifySolution, type Challenge, type Payload } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { deriveHmacKeySecret } from "altcha-lib/frameworks/shared";

/** The key-derivation algorithm. ALTCHA's own recommended default; the widget reads it from the challenge. */
export const ALTCHA_ALGORITHM = "PBKDF2/SHA-256";
/**
 * Difficulty = PBKDF2 iterations per attempt × attempts (the secret counter). MEASURED, not
 * copied: altcha-lib's README example (cost 5 000, counter 5 000–10 000) took 20–27 s to solve
 * single-threaded on an M-series Mac in Node and ~27 s in headless Chromium (Lens run 1ddc9a07) —
 * a visitor would give up. Cost 1 000 × counter 1 000–2 000 solves in about 0.5–1 s there;
 * a phone is several times slower. Raise it only with a measurement on a slow phone.
 */
export const ALTCHA_DEFAULT_COST = 1_000;
/** The secret counter is drawn from [min, max]; more = more work for a bot, and for a slow phone. */
export const ALTCHA_DEFAULT_COUNTER = { min: 1_000, max: 2_000 } as const;
/** A challenge is valid this long after it is handed out. */
export const ALTCHA_DEFAULT_EXPIRES_MS = 10 * 60_000;

export interface CreateAltchaChallengeOptions {
  /** The app's HMAC key (from its vault). Never sent to the browser. */
  hmacKey: string;
  /** Override the counter range (difficulty). Default ALTCHA_DEFAULT_COUNTER. */
  counter?: { min: number; max: number };
  /** PBKDF2 iterations. Default ALTCHA_DEFAULT_COST. */
  cost?: number;
  /** Lifetime. Default ALTCHA_DEFAULT_EXPIRES_MS. */
  expiresInMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

function assertKey(hmacKey: string): void {
  if (typeof hmacKey !== "string" || hmacKey.length === 0) {
    throw new Error("@broberg/forms-turnstile/altcha: hmacKey is required (a random secret from your vault)");
  }
}

/** A fresh signed challenge — the JSON the widget's `challenge` URL must answer with. */
export async function createAltchaChallenge(options: CreateAltchaChallengeOptions): Promise<Challenge> {
  assertKey(options.hmacKey);
  const range = options.counter ?? ALTCHA_DEFAULT_COUNTER;
  const now = options.now ?? Date.now;
  return createChallenge({
    algorithm: ALTCHA_ALGORITHM,
    cost: options.cost ?? ALTCHA_DEFAULT_COST,
    counter: randomInt(range.max, range.min),
    deriveKey,
    expiresAt: Math.floor((now() + (options.expiresInMs ?? ALTCHA_DEFAULT_EXPIRES_MS)) / 1000),
    hmacSignatureSecret: options.hmacKey,
    hmacKeySignatureSecret: await deriveHmacKeySecret(options.hmacKey),
  });
}

/**
 * Where used payloads are remembered. `setIfAbsent` returns false when the id was already
 * there — atomic in a real store (e.g. Redis SET NX), so two simultaneous submits cannot both win.
 */
export interface AltchaReplayStore {
  setIfAbsent(id: string, expiresAtMs: number): boolean | Promise<boolean>;
}

/** The default store: per process, entries dropped after their challenge expires. */
export function createMemoryReplayStore(now: () => number = Date.now): AltchaReplayStore {
  const used = new Map<string, number>();
  return {
    setIfAbsent(id, expiresAtMs) {
      const t = now();
      for (const [k, exp] of used) if (exp <= t) used.delete(k);
      if (used.has(id)) return false;
      used.set(id, expiresAtMs);
      return true;
    },
  };
}

const defaultReplayStore = createMemoryReplayStore();

export type AltchaOutcome =
  | { ok: true }
  /**
   * malformed — no payload, not base64 JSON, or not a self-hosted ALTCHA payload.
   * invalid   — signature or solution does not hold (tampered, wrong key, not solved).
   * expired   — the challenge's time ran out.
   * replayed  — this solved payload was already used.
   */
  | { ok: false; reason: "malformed" | "invalid" | "expired" | "replayed" };

export interface VerifyAltchaOptions {
  /** Shared store for replay protection. Default: one per process (see module doc). */
  replayStore?: AltchaReplayStore;
  /** Injectable clock for tests. Note: altcha-lib checks expiry against the real clock itself. */
  now?: () => number;
}

function parse(payload: unknown): Payload | null {
  if (typeof payload !== "string" || payload === "") return null;
  let data: unknown;
  try {
    data = JSON.parse(atob(payload));
  } catch {
    return null;
  }
  const p = data as Partial<Payload> | null;
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  if (!p.challenge || typeof p.challenge !== "object" || !p.challenge.parameters || typeof p.challenge.parameters !== "object") return null;
  if (!p.solution || typeof p.solution !== "object") return null;
  return p as Payload;
}

/** Check the payload the widget put in the form (field `altcha` by default). Never calls the network. */
export async function verifyAltcha(payload: unknown, hmacKey: string, options: VerifyAltchaOptions = {}): Promise<AltchaOutcome> {
  assertKey(hmacKey);
  const p = parse(payload);
  if (!p) return { ok: false, reason: "malformed" };
  let result;
  try {
    result = await verifySolution({
      challenge: p.challenge,
      solution: p.solution,
      deriveKey,
      hmacSignatureSecret: hmacKey,
      hmacKeySignatureSecret: await deriveHmacKeySecret(hmacKey),
    });
  } catch {
    // altcha-lib throws on parameters it cannot use (unknown algorithm, bad numbers) — a payload
    // we cannot even evaluate is malformed, not a server fault.
    return { ok: false, reason: "malformed" };
  }
  if (result.expired) return { ok: false, reason: "expired" };
  if (!result.verified) return { ok: false, reason: "invalid" };
  const id = p.challenge.signature ?? p.challenge.parameters.nonce;
  const expiresAtMs = (p.challenge.parameters.expiresAt ?? 0) * 1000 || (options.now ?? Date.now)() + ALTCHA_DEFAULT_EXPIRES_MS;
  const fresh = await (options.replayStore ?? defaultReplayStore).setIfAbsent(id, expiresAtMs);
  return fresh ? { ok: true } : { ok: false, reason: "replayed" };
}
