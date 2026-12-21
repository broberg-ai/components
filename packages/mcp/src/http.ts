import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { registerTools } from "./register";
import type { AnyToolDef, ToolContext } from "./types";
import type { AuditFn } from "./audit";
import { serverCapabilities, serverInfo, type ServerIdentityOptions } from "./server-info";
import { attachRequestLog } from "./request-log";

export interface HttpMcpOptions<Ctx = unknown> extends ServerIdentityOptions {
  name: string;
  version: string;
  tools: AnyToolDef<Ctx>[];
  /**
   * Resolve principal + ctx from the raw HTTP request (e.g. the Bearer header).
   * Throw to reject the call with 401. Defaults to an empty, all-allowed
   * principal (suitable behind another auth layer or for local dev).
   */
  authenticate?: (req: Request) => ToolContext<Ctx> | Promise<ToolContext<Ctx>>;
  audit?: AuditFn;
  /**
   * Server-level instructions surfaced in the MCP `initialize` result — a short
   * "what this server is + how to use it" intro the client/model sees on connect
   * (alongside serverInfo + the per-tool descriptions). Optional.
   */
  instructions?: string;
  /**
   * Largest request body accepted, in bytes; a bigger one is answered 413
   * before anything is parsed. Omitted = the SDK's default (4 MiB since
   * @modelcontextprotocol/sdk 1.32). Raise it when a tool takes files: base64
   * adds a third, so an 8 MB file needs about 11 MB plus the JSON around it.
   */
  maxRequestBodySize?: number;
}

/**
 * A Web-standard `(Request) => Response` Streamable-HTTP handler, STATELESS
 * per-request: a fresh `Server` + transport per call, no session Map, no TTL —
 * leak-free and multi-replica-safe (cardmem's prod model). Auth is resolved
 * once at the HTTP boundary. Drop it into Hono (`c.req.raw`), Next App Router
 * (the `Request`), or `Bun.serve`.
 */
export function createHttpMcpHandler<Ctx = unknown>(
  opts: HttpMcpOptions<Ctx>,
): (req: Request) => Promise<Response> {
  // The transport is built per request, so the SDK's own check would only fail
  // on the first call. A wrong limit must stop the server at start instead.
  const { maxRequestBodySize } = opts;
  if (maxRequestBodySize !== undefined && !(Number.isFinite(maxRequestBodySize) && maxRequestBodySize > 0)) {
    throw new RangeError(`createHttpMcpHandler: maxRequestBodySize must be a positive number of bytes, got ${String(maxRequestBodySize)}`);
  }

  return async (req: Request): Promise<Response> => {
    let context: ToolContext<Ctx>;
    try {
      context = opts.authenticate
        ? await opts.authenticate(req)
        : ({ principal: {}, ctx: undefined } as ToolContext<Ctx>);
    } catch (err) {
      return jsonRpcError(401, err instanceof Error ? err.message : "unauthorized");
    }

    // Fresh server + transport per request — the stateless, leak-free path.
    const server = new Server(
      serverInfo(opts),
      { capabilities: serverCapabilities(opts), instructions: opts.instructions },
    );
    registerTools(server, opts.tools, { getContext: () => context, audit: opts.audit });

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      maxRequestBodySize,
    });
    await server.connect(transport);
    // F007.25 — one line per request; stateless, so the client is named per request.
    attachRequestLog(transport, opts, {
      memory: {},
      userAgent: req.headers.get("user-agent"),
      principal: () => (typeof context.principal.userId === "string" ? context.principal.userId : undefined),
    });
    return transport.handleRequest(req);
  };
}

function jsonRpcError(status: number, message: string): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }),
    { status, headers: { "content-type": "application/json" } },
  );
}
