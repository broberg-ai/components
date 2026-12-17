// F007.20 — @broberg/mcp/bid: BID login for an MCP server, as an OPT-IN sub-entry.
//
// Owner 17 Dec 2026, option A: BID as an additive part of the kit — new servers get
// BID login without writing the wiring, and nothing changes for an app that built its
// own (`.`, `./oauth` and `./oauth-web` are untouched).
//
// The shape every BID-protected MCP server in the fleet had re-typed (mail-mcp, sales,
// echo, field; cardmem's own F056 is the same shape): the MCP server is its OWN OAuth
// authorization server (oauth-web: DCR, PKCE, consent, tokens), and the person behind
// the /authorize step is whoever the app's BID session says it is. This file composes
// exactly that, once:
//
//   /authorize, no BID session  → 302 to `${publicUrl}${loginPath}/login?returnTo=…`
//   BID session, allow(sub) no  → access_denied
//   BID session, allow(sub) yes → the token acts for that sub with the configured scope
//   every /mcp call             → bearer verified AND allow(sub) asked again, so
//                                 removing someone takes effect at the next call
//
// `allow` is REQUIRED. There is no default of «anyone with a BID account»: an account
// alone is not access (BID's own rule for apps).
//
// The session is read the way @broberg/sso itself reads it (F084.188): every cookie
// under the session name is tried and only one carrying OUR signature counts, so a
// planted sibling cookie with the same name can neither shadow nor impersonate. A
// plain `readCookie` (first one wins) is what an app wrote by hand.
//
// BID login itself stays @broberg/sso's job: the app mounts `ssoRoutes({ loginPath })`.
// Not in scope: BID as the OAuth server itself (BID's plan F15). When that lands, this
// is the one place to switch.
import { loadSsoConfig, readCookies, verifySession, type SessionPayload } from "@broberg/sso";
import { createOAuthRoutes, createInMemoryClientStore, type OAuthRoutes, type OAuthWebConfig } from "./oauth-web";
import type { Principal, ToolContext } from "./types";

type MaybePromise<T> = T | Promise<T>;

export interface BidMcpAuthConfig {
  /** The server's public origin, e.g. "https://mail.example". The MCP endpoint is `${publicUrl}${mcpPath}`. */
  publicUrl: string;
  /** Signs the server's own OAuth codes and tokens. `openssl rand -hex 32`, from the vault. */
  oauthSecret: string;
  /** The scopes this server issues; the first is what an approved token carries. At least one. */
  scopes: string[];
  /** REQUIRED: may this BID `sub` use the server? Asked at /authorize AND on every call. */
  allow: (sub: string) => MaybePromise<boolean>;
  /** Where the app mounted `ssoRoutes` (its BID login). Default "/auth". */
  loginPath?: string;
  /** The MCP endpoint path. Default "/mcp". */
  mcpPath?: string;
  /** The BID session cookie's name and secret. Default: `loadSsoConfig()` (the app's own sso env). */
  sso?: { cookieName: string; cookieSecret: string };
  /** The DCR client store. Default in-memory (one instance); pass a persistent one for several replicas. */
  clients?: OAuthWebConfig["clients"];
  /** Anything else oauth-web accepts (redirect hosts, consent page, consumeCode …). */
  oauth?: Omit<Partial<OAuthWebConfig>, "secret" | "issuer" | "resource" | "scopesSupported" | "clients" | "authorize">;
}

export interface BidMcpAuth {
  /** The OAuth 2.1 routes (metadata, /register, /authorize, /token, /revoke). Mount with `oauth.handle`. */
  oauth: OAuthRoutes;
  /** For `createHttpMcpHandler({ authenticate })`: a verified, allowed bearer → principal + your ctx. Throws otherwise. */
  authenticate<Ctx>(ctx: Ctx): (req: Request) => Promise<ToolContext<Ctx>>;
  /** For the /mcp route: `null` = let the call through; otherwise the 401 challenge to return. */
  guard(req: Request): Promise<Response | null>;
  /** The request's BID session (our signature only), or null. Exposed for the app's own pages. */
  readSession(req: Request): Promise<SessionPayload | null>;
}

export function createBidMcpAuth(config: BidMcpAuthConfig): BidMcpAuth {
  if (typeof config.allow !== "function") {
    throw new Error("createBidMcpAuth: `allow` is required — an account alone is not access; pass (sub) => boolean");
  }
  if (!Array.isArray(config.scopes) || config.scopes.length === 0) {
    throw new Error("createBidMcpAuth: at least one scope is required");
  }
  const publicUrl = new URL(config.publicUrl).origin;
  // Trailing slashes trimmed by a loop, not /\/+$/ (CodeQL js/polynomial-redos on config input).
  let loginPath = config.loginPath ?? "/auth";
  while (loginPath.endsWith("/")) loginPath = loginPath.slice(0, -1);
  const mcpPath = config.mcpPath ?? "/mcp";
  const sso = config.sso ?? (() => { const c = loadSsoConfig(); return { cookieName: c.cookieName, cookieSecret: c.cookieSecret }; })();
  const scope = config.scopes.join(" ");

  async function readSession(req: Request): Promise<SessionPayload | null> {
    for (const v of readCookies(req.headers.get("cookie"), sso.cookieName)) {
      const s = await verifySession(v, sso.cookieSecret);
      if (s) return s;
    }
    return null;
  }

  const oauth = createOAuthRoutes({
    ...config.oauth,
    secret: config.oauthSecret,
    issuer: publicUrl,
    resource: `${publicUrl}${mcpPath}`,
    scopesSupported: config.scopes,
    clients: config.clients ?? createInMemoryClientStore(),
    authorize: async (req) => {
      const session = await readSession(req);
      if (!session) {
        const url = new URL(req.url);
        const back = encodeURIComponent(url.pathname + url.search);
        return { response: new Response(null, { status: 302, headers: { location: `${publicUrl}${loginPath}/login?returnTo=${back}` } }) };
      }
      if (!(await config.allow(session.sub))) return { deny: "access_denied" };
      return { sub: session.sub, scope };
    },
  });

  /** The allowed principal behind a bearer, or null. Never throws. */
  async function principalOf(req: Request): Promise<Principal | null> {
    let info;
    try {
      info = await oauth.verifyBearer(req);
    } catch {
      return null;
    }
    const sub = info.extra?.sub;
    if (typeof sub !== "string" || !sub) return null;
    if (!(await config.allow(sub))) return null;
    return { userId: sub, scopes: info.scopes };
  }

  return {
    oauth,
    readSession,
    authenticate<Ctx>(ctx: Ctx) {
      return async (req: Request) => {
        const principal = await principalOf(req);
        if (!principal) throw new Error("not allowed");
        return { principal, ctx };
      };
    },
    async guard(req: Request) {
      return (await principalOf(req)) ? null : oauth.challenge();
    },
  };
}
