// F007.25 — one line per MCP request, naming the chat app that sent it.
// Owner, 18 Dec 2026: «ja HELT klart vi logger ALT». F007.24's measurement could not tell which
// client ran an `initialize` without `tools/list`, because nothing kept `clientInfo`.
//
// The logger sits between a transport and the SDK Server: it reads each incoming JSON-RPC message
// and each outgoing response, so the three handlers (Streamable HTTP, Node SSE, Web SSE) share one
// source. It NEVER logs a header, a token, tool arguments or tool results — only names and outcomes.

import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

export interface McpClientRef {
  name?: string;
  version?: string;
  /** Where the name came from: the client's own `initialize` (exact) or the HTTP User-Agent (a hint). */
  source: "clientInfo" | "user-agent";
}

export interface McpRequestLogEntry {
  at: string;
  method: string;
  /** "request" has an id and a response; "notification" has neither. */
  kind: "request" | "notification";
  client?: McpClientRef;
  /** On `initialize` only. */
  protocolVersion?: string;
  /** On `tools/call` only — the tool's NAME, never its arguments. */
  tool?: string;
  /** principal.userId from `authenticate`, when there is one. */
  principal?: string;
  /** For requests: ok, or error with the JSON-RPC error code. */
  outcome?: "ok" | "error";
  errorCode?: number;
  /** A tools/call whose result is an error the tool returned (JSON-RPC itself succeeded). */
  toolError?: boolean;
  ms?: number;
}

export interface RequestLogOptions {
  /** Log every request (default true). `false` turns it off. */
  requestLog?: boolean;
  /** Where each line goes. Default: one JSON line on stdout, prefixed «[mcp]». */
  onRequestLog?: (entry: McpRequestLogEntry) => void;
}

const defaultSink = (e: McpRequestLogEntry) => console.log(`[mcp] ${JSON.stringify(e)}`);

/** A per-session memory of who the client is (SSE keeps one per session; stateless HTTP one per request). */
export interface ClientMemory {
  client?: McpClientRef;
}

/**
 * Wrap a CONNECTED transport (call after `server.connect(transport)`, which sets `onmessage`).
 * `fallbackClient` is used until — or unless — the client's own `initialize` names it.
 */
export function attachRequestLog(
  transport: Transport,
  opts: RequestLogOptions,
  ctx: { memory: ClientMemory; userAgent?: string | null; principal?: () => string | undefined },
): void {
  if (opts.requestLog === false) return;
  const sink = opts.onRequestLog ?? defaultSink;
  const pending = new Map<string | number, McpRequestLogEntry & { t0: number }>();
  const clientNow = (): McpClientRef | undefined =>
    ctx.memory.client ?? (ctx.userAgent ? { name: ctx.userAgent.slice(0, 200), source: "user-agent" } : undefined);

  const inbound = transport.onmessage;
  if (inbound) {
    transport.onmessage = (message: JSONRPCMessage, extra?: unknown) => {
      try {
        const m = message as { id?: string | number; method?: string; params?: Record<string, unknown> };
        if (typeof m.method === "string") {
          if (m.method === "initialize") {
            const info = m.params?.clientInfo as { name?: unknown; version?: unknown } | undefined;
            if (info && (typeof info.name === "string" || typeof info.version === "string")) {
              ctx.memory.client = {
                ...(typeof info.name === "string" ? { name: info.name.slice(0, 200) } : {}),
                ...(typeof info.version === "string" ? { version: info.version.slice(0, 100) } : {}),
                source: "clientInfo",
              };
            }
          }
          const entry: McpRequestLogEntry = {
            at: new Date().toISOString(),
            method: m.method,
            kind: m.id === undefined ? "notification" : "request",
            client: clientNow(),
            ...(m.method === "initialize" && typeof m.params?.protocolVersion === "string" ? { protocolVersion: m.params.protocolVersion } : {}),
            ...(m.method === "tools/call" && typeof m.params?.name === "string" ? { tool: m.params.name.slice(0, 200) } : {}),
            ...(ctx.principal?.() ? { principal: ctx.principal() } : {}),
          };
          if (entry.kind === "notification") sink(entry);
          else pending.set(m.id!, { ...entry, t0: Date.now() });
        }
      } catch (err) {
        // Logging must never break a request: a malformed message is the SDK's to answer, not ours.
        console.error("[mcp] request log could not read an inbound message:", err instanceof Error ? err.message : err);
      }
      return (inbound as (msg: JSONRPCMessage, extra?: unknown) => void).call(transport, message, extra);
    };
  }

  const send = transport.send.bind(transport);
  transport.send = async (message, options) => {
    try {
      const r = message as { id?: string | number; result?: { isError?: unknown }; error?: { code?: number } };
      if (r.id !== undefined && (r.result !== undefined || r.error !== undefined)) {
        const open = pending.get(r.id);
        if (open) {
          pending.delete(r.id);
          const { t0, ...entry } = open;
          sink({
            ...entry,
            outcome: r.error || r.result?.isError === true ? "error" : "ok",
            ...(r.result?.isError === true ? { toolError: true } : {}),
            ...(r.error && typeof r.error.code === "number" ? { errorCode: r.error.code } : {}),
            ms: Date.now() - t0,
          });
        }
      }
    } catch (err) {
      // never let the log change the answer
      console.error("[mcp] request log could not read an outbound message:", err instanceof Error ? err.message : err);
    }
    return send(message, options);
  };
}
