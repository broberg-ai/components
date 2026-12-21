import { describe, it, expect } from "vitest";
import { z } from "zod";
import { defineTool } from "../src/tools";
import { createHttpMcpHandler } from "../src/http";
import type { AnyToolDef } from "../src/types";

const tools: AnyToolDef[] = [
  defineTool({
    name: "echo",
    description: "echo text",
    inputSchema: { text: z.string() },
    handler: ({ text }) => text,
  }),
];

describe("createHttpMcpHandler", () => {
  it("rejects with 401 when authenticate throws", async () => {
    const handler = createHttpMcpHandler({
      name: "t",
      version: "0.0.0",
      tools,
      authenticate: () => {
        throw new Error("bad token");
      },
    });
    const res = await handler(
      new Request("http://x/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.message).toBe("bad token");
  });

  it("handles an initialize roundtrip statelessly (Server + transport wired)", async () => {
    const handler = createHttpMcpHandler({ name: "t", version: "0.0.0", tools });
    const res = await handler(
      new Request("http://x/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "c", version: "0" },
          },
        }),
      }),
    );
    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(200);
  });

  it("round-trips server `instructions` into the initialize result", async () => {
    const intro = "Velkommen — denne klub-MCP er read-only. Søg, læs, list. Ingen skrivning.";
    const handler = createHttpMcpHandler({ name: "t", version: "0.0.0", tools, instructions: intro });
    const res = await handler(
      new Request("http://x/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "c", version: "0" },
          },
        }),
      }),
    );
    expect(res.status).toBe(200);
    // Streamable-HTTP frames the JSON-RPC reply as an SSE `data:` line.
    const text = await res.text();
    const message = text
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => JSON.parse(l.slice(5).trim()))
      .find((m) => m.id === 1);
    expect(message?.result?.instructions).toBe(intro);
  });
});

describe("createHttpMcpHandler maxRequestBodySize (F007.26)", () => {
  const MiB = 1024 * 1024;
  let received = -1;
  const sizeTool: AnyToolDef[] = [
    defineTool({
      name: "size",
      description: "length of the text",
      inputSchema: { text: z.string() },
      handler: ({ text }) => {
        received = text.length;
        return String(text.length);
      },
    }),
  ];
  const call = async (chars: number, maxRequestBodySize?: number) => {
    received = -1;
    const handler = createHttpMcpHandler({ name: "t", version: "0.0.0", tools: sizeTool, requestLog: false, maxRequestBodySize });
    const res = await handler(
      new Request("http://x/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "size", arguments: { text: "a".repeat(chars) } } }),
      }),
    );
    return { status: res.status, body: await res.text() };
  };

  it("omitted: the SDK's 4 MiB default still answers 413", async () => {
    expect((await call(5 * MiB)).status).toBe(413);
    expect(received).toBe(-1);
  });

  it("raised to 12 MiB: an 11 MiB call reaches the tool whole", async () => {
    const r = await call(11 * MiB, 12 * MiB);
    expect(r.status).toBe(200);
    expect(received).toBe(11 * MiB);
    expect(r.body).toContain(String(11 * MiB));
  });

  it("the raised limit is still a limit, and a lower one holds too", async () => {
    expect((await call(13 * MiB, 12 * MiB)).status).toBe(413);
    expect((await call(2000, 1000)).status).toBe(413);
    expect(received).toBe(-1);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("refuses %s when the handler is created, not on the first request", (bad) => {
    expect(() => createHttpMcpHandler({ name: "t", version: "0.0.0", tools, maxRequestBodySize: bad })).toThrow(/maxRequestBodySize/);
  });
});
