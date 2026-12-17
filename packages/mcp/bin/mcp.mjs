#!/usr/bin/env node
// broberg-mcp — scaffold a .mcp.json entry + a starter server on @broberg/mcp,
// or `broberg-mcp probe <url>` to check a server against Claude, ChatGPT and Mistral (F007.23).
// Thin fs shim over scaffoldMcpJson / starterServerSource (the tested core).
//
//   npx broberg-mcp <name> --transport stdio|http|sse [--command ...] [--url ...] [--out server.ts]

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { formatProbeReport, probeMcpProviders, scaffoldMcpJson, starterServerSource } from "../dist/index.js";

// F007.23 — `broberg-mcp probe <mcp-url> [--json]`: does this server connect from Claude, ChatGPT
// and Mistral Le Chat? Exit 0 only when every provider passes, so it can gate a CI job.
if (process.argv[2] === "probe") {
  const args = process.argv.slice(3);
  const url = args.find((a) => !a.startsWith("--"));
  if (!url) {
    console.error("Usage: broberg-mcp probe <mcp-url> [--json]   (optional env BROBERG_MCP_PROBE_TOKEN: also checks tools.listChanged)");
    process.exit(1);
  }
  const report = await probeMcpProviders(url, { bearer: process.env.BROBERG_MCP_PROBE_TOKEN || undefined });
  console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : formatProbeReport(report));
  process.exit(report.ok ? 0 : 2);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    transport: { type: "string", default: "stdio" },
    command: { type: "string" },
    url: { type: "string" },
    out: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

const name = positionals[0];
if (values.help || !name) {
  console.log(
    "Usage: broberg-mcp <name> --transport stdio|http|sse [--command <cmd>] [--url <url>] [--out <file>]",
  );
  process.exit(name ? 0 : 1);
}

const transport = /** @type {"stdio"|"http"|"sse"} */ (values.transport);
if (!["stdio", "http", "sse"].includes(transport)) {
  console.error(`Unknown transport: ${transport} (expected stdio|http|sse)`);
  process.exit(1);
}

const opts = { name, transport, command: values.command, url: values.url };

// 1 — merge the fragment into ./.mcp.json (create if missing).
const mcpPath = resolve(process.cwd(), ".mcp.json");
let existing = { mcpServers: {} };
try {
  existing = JSON.parse(await readFile(mcpPath, "utf8"));
} catch {
  /* no .mcp.json yet — create one */
}
const fragment = scaffoldMcpJson(opts);
existing.mcpServers = { ...existing.mcpServers, ...fragment.mcpServers };
await writeFile(mcpPath, JSON.stringify(existing, null, 2) + "\n");
console.log(`✓ ${mcpPath} — added server "${name}"`);

// 2 — write the starter server source.
const outPath = resolve(process.cwd(), values.out ?? `${name}-mcp.ts`);
await writeFile(outPath, starterServerSource(opts));
console.log(`✓ ${outPath} — starter ${transport} server`);
