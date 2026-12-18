// F007.25 — every handler logs one line per request naming the chat app; never a secret.
// Owner, 18 Dec 2026: «ja HELT klart vi logger ALT».
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server as NodeServer } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { defineTool } from "../src/tools";
import { createHttpMcpHandler } from "../src/http";
import { createSseMcpHandler } from "../src/sse";
import { createWebSseMcpHandler } from "../src/web-sse";
import type { McpRequestLogEntry } from "../src/request-log";

const TOKEN = "Bearer SECRET-TOKEN-7f3a9c";
const ARG = "ARG-SECRET-46b1e2";
const tools = [defineTool({ name: "echo", description: "echo", inputSchema: { text: z.string() }, handler: ({ text }) => `got ${text}` })];
const authenticate = () => ({ principal: { userId: "u-7" }, ctx: undefined });
const rpc = (id: number, method: string, params: unknown) => ({ jsonrpc: "2.0", id, method, params });
const INIT = rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Le Chat", version: "9.1" } });
const LIST = rpc(2, "tools/list", {});
const CALL = rpc(3, "tools/call", { name: "echo", arguments: { text: ARG } });
const NOTE = { jsonrpc: "2.0", method: "notifications/initialized" };

function sink() {
  const lines: McpRequestLogEntry[] = [];
  return { lines, onRequestLog: (e: McpRequestLogEntry) => void lines.push(e) };
}
const byMethod = (lines: McpRequestLogEntry[], m: string) => lines.find((l) => l.method === m)!;

async function httpRun(opts: Record<string, unknown>) {
  const h = createHttpMcpHandler({ name: "t", version: "0", tools, authenticate, ...opts });
  for (const body of [INIT, NOTE, LIST, CALL]) {
    const res = await h(
      new Request("http://x/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: TOKEN, "user-agent": "openai-mcp/1.0" },
        body: JSON.stringify(body),
      }),
    );
    await res.text();
  }
}

async function webSseRun(opts: Record<string, unknown>) {
  const h = createWebSseMcpHandler({ name: "t", version: "0", tools, authenticate, ...opts });
  const res = await h.handleSse(new Request("http://x/sse", { headers: { authorization: TOKEN, "user-agent": "ua-web" } }));
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const sessionId = /sessionId=([\w-]+)/.exec(dec.decode((await reader.read()).value))![1];
  for (const body of [INIT, NOTE, LIST, CALL]) {
    const post = h.handleMessage(new Request(`http://x/message?sessionId=${sessionId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    if ("id" in body) await reader.read();
    await post;
  }
  await reader.cancel();
  h.close();
}

let node: NodeServer | undefined;
afterEach(async () => {
  await new Promise<void>((done) => (node ? node.close(() => done()) : done()));
  node = undefined;
  vi.restoreAllMocks();
});
async function nodeSseRun(opts: Record<string, unknown>) {
  const h = createSseMcpHandler({ name: "t", version: "0", tools, authenticate, ...opts });
  node = createServer((req, res) => void (req.method === "GET" ? h.handleSse(req, res) : h.handleMessage(req, res)));
  await new Promise<void>((r) => node!.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
  const ctl = new AbortController();
  const res = await fetch(`${base}/sse`, { signal: ctl.signal, headers: { authorization: TOKEN, "user-agent": "ua-node" } });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (!/sessionId=([\w-]+)/.test(buf)) buf += dec.decode((await reader.read()).value);
  const sessionId = /sessionId=([\w-]+)/.exec(buf)![1];
  for (const body of [INIT, NOTE, LIST, CALL]) {
    await fetch(`${base}/message?sessionId=${sessionId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if ("id" in body) {
      const want = `"id":${(body as { id: number }).id}`;
      while (!buf.includes(want)) buf += dec.decode((await reader.read()).value);
    }
  }
  ctl.abort();
  h.close();
}

describe("request log (F007.25)", () => {
  for (const [name, run] of [
    ["createHttpMcpHandler", httpRun],
    ["createWebSseMcpHandler", webSseRun],
    ["createSseMcpHandler (node)", nodeSseRun],
  ] as const) {
    it(`${name}: one line per request — client named from initialize, tool name, principal, outcome`, async () => {
      const s = sink();
      await run({ onRequestLog: s.onRequestLog });
      const init = byMethod(s.lines, "initialize");
      expect(init.client).toEqual({ name: "Le Chat", version: "9.1", source: "clientInfo" });
      expect(init.protocolVersion).toBe("2025-06-18");
      expect(init.outcome).toBe("ok");
      expect(init.principal).toBe("u-7");
      expect(byMethod(s.lines, "notifications/initialized").kind).toBe("notification");
      expect(byMethod(s.lines, "tools/list").outcome).toBe("ok");
      const call = byMethod(s.lines, "tools/call");
      expect(call.tool).toBe("echo");
      expect(call.outcome).toBe("ok");
      expect(typeof call.ms).toBe("number");
      if (name === "createHttpMcpHandler") {
        // stateless: a later request cannot know initialize's clientInfo — it says the User-Agent, marked as a hint
        expect(call.client).toEqual({ name: "openai-mcp/1.0", source: "user-agent" });
      } else {
        expect(call.client?.name).toBe("Le Chat");
      }
    });

    it(`${name}: never a secret — no token, no tool argument, no tool result`, async () => {
      const s = sink();
      await run({ onRequestLog: s.onRequestLog });
      const all = JSON.stringify(s.lines);
      expect(s.lines.length).toBeGreaterThanOrEqual(4);
      expect(all).not.toContain("SECRET-TOKEN");
      expect(all).not.toContain(ARG);
      expect(all).not.toContain("got ");
    });

    it(`${name}: requestLog:false logs nothing`, async () => {
      const s = sink();
      await run({ onRequestLog: s.onRequestLog, requestLog: false });
      expect(s.lines).toEqual([]);
    });
  }

  it("default sink: one «[mcp]» JSON line on stdout per request, without secrets", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await httpRun({});
    const out = log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith("[mcp] "));
    expect(out.length).toBe(4);
    expect(JSON.parse(out[0]!.slice(6)).method).toBe("initialize");
    expect(out.join("\n")).not.toContain("SECRET-TOKEN");
    expect(out.join("\n")).not.toContain(ARG);
  });
});
