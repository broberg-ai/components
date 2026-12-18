/**
 * Hono middleware — runs the spam gauntlet (honeypot + rate-limit + Turnstile)
 * before the route handler, short-circuiting with a 400 on block. Models the
 * pattern proven in xrt81's leads.ts route.
 *
 * Reads the request body itself (JSON) so it can inspect the Turnstile token +
 * honeypot field, and stashes the parsed body on the Hono context under
 * `spamCheckedBody` so the downstream handler doesn't re-read the (already
 * consumed) request stream.
 */

import type { Context, MiddlewareHandler } from "hono";
import { applySpamGauntlet, hashIp, type SpamBlockReason } from "./server.js";
import { createAltchaChallenge, type AltchaReplayStore, type CreateAltchaChallengeOptions } from "./altcha.js";

export interface HonoTurnstileOptions {
  /**
   * TURNSTILE_SECRET_KEY for this site. Required unless `altcha` is given — with `altcha`
   * and no `secret`, Cloudflare is never asked (F024.11).
   */
  secret?: string;
  /**
   * Check the form with ALTCHA on this server instead of (or, with `secret`, after) Turnstile.
   * `field` is the body field the widget fills — the widget's default name is "altcha".
   */
  altcha?: { hmacKey: string; field?: string; replayStore?: AltchaReplayStore };
  /** Form identifier — scopes the rate-limit counter. */
  formName: string;
  /** Body field holding the Turnstile token. Default "token". */
  tokenField?: string;
  /** Run the honeypot check. Default true. */
  honeypot?: boolean;
  /** Max submissions/hour per IP before rate-limiting blocks. Omit to skip rate-limiting. */
  maxPerHour?: number;
  /** Header to read the client IP from. Default "CF-Connecting-IP". */
  ipHeader?: string;
  /** Override the default 400 JSON response on block. */
  onBlocked?: (c: Context, reason: SpamBlockReason) => Response;
  /** Abort the Turnstile siteverify call after this many ms. Default 10s. */
  timeoutMs?: number;
  /**
   * What to do when Cloudflare cannot be REACHED. Default "throw" (fail closed).
   * Pass "block" to receive reason "turnstile-unavailable" in onBlocked instead,
   * so the response can say what actually happened rather than accusing the user
   * of failing a bot check. See applySpamGauntlet (F024.8).
   */
  onUnavailable?: "throw" | "block";
}

/** Hono middleware enforcing the spam gauntlet on a public form POST route. */
export function honoTurnstileMiddleware(opts: HonoTurnstileOptions): MiddlewareHandler {
  const tokenField = opts.tokenField ?? "token";
  const ipHeader = opts.ipHeader ?? "CF-Connecting-IP";

  return async (c, next) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const ip =
      c.req.header(ipHeader) ||
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
      "";

    if (opts.secret === undefined && !opts.altcha) {
      throw new Error("honoTurnstileMiddleware: pass `secret` (Turnstile) or `altcha` ({ hmacKey }) — with neither, no bot check would run");
    }
    const result = await applySpamGauntlet({
      honeypot: opts.honeypot === false ? undefined : { body },
      rateLimit: opts.maxPerHour
        ? { ipHash: hashIp(ip), formName: opts.formName, maxPerHour: opts.maxPerHour }
        : undefined,
      turnstile: opts.secret !== undefined
        ? {
            token: String(body[tokenField] ?? ""),
            secret: opts.secret,
            remoteip: ip || undefined,
            timeoutMs: opts.timeoutMs,
            onUnavailable: opts.onUnavailable,
          }
        : undefined,
      altcha: opts.altcha
        ? { payload: body[opts.altcha.field ?? "altcha"], hmacKey: opts.altcha.hmacKey, replayStore: opts.altcha.replayStore }
        : undefined,
    });

    if (result.blocked) {
      if (opts.onBlocked) return opts.onBlocked(c, result.reason as SpamBlockReason);
      return c.json({ error: "Request blocked" }, 400);
    }

    c.set("spamCheckedBody", body);
    await next();
  };
}

/**
 * GET handler for the widget's `challenge` (F024.11): a fresh signed ALTCHA challenge,
 * never cached. Mount it next to the form route: `app.get("/api/altcha", altchaChallengeRoute({ hmacKey }))`.
 */
export function altchaChallengeRoute(options: CreateAltchaChallengeOptions) {
  return async (c: Context) => {
    c.header("Cache-Control", "no-store");
    return c.json(await createAltchaChallenge(options));
  };
}
