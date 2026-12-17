// F007.24 — every handler announces capabilities.tools.listChanged in its REAL initialize answer.
// Owner's order via firstcoat (#75161, 17 Dec 2026): a client kept its stored tool list after a
// deploy added a tool; the handlers had declared { tools: {} }.
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server as NodeServer } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { defineTool } from "../src/tools";
import { createHttpMcpHandler } from "../src/http";
import { createSseMcpHandler } from "../src/sse";
import { createWebSseMcpHandler } from "../src/web-sse";

const tools = [defineTool({ name: "echo", description: "echo", inputSchema: { text: z.string() }, handler: ({ text }) => text })];
const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "0" } },
};
type InitResult = { capabilities: { tools?: { listChanged?: boolean } } };

const dataLines = (text: string) =>
  text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as { id?: number; result?: InitResult });

async function httpInit(opts: { toolsListChanged?: boolean } = {}): Promise<InitResult> {
  const handler = createHttpMcpHandler({ name: "t", version: "0", tools, ...opts });
  const res = await handler(
    new Request("http://x/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify(initialize),
    }),
  );
  return dataLines(await res.text()).find((m) => m.id === 1)!.result!;
}

async function webSseInit(opts: { toolsListChanged?: boolean } = {}): Promise<InitResult> {
  const handler = createWebSseMcpHandler({ name: "t", version: "0", tools, ...opts });
  const res = await handler.handleSse(new Request("http://x/sse"));
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const sessionId = /sessionId=([\w-]+)/.exec(dec.decode((await reader.read()).value))![1];
  const post = handler.handleMessage(
    new Request(`http://x/message?sessionId=${sessionId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(initialize) }),
  );
  const result = dataLines(dec.decode((await reader.read()).value)).find((m) => m.id === 1)!.result!;
  await post;
  await reader.cancel();
  handler.close();
  return result;
}

let node: NodeServer | undefined;
afterEach(() => new Promise<void>((done) => (node ? node.close(() => done()) : done())).then(() => (node = undefined)));

async function nodeSseInit(opts: { toolsListChanged?: boolean } = {}): Promise<InitResult> {
  const handler = createSseMcpHandler({ name: "t", version: "0", tools, ...opts });
  node = createServer((req, res) => {
    if (req.method === "GET") void handler.handleSse(req, res);
    else void handler.handleMessage(req, res);
  });
  await new Promise<void>((r) => node!.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
  const ctl = new AbortController();
  const res = await fetch(`${base}/sse`, { signal: ctl.signal });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (!/sessionId=([\w-]+)/.test(buf)) buf += dec.decode((await reader.read()).value);
  const sessionId = /sessionId=([\w-]+)/.exec(buf)![1];
  await fetch(`${base}/message?sessionId=${sessionId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(initialize) });
  let result: InitResult | undefined;
  while (!result) {
    buf += dec.decode((await reader.read()).value);
    result = dataLines(buf).find((m) => m.id === 1)?.result;
  }
  ctl.abort();
  handler.close();
  return result;
}

describe("tools.listChanged in the initialize answer (F007.24)", () => {
  for (const [name, init] of [
    ["createHttpMcpHandler", httpInit],
    ["createWebSseMcpHandler", webSseInit],
    ["createSseMcpHandler (node)", nodeSseInit],
  ] as const) {
    it(`${name}: true by default`, async () => {
      expect((await init()).capabilities.tools?.listChanged).toBe(true);
    });
    it(`${name}: toolsListChanged:false turns it off`, async () => {
      expect((await init({ toolsListChanged: false })).capabilities.tools?.listChanged).toBe(false);
    });
  }
});
