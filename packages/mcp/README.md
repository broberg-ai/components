# @broberg/mcp

Genuinely-reusable MCP-server toolkit for the broberg.ai fleet. **Not slim** — it
covers the whole estate's real MCP surface by composition, so a new server starts
fresh on it (not only a strangler-migration of an existing one). It owns the
plumbing — transports, auth, the tool-dispatch loop, audit — and never your domain
tools.

Designed from a code-anchored cross-repo survey of every MCP-owning repo
(cardmem · cms · musicquiz · trail · buddy). Plan: `docs/features/F007-mcp-toolkit.md`.

```bash
npm i @broberg/mcp @modelcontextprotocol/sdk zod
# for the OAuth sub-entry only:  npm i express jose
```

- **Transports** *(separate composable factories)*: `createStdioMcpServer` · `createHttpMcpHandler` (Streamable-HTTP, **stateless** per-request) · `createSseMcpHandler` (Node SSE) · `createWebSseMcpHandler` (Web-Streams SSE for Next App Router / Bun / Deno). SSE is session-stateful with a **TTL-swept registry** (no leak); Streamable-HTTP needs no session state at all.
- **Auth** *(composable, all resolve to one `Principal`)*: `validateBearerKey` + `hasScope` (static, timing-safe) · `resolve3TierAuth` (API-key → session → bootstrap cascade, host callbacks) · `@broberg/mcp/oauth` (OAuth 2.1 PKCE via the SDK's `mcpAuthRouter`). · **`@broberg/mcp/bid` — BID login, recommended for a new server (0.12.1)**, see [BID login](#bid-login--recommended-for-a-new-server-0121).
- **One typed `defineTool` registry** drives BOTH the low-level `Server` and the high-level `McpServer` from a single definition — with a `kind` write-guard, optional per-tool `scopes` (AND), a uniform `{ content, isError }` envelope, arg-validation, and an audit hook. Kills the per-repo switch / JSON-schema / coercion boilerplate.

> **Peers you must install yourself.** `@modelcontextprotocol/sdk` (`>=1.12`) is a
> **required** peer and is *not* installed automatically — a missing one shows up
> only when the server fails to boot. `express` + `jose` are optional (OAuth only).

> **zod `^4.6.6` (since 0.11.0; was `^3 || ^4` from 0.5.0).** zod 3 is no longer
> accepted — it is hit by GHSA-mrhx-c7xc-m3w5 and gets no patch (see
> [zod ≥ 4.6.6](#zod--466-security)). The toolkit uses zod's own `z.toJSONSchema()`
> (draft-2020-12, what MCP wants). Still **dedupe to a single zod major** in your consumer —
> better-auth pulls zod4 while older MCP SDKs peer zod3, and two SDK copies give
> incompatible `Server<>` types. If a shape ever fails to convert, the toolkit
> now **throws `EmptyInputSchemaError`** instead of quietly registering a tool
> with no declared inputs; `inputJsonSchema` on a tool def bypasses conversion
> entirely if you already hold a JSON Schema.

## Define tools once

```ts
import { defineTool } from "@broberg/mcp";
import { z } from "zod";

export const tools = [
  defineTool({
    name: "get_user",
    description: "Fetch a user by id",
    kind: "read",
    inputSchema: { id: z.string() },                  // raw Zod shape, not z.object(...)
    handler: async ({ id }, { ctx }) => JSON.stringify(await ctx.db.user(id)),
  }),
  defineTool({
    name: "delete_user",
    description: "Delete a user",
    kind: "write",                                    // a read-only principal is refused
    scopes: ["users:write"],                          // AND scope-gate
    inputSchema: { id: z.string() },
    handler: async ({ id }, { ctx }) => { await ctx.db.del(id); return "deleted"; },
  }),
];
```

The same `tools` array feeds every transport below. Dispatch is pure and shared:
*find → write-guard → scope-gate → validate → handle → envelope → audit.*

A handler returns a string (auto-wrapped as text) or a `ToolResult` whose
`content` is any MCP block — `text` · `image` · `audio` · `resource_link` ·
`resource`. So a tool can return media an MCP client (Claude/ChatGPT) renders
inline, not just a link:

```ts
import { imageResult } from "@broberg/mcp";
defineTool({
  name: "get_photo",
  description: "Return a photo inline",
  inputSchema: { id: z.string() },
  handler: async ({ id }, { ctx }) => imageResult(await ctx.photoBase64(id), "image/webp"),
});
```

> `ToolResult.content` is a typed union (0.3.0+); reading `.text` off a block now
> needs a narrow (`block.type === "text"`). Returning blocks is unaffected.

### Annotations: `readOnlyHint` follows `kind` (0.8.0, F007.15)

`tools/list` now sends MCP `annotations` on every tool. `readOnlyHint` is **derived from `kind`** (read, the default → `true`; write → `false`) and cannot be set by hand, so a write tool can never advertise itself as read-only to a client that trusts the hint (Scout attaches only `readOnlyHint === true` tools). Add the other hints yourself:

```ts
defineTool({ name: "delete_note", kind: "write", annotations: { destructiveHint: true, idempotentHint: true }, … })
```

Both registration paths (`registerTools` on a `Server`, `registerMcpServerTools` on an `McpServer`) send the same annotations.

## Pick a transport

**stdio** (trail / buddy shape — `.mcp.json` subprocess):

```ts
import { createStdioMcpServer } from "@broberg/mcp";
const { start } = createStdioMcpServer({
  name: "my-mcp", version: "1.0.0", tools,
  getContext: () => ({ principal: {}, ctx: { db } }),  // env-injected, resolved once
  guardSubagents: true,                                // opt-in: exit under `claude -p` / fork
  onShutdown: () => db.checkpoint(),                   // WAL-safe SIGTERM
});
await start();
```

**Streamable-HTTP** (cardmem shape — stateless, leak-free, multi-replica-safe).
The handler already IS a Web route handler:

```ts
import { createHttpMcpHandler } from "@broberg/mcp";
const handler = createHttpMcpHandler({ name: "my-mcp", version: "1.0.0", tools, authenticate });
// Next App Router:  export const POST = handler;
// Hono / Bun:       app.all("/mcp", (c) => handler(c.req.raw));
```

**SSE** (session-stateful, TTL-swept). Stack A (Web-Streams) and Node:

```ts
import { createWebSseMcpHandler, toSseRoutes } from "@broberg/mcp";
const mcp = createWebSseMcpHandler({ name: "my-mcp", version: "1.0.0", tools, authenticate });
export const { GET, POST } = toSseRoutes(mcp);          // Next App Router route.ts

// Express (Node):
import { createSseMcpHandler, mountNodeSse } from "@broberg/mcp";
mountNodeSse(app, createSseMcpHandler({ name: "my-mcp", version: "1.0.0", tools }));
```

Every transport factory also accepts **`instructions?: string`** (0.4.0+) —
server-level intro text ("what this server is + how to use it") passed straight
into the MCP `initialize` result, so the connecting client/model sees it on
connect, alongside the per-tool descriptions:

```ts
createHttpMcpHandler({
  name: "club", version: "1.0.0", tools, authenticate,
  instructions: "Read-only club MCP. Search, read, list — never writes.",
});
```

They also accept **`icons`** and **`websiteUrl`** (0.10.0, F007.17), sent in
`serverInfo` (MCP 2025-11-25) so a client can show your app's own icon:

```ts
createHttpMcpHandler({
  name: "jam", version: "1.0.0", tools,
  icons: [{ src: "https://jam.example/apple-touch-icon.png", mimeType: "image/png", sizes: ["180x180"] }],
  websiteUrl: "https://jam.example",
});
```

Without them `serverInfo` is exactly `{ name, version }`, as before. **Not
measured:** whether claude.ai shows `serverInfo.icons` or the favicon of the
registrable domain.

`createHttpMcpHandler` accepts **`maxRequestBodySize`** (0.16.0), in bytes. Since
`@modelcontextprotocol/sdk` 1.32 a request over **4 MiB is answered 413**; raise the
limit when a tool takes files. Base64 adds a third, so an 8 MB file is about 11 MB:

```ts
createHttpMcpHandler({ name: "files", version: "1.0.0", tools, authenticate, maxRequestBodySize: 12 * 1024 * 1024 });
```

Omitted = the SDK's default. A value that is not a positive number throws when the
handler is created. An SDK older than 1.32 has no such limit and ignores the option.

## BID login — recommended for a new server (0.12.1)

The fleet has ONE login (BID, id.broberg.ai). `@broberg/mcp/bid` composes `./oauth-web`
with `@broberg/sso`: your server stays its own OAuth server (DCR, PKCE, consent, tokens
for claude.ai / ChatGPT / Claude Code), and the person behind `/authorize` is whoever
the app's BID session says. Opt-in: every other auth model below is unchanged, and an
app that wired BID by hand keeps working as it is.

```bash
npm i @broberg/mcp @broberg/sso @modelcontextprotocol/sdk zod hono
```

```ts
import { Hono } from "hono";
import { ssoRoutes } from "@broberg/sso/hono";
import { createHttpMcpHandler } from "@broberg/mcp";
import { createBidMcpAuth } from "@broberg/mcp/bid";

const ALLOWED = new Set(process.env.MCP_ALLOWED_SUBS!.split(","));   // BID subs
const bid = createBidMcpAuth({
  publicUrl: "https://x.example",
  oauthSecret: process.env.OAUTH_SECRET!,          // openssl rand -hex 32, from the vault
  scopes: ["x:read"],
  allow: (sub) => ALLOWED.has(sub),                // REQUIRED; asked again on every call
});
const mcp = createHttpMcpHandler({ name: "x", version: "1.0.0", tools, authenticate: bid.authenticate({ db }) });

const app = new Hono();
app.route("/auth", ssoRoutes({ loginPath: "/auth" }).app);        // BID login (@broberg/sso)
app.use("*", async (c, next) => (await bid.oauth.handle(c.req.raw)) ?? next());
app.all("/mcp", async (c) => (await bid.guard(c.req.raw)) ?? mcp(c.req.raw));
```

- **No BID session** at `/authorize` → 302 to `${publicUrl}/auth/login?returnTo=…` (`loginPath` if you mounted sso elsewhere).
- **`allow(sub)` false** → `access_denied`. There is no «anyone with a BID account» default: construction throws without `allow`.
- **Every `/mcp` call** verifies the bearer AND asks `allow(sub)` again, so removing someone takes effect at their next call.
- **The session is read as `@broberg/sso` reads it** (F084.188): every same-named cookie is tried and only one carrying your signature counts. A hand-written `readCookie` (first one wins) can be shadowed by a planted sibling.
- Cookie name/secret come from the app's sso env (`loadSsoConfig()`); pass `sso: { cookieName, cookieSecret }` to override. Several replicas → pass a persistent `clients` store and `oauth.consumeCode`.
- Not in scope: BID as the OAuth server itself (BID's plan F15). When it lands, this sub-entry is where the switch happens.

## Pick an auth model

`authenticate(req)` resolves a `ToolContext` ({ principal, ctx }); throw to 401.

```ts
// 1 — static Bearer + scopes
import { validateBearerKey } from "@broberg/mcp";
const authenticate = (req: Request) => {
  const r = validateBearerKey(req.headers.get("authorization"), KEYS);
  if (!r.authenticated) throw new Error(r.error);
  return { principal: { scopes: r.scopes }, ctx: { db } };
};

// 2 — hashed 3-tier cascade (host supplies each lookup; e.g. @broberg/apikey hashKey)
import { resolve3TierAuth } from "@broberg/mcp";
const authenticate = resolve3TierAuth<Request>({
  apiKeyPrefix: "pa_",
  apiKey: async (tok) => lookupHashedKey(hashKey(tok)),   // → Principal | null
  session: async (req) => sessionFromCookie(req),         // → Principal | null
});
```

```ts
// 3 — OAuth 2.1 PKCE  (sub-entry; needs express + jose)
import { createOAuthProvider, mountOAuthRouter, bearerAuth, createInMemoryClientStore } from "@broberg/mcp/oauth";
const provider = createOAuthProvider({
  secret: process.env.OAUTH_SECRET!,                      // openssl rand -hex 32
  issuer: "https://mcp.example",
  clients: createInMemoryClientStore(),                   // DCR; back with shared storage for multi-replica
  approve: async (client, params) => isAllowed(client, params), // REQUIRED since 0.9.1 — `() => true` only if you mean it
});
mountOAuthRouter(app, { provider, issuerUrl: "https://mcp.example" });
app.post("/mcp", bearerAuth(provider, ["read"]), mcpRoute);
```

The SDK ships the endpoints (`/authorize`, `/token`, `/register`, `/revoke`,
`/.well-known/*`) and does the PKCE S256 compare; this provider issues stateless
HS256 tokens (auth-code / access / refresh) so there's no token database.

### SECURITY — 0.9.1: `approve` is required in `@broberg/mcp/oauth` (2026-W41 H1)

Up to 0.8.0 `createOAuthProvider` approved every authorization request when you did not pass
`approve` — anyone who asked got a code and a token with the scope they asked for, with no login.
Now it refuses to build without `approve`, and only an answer of exactly `true` approves. If
auto-approval is what you want (a first-party client behind something else), say so:
`approve: () => true`. `@broberg/mcp/oauth-web` was never affected — it has its own signed consent.

### SECURITY — 0.7.0 closes a one-click token theft in `oauth-web` (F007.14)

**Upgrade if you use `@broberg/mcp/oauth-web`.** Up to 0.6.0, `/register` took any
`redirect_uri` and `/authorize` issued a code the moment your `authorize`
callback returned `{ sub }`. Your callback reads a session cookie, and
`SameSite=Lax` sends it on a click — so a link with an attacker's own client and
redirect gave the attacker a token for a logged-in member who saw nothing. PKCE
does not help: the attacker owns the verifier. Measured at xrt81 (4 Oct 2026).

What 0.7.0 does, and what it changes for you:

- **Redirect allowlist.** `allowedRedirectHosts` (default `claude.ai`, `claude.com`,
  `chatgpt.com`, `chat.openai.com`, and since 0.12.3 `callback.mistral.ai`; loopback always allowed; other hosts must be
  https), checked at `/register` **and** `/authorize` (clients registered before
  0.7.0 included). A connector on another host must be added.
- **Consent page.** When your callback approves, the member now sees which
  client, which redirect host and which scopes, and presses **Godkend / Allow**.
  The code is issued only on that POST, which carries a signed token bound to
  the member, client, redirect and PKCE challenge (5 minutes). The page cannot
  be framed. Change the language with `consentLang: "en"`, or render your own
  with `renderConsent` (keep every `fields` entry as a hidden input).
  **Your `authorize` callback is called on both the GET and the POST**; it
  already reads the session, so nothing changes there.
- **Single-use codes.** `/token` redeems a code once. The default memory store
  is right for one instance; with several replicas, pass `consumeCode(jti, expiresAt)`
  backed by your database.

### claude.ai / ChatGPT remote connector on Stack B — `@broberg/mcp/oauth-web`

A remote MCP a user adds to **claude.ai (incl. iPhone) or ChatGPT** must speak
**OAuth 2.1 + Dynamic Client Registration** (a static key is rejected). The SDK's
OAuth router is Express-only; `@broberg/mcp/oauth-web` is the framework-free
equivalent that mounts in **Hono / Bun / Next** — and the `/authorize` step
delegates to *your* member login, so the token carries the **member's own id**
(`sub`), not a shared key. Needs `jose` (peer), no express.

```ts
import { createOAuthRoutes, createInMemoryClientStore } from "@broberg/mcp/oauth-web";
import { createHttpMcpHandler } from "@broberg/mcp";

const routes = createOAuthRoutes({
  secret: process.env.OAUTH_SECRET!,            // openssl rand -hex 32
  issuer: "https://club.example",               // your origin
  resource: "https://club.example/mcp",         // the MCP endpoint these tokens are for
  scopesSupported: ["club:read"],
  clients: createInMemoryClientStore(),         // DCR — back with your DB so claude.ai's client_id survives a redeploy
  authorize: (req, params) => {
    const member = memberFromSession(req);      // YOUR existing login (cookie / magic-link / Apple / Google)
    if (!member) return { response: Response.redirect(`/login?return=${encodeURIComponent(req.url)}`) };
    return { sub: member.id, scope: "club:read" };   // token now acts for THIS member
  },
});

const mcp = createHttpMcpHandler({
  name: "club", version: "1.0.0", tools,
  authenticate: async (req) => {
    const info = await routes.verifyBearer(req);                    // throws if no/invalid token
    return { principal: { userId: info.extra?.sub as string, scopes: info.scopes }, ctx: { db } };
  },
});

// Hono (Bun): OAuth routes first, then the gated /mcp endpoint.
app.use("*", async (c, next) => (await routes.handle(c.req.raw)) ?? next());
app.all("/mcp", async (c) => {
  try { await routes.verifyBearer(c.req.raw); } catch { return routes.challenge(); } // 401 + WWW-Authenticate bootstraps discovery
  return mcp(c.req.raw);
});
```

**Claude's published identity (CIMD, 0.10.0, F007.16).** claude.ai's "Add custom
connector" now defaults to a `client_id` that is an https URL to a client
metadata document instead of registering (DCR). `oauth-web` fetches that
document — only from `allowedClientMetadataHosts` (default `claude.ai`,
`claude.com`; `[]` turns CIMD off), only over https, never following a
redirect, with a 5 s timeout and a 64 KB cap, cached `clientMetadataCacheMs`
(default 10 min) — requires `client_id` in the document to equal the URL, and
accepts only a `redirect_uri` that is in the document AND on
`allowedRedirectHosts`. The consent page is unchanged; DCR still works.
Refusals name their reason in `error_description`
(`client_metadata_host_not_allowed`, `client_metadata_fetch_failed`,
`client_metadata_mismatch`).

**On Fly, claude.ai's document cannot be fetched — 0.12.2 pins it (F007.21).** Measured
17 Dec 2026: Cloudflare in front of claude.ai answers **403** to Fly's egress IPs, any
User-Agent, so every Fly-hosted server failed the claude.ai connect with
`client_metadata_fetch_failed` — and turning CIMD off does not help, because claude.ai
keeps reusing its URL `client_id`. `oauth-web` now carries claude.ai's measured document
(`PINNED_CLIENT_METADATA`: client_name Claude, redirect_uris
`https://claude.ai/api/mcp/auth_callback`) and uses it **only when the fetch fails**: a
successful fetch wins, a fetched document that mismatches is still refused, and the
`redirect_uri` must still be exactly the pinned one and on `allowedRedirectHosts`.
`pinnedClientMetadata: {}` turns the fallback off. **If you set `allowedClientMetadataHosts: []`
as a workaround, remove it** — claude.ai connects again with the default.

**Runbook — claude.ai will not connect to a Fly-hosted server.**

1. *Symptom:* the connector fails, and the server's answer to `/authorize` names
   `client_metadata_fetch_failed`.
2. *Check from the Fly machine itself* (not from your laptop — from there it answers 200):
   ```sh
   flyctl ssh console -C "bun -e \"console.log((await fetch('https://claude.ai/oauth/mcp-oauth-client-metadata')).status)\""
   ```
   `403` means Cloudflare blocks Fly and the pinned document is what lets claude.ai in.
3. *Pitfall:* do **not** turn CIMD off with `allowedClientMetadataHosts: []`. claude.ai keeps
   sending its URL `client_id`, so the connect still fails.
4. *Fix:* upgrade to `@broberg/mcp` ≥ 0.12.2, remove any `allowedClientMetadataHosts: []`
   workaround, and deploy. Then **remove the connector in claude.ai completely and add it
   again**. A connector that is only reconnected keeps its old, failed registration.

**Other chat clients register with DCR — their callback host must be on `allowedRedirectHosts`.**
Mistral Le Chat registers with the redirect URI
`https://callback.mistral.ai/v1/integrations_auth/oauth2_callback` (measured 17 Dec 2026). It is on the
default list since 0.12.3 (F007.22). If you pass your own `allowedRedirectHosts` and
`callback.mistral.ai` is not on it, `/register` answers `invalid_redirect_uri`. Le Chat
then falls back to asking the user for a Client ID and secret, and no value typed there works.
`chat.mistral.ai` is not the callback host.

**Every server must connect from Claude, ChatGPT and Mistral Le Chat (0.13.0, F007.23).** The three
providers live in ONE table, `MCP_CLIENT_PROVIDERS` (callback hosts, CIMD hosts, pinned documents,
each measured with a date). `DEFAULT_REDIRECT_HOSTS`, `DEFAULT_CLIENT_METADATA_HOSTS` and
`PINNED_CLIENT_METADATA` are derived from it, so a provider added there is allowed by default.
0.13.0 also:

- accepts ChatGPT's Client ID Metadata Document (`chatgpt.com` on the CIMD host list; its document
  `https://chatgpt.com/oauth/client.json` is pinned like claude.ai's, used only if the fetch fails —
  from Fly it answers 200 today, measured 17 Dec 2026);
- returns `iss` on every authorization response and advertises
  `authorization_response_iss_parameter_supported: true` (RFC 9207). ChatGPT then uses its stable
  client_id and redirect (`https://chatgpt.com/connector_platform_oauth_redirect`) instead of a
  per-connector one. Clients that do not know `iss` ignore it.

**Prove it before you say it works — the provider probe.**

```sh
npx -p @broberg/mcp broberg-mcp probe https://your-app.example/mcp          # exit 0 = all three pass
npx -p @broberg/mcp broberg-mcp probe https://your-app.example/mcp --json   # for CI
```

For each provider the probe walks its real connect path up to the login: 401 + discovery documents,
its CIMD client_id (when the server advertises CIMD and the provider uses it), Dynamic Client
Registration with its own callback, and `/authorize` with that callback. It needs no secret and
works against any MCP server, on this kit or not. In code: `probeMcpProviders(url)` +
`formatProbeReport(report)`. **What it does not prove:** a finished login and a tool call — that
needs a real account per provider. **Side effect:** each DCR check registers one client named
`broberg-mcp-probe (<provider>)`.

**A new tool must not hide behind a stored list — `tools.listChanged` (0.14.0, F007.24).**
`createHttpMcpHandler`, `createSseMcpHandler` and `createWebSseMcpHandler` now answer `initialize`
with `capabilities.tools.listChanged: true` (the SDK's high-level `McpServer` always did; our
handlers declared `{ tools: {} }`). It tells a client the list can change, so it should not lean on
a list it stored earlier. `toolsListChanged: false` turns it off.

What happened (firstcoat, 17 Dec 2026): a tool was added and deployed; a chat app ran `initialize`
after the deploy but never `tools/list`, and the new tool stayed invisible until the connector was
removed and added again.

**What each chat app does with it — measured 17 Dec 2026** (firstcoat on 0.14.0: a tool added and
deployed, then a NEW conversation in each app without removing the connector):

| App | New tool visible? |
|---|---|
| Claude (claude.ai) | Yes, automatically — the log shows initialize → tools/list |
| Mistral Le Chat | Yes, automatically |
| ChatGPT | **No** — not even after ChatGPT's own «refresh». Remove the connector and add it again. |

The log line without a following tools/list could not be tied to ChatGPT by name (the server did not
log `clientInfo.name`), so ChatGPT's row rests on what the person saw, not on the log.

The probe checks it when you give it a token (never on the command line):
`BROBERG_MCP_PROBE_TOKEN=… npx -p @broberg/mcp broberg-mcp probe https://your-app.example/mcp`
— without a token the check is reported as SKIP, never PASS.

**Every request is logged, naming the chat app (0.15.0, F007.25).** The three handlers write one
line per JSON-RPC request, by default to stdout as `[mcp] {json}`:

```json
{"at":"…","method":"tools/call","kind":"request","client":{"name":"Le Chat","version":"9.1","source":"clientInfo"},"tool":"echo","principal":"u-7","outcome":"ok","ms":12}
```

- `client` comes from the client's own `initialize` (`source: "clientInfo"`). The stateless
  Streamable-HTTP handler sees `initialize` only on that one request, so later requests carry the
  `User-Agent` instead, marked `source: "user-agent"` — a hint, not proof.
- `tool` is the tool's name on `tools/call`; `principal` is `principal.userId` from `authenticate`;
  `outcome` is `ok`/`error` (+ `errorCode`, or `toolError: true` when the tool returned an error).
- **Never logged:** the Authorization header, tokens, tool arguments, tool results (tested with planted values).
- `onRequestLog(entry)` routes the lines (your logger, Upmetrics); `requestLog: false` turns them off.

**Your own consent page with the signed-in member (0.10.0, F007.18).**
`renderConsent(info, { request, sub })` may be async: `sub` is exactly what your
`authorize` callback returned and `request` is the incoming /authorize request
(cookies, Accept-Language), so you can look the member up and use their
language. A one-argument synchronous `renderConsent(info)` keeps working. If it
throws, no page and no code are produced.

`routes.handle()` serves the two `.well-known` metadata docs + `/register` +
`/authorize` + `/token` + `/revoke`; `challenge()` is the 401 that points
claude.ai at the protected-resource metadata. The member id rides every token
(incl. refresh), so your read tools scope to `principal.userId`.

## Audit

```ts
import { createJsonlAudit } from "@broberg/mcp";
const audit = createJsonlAudit("/var/log/mcp-audit.jsonl");   // pass to any transport — one line per call
```

MIT · part of the [broberg.ai shared inventory](https://discovery.broberg.ai).

## zod ≥ 4.6.6 (security)

zod before 4.6.6 can be made to exhaust memory by one oversized array from the network (GHSA-mrhx-c7xc-m3w5, high). zod 3 is hit too and gets no patch. This package therefore requires zod ≥ 4.6.6 — run `pnpm add zod@^4.6.7` in your app.
