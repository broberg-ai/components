// F007.20 — @broberg/mcp/bid: BID login for an MCP server, composed from
// oauth-web + @broberg/sso. Every test uses a REAL signed sso session cookie.
import { describe, it, expect } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { signSession } from "@broberg/sso";
import { createBidMcpAuth, type BidMcpAuthConfig } from "../src/bid";

const PUBLIC = "https://x.example";
const COOKIE = "bid_session";
const COOKIE_SECRET = "cookie-secret-cookie-secret-cookie-secret-0123";
const OAUTH_SECRET = "oauth-secret-oauth-secret-oauth-secret-0123456";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function pkce() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}
const cookieFor = async (sub: string, secret = COOKIE_SECRET) =>
  signSession({ sub, exp: Math.floor(Date.now() / 1000) + 3600 }, secret);

function make(allowed: Set<string>, extra: Partial<BidMcpAuthConfig> = {}) {
  return createBidMcpAuth({
    publicUrl: PUBLIC,
    oauthSecret: OAUTH_SECRET,
    scopes: ["x:read"],
    allow: (sub) => allowed.has(sub),
    sso: { cookieName: COOKIE, cookieSecret: COOKIE_SECRET },
    ...extra,
  });
}

async function register(bid: ReturnType<typeof make>) {
  const res = await bid.oauth.handle(
    new Request(`${PUBLIC}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [REDIRECT] }) }),
  );
  return (await res!.json()) as { client_id: string };
}

function authorizeUrl(clientId: string, challenge: string) {
  const u = new URL(`${PUBLIC}/authorize`);
  u.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", scope: "x:read" }).toString();
  return u;
}

/** GET /authorize with the cookie header, approve the consent page, exchange the code. */
async function tokenFor(bid: ReturnType<typeof make>, cookieHeader: string): Promise<string> {
  const client = await register(bid);
  const { verifier, challenge } = pkce();
  const url = authorizeUrl(client.client_id, challenge);
  const page = await bid.oauth.handle(new Request(url, { headers: { cookie: cookieHeader } }));
  expect(page!.status).toBe(200);
  const html = await page!.text();
  const fields = new URLSearchParams();
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
    // &amp; LAST, so «&amp;lt;» stays «&lt;» (CodeQL js/double-escaping).
    fields.set(m[1]!, m[2]!.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  }
  fields.set("decision", "approve");
  const post = await bid.oauth.handle(
    new Request(`${PUBLIC}/authorize`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookieHeader }, body: fields.toString() }),
  );
  const code = new URL(post!.headers.get("location")!).searchParams.get("code")!;
  const tok = await bid.oauth.handle(
    new Request(`${PUBLIC}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: client.client_id }).toString(),
    }),
  );
  return ((await tok!.json()) as { access_token: string }).access_token;
}

const mcpReq = (token?: string) => new Request(`${PUBLIC}/mcp`, { method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("@broberg/mcp/bid — construction is fail-closed", () => {
  it("refuses to be built without allow (no «anyone with a BID account»)", () => {
    expect(() => createBidMcpAuth({ publicUrl: PUBLIC, oauthSecret: OAUTH_SECRET, scopes: ["x:read"], sso: { cookieName: COOKIE, cookieSecret: COOKIE_SECRET } } as unknown as BidMcpAuthConfig)).toThrow(/allow/);
  });
  it("refuses an empty scope list", () => {
    expect(() => make(new Set(), { scopes: [] })).toThrow(/scope/);
  });
});

describe("@broberg/mcp/bid — /authorize uses the BID session", () => {
  it("no BID session → 302 to the app's BID login with returnTo = the authorize URL", async () => {
    const bid = make(new Set(["alice"]));
    const client = await register(bid);
    const url = authorizeUrl(client.client_id, pkce().challenge);
    const res = await bid.oauth.handle(new Request(url));
    expect(res!.status).toBe(302);
    const loc = new URL(res!.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe(`${PUBLIC}/auth/login`);
    expect(loc.searchParams.get("returnTo")).toBe(url.pathname + url.search);
  });

  it("honours a custom loginPath", async () => {
    const bid = make(new Set(["alice"]), { loginPath: "/sso" });
    const client = await register(bid);
    const res = await bid.oauth.handle(new Request(authorizeUrl(client.client_id, pkce().challenge)));
    expect(new URL(res!.headers.get("location")!).pathname).toBe("/sso/login");
    // Trailing slashes on loginPath are trimmed (no double slash in the redirect).
    const slashed = make(new Set(["alice"]), { loginPath: "/sso///" });
    const c2 = await register(slashed);
    const res2 = await slashed.oauth.handle(new Request(authorizeUrl(c2.client_id, pkce().challenge)));
    expect(new URL(res2!.headers.get("location")!).pathname).toBe("/sso/login");
  });

  it("a BID session whose sub allow() refuses → access_denied, no code", async () => {
    const bid = make(new Set(["alice"]));
    const client = await register(bid);
    const res = await bid.oauth.handle(
      new Request(authorizeUrl(client.client_id, pkce().challenge), { headers: { cookie: `${COOKIE}=${await cookieFor("mallory")}` } }),
    );
    const loc = new URL(res!.headers.get("location")!);
    expect(loc.searchParams.get("error")).toBe("access_denied");
    expect(loc.searchParams.get("code")).toBeNull();
  });

  it("an allowed BID session → a token bound to that sub with the configured scope", async () => {
    const bid = make(new Set(["alice"]));
    const token = await tokenFor(bid, `${COOKIE}=${await cookieFor("alice")}`);
    const tc = await bid.authenticate({ db: 1 })(mcpReq(token));
    expect(tc.principal.userId).toBe("alice");
    expect(tc.principal.scopes).toEqual(["x:read"]);
    expect(tc.ctx).toEqual({ db: 1 });
  });
});

describe("@broberg/mcp/bid — session read like @broberg/sso (F084.188)", () => {
  it("a forged sibling cookie first does not shadow the real session", async () => {
    const bid = make(new Set(["alice"]));
    const forged = await cookieFor("mallory", "some-other-secret-some-other-secret-0123456");
    const real = await cookieFor("alice");
    expect((await bid.readSession(new Request(PUBLIC, { headers: { cookie: `${COOKIE}=${forged}; ${COOKIE}=${real}` } })))?.sub).toBe("alice");
  });
  it("only a forged cookie → no session (login redirect)", async () => {
    const bid = make(new Set(["mallory"]));
    const forged = await cookieFor("mallory", "some-other-secret-some-other-secret-0123456");
    expect(await bid.readSession(new Request(PUBLIC, { headers: { cookie: `${COOKIE}=${forged}` } }))).toBeNull();
    const client = await register(bid);
    const res = await bid.oauth.handle(new Request(authorizeUrl(client.client_id, pkce().challenge), { headers: { cookie: `${COOKIE}=${forged}` } }));
    expect(res!.status).toBe(302);
    expect(new URL(res!.headers.get("location")!).pathname).toBe("/auth/login");
  });
});

describe("@broberg/mcp/bid — every /mcp call re-checks allow()", () => {
  it("guard: no / invalid bearer → 401 challenge pointing at the protected-resource metadata", async () => {
    const bid = make(new Set(["alice"]));
    for (const r of [mcpReq(), mcpReq("not-a-token")]) {
      const res = await bid.guard(r);
      expect(res!.status).toBe(401);
      expect(res!.headers.get("www-authenticate")).toContain("resource_metadata");
    }
  });

  it("a token minted while allowed is refused at once after allow() flips — guard AND authenticate", async () => {
    const allowed = new Set(["alice"]);
    const bid = make(allowed);
    const token = await tokenFor(bid, `${COOKIE}=${await cookieFor("alice")}`);
    expect(await bid.guard(mcpReq(token))).toBeNull();
    allowed.delete("alice");
    expect((await bid.guard(mcpReq(token)))!.status).toBe(401);
    await expect(bid.authenticate({})(mcpReq(token))).rejects.toThrow(/not allowed/);
  });

  it("a token from ANOTHER server's secret is refused", async () => {
    const other = createBidMcpAuth({ publicUrl: PUBLIC, oauthSecret: "another-oauth-secret-another-oauth-secret-01", scopes: ["x:read"], allow: () => true, sso: { cookieName: COOKIE, cookieSecret: COOKIE_SECRET } });
    const foreign = await tokenFor(other, `${COOKIE}=${await cookieFor("alice")}`);
    expect((await make(new Set(["alice"])).guard(mcpReq(foreign)))!.status).toBe(401);
  });

  it("allow may be async", async () => {
    const bid = make(new Set(), { allow: async (sub) => sub === "alice" });
    const token = await tokenFor(bid, `${COOKIE}=${await cookieFor("alice")}`);
    expect(await bid.guard(mcpReq(token))).toBeNull();
  });
});
