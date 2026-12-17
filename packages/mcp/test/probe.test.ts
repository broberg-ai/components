// F007.23 — the provider probe, driven against a REAL oauth-web server (routes.handle), with the
// providers' CIMD documents served as measured on 17 Dec 2026: claude.ai 403 (what Fly sees),
// chatgpt.com 200.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryClientStore, createOAuthRoutes, type OAuthWebConfig } from "../src/oauth-web";
import { formatProbeReport, probeMcpProviders } from "../src/probe";
import { MCP_CLIENT_PROVIDERS } from "../src/providers";
import { createHttpMcpHandler } from "../src/http";
import { defineTool } from "../src/tools";
import { z } from "zod";

const SECRET = "test-secret-test-secret-test-secret-0123456789";
const ISSUER = "https://club.example";
const MCP = `${ISSUER}/mcp`;
const CHATGPT_DOC = {
  client_id: "https://chatgpt.com/oauth/client.json",
  client_name: "ChatGPT",
  redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  token_endpoint_auth_method: "private_key_jwt",
};

function server(extra: Partial<OAuthWebConfig> = {}, mcpStatus = 401) {
  const routes = createOAuthRoutes({
    secret: SECRET,
    issuer: ISSUER,
    resource: MCP,
    clients: createInMemoryClientStore(),
    authorize: () => ({ sub: "member-42", scope: "club:read" }),
    ...extra,
  });
  const fetchServer = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input instanceof Request ? input.url : String(input), init);
    const hit = await routes.handle(req);
    if (hit) return hit;
    if (new URL(req.url).pathname === "/mcp") return mcpStatus === 401 ? routes.challenge() : new Response("{}", { status: mcpStatus });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { routes, fetchServer };
}

// The server's OWN outbound fetches (CIMD documents) go through the global fetch.
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith("https://claude.ai/")) return new Response("<html>Just a moment…</html>", { status: 403 });
      if (url === CHATGPT_DOC.client_id) return new Response(JSON.stringify(CHATGPT_DOC), { status: 200, headers: { "content-type": "application/json" } });
      return new Response("nope", { status: 404 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const byId = (r: Awaited<ReturnType<typeof probeMcpProviders>>, id: string) => r.providers.find((p) => p.provider === id)!;

describe("provider table", () => {
  it("names the three providers, each with a measured DCR callback on one of its own redirect hosts", () => {
    expect(MCP_CLIENT_PROVIDERS.map((p) => p.id)).toEqual(["claude", "chatgpt", "mistral"]);
    for (const p of MCP_CLIENT_PROVIDERS) {
      expect(p.redirectHosts).toContain(new URL(p.dcrRedirectUri).hostname);
      expect(p.measured).toMatch(/2026/);
    }
  });
});

describe("probeMcpProviders against a default oauth-web server", () => {
  it("Claude, ChatGPT and Mistral all pass — CIMD where used, DCR for all", async () => {
    const { fetchServer } = server();
    const r = await probeMcpProviders(MCP, { fetch: fetchServer });
    expect(r.ok, formatProbeReport(r)).toBe(true);
    expect(byId(r, "claude").checks.map((c) => [c.path, c.status])).toEqual([["cimd", "pass"], ["dcr", "pass"]]);
    expect(byId(r, "chatgpt").checks.map((c) => [c.path, c.status])).toEqual([["cimd", "pass"], ["dcr", "pass"]]);
    expect(byId(r, "mistral").checks.map((c) => [c.path, c.status])).toEqual([["dcr", "pass"]]);
  });

  it("a server whose allowlist lacks ChatGPT and Mistral fails exactly those two, naming the refusal", async () => {
    const { fetchServer } = server({ allowedRedirectHosts: ["claude.ai", "claude.com"] });
    const r = await probeMcpProviders(MCP, { fetch: fetchServer });
    expect(r.ok).toBe(false);
    expect(byId(r, "claude").status).toBe("pass");
    expect(byId(r, "chatgpt").status).toBe("fail");
    expect(byId(r, "mistral").status).toBe("fail");
    expect(byId(r, "mistral").checks[0]!.detail).toMatch(/invalid_redirect_uri/);
    expect(formatProbeReport(r)).toMatch(/mistral\s+FAIL/);
  });

  it("the 0.12.3 CIMD host list (claude only) fails ChatGPT's CIMD path — chatgpt.com must be on it", async () => {
    const { fetchServer } = server({ allowedClientMetadataHosts: ["claude.ai", "claude.com"] });
    const r = await probeMcpProviders(MCP, { fetch: fetchServer });
    const cimd = byId(r, "chatgpt").checks.find((c) => c.path === "cimd")!;
    expect(cimd.status).toBe("fail");
    expect(cimd.detail).toMatch(/client_metadata_host_not_allowed/);
  });

  it("an /mcp that does not answer 401 fails discovery and every provider", async () => {
    const { fetchServer } = server({}, 200);
    const r = await probeMcpProviders(MCP, { fetch: fetchServer });
    expect(r.ok).toBe(false);
    expect(r.discovery[0]!.detail).toMatch(/not 401/);
    expect(r.providers.every((p) => p.status === "fail")).toBe(true);
  });
});

describe("a server with no OAuth discovery (Lens, 17 Dec 2026: 401 without WWW-Authenticate, metadata 404)", () => {
  it("fails discovery with a plain reason, not a JSON parse error", async () => {
    const f = (async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      return new URL(url).pathname === "/mcp" ? new Response("", { status: 401 }) : new Response("404 Not Found", { status: 404 });
    }) as typeof fetch;
    const r = await probeMcpProviders(MCP, { fetch: f });
    expect(r.ok).toBe(false);
    expect(r.discovery.at(-1)!.detail).toMatch(/answered 404 — no OAuth discovery/);
  });
});

describe("tools.listChanged via an authenticated initialize (F007.24)", () => {
  const tool = defineTool({ name: "echo", description: "echo", inputSchema: { text: z.string() }, handler: ({ text }) => text });
  function withMcp(listChanged?: boolean) {
    const { routes } = server();
    const mcp = createHttpMcpHandler({ name: "t", version: "0", tools: [tool], ...(listChanged === undefined ? {} : { toolsListChanged: listChanged }) });
    return (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input instanceof Request ? input.url : String(input), init);
      const hit = await routes.handle(req);
      if (hit) return hit;
      if (new URL(req.url).pathname === "/mcp") return req.headers.get("authorization") === "Bearer good" ? mcp(req) : routes.challenge();
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
  }
  const cap = (r: Awaited<ReturnType<typeof probeMcpProviders>>) => r.discovery.find((c) => c.path === "capabilities")!;

  it("with a token: pass when the server announces it", async () => {
    const r = await probeMcpProviders(MCP, { fetch: withMcp(), bearer: "good" });
    expect(cap(r).status).toBe("pass");
    expect(r.ok, formatProbeReport(r)).toBe(true);
  });
  it("with a token: FAIL when it does not — and the whole report fails", async () => {
    const r = await probeMcpProviders(MCP, { fetch: withMcp(false), bearer: "good" });
    expect(cap(r).status).toBe("fail");
    expect(cap(r).detail).toMatch(/stale tool list/);
    expect(r.ok).toBe(false);
  });
  it("without a token: skipped, never passed", async () => {
    const r = await probeMcpProviders(MCP, { fetch: withMcp() });
    expect(cap(r).status).toBe("skip");
    expect(formatProbeReport(r)).toMatch(/capabilities\s+SKIP/);
  });
});

describe("RFC 9207 iss on every authorization response (F007.23)", () => {
  it("metadata advertises it, and a denial carries iss = issuer", async () => {
    const { routes } = server({ authorize: () => ({ deny: "no" }) });
    const m = await (await routes.handle(new Request(`${ISSUER}/.well-known/oauth-authorization-server`)))!.json();
    expect(m.authorization_response_iss_parameter_supported).toBe(true);
    const reg = await (await routes.handle(new Request(`${ISSUER}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["https://callback.mistral.ai/v1/integrations_auth/oauth2_callback"], token_endpoint_auth_method: "none" }) })))!.json();
    const u = new URL(`${ISSUER}/authorize`);
    u.search = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: "https://callback.mistral.ai/v1/integrations_auth/oauth2_callback", code_challenge: "x".repeat(43), code_challenge_method: "S256", state: "s" }).toString();
    const res = (await routes.handle(new Request(u)))!;
    const loc = new URL(res.headers.get("location")!);
    expect(loc.searchParams.get("error")).toBe("access_denied");
    expect(loc.searchParams.get("iss")).toBe(ISSUER);
  });
});
