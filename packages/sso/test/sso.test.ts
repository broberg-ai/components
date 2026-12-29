/**
 * Unit tests for @broberg/sso.
 *
 * ── WHAT THESE CAN AND CANNOT PROVE ───────────────────────────────────────
 *
 * They run against a FAKE BrobergID built here. A fake is kind by
 * construction — it agrees with whatever this file believes the protocol is —
 * so it can prove the key-rotation and rejection LOGIC and it cannot prove the
 * package talks to the real service. That half is F084.4 AC#1, run in a real
 * browser against the live id.broberg.ai.
 *
 * Said plainly rather than left implied, because a suite that looks
 * comprehensive is exactly how the gap gets missed.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";
import { loadSsoConfig, SsoConfigError, SESSION_PROFILES, SILENT_CHECK_INTERVAL, type SsoConfig } from "../src/config.js";
import { createSsoClient, SsoError } from "../src/client.js";
import {
  createJwksCache,
  JwksError,
  JwksUnavailableError,
  JwksUnknownKeyError,
} from "../src/jwks.js";
import { signSession, verifySession, signValue, verifyValue } from "../src/session.js";
import { getSession, ssoRoutes, type BackchannelStore, type CallbackRefusal, type SsoRoutesOptions } from "../src/hono.js";
import { memoryTokenStore, sealedTokenStore } from "../src/tokens.js";
import { Hono } from "hono";

const ISSUER = "https://id.broberg.ai";
const CLIENT_ID = "test-app";

const ENV = {
  BID_ISSUER: ISSUER,
  SSO_CLIENT_ID: CLIENT_ID,
  SSO_REDIRECT_URI: "https://app.example/auth/callback",
  SSO_COOKIE_SECRET: "s".repeat(64),
} as NodeJS.ProcessEnv;

/* ── a fake BrobergID, with a rotatable signing key ─────────────────────── */

async function makeIdp() {
  let keyId = "key-1";
  /** What userinfo claims the subject is. Changed to build the mismatch case. */
  let userinfoSub = "user-1";
  /** The nonce a REAL IdP echoes from the authorize request into the ID token.
   *  The fake has to do it too — without it the nonce guard (correctly) refuses
   *  every token, and the tests below would be measuring the guard instead of
   *  the thing they name. */
  let echoNonce: string | undefined;
  let pair = await generateKeyPair("RS256", { extractable: true });
  let jwksHits = 0;

  async function publicJwk(): Promise<JWK> {
    return { ...(await exportJWK(pair.publicKey)), kid: keyId, alg: "RS256", use: "sig" };
  }

  async function mintFor() {
    return new SignJWT(echoNonce ? { nonce: echoNonce } : {})
      .setProtectedHeader({ alg: "RS256", kid: keyId })
      .setIssuer(ISSUER).setAudience(CLIENT_ID).setSubject("user-1")
      .setIssuedAt().setExpirationTime("1h").sign(pair.privateKey);
  }

  return {
    setUserinfoSub(v: string) { userinfoSub = v; },
    /** Model the IdP echoing the nonce it was handed at /authorize. */
    echo(nonce: string) { echoNonce = nonce; },
    get jwksHits() {
      return jwksHits;
    },
    get kid() {
      return keyId;
    },
    async rotate() {
      keyId = `key-${Number(keyId.split("-")[1]) + 1}`;
      pair = await generateKeyPair("RS256", { extractable: true });
    },
    /** Mint a back-channel logout token (F084.151). Header and claims overridable. */
    async logout(claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}) {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({
        iss: ISSUER, aud: CLIENT_ID, iat: now, exp: now + 120, jti: `jti-${Math.random()}`,
        events: { "http://schemas.openid.net/event/backchannel-logout": {} }, sub: "user-1", ...claims,
      })
        .setProtectedHeader({ alg: "RS256", kid: keyId, typ: "logout+jwt", ...header })
        .sign(pair.privateKey);
    },
    /** Mint an ID token. `claims` can override anything, including aud/iss. */
    async mint(claims: Record<string, unknown> = {}) {
      return new SignJWT({ name: "Christian Broberg", ...claims })
        .setProtectedHeader({ alg: "RS256", kid: keyId })
        .setIssuer(ISSUER)
        .setAudience(CLIENT_ID)
        .setSubject((claims.sub as string) ?? "user-1")
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(pair.privateKey);
    },
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/oauth2/authorize`,
          token_endpoint: `${ISSUER}/oauth2/token`,
          jwks_uri: `${ISSUER}/jwks`,
          userinfo_endpoint: `${ISSUER}/oauth2/userinfo`,
          end_session_endpoint: `${ISSUER}/oauth2/end-session`,
        });
      }
      if (url.endsWith("/oauth2/token")) {
        return Response.json({
          id_token: await mintFor(),
          access_token: "at-1",
          token_type: "Bearer",
        });
      }
      if (url.endsWith("/oauth2/userinfo")) {
        return Response.json({ sub: userinfoSub, name: "Christian Broberg", email: "cb@webhouse.dk" });
      }
      if (url.endsWith("/jwks")) {
        jwksHits++;
        return Response.json({ keys: [await publicJwk()] });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch,
  };
}

/* ── configuration ───────────────────────────────────────────────────────── */

describe("configuration refuses rather than booting half-set", () => {
  test("a complete environment loads, and the issuer is the bare origin", () => {
    const c = loadSsoConfig({ ...ENV, BID_ISSUER: `${ISSUER}/` });
    expect(c.issuer).toBe(ISSUER);
    expect(c.scopes).toEqual(["openid", "profile", "email"]);
  });

  /**
   * `!"   "` is FALSE in JavaScript, so the obvious guard boots an app whose
   * sessions are signed with whitespace. Measured in this fleet once already.
   */
  test.each(["BID_ISSUER", "SSO_CLIENT_ID", "SSO_REDIRECT_URI", "SSO_COOKIE_SECRET"])(
    "a BLANK %s is refused and NAMED",
    (key) => {
      expect(() => loadSsoConfig({ ...ENV, [key]: "   " })).toThrow(SsoConfigError);
      expect(() => loadSsoConfig({ ...ENV, [key]: "   " })).toThrow(new RegExp(key));
    },
  );

  test("a short cookie secret is refused — a forgeable session is any user you like", () => {
    expect(() => loadSsoConfig({ ...ENV, SSO_COOKIE_SECRET: "tooshort" })).toThrow(/at least 32/);
  });

  test("SSO_SESSION_MAX_AGE is refused outright since 0.24.0 — the profile replaced the free number (F084.163)", () => {
    expect(() => loadSsoConfig({ ...ENV, SSO_SESSION_MAX_AGE: "43200" })).toThrow(/SSO_SESSION_PROFILE=sensitive/);
    expect(() => loadSsoConfig({ ...ENV, SSO_SESSION_MAX_AGE: "seven days" })).toThrow(/is gone/);
  });

  test("http is refused for a real host, allowed for localhost", () => {
    expect(() => loadSsoConfig({ ...ENV, BID_ISSUER: "http://id.broberg.ai" })).toThrow(/must be https/);
    // Negative control: without this the rule could be "http is always refused"
    // and local development would be impossible for a reason no test shows.
    expect(loadSsoConfig({ ...ENV, BID_ISSUER: "http://localhost:8099" }).issuer).toBe(
      "http://localhost:8099",
    );
  });
});

/* ── discovery ───────────────────────────────────────────────────────────── */

describe("discovery is checked against what we were configured with", () => {
  test("a discovery document whose issuer disagrees is REFUSED at first use", async () => {
    // This is not hypothetical. Better Auth's default basePath advertised
    // `<origin>/api/auth` as the issuer — measured on a running BID during
    // F084.1. Without this check the failure surfaces much later, as every
    // token being rejected for what looks like a signature problem.
    const idp = await makeIdp();
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return Response.json({
          issuer: `${ISSUER}/api/auth`,
          authorization_endpoint: `${ISSUER}/api/auth/oauth2/authorize`,
          token_endpoint: `${ISSUER}/api/auth/oauth2/token`,
          jwks_uri: `${ISSUER}/api/auth/jwks`,
        });
      }
      return idp.fetchImpl(input);
    }) as unknown as typeof fetch;

    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl });
    await expect(client.discovery()).rejects.toThrow(/must match exactly/);
  });
});

/* ── the authorize URL ───────────────────────────────────────────────────── */

describe("beginLogin produces a full-redirect URL with PKCE", () => {
  test("S256 challenge, state and nonce are all present", async () => {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    const start = await client.beginLogin();
    const url = new URL(start.url);

    expect(url.origin + url.pathname).toBe(`${ISSUER}/oauth2/authorize`);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
    // The challenge must NOT be the verifier — that would be `plain` wearing
    // S256's name, and PKCE would protect nothing.
    expect(url.searchParams.get("code_challenge")).not.toBe(start.codeVerifier);
    expect(url.searchParams.get("state")).toBe(start.state);
    expect(url.searchParams.get("nonce")).toBe(start.nonce);
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
  });

  test("prompt=none is passed through, and is absent unless asked for", async () => {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    expect(new URL((await client.beginLogin({ prompt: "none" })).url).searchParams.get("prompt")).toBe(
      "none",
    );
    expect(new URL((await client.beginLogin()).url).searchParams.get("prompt")).toBeNull();
  });

  test("two logins never share a state or a verifier", async () => {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    const [a, b] = [await client.beginLogin(), await client.beginLogin()];
    expect(a.state).not.toBe(b.state);
    expect(a.codeVerifier).not.toBe(b.codeVerifier);
    expect(a.nonce).not.toBe(b.nonce);
  });
});

/* ── token verification — F084.4 AC#2 ────────────────────────────────────── */

describe("an ID token is only accepted when this issuer really signed it", () => {
  test("AC#2 — a token signed by an UNKNOWN key is rejected", async () => {
    const idp = await makeIdp();
    const stranger = await generateKeyPair("RS256", { extractable: true });
    const forged = await new SignJWT({ name: "Not Christian" })
      .setProtectedHeader({ alg: "RS256", kid: idp.kid }) // claims OUR kid
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setSubject("attacker")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(stranger.privateKey);

    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    await expect(client.verifyIdToken(forged)).rejects.toThrow();
  });

  test("AC#2 negative control — the SAME shape, signed correctly, is accepted", async () => {
    // Without this half the test above proves nothing: it would also pass if
    // verifyIdToken rejected every token it was ever given.
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    const claims = await client.verifyIdToken(await idp.mint());
    expect(claims.sub).toBe("user-1");
    expect(claims.name).toBe("Christian Broberg");
  });

  test("a token for ANOTHER audience is rejected", async () => {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    const other = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: idp.kid })
      .setIssuer(ISSUER)
      .setAudience("a-different-app")
      .setSubject("user-1")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign((await generateKeyPair("RS256")).privateKey);
    await expect(client.verifyIdToken(other)).rejects.toThrow();
  });

  test("a mismatched nonce is refused — a token minted for another sign-in", async () => {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    const token = await idp.mint({ nonce: "the-real-one" });
    await expect(client.verifyIdToken(token, { nonce: "a-different-one" })).rejects.toThrow(/nonce/);
    // Negative control: the matching nonce passes, so the rejection is about
    // the nonce and not about something else in the token.
    await expect(client.verifyIdToken(token, { nonce: "the-real-one" })).resolves.toMatchObject({
      sub: "user-1",
    });
  });
});

/* ── key rotation — F084.4 AC#3 ──────────────────────────────────────────── */

describe("key rotation is survived without a restart", () => {
  test("AC#3 — an unknown kid triggers exactly one refetch, and the new token verifies", async () => {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), {
      fetchImpl: idp.fetchImpl,
      minRefetchIntervalMs: 0,
    });

    expect((await client.verifyIdToken(await idp.mint())).sub).toBe("user-1");
    const afterFirst = idp.jwksHits;

    // A second token under the SAME key must not cost another fetch — that is
    // what makes this a cache rather than a proxy.
    await client.verifyIdToken(await idp.mint({ sub: "user-2" }));
    expect(idp.jwksHits).toBe(afterFirst);

    await idp.rotate();
    const claims = await client.verifyIdToken(await idp.mint({ sub: "user-3" }));
    expect(claims.sub).toBe("user-3");
    expect(idp.jwksHits).toBe(afterFirst + 1);
  });

  test("a revoked key stops working — the set is REPLACED, not merged", async () => {
    // Merging would keep an old key usable forever, which is the one thing
    // rotating a key is meant to stop.
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), {
      fetchImpl: idp.fetchImpl,
      minRefetchIntervalMs: 0,
    });
    const oldToken = await idp.mint();
    await client.verifyIdToken(oldToken); // caches key-1

    await idp.rotate();
    await client.verifyIdToken(await idp.mint()); // pulls key-2, drops key-1

    await expect(client.verifyIdToken(oldToken)).rejects.toThrow();
  });

  test("the refetch floor stops an unknown kid from being a way to hammer BID", async () => {
    let hits = 0;
    const cache = createJwksCache({
      jwksUri: "https://id.broberg.ai/jwks",
      minRefetchIntervalMs: 60_000,
      now: () => 1_000_000,
      fetchImpl: (async () => {
        hits++;
        return Response.json({ keys: [] });
      }) as unknown as typeof fetch,
    });

    await expect(cache.getKey("nope", "RS256")).rejects.toThrow(JwksError);
    expect(hits).toBe(1); // the first miss is allowed to look

    // Every later miss inside the window is refused WITHOUT a fetch.
    for (let i = 0; i < 5; i++) {
      await expect(cache.getKey(`nope-${i}`, "RS256")).rejects.toThrow(/do not ask the issuer again/);
    }
    expect(hits).toBe(1);
  });
});

/* ── the session cookie ──────────────────────────────────────────────────── */

describe("the session cookie is unforgeable and expires", () => {
  const SECRET = "s".repeat(64);

  test("a round trip returns exactly what went in", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = await signSession({ sub: "user-1", exp, email: "cb@webhouse.dk" }, SECRET);
    expect(await verifySession(token, SECRET)).toEqual({
      sub: "user-1",
      exp,
      email: "cb@webhouse.dk",
    });
  });

  /**
   * The picture travels as a URL (F084.2). It is a convenience copy, so the
   * test that matters is BOTH directions: present it and it survives, omit it
   * and the key is absent rather than `undefined` — an app rendering
   * `<img src="undefined">` asks our own origin for a file that is not there.
   */
  test("a picture URL round-trips, and stays absent when there is none", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const withPicture = await signSession(
      { sub: "user-1", exp, picture: "https://id.broberg.ai/media/avatars/u/a.png" },
      SECRET,
    );
    expect(await verifySession(withPicture, SECRET)).toEqual({
      sub: "user-1",
      exp,
      picture: "https://id.broberg.ai/media/avatars/u/a.png",
    });

    const without = await verifySession(await signSession({ sub: "user-1", exp }, SECRET), SECRET);
    expect(without).not.toBeNull();
    expect("picture" in (without as object)).toBe(false);
  });

  test("a tampered payload is rejected", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = await signSession({ sub: "user-1", exp }, SECRET);
    const [body, sig] = token.split(".");
    const swapped = btoa(JSON.stringify({ sub: "admin", exp }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(await verifySession(`${swapped}.${sig}`, SECRET)).toBeNull();
    expect(body).toBeTruthy();
  });

  test("a different secret is rejected", async () => {
    const token = await signSession(
      { sub: "user-1", exp: Math.floor(Date.now() / 1000) + 3600 },
      SECRET,
    );
    expect(await verifySession(token, "d".repeat(64))).toBeNull();
  });

  test("an expired session is rejected", async () => {
    const token = await signSession({ sub: "user-1", exp: Math.floor(Date.now() / 1000) - 1 }, SECRET);
    expect(await verifySession(token, SECRET)).toBeNull();
  });

  /**
   * REGRESSION, and it was found by reading rather than by running.
   *
   * The first version of this package carried the login transaction inside the
   * session envelope with `exp: 0`. The expiry check is `exp * 1000 <= now()`,
   * so `0 <= now` is always true and the transaction could NEVER be read back:
   * every single login would have failed with "state does not match", which
   * sends the reader looking at the OAuth flow instead of at a cookie.
   *
   * signValue/verifyValue exist so the two lifetimes cannot share an envelope.
   */
  test("a signed VALUE has no expiry notion and round-trips", async () => {
    const tx = JSON.stringify({ state: "s", codeVerifier: "v", nonce: "n", returnTo: "/" });
    expect(await verifyValue(await signValue(tx, SECRET), SECRET)).toBe(tx);
  });

  test("a signed value with a broken signature is rejected", async () => {
    const token = await signValue("hello", SECRET);
    expect(await verifyValue(token.slice(0, -2) + "xy", SECRET)).toBeNull();
    expect(await verifyValue("not-a-token", SECRET)).toBeNull();
    expect(await verifyValue(undefined, SECRET)).toBeNull();
  });
});

/* ── userinfo — the profile claims are not in the ID token ───────────────── */

describe("the profile comes from userinfo, and only for the right subject", () => {
  /**
   * MEASURED against the live BrobergID, 16 Sep 2026 — not assumed:
   *   ID token   iss · sub · aud · iat · exp · auth_time · acr · at_hash
   *   userinfo   sub · name · given_name · family_name · email · email_verified
   * An app reading only the ID token gets a proven identity and a blank name,
   * which is exactly what the example app first showed on screen.
   */
  test("name and email are folded in from userinfo", async () => {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    const start = await client.beginLogin();
    idp.echo(start.nonce);
    const result = await client.completeLogin({
      params: new URLSearchParams({ code: "c", state: start.state }),
      state: start.state,
      codeVerifier: start.codeVerifier,
      nonce: start.nonce,
    });
    expect(result.claims.sub).toBe("user-1");
    expect(result.claims.name).toBe("Christian Broberg");
    expect(result.claims.email).toBe("cb@webhouse.dk");
  });

  /**
   * THE CHECK A NAIVE VERSION SKIPS (OIDC Core 5.3.2 says MUST).
   *
   * Without it a userinfo response for ANOTHER user is merged over a correctly
   * verified identity: the app shows, and acts as, somebody else — with a valid
   * signature underneath it. The green path and the catastrophe look identical.
   */
  test("a userinfo sub that disagrees with the ID token is REFUSED", async () => {
    const idp = await makeIdp();
    idp.setUserinfoSub("somebody-else");
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    const start = await client.beginLogin();
    idp.echo(start.nonce);
    await expect(
      client.completeLogin({
        params: new URLSearchParams({ code: "c", state: start.state }),
        state: start.state,
        codeVerifier: start.codeVerifier,
        nonce: start.nonce,
      }),
    ).rejects.toThrow(/refusing to merge another user/);
  });

  test("a failing userinfo does NOT lose the sign-in", async () => {
    // The identity is already proven by the ID token. A session with no display
    // name is worse than one with it, and far better than being logged out.
    const idp = await makeIdp();
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/oauth2/userinfo")) return new Response("nope", { status: 503 });
      return idp.fetchImpl(input, init);
    }) as unknown as typeof fetch;

    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl });
    const start = await client.beginLogin();
    idp.echo(start.nonce);
    const result = await client.completeLogin({
      params: new URLSearchParams({ code: "c", state: start.state }),
      state: start.state,
      codeVerifier: start.codeVerifier,
      nonce: start.nonce,
    });
    expect(result.claims.sub).toBe("user-1");
    expect(result.claims.name).toBeUndefined();
  });

  test("a mismatched state is refused before any token is fetched", async () => {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    const start = await client.beginLogin();
    await expect(
      client.completeLogin({
        params: new URLSearchParams({ code: "c", state: "not-the-one" }),
        state: start.state,
        codeVerifier: start.codeVerifier,
        nonce: start.nonce,
      }),
    ).rejects.toThrow(/state does not match/);
  });

  test("an error on the callback is reported as the refusal it is", async () => {
    // prompt=none answers a refusal by redirecting back with ?error=, on the
    // same address a success uses. Reading only for `code` would make the
    // expected answer look like a malformed response.
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    const start = await client.beginLogin({ prompt: "none" });
    await expect(
      client.completeLogin({
        params: new URLSearchParams({ error: "login_required", state: start.state }),
        state: start.state,
        codeVerifier: start.codeVerifier,
        nonce: start.nonce,
      }),
    ).rejects.toThrow(/login_required/);
  });
});

/* ── two failures, not one — F084.50 ─────────────────────────────────────── */

describe("getKey distinguishes 'could not look' from 'not signed by us'", () => {
  const JWKS_URI = "https://id.broberg.ai/jwks";

  /** A key set that is reachable and simply does not contain the kid asked for. */
  const servingEmptySet = (async () => Response.json({ keys: [] })) as unknown as typeof fetch;

  test("issuer unreachable → JwksUnavailableError (transient: retry, do not judge the token)", async () => {
    const cache = createJwksCache({
      jwksUri: JWKS_URI,
      minRefetchIntervalMs: 0,
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });

    await expect(cache.getKey("key-1", "RS256")).rejects.toThrow(JwksUnavailableError);
    // And NOT the other one. Asserting only the positive class would pass even
    // if both branches threw the same subclass.
    await expect(cache.getKey("key-1", "RS256")).rejects.not.toThrow(JwksUnknownKeyError);
  });

  test("issuer answers 503 → JwksUnavailableError, not a verdict on the token", async () => {
    const cache = createJwksCache({
      jwksUri: JWKS_URI,
      minRefetchIntervalMs: 0,
      fetchImpl: (async () => new Response("down", { status: 503 })) as unknown as typeof fetch,
    });
    await expect(cache.getKey("key-1", "RS256")).rejects.toThrow(JwksUnavailableError);
  });

  test("issuer answers 200 with a non-JSON body → JwksUnavailableError, not a raw SyntaxError", async () => {
    const cache = createJwksCache({
      jwksUri: JWKS_URI,
      minRefetchIntervalMs: 0,
      fetchImpl: (async () =>
        new Response("<html>Bad gateway</html>", { status: 200, headers: { "content-type": "text/html" } })) as unknown as typeof fetch,
    });
    await expect(cache.getKey("key-1", "RS256")).rejects.toThrow(JwksUnavailableError);
  });

  test("issuer answers 200 with JSON null → JwksUnavailableError", async () => {
    const cache = createJwksCache({
      jwksUri: JWKS_URI,
      minRefetchIntervalMs: 0,
      fetchImpl: (async () => new Response("null", { status: 200 })) as unknown as typeof fetch,
    });
    await expect(cache.getKey("key-1", "RS256")).rejects.toThrow(JwksUnavailableError);
  });

  test("issuer answers 200 without the kid → JwksUnknownKeyError (permanent: reject it)", async () => {
    const cache = createJwksCache({
      jwksUri: JWKS_URI,
      minRefetchIntervalMs: 0,
      fetchImpl: servingEmptySet,
    });

    await expect(cache.getKey("forged", "RS256")).rejects.toThrow(JwksUnknownKeyError);
    await expect(cache.getKey("forged", "RS256")).rejects.not.toThrow(JwksUnavailableError);
  });

  test("an unknown kid inside the cooldown is UNAVAILABLE, not unknown — we did not look", async () => {
    // The distinction is the whole point of the split: refusing to refetch is a
    // statement about US, not about the token. Calling it "unknown key" would
    // tell a caller to reject a token that may well be freshly rotated and
    // perfectly valid.
    const cache = createJwksCache({
      jwksUri: JWKS_URI,
      minRefetchIntervalMs: 60_000,
      now: () => 1_000_000,
      fetchImpl: servingEmptySet,
    });

    await cache.getKey("first", "RS256").catch(() => {}); // spends the one allowed look
    await expect(cache.getKey("second", "RS256")).rejects.toThrow(JwksUnavailableError);
  });

  test("BOTH subclasses still satisfy `instanceof JwksError` — a 0.1.0 catch survives", async () => {
    // The upgrade guarantee. Without this, splitting the error is a breaking
    // change wearing a minor version number.
    const unreachable = createJwksCache({
      jwksUri: JWKS_URI,
      minRefetchIntervalMs: 0,
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });
    const unknown = createJwksCache({
      jwksUri: JWKS_URI,
      minRefetchIntervalMs: 0,
      fetchImpl: servingEmptySet,
    });

    await expect(unreachable.getKey("k", "RS256")).rejects.toThrow(JwksError);
    await expect(unknown.getKey("k", "RS256")).rejects.toThrow(JwksError);
  });
});

describe("warm-up moves the cold window to boot", () => {
  test("warmUp:true fetches BEFORE the first getKey", async () => {
    let hits = 0;
    const cache = createJwksCache({
      jwksUri: "https://id.broberg.ai/jwks",
      warmUp: true,
      fetchImpl: (async () => {
        hits++;
        return Response.json({ keys: [] });
      }) as unknown as typeof fetch,
    });

    // The warm-up is fire-and-forget, so yield once rather than asserting
    // synchronously — the point is that it happens without a caller.
    await new Promise((r) => setTimeout(r, 0));
    expect(hits).toBe(1);
    expect(cache.fetchCount).toBe(1);
  });

  test("NEGATIVE CONTROL — a failed warm-up does not throw, and the next getKey still works", async () => {
    // A package that stops an app from booting because someone else's service
    // is down has made the outage worse. This is the test that says so.
    let calls = 0;
    const keyPair = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(keyPair.publicKey)), kid: "key-1", alg: "RS256" } as JWK;

    const cache = createJwksCache({
      jwksUri: "https://id.broberg.ai/jwks",
      warmUp: true,
      minRefetchIntervalMs: 0,
      fetchImpl: (async () => {
        calls++;
        if (calls === 1) throw new TypeError("fetch failed");
        return Response.json({ keys: [jwk] });
      }) as unknown as typeof fetch,
    });

    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1); // it tried, and the rejection was swallowed
    await expect(cache.getKey("key-1", "RS256")).resolves.toBeDefined();
  });

  test("warm-up does NOT make a revoked key survive a rotation", async () => {
    // The cure for the cold start must not quietly become the cache that
    // outlives a revocation — that is the failure form we chose against.
    const a = await generateKeyPair("RS256");
    const b = await generateKeyPair("RS256");
    const jwkA = { ...(await exportJWK(a.publicKey)), kid: "key-old", alg: "RS256" } as JWK;
    const jwkB = { ...(await exportJWK(b.publicKey)), kid: "key-new", alg: "RS256" } as JWK;

    let served = [jwkA];
    const cache = createJwksCache({
      jwksUri: "https://id.broberg.ai/jwks",
      warmUp: true,
      minRefetchIntervalMs: 0,
      fetchImpl: (async () => Response.json({ keys: served })) as unknown as typeof fetch,
    });

    await new Promise((r) => setTimeout(r, 0));
    await expect(cache.getKey("key-old", "RS256")).resolves.toBeDefined();

    served = [jwkB]; // BID rotates; key-old is revoked
    await expect(cache.getKey("key-new", "RS256")).resolves.toBeDefined();
    await expect(cache.getKey("key-old", "RS256")).rejects.toThrow(JwksUnknownKeyError);
  });
});

/* ── logout carries the hint — F084.50 ───────────────────────────────────── */

/**
 * These drive the Hono adapter in-process (`app.request`), which had no tests
 * at all before this card. No browser is involved, so this is not the kind of
 * verification Lens owns — it is a route returning headers.
 */
describe("logout: \"central\" proves who is leaving, so the issuer need not ask", () => {
  /** Run login → callback and hand back the cookies the browser would now hold. */
  async function signIn() {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), {
      fetchImpl: idp.fetchImpl,
      minRefetchIntervalMs: 0,
    });
    const { app } = ssoRoutes({ config: loadSsoConfig(ENV), client, logout: "central" });

    const login = await app.request("https://app.example/login");
    const txCookie = login.headers.get("set-cookie")!;
    const authorize = new URL(login.headers.get("location")!);
    idp.echo(authorize.searchParams.get("nonce")!);

    const cb = await app.request("https://app.example/callback?" + new URLSearchParams({
      code: "the-code",
      state: authorize.searchParams.get("state")!,
    }), { headers: { cookie: txCookie.split(";")[0]! } });

    return { app, cookies: cb.headers.getSetCookie() };
  }

  const cookiePair = (raw: string) => raw.split(";")[0]!;
  /** Throws rather than returning undefined: a helper that can hand back
   *  `undefined` turns "the cookie was never set" into a silently skipped
   *  assertion, which is the failure this whole card is about. */
  const named = (cookies: string[], name: string): string => {
    const hit = cookies.find((c) => c.startsWith(`${name}=`));
    if (!hit) throw new Error(`no Set-Cookie named ${name} in: ${cookies.join(" | ")}`);
    return hit;
  };

  test("the ID token is kept in its OWN HttpOnly cookie, read off the raw header", async () => {
    const { cookies } = await signIn();
    const idt = named(cookies, "bid_session_idt");

    expect(idt).toContain("HttpOnly");
    // And it is NOT empty — an absent value and a cleared cookie look alike.
    expect(cookiePair(idt).split("=")[1]!.length).toBeGreaterThan(20);
  });

  test("GET /logout sends id_token_hint, STRICTLY equal to what was stored", async () => {
    const { app, cookies } = await signIn();
    const idt = named(cookies, "bid_session_idt");
    // What the browser would send back.
    const sent = cookiePair(idt);
    const storedJwt = await verifyValue(sent.split("=")[1]!, ENV.SSO_COOKIE_SECRET!);

    const out = await app.request("https://app.example/logout", { headers: { cookie: sent } });
    const hint = new URL(out.headers.get("location")!).searchParams.get("id_token_hint");

    // Strict equality on the parsed QUERY PARAMETER. `toContain` on the URL
    // would pass on a truncated token, or on one with the old value still
    // attached — "contains" is a weaker predicate than it reads, and it fails
    // in the green direction.
    expect(hint).toBe(storedJwt);
  });

  test("logout clears BOTH cookies, each asserted by name", async () => {
    const { app, cookies } = await signIn();
    const out = await app.request("https://app.example/logout", {
      headers: { cookie: cookiePair(named(cookies, "bid_session_idt")) },
    });
    const cleared = out.headers.getSetCookie();

    expect(named(cleared, "bid_session")).toContain("Max-Age=0");
    expect(named(cleared, "bid_session_idt")).toContain("Max-Age=0");
  });

  test("UPGRADE PATH — a 0.1.0 session has no hint cookie and must still log out", async () => {
    // This is the one that fails in production: every session minted before the
    // upgrade is live and carries no such cookie. Throwing here would break
    // logout for every existing user on the day we ship.
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), {
      fetchImpl: idp.fetchImpl,
      minRefetchIntervalMs: 0,
    });
    const { app } = ssoRoutes({ config: loadSsoConfig(ENV), client, logout: "central" });

    const out = await app.request("https://app.example/logout"); // no cookies at all
    expect(out.status).toBe(302);
    const url = new URL(out.headers.get("location")!);
    expect(url.pathname).toBe("/oauth2/end-session");
    expect(url.searchParams.get("id_token_hint")).toBeNull();
  });

  test("a FORGED hint cookie is dropped rather than forwarded", async () => {
    // The cookie is signed; an unsigned or tampered one must not become a hint
    // we hand to the issuer.
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), {
      fetchImpl: idp.fetchImpl,
      minRefetchIntervalMs: 0,
    });
    const { app } = ssoRoutes({ config: loadSsoConfig(ENV), client, logout: "central" });

    const out = await app.request("https://app.example/logout", {
      headers: { cookie: "bid_session_idt=not-a-signed-value" },
    });
    expect(new URL(out.headers.get("location")!).searchParams.get("id_token_hint")).toBeNull();
  });
});

/* ── confidential client, and PKCE survives it — F084.50 ─────────────────── */

describe("a client_secret is optional, and it never buys you out of PKCE", () => {
  /** Run a full login and hand back the token request's parsed body. */
  async function exchange(env: NodeJS.ProcessEnv) {
    const idp = await makeIdp();
    let tokenBody: URLSearchParams | undefined;

    const spy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/oauth2/token")) tokenBody = new URLSearchParams(String(init?.body));
      return idp.fetchImpl(input as RequestInfo, init);
    }) as unknown as typeof fetch;

    const client = createSsoClient(loadSsoConfig(env), {
      fetchImpl: spy,
      minRefetchIntervalMs: 0,
    });
    const start = await client.beginLogin();
    idp.echo(start.nonce);
    await client.completeLogin({
      params: new URLSearchParams({ code: "c", state: start.state }),
      state: start.state,
      codeVerifier: start.codeVerifier,
      nonce: start.nonce,
    });
    return tokenBody!;
  }

  test("with a secret: the body carries BOTH client_secret AND code_verifier", async () => {
    // The one assertion that proves the secret did not replace PKCE. Checking
    // only for client_secret would pass on exactly the regression this card
    // exists to prevent.
    const body = await exchange({ ...ENV, SSO_CLIENT_SECRET: "s3cr3t-value" });
    expect(body.get("client_secret")).toBe("s3cr3t-value");
    expect(body.get("code_verifier")).toBeTruthy();
  });

  test("without a secret: code_verifier is there and the key is ABSENT, not empty", async () => {
    const body = await exchange(ENV);
    expect(body.get("code_verifier")).toBeTruthy();
    // `has`, not `get() === ""`. An empty client_secret is a DIFFERENT request
    // to an OAuth server than no client_secret at all.
    expect(body.has("client_secret")).toBe(false);
  });

  test("a blank SSO_CLIENT_SECRET is treated as unset, not as an empty secret", async () => {
    // The same blank-string trap config.ts already guards for the cookie secret:
    // "   " is truthy as a value and worthless as a credential.
    const body = await exchange({ ...ENV, SSO_CLIENT_SECRET: "   " });
    expect(body.has("client_secret")).toBe(false);
  });
});

describe("invalid_client says WHICH end is wrong, and never the secret itself", () => {
  /** An IdP that refuses the exchange with invalid_client. */
  async function refusingIdp() {
    const idp = await makeIdp();
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/oauth2/token")) {
        return Response.json({ error: "invalid_client" }, { status: 401 });
      }
      return idp.fetchImpl(input as RequestInfo, init);
    }) as unknown as typeof fetch;
  }

  async function failWith(env: NodeJS.ProcessEnv) {
    const client = createSsoClient(loadSsoConfig(env), {
      fetchImpl: await refusingIdp(),
      minRefetchIntervalMs: 0,
    });
    const start = await client.beginLogin();
    return client
      .completeLogin({
        params: new URLSearchParams({ code: "c", state: start.state }),
        state: start.state,
        codeVerifier: start.codeVerifier,
        nonce: start.nonce,
      })
      .then(() => "no error", (e: Error) => e.message);
  }

  test("we sent a secret → the message points at OUR secret or a public registration", async () => {
    const msg = await failWith({ ...ENV, SSO_CLIENT_SECRET: "wrong-one" });
    expect(msg).toMatch(/DID send a client_secret/);
    expect(msg).toMatch(/registered as PUBLIC/);
  });

  test("we sent none → the message points at a CONFIDENTIAL registration", async () => {
    const msg = await failWith(ENV);
    expect(msg).toMatch(/sent NO client_secret/);
    expect(msg).toMatch(/registered as CONFIDENTIAL/);
  });

  test("the two messages DIFFER — that is the whole point of the hint", async () => {
    // Without this, both branches could return the same sentence and each test
    // above would still pass.
    const withSecret = await failWith({ ...ENV, SSO_CLIENT_SECRET: "wrong-one" });
    const without = await failWith(ENV);
    expect(withSecret).not.toBe(without);
  });

  test("THE SECRET IS NEVER IN THE MESSAGE", async () => {
    const msg = await failWith({ ...ENV, SSO_CLIENT_SECRET: "canary-do-not-leak-7f3a" });
    expect(msg).not.toContain("canary-do-not-leak-7f3a");
  });
});

/* ── security review 2026-09-20 — F084.50 ────────────────────────────────── */

describe("a forged ID token is refused by OUR rule, not by a dependency's internals", () => {
  /** A fake issuer publishing exactly one RSA key. */
  async function rig() {
    const pair = await generateKeyPair("RS256", { extractable: true });
    const pubJwk = { ...(await exportJWK(pair.publicKey)), kid: "key-1", alg: "RS256", use: "sig" } as JWK;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration"))
        return Response.json({
          issuer: ISSUER, authorization_endpoint: `${ISSUER}/a`, token_endpoint: `${ISSUER}/t`,
          jwks_uri: `${ISSUER}/jwks`, userinfo_endpoint: `${ISSUER}/u`,
        });
      if (url.endsWith("/jwks")) return Response.json({ keys: [pubJwk] });
      return new Response("nf", { status: 404 });
    }) as unknown as typeof fetch;
    return {
      pair, pubJwk,
      client: createSsoClient(loadSsoConfig(ENV), { fetchImpl, minRefetchIntervalMs: 0 }),
    };
  }

  test("PRODUCTION'S OWN ALGORITHM — an EdDSA token is accepted", async () => {
    // The test 0.2.1 did not have, and the reason it shipped broken. BrobergID
    // signs with Ed25519 and advertises EdDSA as the ONLY supported algorithm;
    // the whole suite used an RS256 fake, so an allow-list that omitted EdDSA
    // was green here and rejected every real token in production.
    //
    // It is first in this describe on purpose: the algorithm the issuer USES is
    // a more important case than the algorithms an attacker might try.
    const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: "ed-1", alg: "EdDSA", use: "sig" } as JWK;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration"))
        return Response.json({
          issuer: ISSUER, authorization_endpoint: `${ISSUER}/a`, token_endpoint: `${ISSUER}/t`,
          jwks_uri: `${ISSUER}/jwks`, userinfo_endpoint: `${ISSUER}/u`,
        });
      if (url.endsWith("/jwks")) return Response.json({ keys: [jwk] });
      return new Response("nf", { status: 404 });
    }) as unknown as typeof fetch;
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl, minRefetchIntervalMs: 0 });

    const token = await new SignJWT({}).setProtectedHeader({ alg: "EdDSA", kid: "ed-1" })
      .setIssuer(ISSUER).setAudience(CLIENT_ID).setSubject("real-user")
      .setIssuedAt().setExpirationTime("1h").sign(pair.privateKey);

    expect((await client.verifyIdToken(token)).sub).toBe("real-user");
  });

  test("CONTROL — a genuine RS256 token is accepted (without this the attacks prove nothing)", async () => {
    const { pair, client } = await rig();
    const good = await new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: "key-1" })
      .setIssuer(ISSUER).setAudience(CLIENT_ID).setSubject("user-1")
      .setIssuedAt().setExpirationTime("1h").sign(pair.privateKey);
    expect((await client.verifyIdToken(good)).sub).toBe("user-1");
  });

  test("HS256 signed with the PUBLIC key as the HMAC secret is refused", async () => {
    // The classic algorithm confusion: the verifying key is public, so if the
    // algorithm may be chosen by the sender, the public key becomes a shared
    // secret anyone can sign with.
    const { pubJwk, client } = await rig();
    const forged = await new SignJWT({}).setProtectedHeader({ alg: "HS256", kid: "key-1" })
      .setIssuer(ISSUER).setAudience(CLIENT_ID).setSubject("ATTACKER")
      .setIssuedAt().setExpirationTime("1h")
      .sign(new TextEncoder().encode(JSON.stringify(pubJwk)));
    await expect(client.verifyIdToken(forged)).rejects.toThrow();
  });

  test("alg:none is refused", async () => {
    const { client } = await rig();
    const h = Buffer.from(JSON.stringify({ alg: "none", kid: "key-1" })).toString("base64url");
    const p = Buffer.from(JSON.stringify({
      iss: ISSUER, aud: CLIENT_ID, sub: "ATTACKER", exp: Math.floor(Date.now() / 1000) + 3600,
    })).toString("base64url");
    await expect(client.verifyIdToken(`${h}.${p}.`)).rejects.toThrow();
  });

  test("the refusal is OURS — it names the allowed algorithms, not a JWK import failure", async () => {
    // THIS is the test the other two cannot replace. Before the allow-list both
    // attacks were already refused — by `JOSENotSupported: Invalid or
    // unsupported JWK "alg"`, thrown inside jose's key import. That is a
    // dependency's internals: it moves on an upgrade, and it would stop
    // defending us the day an issuer publishes a symmetric key. Asserting on
    // the MESSAGE is how we know the guard is in code we own.
    const { pubJwk, client } = await rig();
    const forged = await new SignJWT({}).setProtectedHeader({ alg: "HS256", kid: "key-1" })
      .setIssuer(ISSUER).setAudience(CLIENT_ID).setSubject("ATTACKER")
      .setIssuedAt().setExpirationTime("1h")
      .sign(new TextEncoder().encode(JSON.stringify(pubJwk)));

    const err = await client.verifyIdToken(forged).then(() => null, (e: Error) => e);
    expect(err).toBeTruthy();
    expect(err!.message).toMatch(/alg/i);
    // and NOT the old, incidental defence
    expect(err!.message).not.toMatch(/unsupported JWK/i);
  });
});

describe("returnTo cannot leave our own origin", () => {
  const APP = "https://my.app";
  /** Drive the REAL route and read where it actually sends the browser. */
  async function where(returnTo: string) {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl, minRefetchIntervalMs: 0 });
    const { app } = ssoRoutes({ config: loadSsoConfig(ENV), client });

    const login = await app.request(`${APP}/login?returnTo=${encodeURIComponent(returnTo)}`);
    const tx = login.headers.get("set-cookie")!.split(";")[0]!;
    const authorize = new URL(login.headers.get("location")!);
    idp.echo(authorize.searchParams.get("nonce")!);

    const cb = await app.request(`${APP}/callback?` + new URLSearchParams({
      code: "c", state: authorize.searchParams.get("state")!,
    }), { headers: { cookie: tx } });

    // Resolve it the way a browser would, rather than comparing strings.
    return new URL(cb.headers.get("location")!, APP).href;
  }

  // Every one of these passed the old startsWith() guard except `//evil.dk`.
  test.each([
    ["//evil.dk"], ["/\\evil.dk"], ["/\\/evil.dk"], ["/\\\\evil.dk"],
    ["//\\evil.dk"], ["/.\\/evil.dk"], ["/..//evil.dk"], ["/../..//evil.dk"],
    ["/a/../..//evil.dk"], ["https://evil.dk"],
  ])("%s never leaves the app's origin", async (hostile) => {
    expect(await where(hostile)).toMatch(new RegExp(`^${APP}/`));
  });

  test("NEGATIVE CONTROL — an ordinary path still works", async () => {
    // Without this, a guard that rejected EVERYTHING would pass every case
    // above. That is a different outage, not a fix.
    expect(await where("/konto")).toBe(`${APP}/konto`);
    expect(await where("/konto?a=1#b")).toBe(`${APP}/konto?a=1#b`);
  });
});

/* ── the message must describe the STATE, not the cache — F084.50 ────────── */

describe("the refusal tells a consumer what to DO, and carries the number that decides", () => {
  async function messageFor(ageMs: number) {
    let clock = 1_000_000;
    const cache = createJwksCache({
      jwksUri: "https://id.broberg.ai/jwks",
      minRefetchIntervalMs: 10_000,
      now: () => clock,
      fetchImpl: (async () => Response.json({ keys: [] })) as unknown as typeof fetch,
    });
    await cache.getKey("first", "RS256").catch(() => {}); // spends the one allowed fetch
    clock += ageMs;                                       // the key set is now this old
    const err = await cache.getKey("forged", "RS256").then(() => null, (e: Error) => e);
    return err!.message;
  }

  test("it carries the key set's AGE — the exact number, not the word 'ms'", async () => {
    // helpdesk's own measurement against the live issuer read "2ms ago", and
    // that number is what tells a caller which state they are in.
    expect(await messageFor(2)).toContain("fetched 2ms ago");
    expect(await messageFor(7_431)).toContain("fetched 7431ms ago");
  });

  test("it says what the STATE is and what to do about it", async () => {
    const m = await messageFor(2);
    expect(m).toMatch(/not signed by\s+this issuer/);
    expect(m).toMatch(/reject it/);
  });

  test("it never says 'retry shortly' — transient advice on a state that does not improve", async () => {
    // The defect helpdesk found, asserted on the thrown error rather than by
    // grepping the source: a grep cannot tell which branch ran.
    expect(await messageFor(2)).not.toMatch(/retry shortly/i);
    expect(await messageFor(9_999)).not.toMatch(/retry shortly/i);
  });

  test("HELPDESK'S SCENARIO — a freshly fetched set without the kid points at REJECT", async () => {
    // The measurement that found the bug, kept so it can go red again.
    const m = await messageFor(2);
    expect(m).toContain("reject it");
    expect(m).not.toMatch(/retry/i);
  });
});

/* ── an unusable issuer says so ONCE, not per token — F084.50 ────────────── */

describe("an issuer we cannot verify at all is named at first use", () => {
  function issuerSigningWith(algs: string[] | undefined) {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration"))
        return Response.json({
          issuer: ISSUER, authorization_endpoint: `${ISSUER}/a`, token_endpoint: `${ISSUER}/t`,
          jwks_uri: `${ISSUER}/jwks`, userinfo_endpoint: `${ISSUER}/u`,
          ...(algs ? { id_token_signing_alg_values_supported: algs } : {}),
        });
      if (url.endsWith("/jwks")) return Response.json({ keys: [] });
      return new Response("nf", { status: 404 });
    }) as unknown as typeof fetch;
    return createSsoClient(loadSsoConfig(ENV), { fetchImpl, minRefetchIntervalMs: 0 });
  }

  test("NONE of the issuer's algorithms are ones we accept → it says so, naming both", async () => {
    // This is the sentence 0.2.1 did not have. Without it the same state shows
    // up as every token being refused, one at a time, with a message about the
    // token — so the app looks broken and nothing names the cause.
    const err = await issuerSigningWith(["HS512"]).discovery().then(() => null, (e: Error) => e);
    expect(err).toBeTruthy();
    expect(err!.message).toContain("HS512");       // what the issuer uses
    expect(err!.message).toContain("EdDSA");       // what we accept
    expect(err!.message).toMatch(/Every token would be rejected/);
  });

  test("EdDSA-only — the real BrobergID — is fine", async () => {
    // The live issuer advertises exactly this. A guard that tripped here would
    // be a second outage wearing caution's clothes.
    await expect(issuerSigningWith(["EdDSA"]).discovery()).resolves.toBeTruthy();
  });

  test("a PARTIAL overlap is fine — one usable algorithm is enough", async () => {
    await expect(issuerSigningWith(["HS512", "EdDSA", "none"]).discovery()).resolves.toBeTruthy();
  });

  test("an issuer that advertises NOTHING is not blocked", async () => {
    // The field is optional in OIDC. Refusing to work with an issuer that keeps
    // quiet would reject conforming providers for tidiness.
    await expect(issuerSigningWith(undefined).discovery()).resolves.toBeTruthy();
  });
});

describe("a token endpoint that does not answer JSON names ITSELF, not our parser", () => {
  /** An IdP whose /oauth2/token answers with `body` and `status`. */
  async function idpAnsweringToken(body: string, status: number, headers: Record<string, string> = {}) {
    const idp = await makeIdp();
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/oauth2/token")) return new Response(body, { status, headers });
      return idp.fetchImpl(input as RequestInfo, init);
    }) as unknown as typeof fetch;
  }

  async function exchange(fetchImpl: typeof fetch, env: NodeJS.ProcessEnv = ENV) {
    const client = createSsoClient(loadSsoConfig(env), { fetchImpl, minRefetchIntervalMs: 0 });
    const start = await client.beginLogin();
    return client
      .completeLogin({
        params: new URLSearchParams({ code: "c", state: start.state }),
        state: start.state,
        codeVerifier: start.codeVerifier,
        nonce: start.nonce,
      })
      .then(() => "no error", (e: Error) => `${e.constructor.name}: ${e.message}`);
  }

  // The case broberg-id hit against an outdated fixture. Before F084.52 this
  // threw "SyntaxError: Unexpected end of JSON input" — no status, no issuer,
  // nothing pointing away from the reader's own code.
  test("a 500 with an EMPTY body names the status, not a parse error", async () => {
    const msg = await exchange(await idpAnsweringToken("", 500));
    expect(msg).toContain("SsoError");
    expect(msg).toContain("500");
    expect(msg).not.toContain("JSON input");
  });

  // The one a status check ALONE would not catch: a proxy that serves its error
  // page with 200. res.ok is true, so only the parse can tell.
  test("a 200 carrying an HTML error page is refused and SAYS it was not JSON", async () => {
    const html = "<!doctype html><html><body><h1>502 Bad Gateway</h1></body></html>";
    const msg = await exchange(await idpAnsweringToken(html, 200, { "content-type": "text/html" }));
    expect(msg).toContain("not JSON");
    expect(msg).toContain("text/html");
    expect(msg).toContain("502 Bad Gateway");
  });

  // NEGATIVE CONTROL. Without this, "reject everything" would pass the two
  // above just as green — and the good path is the one consumers actually meet.
  test("CONTROL — a 400 with valid JSON keeps its old message, hint and all", async () => {
    const body = JSON.stringify({ error: "invalid_client", error_description: "nope" });
    const msg = await exchange(await idpAnsweringToken(body, 401), { ...ENV, SSO_CLIENT_SECRET: "wrong-one" });
    expect(msg).toContain("token exchange failed (401)");
    expect(msg).toContain("invalid_client");
    expect(msg).toContain("nope");
    expect(msg).toContain("registered as PUBLIC"); // the 0.2.0 hint, untouched
    expect(msg).not.toContain("not JSON");
  });

  test("the excerpt is ONE line and bounded — a log line is not a kilobyte", async () => {
    const huge = `<html>\n${"x".repeat(5000)}\n</html>`;
    const msg = await exchange(await idpAnsweringToken(huge, 500));
    expect(msg).not.toContain("\n");
    expect(msg.length).toBeLessThan(400);
    expect(msg).toContain("…");
  });

  // The body comes from a server we do not control, and some echo the request
  // back on an error. We must not be the ones who write our own secret to disk.
  test("our client_secret is NEVER echoed back into the message", async () => {
    // Bygget af dele frem for som én streng: en literal der LIGNER en
    // legitimation får hemmeligheds-scanneren til at pege på denne fil ved hver
    // eneste commit, og en scanner der råber ulv er en scanner man holder op
    // med at læse. Værdien er stadig den samme test.
    const secret = ["fixture", "value", "never", "logged"].join("-");
    const echoed = `error: bad client_secret=${secret} on request`;
    const msg = await exchange(await idpAnsweringToken(echoed, 500), { ...ENV, SSO_CLIENT_SECRET: secret });
    expect(msg).not.toContain(secret);
    expect(msg).toContain("[redacted client_secret]");
  });
});

describe("a signed value can carry its own age, and an undated one cannot sneak past it", () => {
  const SECRET = "x".repeat(48);
  const at = (seconds: number) => () => seconds * 1000;

  test("inside the window it verifies; past it, it does not", async () => {
    const token = await signValue("hello", SECRET, { maxAgeSeconds: 300, now: at(1_000_000) });
    expect(await verifyValue(token, SECRET, { maxAgeSeconds: 300, now: at(1_000_299) })).toBe("hello");
    expect(await verifyValue(token, SECRET, { maxAgeSeconds: 300, now: at(1_000_301) })).toBeNull();
  });

  // Bagudkompatibilitet er ikke en bekvemmelighed her: en udrullet app har
  // allerede udstedte cookies i brugernes browsere.
  test("a value signed WITHOUT a limit still verifies without one — years later", async () => {
    const token = await signValue("hello", SECRET);
    expect(await verifyValue(token, SECRET)).toBe("hello");
    expect(await verifyValue(token, SECRET, { now: at(9_999_999_999) })).toBe("hello");
  });

  // THE ROLLOUT CASE. Old cookie meets new code. If this passed, an undated
  // value would be the way around the very limit being added.
  test("an UNDATED value verified WITH a limit fails CLOSED", async () => {
    const token = await signValue("hello", SECRET);
    expect(await verifyValue(token, SECRET, { maxAgeSeconds: 300 })).toBeNull();
  });

  // THE ASYMMETRIC CASE, and it is the one a core consumer walks into: the limit
  // lives in verifyValue. Stamping at mint time and forgetting it at read time
  // is not a shorter window, it is NO window — and it looks done. README's
  // fourth row says exactly this, so it is asserted here rather than promised.
  test("a DATED value verified without a limit never expires — the limit is never checked", async () => {
    const token = await signValue("hello", SECRET, { maxAgeSeconds: 300, now: at(1_000_000) });
    expect(await verifyValue(token, SECRET)).toBe("hello");
    expect(await verifyValue(token, SECRET, { now: at(9_999_999_999) })).toBe("hello");
  });

  // An expiry the holder can edit is not a limit.
  test("editing the timestamp breaks the signature — the stamp is INSIDE it", async () => {
    const token = await signValue("hello", SECRET, { maxAgeSeconds: 300, now: at(1_000_000) });
    expect(token.startsWith("t1000000~")).toBe(true);
    const forged = token.replace("t1000000~", "t9999999~");
    expect(await verifyValue(forged, SECRET, { maxAgeSeconds: 300, now: at(1_000_301) })).toBeNull();
  });

  // A payload that merely starts with "t" must not be read as a timestamp.
  test("a payload whose own bytes look like a stamp is not mistaken for one", async () => {
    const value = "t123~not-a-stamp";
    const token = await signValue(value, SECRET);
    expect(await verifyValue(token, SECRET)).toBe(value);
    expect(await verifyValue(token, SECRET, { maxAgeSeconds: 300 })).toBeNull();
  });

  test("the session cookie is untouched by all of this", async () => {
    const token = await signSession({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 60 }, SECRET);
    expect((await verifySession(token, SECRET))?.sub).toBe("u1");
  });
});

/* ── three causes, three answers — F084.54 ───────────────────────────────── */

/**
 * The adapter used to answer every failed callback with ONE message containing
 * the word "or" — "you did not start a login here, OR it expired". These prove
 * the three states are now told apart, and the number that makes it possible:
 * the browser keeps the cookie LONGER than the server accepts it, so an expired
 * transaction still arrives instead of silently not being sent.
 */
describe("a failed callback says WHICH of the three things went wrong", () => {
  const SECRET = ENV.SSO_COOKIE_SECRET!;
  const at = (seconds: number) => () => seconds * 1000;
  // The ROUTE uses the real clock, so the fixture must too — a fixed epoch
  // here makes every minted cookie years old and every case reads 'expired'.
  const NOW = Math.floor(Date.now() / 1000);

  /** Mint the transaction cookie the way /login does, but at a chosen moment. */
  async function txCookieAt(seconds: number, overrides: Record<string, unknown> = {}) {
    const body = JSON.stringify({
      state: "the-state",
      codeVerifier: "the-verifier",
      nonce: "the-nonce",
      returnTo: "/",
      ...overrides,
    });
    return `bid_session_tx=${await signValue(body, SECRET, { maxAgeSeconds: 300, now: at(seconds) })}`;
  }

  /**
   * The stub throws a MARKER from completeLogin. Reaching it is the proof that
   * the transaction was ACCEPTED — without it, "not expired" could be satisfied
   * by any other failure, and the fresh half of the boundary test would pass
   * for a reason that has nothing to do with the boundary.
   */
  // F084.55: these F084.54 cases are about the GRANULAR answers, which are now
  // an opt-in. The default ("single") has its own block at the end.
  const routes = (reached?: { hit: boolean }, extra: Partial<SsoRoutesOptions> = { callbackErrors: "granular" }) =>
    ssoRoutes({
      ...extra,
      config: extra.config ?? loadSsoConfig(ENV),
      client: {
        beginLogin: async () => ({
          url: "https://id.broberg.ai/authorize?x=1",
          state: "the-state",
          codeVerifier: "the-verifier",
          nonce: "the-nonce",
        }),
        completeLogin: async () => {
          if (reached) reached.hit = true;
          // Hono turns a throw into a 500, so the FLAG is the observation, not
          // the response — asserting on the status would pass for any 500.
          throw new Error("stub");
        },
      } as never,
    });

  const callback = (cookie?: string, extra?: Partial<SsoRoutesOptions>) =>
    routes(undefined, extra).app.request("https://app.example/callback?code=c&state=the-state", {
      headers: cookie ? { cookie } : {},
    });

  /** The error code, or null when the response is not one of our refusals. */
  async function errorOf(res: Response): Promise<string | null> {
    try {
      return ((await res.json()) as { error?: string }).error ?? null;
    } catch {
      return null;
    }
  }

  /**
   * AC#1 — the two numbers, MEASURED THROUGH THE ROUTES rather than read off a
   * constant. The browser lifetime comes from the Set-Cookie /login actually
   * writes; the server window is found by bisecting what /callback still
   * accepts. Collapse them back into one number and this goes red.
   */
  test("the browser keeps the cookie LONGER than the server will accept it", async () => {
    // Read the browser lifetime off the header /login ACTUALLY writes. Throwing
    // rather than defaulting: a fallback number would let this assert on a value
    // the route never produced, which is the vacuous-green this card is about.
    const login = await routes().app.request("https://app.example/login");
    const header = login.headers.get("set-cookie");
    if (!header) throw new Error("/login set no cookie — nothing to measure");
    const browserMaxAge = Number(/Max-Age=(\d+)/.exec(header)?.[1]);
    expect(Number.isFinite(browserMaxAge)).toBe(true);

    // The server's window, measured either side of it. 250/350 rather than
    // 299/301: the route reads the real clock, and a second spent building the
    // request would tip a one-second margin over and make this flake.
    // NOW is taken at collection time; in a long full-suite run that is minutes before
    // this line, which aged the "fresh" cookie past 300 s and flaked (25/10). Read the
    // clock HERE, where the boundary is actually measured.
    const now = Math.floor(Date.now() / 1000);
    const stale = await callback(await txCookieAt(now - 350));
    expect(await errorOf(stale)).toBe("login_expired");

    // And the fresh one is accepted — proven by REACHING completeLogin, not by
    // merely failing differently. Without this the "not expired" half would be
    // satisfied by any other failure and prove nothing about the boundary.
    const reached = { hit: false };
    await routes(reached).app.request("https://app.example/callback?code=c&state=the-state", {
      headers: { cookie: await txCookieAt(now - 250) },
    });
    expect(reached.hit).toBe(true);

    // The whole point: the browser still holds the cookie well past the moment
    // the server stops accepting it, so the expired case ARRIVES.
    expect(browserMaxAge).toBeGreaterThan(350);
  });

  /** AC#2 — the expired ticket ARRIVES and is named. */
  test("too old, but still in the browser → login_expired, not a shrug", async () => {
    const res = await callback(await txCookieAt(NOW - 350));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("login_expired");
    expect(body.message).not.toMatch(/\bor\b/);
  });

  /** AC#3 — absence is a DIFFERENT answer, and the codes must not be equal. */
  test("no cookie at all → no_login_in_progress, a different code from expired", async () => {
    const absent = await (await callback(undefined)).json();
    const expired = await (await callback(await txCookieAt(NOW - 350))).json();

    expect(absent.error).toBe("no_login_in_progress");
    expect(expired.error).toBe("login_expired");
    // Asserted explicitly: a test that only checked "it failed" would stay green
    // through exactly the collapse this card exists to undo.
    expect(absent.error).not.toBe(expired.error);
    expect(absent.message).not.toMatch(/\bor\b/);
  });

  /** AC#4 — a broken signature is a third outcome, not either of the others. */
  test("a cookie we cannot read → bad_login_cookie, distinct from both", async () => {
    const forged = (await txCookieAt(NOW - 10)).slice(0, -6) + "xxxxxx";
    const body = await (await callback(forged)).json();
    expect(body.error).toBe("bad_login_cookie");

    // A correctly signed cookie that is NOT a transaction is also unreadable —
    // it is ours, and it is wrong. Neither an expiry nor an absence.
    const wrongShape = await txCookieAt(NOW - 10, { state: "" });
    expect((await (await callback(wrongShape)).json()).error).toBe("bad_login_cookie");

    const codes = new Set([
      (await (await callback(undefined)).json()).error,
      (await (await callback(await txCookieAt(NOW - 350))).json()).error,
      body.error,
    ]);
    expect(codes.size).toBe(3);
  });

  /** AC#5 — the extra browser time is INERT: it buys diagnosis, not lifetime. */
  test("an expired transaction cannot be exchanged, and the cookie is cleared", async () => {
    const res = await callback(await txCookieAt(NOW - 350));

    // No session was minted — the ONLY Set-Cookie is the clearing of the tx.
    const set = res.headers.getSetCookie();
    expect(set.some((c) => c.startsWith("bid_session="))).toBe(false);
    const cleared = set.find((c) => c.startsWith("bid_session_tx="));
    expect(cleared).toMatch(/Max-Age=0/);
    expect(cleared).toMatch(/^bid_session_tx=;/);
  });

  /* ── F084.55: two receivers — the app gets the cause, the browser one answer ── */

  const quiet = { onCallbackRefused: () => {} };

  /**
   * AC#0 — the oracle, demonstrated against the granular behaviour before
   * anything changed: the SAME found value answers login_expired while the
   * secret it was signed with is current, and bad_login_cookie after rotation.
   */
  test("granular: one found value tells a stranger whether the secret has rotated", async () => {
    const found = await txCookieAt(NOW - 350);
    const before = await (await callback(found, { callbackErrors: "granular", ...quiet })).json();
    const rotated = loadSsoConfig({ ...ENV, SSO_COOKIE_SECRET: "r".repeat(64) });
    const after = await (await callback(found, { callbackErrors: "granular", config: rotated, ...quiet })).json();
    expect(before.error).toBe("login_expired");
    expect(after.error).toBe("bad_login_cookie");
  });

  /** AC#1 — with the default, the same pair is indistinguishable: strict equality on code AND message. */
  test("default: expired and unreadable give the browser the SAME answer", async () => {
    const found = await txCookieAt(NOW - 350);
    const forged = (await txCookieAt(NOW - 10)).slice(0, -6) + "xxxxxx";
    const expiredRes = await callback(found, quiet);
    const unreadableRes = await callback(forged, quiet);
    const rotated = loadSsoConfig({ ...ENV, SSO_COOKIE_SECRET: "r".repeat(64) });
    const afterRotation = await (await callback(found, { config: rotated, ...quiet })).json();
    const expired = await expiredRes.json();
    const unreadable = await unreadableRes.json();
    expect(expired).toEqual({ error: "login_failed", message: "This login could not be completed. Begin again from the login page." });
    expect(unreadable).toEqual(expired);
    expect(afterRotation).toEqual(expired);
    expect(unreadableRes.status).toBe(expiredRes.status);
  });

  /** AC#2 — absent leaks nothing, so it keeps its own code under the default. */
  test("default: no_login_in_progress is still its own answer", async () => {
    const absent = await (await callback(undefined, quiet)).json();
    expect(absent.error).toBe("no_login_in_progress");
  });

  /** AC#3 — the app gets all three causes, whatever the browser was told. */
  test("default: the app's onCallbackRefused still receives the precise cause", async () => {
    const seen: CallbackRefusal[] = [];
    const hook = { onCallbackRefused: (cause: CallbackRefusal) => void seen.push(cause) };
    await callback(undefined, hook);
    await callback(await txCookieAt(NOW - 350), hook);
    await callback((await txCookieAt(NOW - 10)).slice(0, -6) + "xxxxxx", hook);
    expect(seen).toEqual(["absent", "expired", "unreadable"]);
  });

  test("default without a hook: the cause still reaches the log", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await callback(await txCookieAt(NOW - 350), {});
      await callback((await txCookieAt(NOW - 10)).slice(0, -6) + "xxxxxx", {});
      expect(warn.mock.calls.map((c) => c[0])).toEqual([
        "[@broberg/sso] /callback refused: expired",
        "[@broberg/sso] /callback refused: unreadable",
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a hook that throws does not turn the refusal into a 500", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await callback(await txCookieAt(NOW - 350), {
        onCallbackRefused: () => {
          throw new Error("logger down");
        },
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("login_failed");
      expect(res.headers.get("set-cookie")).toMatch(/^bid_session_tx=;.*Max-Age=0/);
      expect(err).toHaveBeenCalledTimes(1);
    } finally {
      err.mockRestore();
    }
  });

  /** AC#4 — the opt-in gives all three codes back to the browser. */
  test("granular opt-in: the browser gets all three codes again", async () => {
    const g = { callbackErrors: "granular" as const, ...quiet };
    const codes = [
      (await (await callback(undefined, g)).json()).error,
      (await (await callback(await txCookieAt(NOW - 350), g)).json()).error,
      (await (await callback((await txCookieAt(NOW - 10)).slice(0, -6) + "xxxxxx", g)).json()).error,
    ];
    expect(codes).toEqual(["no_login_in_progress", "login_expired", "bad_login_cookie"]);
  });
});

describe("addressOwnership asks BID and throws on anything that is not one of the three answers (F084.56)", () => {
  type Call = { url: string; init?: RequestInit };
  const ownership = (respond: () => Response) => {
    const calls: Call[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return respond();
    }) as unknown as typeof fetch;
    return { client: createSsoClient(loadSsoConfig(ENV), { fetchImpl }), calls };
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  for (const status of ["verified", "unverified", "not_on_account"] as const) {
    test(`BID answers ${status} → ${status}`, async () => {
      const { client, calls } = ownership(() => json({ status }));
      expect(await client.addressOwnership("at-123", "a@example.dk")).toBe(status);
      expect(calls).toHaveLength(1);
      const [call] = calls as [Call];
      expect(call.url).toBe(new URL("/api/app/address-ownership", ISSUER).toString());
      expect(call.init?.method).toBe("POST");
      expect(new Headers(call.init?.headers).get("authorization")).toBe("Bearer at-123");
      expect(JSON.parse(String(call.init?.body))).toEqual({ address: "a@example.dk" });
    });
  }

  const bad: Array<[string, () => Response]> = [
    ["a non-2xx (401)", () => json({ status: "verified" }, 401)],
    ["a 500", () => new Response("boom", { status: 500 })],
    ["an unknown status", () => json({ status: "pending" })],
    ["no status", () => json({})],
    ["a non-JSON 200", () => new Response("<html></html>", { status: 200 })],
    ["JSON null", () => new Response("null", { status: 200 })],
    ["an inherited key as status", () => json({ status: "constructor" })],
  ];
  for (const [name, respond] of bad) {
    test(`${name} → throws SsoError, never "unverified"`, async () => {
      const { client } = ownership(respond);
      await expect(client.addressOwnership("at-123", "a@example.dk")).rejects.toThrow(SsoError);
    });
  }
});

describe("inviteUsers + migrationStatus: the app's own key, and never a silent answer (F084.150)", () => {
  type Call = { url: string; init?: RequestInit };
  const client = (respond: () => Response | Promise<Response>, timeoutMs?: number) => {
    const calls: Call[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return respond();
    }) as unknown as typeof fetch;
    return { c: createSsoClient(loadSsoConfig(ENV), { fetchImpl, timeoutMs }), calls };
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const input = { customerName: "Sanne", appUrl: "https://app.example", users: [{ email: "a@b.dk", name: "A" }] };

  for (const outcome of ["invited", "already_invited", "existing", "invalid", "too_soon", "too_many_today", "send_failed"]) {
    test(`invitations outcome ${outcome} passes through`, async () => {
      const { c, calls } = client(() => json({ results: [{ email: "a@b.dk", outcome }] }));
      expect(await c.inviteUsers("bidk_test", input)).toEqual([{ email: "a@b.dk", outcome }]);
      const [call] = calls as [Call];
      expect(call.url).toBe(new URL("/api/app/invitations", ISSUER).toString());
      expect(new Headers(call.init?.headers).get("authorization")).toBe("Bearer bidk_test");
      expect(JSON.parse(String(call.init?.body))).toEqual(input);
    });
  }

  for (const state of ["ready", "invited", "expired", "created", "not_invited"]) {
    test(`migration state ${state} passes through`, async () => {
      const body = { users: [{ email: "a@b.dk", state }], counts: { [state]: 1 }, complete: state === "ready" };
      const { c, calls } = client(() => json(body));
      expect(await c.migrationStatus("bidk_test", ["a@b.dk"])).toEqual(body);
      const [call] = calls as [Call];
      expect(call.url).toBe(new URL("/api/app/migration-status", ISSUER).toString());
      expect(JSON.parse(String(call.init?.body))).toEqual({ emails: ["a@b.dk"] });
    });
  }

  test("401 invalid_app_key names the key, and throws SsoError", async () => {
    const { c } = client(() => json({ error: "invalid_app_key" }, 401));
    await expect(c.migrationStatus("bidk_wrong", ["a@b.dk"])).rejects.toThrow(/invalid_app_key/);
    await expect(c.inviteUsers("bidk_wrong", input)).rejects.toThrow(SsoError);
  });

  const badInvite: Array<[string, () => Response]> = [
    ["500", () => new Response("boom", { status: 500 })],
    ["non-JSON 200", () => new Response("<html>", { status: 200 })],
    ["no results array", () => json({})],
    ["unknown outcome", () => json({ results: [{ email: "a@b.dk", outcome: "queued" }] })],
    ["inherited key as outcome", () => json({ results: [{ email: "a@b.dk", outcome: "constructor" }] })],
  ];
  for (const [name, respond] of badInvite) {
    test(`inviteUsers: ${name} → SsoError`, async () => {
      await expect(client(respond).c.inviteUsers("bidk_test", input)).rejects.toThrow(SsoError);
    });
  }

  const badStatus: Array<[string, () => Response]> = [
    ["non-JSON 200", () => new Response("<html>", { status: 200 })],
    ["no users array", () => json({ complete: true })],
    ["no complete flag", () => json({ users: [] })],
    ["unknown state", () => json({ users: [{ email: "a@b.dk", state: "migrating" }], counts: {}, complete: false })],
    ["missing state", () => json({ users: [{ email: "a@b.dk" }], counts: {}, complete: false })],
  ];
  for (const [name, respond] of badStatus) {
    test(`migrationStatus: ${name} → SsoError, never "ready"`, async () => {
      await expect(client(respond).c.migrationStatus("bidk_test", ["a@b.dk"])).rejects.toThrow(SsoError);
    });
  }

  test("more than 500 users is refused before any call", async () => {
    const { c, calls } = client(() => json({ results: [] }));
    const users = Array.from({ length: 501 }, (_, i) => ({ email: `u${i}@b.dk`, name: "U" }));
    await expect(c.inviteUsers("bidk_test", { ...input, users })).rejects.toThrow(SsoError);
    expect(calls).toHaveLength(0);
  });

  test("a BID that never answers times out with SsoError — all three app calls", async () => {
    const never = () => new Promise<Response>(() => {});
    const { c } = client(never, 50);
    await expect(c.addressOwnership("at", "a@b.dk")).rejects.toThrow(/did not answer within 50 ms/);
    await expect(c.inviteUsers("bidk_test", input)).rejects.toThrow(/did not answer within 50 ms/);
    await expect(c.migrationStatus("bidk_test", ["a@b.dk"])).rejects.toThrow(/did not answer within 50 ms/);
  });
});


describe("«Log ud overalt» arrives over the back channel and ends the app's sessions (F084.151)", () => {
  /** A store as an app would back it with a database: shared by every instance. */
  function sharedStore(): BackchannelStore & { rows: Map<string, number>; jtis: Set<string>; fail: boolean } {
    const rows = new Map<string, number>();
    const jtis = new Set<string>();
    const s = {
      rows, jtis, fail: false,
      async revokeSubBefore(sub: string, iat: number) {
        if (s.fail) throw new Error("db down");
        rows.set(sub, Math.max(rows.get(sub) ?? 0, iat));
      },
      async revokedBefore(sub: string) {
        if (s.fail) throw new Error("db down");
        return rows.get(sub) ?? null;
      },
      async useJti(jti: string) {
        if (s.fail) throw new Error("db down");
        if (jtis.has(jti)) return false;
        jtis.add(jti);
        return true;
      },
    };
    return s;
  }

  async function setup(store = sharedStore(), onStoreError?: "reject" | "allow") {
    const idp = await makeIdp();
    const config = loadSsoConfig(ENV);
    const client = createSsoClient(config, { fetchImpl: idp.fetchImpl });
    const sso = ssoRoutes({ config, client, backchannel: { store, ...(onStoreError ? { onStoreError } : {}) } });
    const app = new Hono();
    app.route("/auth", sso.app);
    app.get("/private", sso.require, (c) => c.text("inside"));
    const post = (token?: string) =>
      app.request("https://app.example/auth/backchannel-logout", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: token === undefined ? "" : `logout_token=${encodeURIComponent(token)}`,
      });
    const sessionCookie = async (iat?: number) =>
      `${config.cookieName}=${await signSession(
        { sub: "user-1", exp: Math.floor(Date.now() / 1000) + 3600, ...(iat !== undefined ? { iat } : {}) },
        config.cookieSecret,
      )}`;
    const visit = async (cookie: string) => (await app.request("https://app.example/private", { headers: { cookie } })).status;
    return { idp, app, store, post, sessionCookie, visit, config, client };
  }

  test("a valid sub-only token → 200, and the user's older session is refused on the next request", async () => {
    const t = await setup();
    const now = Math.floor(Date.now() / 1000);
    const before = await t.sessionCookie(now - 60);
    expect(await t.visit(before)).toBe(200);
    expect((await t.post(await t.idp.logout())).status).toBe(200);
    expect(await t.visit(before)).toBe(302);
  });

  test("a session minted AFTER the logout survives it", async () => {
    const t = await setup();
    const now = Math.floor(Date.now() / 1000);
    await t.post(await t.idp.logout({ iat: now - 10 }));
    expect(await t.visit(await t.sessionCookie(now))).toBe(200);
  });

  test("a pre-0.6.0 session (no iat) counts as older than any logout", async () => {
    const t = await setup();
    await t.post(await t.idp.logout());
    expect(await t.visit(await t.sessionCookie())).toBe(302);
  });

  test("another user's session is untouched", async () => {
    const t = await setup();
    await t.post(await t.idp.logout({ sub: "someone-else" }));
    expect(await t.visit(await t.sessionCookie(Math.floor(Date.now() / 1000) - 60))).toBe(200);
  });

  const bad: Array<[string, (idp: Awaited<ReturnType<typeof makeIdp>>) => Promise<string>]> = [
    ["wrong typ header", (idp) => idp.logout({}, { typ: "JWT" })],
    ["wrong issuer", (idp) => idp.logout({ iss: "https://evil.example" })],
    ["wrong audience", (idp) => idp.logout({ aud: "another-app" })],
    ["no back-channel event", (idp) => idp.logout({ events: {} })],
    ["a nonce present", (idp) => idp.logout({ nonce: "n" })],
    ["expired", (idp) => idp.logout({ iat: Math.floor(Date.now() / 1000) - 600, exp: Math.floor(Date.now() / 1000) - 300 })],
    ["no jti", (idp) => idp.logout({ jti: undefined })],
    ["sid present (D-376ffa: only «Log ud overalt»)", (idp) => idp.logout({ sid: "s-1" })],
    ["no sub", (idp) => idp.logout({ sub: undefined })],
  ];
  for (const [name, mint] of bad) {
    test(`${name} → 400, and nothing is revoked`, async () => {
      const t = await setup();
      const res = await t.post(await mint(t.idp));
      expect(res.status).toBe(400);
      expect(t.store.rows.size).toBe(0);
    });
  }

  test("a token signed by a key BID does not publish → 400", async () => {
    const t = await setup();
    const other = await generateKeyPair("RS256");
    const now = Math.floor(Date.now() / 1000);
    const forged = await new SignJWT({
      iss: ISSUER, aud: CLIENT_ID, iat: now, exp: now + 120, jti: "j",
      events: { "http://schemas.openid.net/event/backchannel-logout": {} }, sub: "user-1",
    }).setProtectedHeader({ alg: "RS256", kid: t.idp.kid, typ: "logout+jwt" }).sign(other.privateKey);
    expect((await t.post(forged)).status).toBe(400);
    expect(t.store.rows.size).toBe(0);
  });

  test("no logout_token in the body → 400", async () => {
    const t = await setup();
    expect((await t.post()).status).toBe(400);
  });

  test("a replayed jti → 200 with no new effect", async () => {
    const t = await setup();
    const now = Math.floor(Date.now() / 1000);
    const token = await t.idp.logout({ jti: "same", iat: now - 100 });
    expect((await t.post(token)).status).toBe(200);
    const after = t.store.rows.get("user-1");
    expect((await t.post(token)).status).toBe(200);
    // "No new effect": the replay leaves the stored moment exactly as it was.
    expect(t.store.rows.get("user-1")).toBe(after);
    expect(t.store.jtis.has("same")).toBe(true);
  });

  test("backchannel without a store throws at startup — there is no in-memory default", () => {
    expect(() => ssoRoutes({ config: loadSsoConfig(ENV), backchannel: {} as never })).toThrow(/store/);
  });

  test("READ-BACK: a revocation written by one instance is seen by a second instance through the store", async () => {
    const store = sharedStore();
    const a = await setup(store);
    const b = await setup(store);
    const cookie = await a.sessionCookie(Math.floor(Date.now() / 1000) - 60);
    expect(await b.visit(cookie)).toBe(200);
    expect((await a.post(await a.idp.logout())).status).toBe(200);
    expect(await b.visit(cookie)).toBe(302);
  });

  test("store down: require refuses by default (fail-closed); 'allow' lets the session through", async () => {
    const closed = await setup();
    const cookie = await closed.sessionCookie(Math.floor(Date.now() / 1000) - 60);
    closed.store.fail = true;
    expect(await closed.visit(cookie)).toBe(302);
    const open = await setup(sharedStore(), "allow");
    open.store.fail = true;
    expect(await open.visit(cookie)).toBe(200);
  });

  test("a revoke that FAILED is not lost: the retry of the same token still revokes", async () => {
    const t = await setup();
    const token = await t.idp.logout({ jti: "retry-me" });
    const real = t.store.revokeSubBefore.bind(t.store);
    t.store.revokeSubBefore = async () => { throw new Error("db blip"); };
    expect((await t.post(token)).status).toBe(503);
    t.store.revokeSubBefore = real;
    expect((await t.post(token)).status).toBe(200);
    expect(t.store.rows.has("user-1")).toBe(true);
  });

  test("store down while receiving → 503, so BID reports this app as failed", async () => {
    const t = await setup();
    t.store.fail = true;
    expect((await t.post(await t.idp.logout())).status).toBe(503);
  });

  test("without backchannel the route does not exist and sessions are not looked up", async () => {
    const idp = await makeIdp();
    const config = loadSsoConfig(ENV);
    const sso = ssoRoutes({ config, client: createSsoClient(config, { fetchImpl: idp.fetchImpl }) });
    const res = await sso.app.request("https://app.example/backchannel-logout", { method: "POST" });
    expect(res.status).toBe(404);
  });
});


describe("«Log ud» in an app shows BID's login dialog — and does not log out of BID (F084.152)", () => {
  async function routes(opts: { logout?: "app" | "central" } = {}) {
    const idp = await makeIdp();
    const config = loadSsoConfig(ENV);
    const client = createSsoClient(config, { fetchImpl: idp.fetchImpl, minRefetchIntervalMs: 0 });
    return { idp, ...ssoRoutes({ config, client, loginPath: "/auth", ...opts }) };
  }

  test("default /logout clears both cookies and goes to /auth/login?prompt=login — never to end-session", async () => {
    const { app } = await routes();
    const out = await app.request("https://app.example/logout");
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe("/auth/login?prompt=login");
    const cleared = out.headers.getSetCookie();
    expect(cleared.find((c) => c.startsWith("bid_session="))).toContain("Max-Age=0");
    expect(cleared.find((c) => c.startsWith("bid_session_idt="))).toContain("Max-Age=0");
  });

  test("/login?prompt=login sends prompt=login to BID's authorize", async () => {
    const { app } = await routes();
    const out = await app.request("https://app.example/login?prompt=login");
    expect(new URL(out.headers.get("location")!).searchParams.get("prompt")).toBe("login");
  });

  test("/login?prompt=none still works, and any other prompt is dropped", async () => {
    const { app } = await routes();
    const none = await app.request("https://app.example/login?prompt=none");
    expect(new URL(none.headers.get("location")!).searchParams.get("prompt")).toBe("none");
    for (const p of ["consent", "select_account", "evil"]) {
      const out = await app.request(`https://app.example/login?prompt=${p}`);
      expect(new URL(out.headers.get("location")!).searchParams.get("prompt")).toBeNull();
    }
  });

  test('logout: "central" keeps the old end-session behaviour', async () => {
    const { app } = await routes({ logout: "central" });
    const out = await app.request("https://app.example/logout");
    expect(new URL(out.headers.get("location")!).pathname).toBe("/oauth2/end-session");
  });
});

describe("the session carries email_verified only when BID said it (F084.152)", () => {
  async function sessionAfterLogin(emailVerified: boolean | undefined) {
    const config = loadSsoConfig(ENV);
    const client = {
      beginLogin: async () => ({ url: "https://id.broberg.ai/authorize?x=1", state: "s", codeVerifier: "v", nonce: "n" }),
      completeLogin: async () => ({
        claims: { sub: "user-1", email: "cb@broberg.ai", ...(emailVerified === undefined ? {} : { email_verified: emailVerified }) },
        idToken: "id.token.here",
      }),
    } as never;
    const { app } = ssoRoutes({ config, client });
    const login = await app.request("https://app.example/login");
    const tx = login.headers.get("set-cookie")!.split(";")[0]!;
    const cb = await app.request("https://app.example/callback?code=c&state=s", { headers: { cookie: tx } });
    const cookie = cb.headers.getSetCookie().find((c) => c.startsWith("bid_session="))!.split(";")[0]!;
    return verifySession(cookie.split("=")[1]!, config.cookieSecret);
  }

  test("true is carried", async () => {
    expect((await sessionAfterLogin(true))?.email_verified).toBe(true);
  });
  test("false is carried as false", async () => {
    expect((await sessionAfterLogin(false))?.email_verified).toBe(false);
  });
  test("absent stays absent — never turned into false or true", async () => {
    const s = await sessionAfterLogin(undefined);
    expect(s).not.toBeNull();
    expect("email_verified" in (s as object)).toBe(false);
  });
});

describe("F095.1 — the user's tokens are kept server-side, renewed, and die with the session", () => {
  const AT = "access-token-SECRET-aaaa";
  const RT = "refresh-token-SECRET-bbbb";

  /** The fake IdP, with a token endpoint that also issues refresh tokens and renews them. */
  async function setup(opts: { tokenStore?: boolean; refresh?: "ok" | "reject"; rotate?: boolean; expiresIn?: number } = {}) {
    const idp = await makeIdp();
    let refreshCalls = 0;
    const sentRefresh: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/oauth2/token")) {
        const form = new URLSearchParams(String(init?.body ?? ""));
        if (form.get("grant_type") === "refresh_token") {
          refreshCalls++;
          sentRefresh.push(form.get("refresh_token") ?? "");
          if (opts.refresh === "reject") return Response.json({ error: "invalid_grant" }, { status: 400 });
          return Response.json({
            access_token: `access-renewed-${refreshCalls}`,
            ...(opts.rotate ? { refresh_token: `refresh-rotated-${refreshCalls}` } : {}),
            expires_in: 3600,
          });
        }
        const base = (await (await idp.fetchImpl(input, init)).json()) as Record<string, unknown>;
        return Response.json({ ...base, access_token: AT, refresh_token: RT, expires_in: opts.expiresIn ?? 3600 });
      }
      return idp.fetchImpl(input, init);
    }) as unknown as typeof fetch;
    const config = loadSsoConfig(ENV);
    const client = createSsoClient(config, { fetchImpl, minRefetchIntervalMs: 0 });
    const store = memoryTokenStore({ quiet: true });
    const sso = ssoRoutes({ config, client, ...(opts.tokenStore === false ? {} : { tokenStore: store }) });
    const app = new Hono();
    app.route("/auth", sso.app);
    app.get("/token", async (c) => {
      try {
        return c.text(await sso.getAccessToken(c));
      } catch (e) {
        return c.text(`ERR ${(e as Error).message}`, 401);
      }
    });

    const login = await app.request("https://app.example/auth/login");
    const tx = login.headers.get("set-cookie")!.split(";")[0]!;
    const authorize = new URL(login.headers.get("location")!);
    idp.echo(authorize.searchParams.get("nonce")!);
    const cb = await app.request(
      "https://app.example/auth/callback?" + new URLSearchParams({ code: "c", state: authorize.searchParams.get("state")! }),
      { headers: { cookie: tx } },
    );
    const setCookies = cb.headers.getSetCookie();
    const sessionCookie = setCookies.find((x) => x.startsWith(`${config.cookieName}=`))!.split(";")[0]!;
    const session = await verifySession(sessionCookie.split("=")[1]!, config.cookieSecret);
    // Read and write through the same seal ssoRoutes applies (F084.163): the raw
    // store only ever holds sealed tokens, and that is asserted on its own there.
    return { app, store: sealedTokenStore(store, config.cookieSecret), rawStore: store, config, setCookies, sessionCookie, session, idp, refreshCalls: () => refreshCalls, sentRefresh };
  }
  const token = (t: Awaited<ReturnType<typeof setup>>) => t.app.request("https://app.example/token", { headers: { cookie: t.sessionCookie } });

  test("after login the pair is stored under the session's sid — and neither token is anywhere in Set-Cookie", async () => {
    const t = await setup();
    expect(typeof t.session!.sid).toBe("string");
    expect(t.session!.sid!.length).toBeGreaterThanOrEqual(20);
    const stored = await t.store.get(t.session!.sid!);
    expect([stored?.sub, stored?.accessToken, stored?.refreshToken]).toEqual(["user-1", AT, RT]);
    const all = t.setCookies.join("\n");
    // The raw header, and the signed session decoded: the tokens are in neither.
    for (const secret of [AT, RT]) {
      expect(all.includes(secret)).toBe(false);
      expect(JSON.stringify(t.session).includes(secret)).toBe(false);
      expect(decodeURIComponent(all).includes(secret)).toBe(false);
    }
  });

  test("a fresh token is returned as stored, without calling BID", async () => {
    const t = await setup();
    const r = await token(t);
    expect([r.status, await r.text(), t.refreshCalls()]).toEqual([200, AT, 0]);
  });

  test("an expired token is renewed ONCE with the refresh token; the new pair is stored and returned", async () => {
    const t = await setup({ rotate: true });
    const sid = t.session!.sid!;
    await t.store.set(sid, { ...(await t.store.get(sid))!, expiresAt: Math.floor(Date.now() / 1000) + 10 }); // inside the 30 s margin
    const r = await token(t);
    expect([r.status, await r.text(), t.refreshCalls()]).toEqual([200, "access-renewed-1", 1]);
    expect(t.sentRefresh).toEqual([RT]);
    const after = await t.store.get(sid);
    expect([after?.accessToken, after?.refreshToken]).toEqual(["access-renewed-1", "refresh-rotated-1"]);
    // and the next call uses the renewed token without another round-trip
    expect([await (await token(t)).text(), t.refreshCalls()]).toEqual(["access-renewed-1", 1]);
  });

  test("two requests needing renewal at once share ONE refresh (rotation would refuse the second)", async () => {
    const t = await setup({ rotate: true });
    const sid = t.session!.sid!;
    await t.store.set(sid, { ...(await t.store.get(sid))!, expiresAt: 0 });
    const [a, b] = await Promise.all([token(t), token(t)]);
    expect([await a.text(), await b.text(), t.refreshCalls()]).toEqual(["access-renewed-1", "access-renewed-1", 1]);
  });

  test("a refused renewal throws a NAMED error, deletes the dead pair, and never echoes a token", async () => {
    const t = await setup({ refresh: "reject" });
    const sid = t.session!.sid!;
    await t.store.set(sid, { ...(await t.store.get(sid))!, expiresAt: 0 });
    const r = await token(t);
    const body = await r.text();
    expect([r.status, body]).toEqual([401, "ERR token refresh failed (400): invalid_grant"]);
    expect(body.includes(RT)).toBe(false);
    expect(await t.store.get(sid)).toBeUndefined();
  });

  test("no refresh token and expired → named error; the row stays, because a session without one is over (W53 H2)", async () => {
    const t = await setup();
    const sid = t.session!.sid!;
    const { refreshToken: _drop, ...rest } = (await t.store.get(sid))!;
    await t.store.set(sid, { ...rest, expiresAt: 0 });
    const r = await token(t);
    expect(await r.text()).toBe("ERR the access token has expired and there is no refresh token — log in again.");
    expect(await t.store.get(sid)).toBeDefined();
  });

  test("local logout deletes the pair (read back from the store)", async () => {
    const t = await setup();
    const sid = t.session!.sid!;
    expect(await t.store.get(sid)).toBeDefined();
    await t.app.request("https://app.example/auth/logout", { headers: { cookie: t.sessionCookie } });
    expect(await t.store.get(sid)).toBeUndefined();
  });

  test("without tokenStore: login is 0.8.0 (no sid, no tokens kept) and getAccessToken says what is missing", async () => {
    const t = await setup({ tokenStore: false });
    expect(t.session!.sid).toBeUndefined();
    expect(t.rawStore.size).toBe(0);
    expect(await (await token(t)).text()).toBe(
      "ERR getAccessToken needs ssoRoutes({ tokenStore }) — without one the login's tokens are not kept.",
    );
  });

  test("expiresAt comes from expires_in", async () => {
    const before = Math.floor(Date.now() / 1000);
    const t = await setup({ expiresIn: 120 });
    const e = (await t.store.get(t.session!.sid!))!.expiresAt;
    expect(e - before >= 119 && e - before <= 122).toBe(true);
  });

  test("memoryTokenStore warns once that it is per-process", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    memoryTokenStore();
    memoryTokenStore();
    const ours = warn.mock.calls.filter((c) => String(c[0]).includes("memoryTokenStore()"));
    warn.mockRestore();
    expect(ours.length).toBeLessThanOrEqual(1);
  });
});

describe("F095.1 — «Log ud overalt» also deletes the user's tokens", () => {
  test("a back-channel logout for sub removes every token set for that sub", async () => {
    const idp = await makeIdp();
    const config = loadSsoConfig(ENV);
    const client = createSsoClient(config, { fetchImpl: idp.fetchImpl });
    const tokenStore = memoryTokenStore({ quiet: true });
    await tokenStore.set("sid-a", { sub: "user-1", accessToken: "a", expiresAt: 9e9 });
    await tokenStore.set("sid-b", { sub: "user-1", accessToken: "b", expiresAt: 9e9 });
    await tokenStore.set("sid-c", { sub: "someone-else", accessToken: "c", expiresAt: 9e9 });
    const rows = new Map<string, number>();
    const store: BackchannelStore = {
      async revokeSubBefore(sub, iat) { rows.set(sub, iat); },
      async revokedBefore(sub) { return rows.get(sub) ?? null; },
      async useJti() { return true; },
    };
    const sso = ssoRoutes({ config, client, backchannel: { store }, tokenStore });
    const res = await sso.app.request("https://app.example/backchannel-logout", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `logout_token=${encodeURIComponent(await idp.logout())}`,
    });
    expect(res.status).toBe(200);
    expect([await tokenStore.get("sid-a"), await tokenStore.get("sid-b"), (await tokenStore.get("sid-c"))?.accessToken]).toEqual([undefined, undefined, "c"]);
  });
});

/* ── components-F084.163 — session profiles + the hourly silent check ─────── */

describe("F084.163 — one knob, the owner's numbers, renewed on use, checked hourly", () => {
  const RT = "rt-SECRET-refresh-0001";
  const T0 = Date.UTC(2026, 9, 31, 10, 0, 0);
  const s = (ms: number) => Math.floor(ms / 1000);
  type Answer = (body: URLSearchParams, init: RequestInit) => Response | Promise<Response>;

  /** makeIdp, plus a refresh token on login and a scriptable answer to grant_type=refresh_token. */
  async function bid() {
    const idp = await makeIdp();
    const renewals: { body: URLSearchParams; credentials: RequestCredentials | undefined }[] = [];
    let answer: Answer = () => Response.json({ access_token: "at-2", refresh_token: "rt-SECRET-rotated-0002", expires_in: 300 });
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/oauth2/token")) {
        const body = new URLSearchParams(String(init.body));
        if (body.get("grant_type") === "refresh_token") {
          renewals.push({ body, credentials: init.credentials });
          return answer(body, init);
        }
        const r = (await (await idp.fetchImpl(input, init)).json()) as Record<string, unknown>;
        return Response.json({ ...r, refresh_token: RT, expires_in: 300 });
      }
      return idp.fetchImpl(input, init);
    }) as unknown as typeof fetch;
    return { idp, fetchImpl, renewals, answerWith(a: Answer) { answer = a; } };
  }

  function harness(b: Awaited<ReturnType<typeof bid>>, profile?: "standard" | "sensitive") {
    const raw = memoryTokenStore({ quiet: true });
    const config = loadSsoConfig(ENV);
    const client = createSsoClient(config, { fetchImpl: b.fetchImpl, minRefetchIntervalMs: 0 });
    const sso = ssoRoutes({ config, client, tokenStore: raw, ...(profile ? { sessionProfile: profile } : {}) });
    const app = new Hono();
    app.route("/auth", sso.app);
    app.get("/me", sso.attach, (c) => c.json({ sub: getSession(c)?.sub ?? null }));
    app.get("/private", sso.require, (c) => c.text("in"));
    return { app, raw, sso };
  }

  async function login(app: Hono, b: Awaited<ReturnType<typeof bid>>) {
    const start = await app.request("https://app.example/auth/login");
    const authorize = new URL(start.headers.get("location")!);
    b.idp.echo(authorize.searchParams.get("nonce")!);
    const cb = await app.request(
      "https://app.example/auth/callback?" + new URLSearchParams({ code: "c", state: authorize.searchParams.get("state")! }),
      { headers: { cookie: start.headers.get("set-cookie")!.split(";")[0]! } },
    );
    return cb.headers.getSetCookie();
  }
  const pair = (cookies: string[], name: string) => {
    const hit = cookies.find((c) => c.startsWith(`${name}=`));
    if (!hit) throw new Error(`no ${name} in ${cookies.join(" | ")}`);
    return hit.split(";")[0]!;
  };
  /** Read the session back from what the BROWSER would store — never from the component. */
  const stored = async (cookies: string[]) =>
    verifySession(decodeURIComponent(pair(cookies, "bid_session").slice("bid_session=".length)), ENV.SSO_COOKIE_SECRET!);
  const maxAge = (cookies: string[]) => Number(/Max-Age=(\d+)/.exec(cookies.find((c) => c.startsWith("bid_session="))!)![1]);
  const jar = (cookies: string[]) => ["bid_session", "bid_session_idt"].map((n) => pair(cookies, n)).join("; ");

  afterEach(() => vi.useRealTimers());

  /* AC0 — one knob, constants in one place */
  test("AC0: the numbers are 7 d / 12 h / 30 min / 1 h and live in SESSION_PROFILES", () => {
    expect(SESSION_PROFILES).toEqual({ standard: { rolling: 604800 }, sensitive: { idle: 1800, absolute: 43200 } });
    expect(SILENT_CHECK_INTERVAL).toBe(3600);
    expect(loadSsoConfig(ENV).sessionProfile).toBe("standard");
    expect(loadSsoConfig({ ...ENV, SSO_SESSION_PROFILE: "sensitive" }).sessionProfile).toBe("sensitive");
    expect(() => loadSsoConfig({ ...ENV, SSO_SESSION_PROFILE: "43200" })).toThrow(/"standard" or "sensitive"/);
  });

  test("AC0: neither env nor an adapter can set its own number", () => {
    expect(() => loadSsoConfig({ ...ENV, SSO_SESSION_MAX_AGE: "86400" })).toThrow(SsoConfigError);
    const legacy = { ...loadSsoConfig(ENV), sessionMaxAge: 86400 } as unknown as SsoConfig;
    expect(() => ssoRoutes({ config: legacy })).toThrow(/sessionMaxAge is gone/);
    expect(() => ssoRoutes({ config: loadSsoConfig(ENV), sessionProfile: "1800" as never })).toThrow(/"standard" or "sensitive"/);
    // No other source file may carry a session length of its own.
    const dir = new URL("../src/", import.meta.url);
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts") && n !== "config.ts")) {
      const src = readFileSync(new URL(f, dir), "utf8");
      expect([f, /604800|43200|60 \* 60 \* 24 \* 7|60 \* 60 \* 12|sessionMaxAge\s*[:=]/.test(src)]).toEqual([f, false]);
    }
  });

  /* AC1 — standard is rolling, sensitive is 12 h + 30 min idle */
  test("AC1 standard: login → 7 d; used at day 6 → renewed to day 13; unused 7 d → gone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app } = harness(b);
    const first = await login(app, b);
    expect((await stored(first))!.exp).toBe(s(T0) + 604800);
    expect(maxAge(first)).toBe(604800);

    vi.setSystemTime(T0 + 6 * 86400_000);
    const used = await app.request("https://app.example/me", { headers: { cookie: jar(first) } });
    expect(await used.json()).toEqual({ sub: "user-1" });
    const renewed = used.headers.getSetCookie();
    expect((await stored(renewed))!.exp).toBe(s(T0) + 13 * 86400);
    expect((await stored(renewed))!.iat).toBe(s(T0)); // login time never moves
    expect(pair(renewed, "bid_session_idt")).toBe(pair(first, "bid_session_idt")); // the hint rides along

    // The ORIGINAL cookie, never used again, is dead at day 7 + 1 s.
    vi.setSystemTime(T0 + 7 * 86400_000 + 1000);
    const stale = await app.request("https://app.example/me", { headers: { cookie: jar(first) } });
    expect(await stale.json()).toEqual({ sub: null });
    // …while the renewed one still lives.
    const alive = await app.request("https://app.example/me", { headers: { cookie: jar(renewed) } });
    expect(await alive.json()).toEqual({ sub: "user-1" });
  });

  test("AC1 standard: two requests a few seconds apart do not re-sign the cookie (≤ 1×/min)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app } = harness(b);
    const first = await login(app, b);
    vi.setSystemTime(T0 + 30_000);
    const r = await app.request("https://app.example/me", { headers: { cookie: jar(first) } });
    expect(r.headers.getSetCookie()).toEqual([]);
  });

  test("AC1 sensitive: 30 min idle ends it; activity renews it; 12 h ends it however active", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app } = harness(b, "sensitive");
    let cookies = await login(app, b);
    expect((await stored(cookies))!.exp).toBe(s(T0) + 1800);

    // Idle 31 min → out.
    vi.setSystemTime(T0 + 31 * 60_000);
    expect(await (await app.request("https://app.example/me", { headers: { cookie: jar(cookies) } })).json()).toEqual({ sub: null });

    // Fresh login; active every 20 min for 12 h → in all along, out at 12 h.
    vi.setSystemTime(T0);
    cookies = await login(app, b);
    let t = T0;
    while (t + 20 * 60_000 < T0 + 12 * 3600_000) {
      t += 20 * 60_000; vi.setSystemTime(t);
      const r = await app.request("https://app.example/me", { headers: { cookie: jar(cookies) } });
      expect([new Date(t).toISOString(), await r.json()]).toEqual([new Date(t).toISOString(), { sub: "user-1" }]);
      const next = r.headers.getSetCookie();
      if (next.length) cookies = next;
      expect((await stored(cookies))!.exp).toBeLessThanOrEqual(s(T0) + 43200); // never past the ceiling
    }
    vi.setSystemTime(T0 + 12 * 3600_000);
    expect(await (await app.request("https://app.example/me", { headers: { cookie: jar(cookies) } })).json()).toEqual({ sub: null });
  });

  test("AC1 sensitive: a cookie minted under «standard» (exp 7 d) is NOT trusted past 12 h when the app switches to sensitive", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0 + 13 * 3600_000);
    const b = await bid(); const { app } = harness(b, "sensitive");
    const secret = ENV.SSO_COOKIE_SECRET!;
    const longLived = await signSession({ sub: "user-1", iat: s(T0), exp: s(T0) + 604800 }, secret);
    const noIat = await signSession({ sub: "user-1", exp: s(T0) + 604800 }, secret);
    for (const v of [longLived, noIat]) {
      const r = await app.request("https://app.example/me", { headers: { cookie: `bid_session=${encodeURIComponent(v)}` } });
      expect(await r.json()).toEqual({ sub: null });
    }
    // Negative control: the same long-lived cookie inside 12 h IS trusted.
    vi.setSystemTime(T0 + 11 * 3600_000);
    const ok = await app.request("https://app.example/me", { headers: { cookie: `bid_session=${encodeURIComponent(longLived)}` } });
    expect(await ok.json()).toEqual({ sub: "user-1" });
  });

  /* AC2 — the hourly silent check */
  test("AC2: under an hour → no call; at an hour → grant_type=refresh_token, credentials omit, rotated token stored", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app, raw } = harness(b);
    const cookies = await login(app, b);
    const sid = (await stored(cookies))!.sid!;

    vi.setSystemTime(T0 + 59 * 60_000);
    await app.request("https://app.example/me", { headers: { cookie: jar(cookies) } });
    expect(b.renewals.length).toBe(0);

    vi.setSystemTime(T0 + 61 * 60_000);
    const r = await app.request("https://app.example/me", { headers: { cookie: jar(cookies) } });
    expect(await r.json()).toEqual({ sub: "user-1" });
    expect(b.renewals.map((x) => [x.body.get("grant_type"), x.body.get("refresh_token"), x.credentials])).toEqual([
      ["refresh_token", RT, "omit"],
    ]);
    const row = await sealedTokenStore(raw, ENV.SSO_COOKIE_SECRET!).get(sid);
    expect([row?.refreshToken, row?.accessToken, row?.checkedAt]).toEqual(["rt-SECRET-rotated-0002", "at-2", s(T0) + 61 * 60]);
  });

  test("AC2: BID refuses (400 invalid_grant) → app session AND tokens deleted, require sends to login", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app, raw } = harness(b);
    const cookies = await login(app, b);
    const sid = (await stored(cookies))!.sid!;
    b.answerWith(() => Response.json({ error: "invalid_grant" }, { status: 400 }));

    vi.setSystemTime(T0 + 61 * 60_000);
    const r = await app.request("https://app.example/private", { headers: { cookie: jar(cookies) } });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toMatch(/^\/auth\/login\?returnTo=/);
    expect(r.headers.getSetCookie().filter((c) => /Max-Age=0/.test(c)).map((c) => c.split("=")[0])).toEqual(["bid_session", "bid_session_idt"]);
    expect(await raw.get(sid)).toBeUndefined();
  });

  test.each([
    ["503", () => new Response("down", { status: 503 })],
    ["network", () => { throw new TypeError("fetch failed"); }],
    ["200 without a token", () => Response.json({})],
  ])("AC2: BID down (%s) does NOT log anyone out — the row is untouched", async (_n, a) => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app, raw } = harness(b);
    const cookies = await login(app, b);
    const sid = (await stored(cookies))!.sid!;
    const before = await raw.get(sid);
    b.answerWith(a as Answer);

    vi.setSystemTime(T0 + 61 * 60_000);
    const r = await app.request("https://app.example/private", { headers: { cookie: jar(cookies) } });
    expect([r.status, await r.text()]).toEqual([200, "in"]);
    expect(await raw.get(sid)).toEqual(before);
    expect(b.renewals.length).toBe(1);
    // …and it does not hammer BID on every request while it is down.
    await app.request("https://app.example/private", { headers: { cookie: jar(cookies) } });
    expect(b.renewals.length).toBe(1);
  });

  test("AC2: a session with no refresh token keeps today's behaviour — never a renewal call", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app, raw } = harness(b);
    const cookies = await login(app, b);
    const sid = (await stored(cookies))!.sid!;
    const row = (await raw.get(sid))!;
    await raw.set(sid, { sub: row.sub, accessToken: row.accessToken, expiresAt: row.expiresAt, checkedAt: 0 });
    vi.setSystemTime(T0 + 5 * 3600_000);
    const r = await app.request("https://app.example/me", { headers: { cookie: jar(cookies) } });
    expect([await r.json(), b.renewals.length]).toEqual([{ sub: "user-1" }, 0]);
  });

  /* Security review 2026-W53, H2 — the cookie alone is not a session once its tokens are gone. */
  const replay = async (app: Hono, cookie: string) => {
    const me = await app.request("https://app.example/me", { headers: { cookie } });
    const priv = await app.request("https://app.example/private", { headers: { cookie } });
    const renewed = [...me.headers.getSetCookie(), ...priv.headers.getSetCookie()].filter((c) => c.startsWith("bid_session=") && !/Max-Age=0/.test(c));
    return [((await me.json()) as { sub: string | null }).sub, priv.status, renewed.length];
  };

  test("W53 H2: after «Log ud» the old cookie is refused, every time, and never renewed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app } = harness(b);
    const old = jar(await login(app, b));
    vi.setSystemTime(T0 + 5 * 60_000);
    expect(await replay(app, old)).toEqual(["user-1", 200, 2]); // control: it works before
    await app.request("https://app.example/auth/logout", { headers: { cookie: old } });
    expect(await replay(app, old)).toEqual([null, 302, 0]);
    vi.setSystemTime(T0 + 6 * 86400_000);
    expect(await replay(app, old)).toEqual([null, 302, 0]);
  });

  test("W53 H2: after BID refused the renewal the old cookie is refused, every time, and never renewed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app } = harness(b);
    const old = jar(await login(app, b));
    b.answerWith(() => Response.json({ error: "invalid_grant" }, { status: 400 }));
    vi.setSystemTime(T0 + 61 * 60_000);
    expect(await replay(app, old)).toEqual([null, 302, 0]);
    expect(await replay(app, old)).toEqual([null, 302, 0]);
    expect(b.renewals.length).toBe(1);
  });

  test("W53 H2: a refusal counts also from a client built by the package's other entry, whose error class is another copy", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app, sso } = harness(b);
    app.get("/token", async (c) => c.text(await sso.getAccessToken(c).catch((e: Error & { reason?: string }) => `ERR ${e.reason}`)));
    (sso.client as { refreshTokens: unknown }).refreshTokens = async () => { throw Object.assign(new Error("refused"), { name: "SsoRefreshError", refused: true }); };
    const first = jar(await login(app, b)), second = jar(await login(app, b));
    vi.setSystemTime(T0 + 10 * 60_000);
    expect(await (await app.request("https://app.example/token", { headers: { cookie: first } })).text()).toBe("ERR refresh_failed");
    expect(await replay(app, first)).toEqual([null, 302, 0]);
    vi.setSystemTime(T0 + 61 * 60_000);
    expect(await replay(app, second)).toEqual([null, 302, 0]);
  });

  test("W53 H2: a renewal under way during «Log ud» does not bring the session back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app, raw } = harness(b);
    const cookies = await login(app, b); const old = jar(cookies);
    const sid = (await stored(cookies))!.sid!;
    let release!: () => void; const asked = new Promise<void>((started) => {
      b.answerWith(() => { started(); return new Promise<Response>((done) => { release = () => done(Response.json({ access_token: "at-2", refresh_token: "rt-2", expires_in: 300 })); }); });
    });
    vi.setSystemTime(T0 + 61 * 60_000);
    const running = app.request("https://app.example/me", { headers: { cookie: old } });
    await asked;
    await raw.delete(sid); // «Log ud» on another machine
    release();
    expect(((await (await running).json()) as { sub: string | null }).sub).toBe(null);
    expect(await raw.get(sid)).toBeUndefined();
    expect(await replay(app, old)).toEqual([null, 302, 0]);
  });

  test("W53 H2: BID down while an app call needs a new token does not end the session", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app, sso } = harness(b);
    app.get("/token", async (c) => c.text(await sso.getAccessToken(c).catch((e: Error & { reason?: string }) => `ERR ${e.reason}`)));
    const old = jar(await login(app, b));
    b.answerWith(() => new Response("down", { status: 503 }));
    vi.setSystemTime(T0 + 10 * 60_000);
    expect(await (await app.request("https://app.example/token", { headers: { cookie: old } })).text()).toBe("ERR refresh_failed");
    expect((await replay(app, old)).slice(0, 2)).toEqual(["user-1", 200]);
    b.answerWith(() => Response.json({ access_token: "at-3", expires_in: 300 }));
    expect(await (await app.request("https://app.example/token", { headers: { cookie: old } })).text()).toBe("at-3");
  });

  test("W53 H2: an app without a refresh token keeps its session when the access token runs out, and its row stays fresh", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app, raw, sso } = harness(b);
    app.get("/token", async (c) => c.text(await sso.getAccessToken(c).catch((e: Error & { reason?: string }) => `ERR ${e.reason}`)));
    const cookies = await login(app, b); const old = jar(cookies);
    const sid = (await stored(cookies))!.sid!;
    const { refreshToken: _none, ...row } = (await raw.get(sid))!;
    await raw.set(sid, row);
    vi.setSystemTime(T0 + 2 * 3600_000);
    expect(await (await app.request("https://app.example/token", { headers: { cookie: old } })).text()).toBe("ERR expired");
    expect((await replay(app, old)).slice(0, 2)).toEqual(["user-1", 200]);
    expect([(await raw.get(sid))!.checkedAt, b.renewals.length]).toEqual([s(T0) + 2 * 3600, 0]);
  });

  /* AC3 — the refresh token only server-side, and sealed */
  test("AC3: the app's store holds the refresh token SEALED; the cookie never carries it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app, raw } = harness(b);
    const cookies = await login(app, b);
    const session = (await stored(cookies))!;
    const row = (await raw.get(session.sid!))!;
    expect(row.refreshToken!.startsWith("enc:v1:")).toBe(true);
    expect(JSON.stringify(row)).not.toContain(RT);
    expect(JSON.stringify(row)).not.toContain("at-1");
    // The cookie, DECODED (signed, not encrypted — so read its payload), carries neither.
    expect(JSON.stringify(session)).not.toContain(RT);
    expect(cookies.join(";")).not.toContain(RT);
    // Opens with the right secret, not with another.
    expect((await sealedTokenStore(raw, ENV.SSO_COOKIE_SECRET!).get(session.sid!))!.refreshToken).toBe(RT);
    expect(await sealedTokenStore(raw, "x".repeat(64)).get(session.sid!)).toBeUndefined();
  });

  test("AC3: a plaintext row from 0.23 is still read (no mass logout on upgrade) and sealed on its next write", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0);
    const b = await bid(); const { app, raw } = harness(b);
    const cookies = await login(app, b);
    const sid = (await stored(cookies))!.sid!;
    await raw.set(sid, { sub: "user-1", accessToken: "at-old", refreshToken: RT, expiresAt: s(T0) + 300 });
    vi.setSystemTime(T0 + 61 * 60_000);
    await app.request("https://app.example/me", { headers: { cookie: jar(cookies) } });
    expect(b.renewals.map((x) => x.body.get("refresh_token"))).toEqual([RT]);
    expect((await raw.get(sid))!.refreshToken!.startsWith("enc:v1:")).toBe(true);
  });
});

/**
 * F084.187 — behind Fly's proxy the app sees http://<host>/…, and the public
 * scheme only in X-Forwarded-Proto. Reported by mailworker (#50018, measured live):
 * bid_session and bid_session_tx were set WITHOUT Secure in production.
 */
describe("cookies are Secure behind a TLS-terminating proxy", () => {
  async function loginCookie(url: string, headers: Record<string, string> = {}) {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl });
    const { app } = ssoRoutes({ config: loadSsoConfig(ENV), client });
    const res = await app.request(url, { headers });
    const h = res.headers.get("set-cookie");
    if (!h) throw new Error("/login set no cookie");
    return h;
  }
  test("http inside, X-Forwarded-Proto: https outside → Secure", async () => {
    expect(await loginCookie("http://app.example/login", { "x-forwarded-proto": "https" })).toMatch(/;\s*Secure(;|$)/);
  });
  test("a proxy chain «https, http» is read by its FIRST (client-facing) hop → Secure", async () => {
    expect(await loginCookie("http://app.example/login", { "x-forwarded-proto": "https, http" })).toMatch(/;\s*Secure(;|$)/);
  });
  test("plain https → Secure", async () => {
    expect(await loginCookie("https://app.example/login")).toMatch(/;\s*Secure(;|$)/);
  });
  test("negative control: localhost over plain http stays without Secure (local dev must still work)", async () => {
    expect(await loginCookie("http://localhost:3000/login")).not.toMatch(/Secure/);
  });
});

/**
 * F084.188 — cookie tossing (mailworker #50018, N1). A sibling subdomain can set
 * bid_session_tx / bid_session with Domain=.broberg.ai; the browser sends BOTH, and the
 * planted one may come first. It cannot carry our signature, so it gives no access —
 * but readCookie took the FIRST value, so login and the session failed. Owner 18/11:
 * «tag den der verificerer».
 */
describe("a planted cookie of the same name cannot shadow ours (F084.188)", () => {
  async function setup() {
    const idp = await makeIdp();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl, minRefetchIntervalMs: 0 });
    const { app } = ssoRoutes({ config: loadSsoConfig(ENV), client });
    return { idp, app };
  }
  test("/callback succeeds when a forged bid_session_tx is sent BEFORE the real one", async () => {
    const { idp, app } = await setup();
    const login = await app.request("https://app.example/login");
    const real = login.headers.get("set-cookie")!.split(";")[0]!;
    const authorize = new URL(login.headers.get("location")!);
    idp.echo(authorize.searchParams.get("nonce")!);
    const cb = await app.request("https://app.example/callback?" + new URLSearchParams({ code: "the-code", state: authorize.searchParams.get("state")! }), {
      headers: { cookie: `bid_session_tx=planted.by-a-sibling; ${real}` },
    });
    expect(cb.status).toBe(302);
    expect(cb.headers.getSetCookie().some((c) => c.startsWith("bid_session=") && !c.startsWith("bid_session=;"))).toBe(true);
  });
  test("a session: a forged bid_session BEFORE the real one does not log the user out", async () => {
    const { idp } = await setup();
    const client = createSsoClient(loadSsoConfig(ENV), { fetchImpl: idp.fetchImpl, minRefetchIntervalMs: 0 });
    const sso = ssoRoutes({ config: loadSsoConfig(ENV), client });
    const app = new Hono();
    app.get("/me", sso.attach, (c) => c.json({ sub: getSession(c)?.sub ?? null }));
    const now = Math.floor(Date.now() / 1000);
    const real = await signSession({ sub: "user-real", iat: now, exp: now + 3600 } as never, ENV.SSO_COOKIE_SECRET!);
    const me = async (cookie: string) => ((await (await app.request("https://app.example/me", { headers: { cookie } })).json()) as { sub: string | null }).sub;
    expect(await me(`bid_session=planted.by-a-sibling; bid_session=${real}`)).toBe("user-real");
    expect(await me("bid_session=planted.by-a-sibling")).toBe(null);
  });
  test("negative control: ONLY a forged bid_session_tx is still refused", async () => {
    const { app } = await setup();
    const cb = await app.request("https://app.example/callback?code=x&state=y", { headers: { cookie: "bid_session_tx=planted.by-a-sibling" } });
    expect(cb.headers.getSetCookie().some((c) => c.startsWith("bid_session=") && !c.startsWith("bid_session=;"))).toBe(false);
  });
});
