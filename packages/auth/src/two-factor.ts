import { APIError } from "better-auth/api";
import { twoFactor as twoFactorPlugin } from "better-auth/plugins/two-factor";
import { renderSVG } from "uqr";

/**
 * Two-factor authentication by authenticator app — Microsoft Authenticator,
 * Google Authenticator, 1Password, Authy, any of them.
 *
 * **There is no Microsoft or Google integration here, and that is the point.**
 * They all implement TOTP (RFC 6238): a 6-digit code derived from a shared
 * secret and the current 30-second window. Nothing in this module talks to a
 * vendor. We generate a secret, show it as a QR code, and verify codes — so an
 * app nobody has heard of works exactly as well as the two famous ones.
 *
 * Better Auth's plugin owns all of the crypto, and it already handles the
 * things a hand-rolled TOTP gets wrong: the secret is encrypted at rest,
 * recovery codes are encrypted by default, and enrolment requires a valid code
 * before 2FA switches on.
 *
 * **Guessing is capped twice — on Better Auth ≥ 1.6.22, the floor this package requires.** 10
 * consecutive wrong codes lock the account's 2FA for 15 minutes (`accountLockout`, per account,
 * across factors), and the rate limit counts per real client IP (`CLIENT_IP_HEADERS`). This comment
 * used to promise the lockout while the package allowed 1.6.0, where TOTP had NO per-account
 * counter and a forged `X-Forwarded-For` switched the rate limit off: a known password plus
 * unlimited 6-digit guesses (security review 2026-W41, H2). Tune it with
 * `options: { accountLockout: { maxFailedAttempts, durationSeconds } }`; never set `enabled: false`.
 *
 * ⚠️ **READ {@link AuthConfig.secrets} BEFORE YOU SHIP THIS.** The TOTP secret
 * and the recovery codes are both encrypted with the app's key. On a lone
 * `secret` string that ciphertext carries no version marker, so a key rotation
 * makes every 2FA user's account unopenable — including via their recovery
 * codes, which use the same key. `secretsFrom()` is what prevents it.
 */

/** Options for {@link buildTwoFactorPlugin} — Better Auth's own, plus a required issuer. */
export interface TwoFactorConfig {
  /**
   * The name the authenticator app shows above the code, e.g. "WebHouse".
   * Required on purpose: it is what the user reads when picking between six
   * entries in their app, and a default would brand every consumer the same.
   */
  issuer: string;
  /**
   * Your page that asks for the code, e.g. "/two-factor". A magic link and a social login are
   * page loads, so a user with 2FA must be SENT to that page. It gets `?callbackURL=…` (where the
   * login was going) and `&twoFactorRedirect=true`. Unset: the user lands on the callback page,
   * not signed in, with `twoFactorRedirect=true` in its address.
   */
  challengeURL?: string;
  /** Advanced options passed straight to Better Auth's two-factor plugin. */
  options?: Omit<Parameters<typeof twoFactorPlugin>[0], "issuer">;
}

/**
 * Sign-ins Better Auth lets past 2FA (security review 2026-W53): its own check covers only a password
 * (`/sign-in/email`, `/username`, `/phone-number`). Each of these proves one thing, a mailbox, a phone
 * or an account elsewhere, so each needs the second factor too. Passkeys are left out on purpose: a
 * passkey is something you have, unlocked by something you know or are (`requireUserVerification`).
 */
export const SECOND_FACTOR_PATHS: readonly string[] = [
  "/magic-link/verify",
  "/sign-in/email-otp",
  "/phone-number/verify",
  "/callback/:id",
  "/sign-in/social",
  "/oauth2/callback/:providerId",
  "/one-tap/callback",
  "/siwe/verify",
];

type TwoFactorPlugin = ReturnType<typeof twoFactorPlugin>;
type AfterHook = TwoFactorPlugin["hooks"]["after"][number];

/** Build the Better Auth two-factor plugin from `cfg`, with its sign-in check on every path in
 *  {@link SECOND_FACTOR_PATHS} as well. Return type annotated to keep emitted declarations portable
 *  (the inferred type otherwise leaks a pnpm-internal path — TS2742), matching `buildPasskeyPlugin`. */
export function buildTwoFactorPlugin(cfg: TwoFactorConfig): TwoFactorPlugin {
  const plugin = twoFactorPlugin({
    issuer: cfg.issuer,
    ...cfg.options,
  });
  const own = plugin.hooks?.after?.[0];
  // Better Auth's own check is what we reuse. If a later version moves it, say so at boot, not by letting people in.
  if (!own) throw new Error("@broberg/auth: this Better Auth version has no two-factor sign-in hook to extend");
  return { ...plugin, hooks: { ...plugin.hooks, after: [...plugin.hooks.after, alsoOn(SECOND_FACTOR_PATHS, own, cfg.challengeURL)] } } as TwoFactorPlugin;
}

/** Better Auth's check on more paths. It ends the new session and starts the challenge; here the answer is made to fit. */
function alsoOn(paths: readonly string[], own: AfterHook, challengeURL: string | undefined): AfterHook {
  const handler = async (ctx: HookContext) => {
    const wanted = location(ctx.context.returned);
    const result = await (own.handler as unknown as (c: HookContext) => Promise<HookResult>)(ctx);
    if (!(result?.response as { twoFactorRedirect?: boolean } | undefined)?.twoFactorRedirect) return result;
    if (!wanted) return result;
    // A page load: JSON would be shown as text, and the page it was going to needs a session.
    const to = new URL(challengeURL ?? wanted, ctx.context.baseURL);
    if (challengeURL) to.searchParams.set("callbackURL", new URL(wanted, ctx.context.baseURL).href);
    to.searchParams.set("twoFactorRedirect", "true");
    // Better Auth merges these over the headers the sign-in left, its own `location` among them.
    const headers = new Headers(result?.headers ?? undefined);
    headers.set("location", to.href);
    return { response: new APIError("FOUND", undefined, { location: to.href }), headers };
  };
  return { matcher: (ctx) => paths.includes(ctx.path ?? ""), handler: handler as unknown as AfterHook["handler"] };
}

interface HookContext {
  context: {
    returned?: unknown;
    baseURL: string;
  };
}
type HookResult = { response?: unknown; headers?: Headers | null } | undefined;

/** Where the sign-in was about to send the browser, if it was. */
function location(returned: unknown): string | null {
  const headers = (returned as { headers?: HeadersInit } | undefined)?.headers;
  return returned instanceof Error && headers ? new Headers(headers).get("location") : null;
}

/**
 * Render the `totpURI` Better Auth hands back at enrolment as a scannable QR
 * code. Better Auth returns the URI as a **string** and renders nothing, so
 * without this every consuming repo picks its own encoder and pushes the secret
 * through it differently.
 *
 * ```ts
 * const { totpURI } = await auth.api.enableTwoFactor({ ... });
 * totpQr(totpURI)              // inline SVG — a browser or a server
 * totpQr(totpURI, "dataUri")   // for an <img src="…">
 * ```
 *
 * ⚠️ **`totpURI` IS A CREDENTIAL, NOT A DISPLAY STRING.** It contains the shared
 * secret in plain text — `otpauth://totp/Issuer:user@x.dk?secret=JBSWY3…`.
 * Anyone who reads it has the second factor. Never log it, never put it in an
 * error message, never send it to an analytics call. It goes from the enrolment
 * response into this function and nowhere else.
 *
 * ⚠️ **DO NOT PUT THIS IN AN EMAIL.** Both formats are unreliable in mail
 * clients (Outlook renders neither inline SVG nor an SVG data-URI), and the
 * reason not to is stronger than the rendering: mailing a QR code mails the
 * secret, to an inbox, in a message that is stored and forwarded. 2FA enrolment
 * belongs in an authenticated session.
 */
export function totpQr(totpURI: string, format: "svg" | "dataUri" = "svg"): string {
  if (!totpURI) throw new Error("@broberg/auth: totpQr() needs the totpURI from enrolment");
  const svg = renderSVG(totpURI);
  if (format === "svg") return svg;
  // Base64, so the result is safe in an src attribute with no further escaping.
  //
  // NO `Buffer`, NO `btoa`, NO `TextEncoder` — encoded by hand, and that is not
  // over-engineering. The first version was `Buffer.from(svg, "utf8")`, which
  // THROWS "Buffer is not defined" in a browser while the README claimed the
  // helper works there. The second version was `typeof btoa === "function" ?
  // btoa(...) : Buffer.from(...)` — still resting on one global being present.
  // A base64 encoder is twelve lines; depending on the runtime to supply one is
  // how this became a two-release mistake.
  //
  // btoa() would also be wrong on its own: it operates on latin-1, so any
  // non-ASCII byte is mangled. uqr emits ASCII today, which is exactly the kind
  // of fact that stops being true without anyone noticing.
  return `data:image/svg+xml;base64,${toBase64(utf8Bytes(svg))}`;
}

/** UTF-8 bytes, without TextEncoder. */
function utf8Bytes(str: string): number[] {
  const out: number[] = [];
  for (const ch of str) {
    let cp = ch.codePointAt(0)!;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return out;
}

/** RFC 4648 base64, without Buffer or btoa. */
function toBase64(bytes: number[]): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!, b1 = bytes[i + 1], b2 = bytes[i + 2];
    out += A[b0 >> 2]! + A[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)]!;
    out += b1 === undefined ? "==" : A[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)]! + (b2 === undefined ? "=" : A[b2 & 63]!);
  }
  return out;
}
