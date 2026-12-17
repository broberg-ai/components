// F007.23 — does this MCP server connect from Claude, ChatGPT and Mistral Le Chat?
//
// The probe walks each provider's real connect path over the wire, up to the point where a person
// would have to log in: discovery documents, then per provider its CIMD client_id (when the server
// advertises CIMD and the provider uses it) and its Dynamic Client Registration, and finally
// /authorize with that provider's own redirect_uri. It needs no secret and tests the wire, not the
// code, so it works against any MCP server — on this kit or not.
//
// What it cannot prove: a finished login and a tool call. That needs a real account per provider.
//
// Side effect: each DCR check registers one client named «broberg-mcp-probe (<provider>)».

import { createHash, randomBytes } from "node:crypto";
import { MCP_CLIENT_PROVIDERS, type McpClientProvider } from "./providers";

export type ProbeStatus = "pass" | "fail" | "skip";

export interface ProbeCheck {
  /** "discovery", "cimd" or "dcr". */
  path: string;
  status: ProbeStatus;
  /** One plain line: what was asked and what the server answered. */
  detail: string;
}

export interface ProviderProbe {
  provider: string;
  name: string;
  /** pass = every applicable path passed. */
  status: Exclude<ProbeStatus, "skip">;
  checks: ProbeCheck[];
}

export interface ProbeReport {
  url: string;
  /** true when every provider passed. */
  ok: boolean;
  discovery: ProbeCheck[];
  providers: ProviderProbe[];
}

export interface ProbeOptions {
  /** Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** Defaults to {@link MCP_CLIENT_PROVIDERS}. */
  providers?: readonly McpClientProvider[];
  /** Per-request timeout. Default 10 s. */
  timeoutMs?: number;
  /**
   * F007.24 — a bearer token for the server. With it the probe sends an authenticated `initialize`
   * and checks `capabilities.tools.listChanged`; without it that check is skipped (it cannot be seen
   * from outside). The bin reads it from BROBERG_MCP_PROBE_TOKEN, never from the command line.
   */
  bearer?: string;
}

interface AsMetadata {
  issuer?: string;
  authorization_endpoint?: string;
  registration_endpoint?: string;
  code_challenge_methods_supported?: string[];
  client_id_metadata_document_supported?: boolean;
  authorization_response_iss_parameter_supported?: boolean;
}

export async function probeMcpProviders(mcpUrl: string, opts: ProbeOptions = {}): Promise<ProbeReport> {
  const f = opts.fetch ?? globalThis.fetch;
  const providers = opts.providers ?? MCP_CLIENT_PROVIDERS;
  const timeout = opts.timeoutMs ?? 10_000;
  const req = (url: string, init: RequestInit = {}) => f(url, { redirect: "manual", signal: AbortSignal.timeout(timeout), ...init });
  const discovery: ProbeCheck[] = [];
  const failAll = (): ProbeReport => ({
    url: mcpUrl,
    ok: false,
    discovery,
    providers: providers.map((p) => ({ provider: p.id, name: p.name, status: "fail", checks: [{ path: "discovery", status: "fail", detail: "discovery failed — no provider can connect" }] })),
  });

  // 1 — the protected resource: an unauthenticated /mcp call must answer 401 and point at its metadata.
  const target = new URL(mcpUrl);
  let prmUrl = `${target.origin}/.well-known/oauth-protected-resource${target.pathname === "/" ? "" : target.pathname}`;
  try {
    const r = await req(mcpUrl, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "broberg-mcp-probe", version: "1" } } }) });
    const www = r.headers.get("www-authenticate") ?? "";
    const m = /resource_metadata="([^"]+)"/.exec(www);
    if (r.status !== 401) {
      discovery.push({ path: "discovery", status: "fail", detail: `POST ${mcpUrl} without a token answered ${r.status}, not 401 — a chat app is never sent to log in` });
      return failAll();
    }
    if (m) prmUrl = m[1]!;
    discovery.push({ path: "discovery", status: "pass", detail: `401 without a token${m ? ", WWW-Authenticate names the resource metadata" : " (no resource_metadata in WWW-Authenticate; trying the well-known path)"}` });
  } catch (e) {
    discovery.push({ path: "discovery", status: "fail", detail: `POST ${mcpUrl}: ${errText(e)}` });
    return failAll();
  }

  let asUrl: string;
  try {
    const res = await req(prmUrl);
    if (!res.ok) throw new Error(`answered ${res.status} — no OAuth discovery, so a chat app has nowhere to log in`);
    const prm = (await res.json()) as { authorization_servers?: string[] };
    const first = prm.authorization_servers?.[0];
    if (!first) throw new Error("no authorization_servers");
    asUrl = first;
    discovery.push({ path: "discovery", status: "pass", detail: `protected-resource metadata → authorization server ${first}` });
  } catch (e) {
    discovery.push({ path: "discovery", status: "fail", detail: `GET ${prmUrl}: ${errText(e)}` });
    return failAll();
  }

  let as: AsMetadata | undefined;
  const asBase = new URL(asUrl);
  const asPath = asBase.pathname === "/" ? "" : asBase.pathname;
  for (const wk of [`/.well-known/oauth-authorization-server${asPath}`, `/.well-known/openid-configuration${asPath}`]) {
    try {
      const r = await req(`${asBase.origin}${wk}`);
      if (r.ok) {
        as = (await r.json()) as AsMetadata;
        break;
      }
    } catch {
      /* try the next well-known path */
    }
  }
  if (!as?.authorization_endpoint) {
    discovery.push({ path: "discovery", status: "fail", detail: `no authorization-server metadata at ${asBase.origin}/.well-known/oauth-authorization-server${asPath}` });
    return failAll();
  }
  const s256 = as.code_challenge_methods_supported?.includes("S256") === true;
  discovery.push({ path: "discovery", status: s256 ? "pass" : "fail", detail: s256 ? "PKCE S256 advertised" : "code_challenge_methods_supported lacks S256 — ChatGPT refuses such a server" });

  discovery.push(await listChangedCheck(req, mcpUrl, opts.bearer));

  const results: ProviderProbe[] = [];
  for (const p of providers) {
    const checks: ProbeCheck[] = [];
    if (!s256) checks.push({ path: "discovery", status: "fail", detail: "no PKCE S256" });

    // CIMD — only when the server advertises it AND the provider uses it.
    if (p.cimdClientId) {
      if (!as.client_id_metadata_document_supported) {
        checks.push({ path: "cimd", status: "skip", detail: "server does not advertise CIMD; the provider registers with DCR instead" });
      } else if (p.id === "chatgpt" && !as.authorization_response_iss_parameter_supported) {
        checks.push({ path: "cimd", status: "skip", detail: "no iss support (RFC 9207): ChatGPT uses a per-connector client_id that cannot be probed; DCR is tested" });
      } else {
        const pinnedRedirect = p.pinnedClientMetadata[p.cimdClientId]?.redirect_uris[0] ?? p.dcrRedirectUri;
        checks.push(await authorizeCheck(req, as, "cimd", p.cimdClientId, pinnedRedirect));
      }
    }

    // DCR — every provider falls back to it; Le Chat uses nothing else.
    if (!as.registration_endpoint) {
      checks.push({ path: "dcr", status: "fail", detail: "no registration_endpoint — Le Chat asks the person for a Client ID, and claude.ai cannot register" });
    } else {
      try {
        const r = await req(as.registration_endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_name: `broberg-mcp-probe (${p.id})`,
            redirect_uris: [p.dcrRedirectUri],
            token_endpoint_auth_method: "none",
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
          }),
        });
        const body = (await r.json().catch(() => ({}))) as { client_id?: string; error?: string; error_description?: string };
        if (r.status !== 201 && r.status !== 200) {
          checks.push({ path: "dcr", status: "fail", detail: `/register refused ${p.dcrRedirectUri}: ${r.status} ${body.error ?? ""} ${body.error_description ?? ""}`.trim() });
        } else if (!body.client_id) {
          checks.push({ path: "dcr", status: "fail", detail: `/register answered ${r.status} without a client_id` });
        } else {
          checks.push(await authorizeCheck(req, as, "dcr", body.client_id, p.dcrRedirectUri));
        }
      } catch (e) {
        checks.push({ path: "dcr", status: "fail", detail: `/register: ${errText(e)}` });
      }
    }

    results.push({ provider: p.id, name: p.name, status: checks.some((c) => c.status === "fail") ? "fail" : "pass", checks });
  }

  return { url: mcpUrl, ok: discovery.every((c) => c.status !== "fail") && results.every((r) => r.status === "pass"), discovery, providers: results };
}

/** F007.24 — does the server announce tools.listChanged? Needs a token to see `initialize`. */
async function listChangedCheck(
  req: (url: string, init?: RequestInit) => Promise<Response>,
  mcpUrl: string,
  bearer: string | undefined,
): Promise<ProbeCheck> {
  if (!bearer) return { path: "capabilities", status: "skip", detail: "tools.listChanged not checked — needs a token (BROBERG_MCP_PROBE_TOKEN)" };
  try {
    const r = await req(mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "broberg-mcp-probe", version: "1" } } }),
    });
    if (!r.ok) return { path: "capabilities", status: "fail", detail: `initialize with the token answered ${r.status}` };
    const text = await r.text();
    const bodies = text.trimStart().startsWith("{") ? [text] : text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
    let listChanged: unknown;
    for (const b of bodies) {
      try {
        const m = JSON.parse(b) as { id?: number; result?: { capabilities?: { tools?: { listChanged?: unknown } } } };
        if (m.id === 1 && m.result) listChanged = m.result.capabilities?.tools?.listChanged;
      } catch {
        /* not a JSON frame */
      }
    }
    return listChanged === true
      ? { path: "capabilities", status: "pass", detail: "initialize announces tools.listChanged: true" }
      : { path: "capabilities", status: "fail", detail: "initialize does not announce tools.listChanged — a chat app may keep a stale tool list after a deploy" };
  } catch (e) {
    return { path: "capabilities", status: "fail", detail: `initialize with the token: ${errText(e)}` };
  }
}

/**
 * /authorize with the provider's client_id and redirect_uri, stopping before any login. Passing
 * means the server did NOT refuse the client or the redirect: a login page, a consent page or a
 * redirect to a login are all fine. A 4xx, or a redirect back to the provider carrying an error
 * other than access_denied/login_required, is a refusal.
 */
async function authorizeCheck(
  req: (url: string, init?: RequestInit) => Promise<Response>,
  as: AsMetadata,
  path: string,
  clientId: string,
  redirectUri: string,
): Promise<ProbeCheck> {
  const verifier = randomBytes(32).toString("base64url");
  const u = new URL(as.authorization_endpoint!);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("state", "broberg-mcp-probe");
  try {
    const r = await req(u.toString());
    if (r.status >= 400) {
      const text = await r.text().catch(() => "");
      let why = text.slice(0, 200);
      try {
        const j = JSON.parse(text) as { error?: string; error_description?: string };
        why = `${j.error ?? ""} ${j.error_description ?? ""}`.trim();
      } catch {
        /* not JSON — keep the text */
      }
      return { path, status: "fail", detail: `/authorize refused client ${clientId}: ${r.status} ${why}`.trim() };
    }
    const loc = r.headers.get("location");
    if (r.status >= 300 && loc && loc.startsWith(redirectUri)) {
      const err = new URL(loc).searchParams.get("error");
      if (err && err !== "access_denied" && err !== "login_required") {
        return { path, status: "fail", detail: `/authorize sent the provider back with error=${err}` };
      }
    }
    return { path, status: "pass", detail: `/authorize accepted client ${clientId} with ${redirectUri} (${r.status}${loc ? ` → ${new URL(loc, u).host}` : ""})` };
  } catch (e) {
    return { path, status: "fail", detail: `/authorize: ${errText(e)}` };
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** One line per provider, then the failing checks — for a terminal or a CI log. */
export function formatProbeReport(r: ProbeReport): string {
  const lines = [`${r.ok ? "PASS" : "FAIL"}  ${r.url}`];
  for (const c of r.discovery) if (c.status !== "pass") lines.push(`  ${c.path.padEnd(9)}  ${c.status.toUpperCase()}  ${c.detail}`);
  for (const p of r.providers) {
    lines.push(`  ${p.provider.padEnd(8)} ${p.status.toUpperCase()}`);
    for (const c of p.checks) lines.push(`    ${c.path.padEnd(9)} ${c.status.padEnd(4)}  ${c.detail}`);
  }
  return lines.join("\n");
}
