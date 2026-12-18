// @broberg/mcp — reusable MCP-server toolkit (core).
// Transports (stdio/Streamable-HTTP/SSE) + advanced auth (3-tier/OAuth) land as
// composable additions in later stories (F007.2/.4/.7/.8/.9/.10); this is the
// SDK-free heart: the typed tool registry + dispatch, static auth, audit, guard.

export type {
  Principal,
  ToolContext,
  ToolResult,
  HandlerReturn,
  RawShape,
  ToolKind,
  ToolDef,
  AnyToolDef,
  ContentBlock,
  TextContent,
  ImageContent,
  AudioContent,
  ResourceLink,
  EmbeddedResource,
} from "./types";

export {
  defineTool,
  imageResult,
  dispatchTool,
  mayCall,
  toolDenial,
  toToolListEntry,
  toolAnnotations,
  ToolNotFoundError,
  EmptyInputSchemaError,
} from "./tools";
export type { DispatchOptions, ToolDenial } from "./tools";

export { validateBearerKey, hasScope, parseBearer } from "./auth";
export type { ApiKeyConfig, AuthResult } from "./auth";

export { resolve3TierAuth } from "./three-tier-auth";
export type { ThreeTierAuthConfig } from "./three-tier-auth";

export { createJsonlAudit } from "./audit";
export type { AuditEntry, AuditFn } from "./audit";

export { shouldExitForSubagent, guardSubagents } from "./guard";

// Transports + registration backends (SDK-coupled).
export { registerTools, registerMcpServerTools } from "./register";
export type { RegisterOptions } from "./register";
export { createStdioMcpServer } from "./stdio";
export type { StdioMcpOptions, StdioMcpServer } from "./stdio";
export { createHttpMcpHandler } from "./http";
export type { HttpMcpOptions } from "./http";
export type { ServerIcon, ServerIdentityOptions } from "./server-info";
export { SessionRegistry } from "./session-registry";
export type { SessionRegistryOptions } from "./session-registry";
export { createSseMcpHandler } from "./sse";
export type { SseMcpOptions, SseMcpHandler } from "./sse";
export { definePrompt, registerPrompts } from "./prompts";
export type { PromptDef, AnyPromptDef } from "./prompts";
export { scaffoldMcpJson, starterServerSource } from "./scaffold";
export type { ScaffoldOptions, McpTransport } from "./scaffold";
export { createWebSseMcpHandler } from "./web-sse";
export type { WebSseMcpOptions, WebSseMcpHandler } from "./web-sse";
export { toSseRoutes, mountNodeSse } from "./adapters";

// F007.23 — does an MCP server connect from Claude, ChatGPT and Mistral Le Chat?
export { MCP_CLIENT_PROVIDERS } from "./providers";
export type { McpClientProvider } from "./providers";
export { probeMcpProviders, formatProbeReport } from "./probe";
export type { ProbeReport, ProbeOptions, ProviderProbe, ProbeCheck, ProbeStatus } from "./probe";

// F007.25 — one log line per MCP request, naming the chat app that sent it.
export type { McpRequestLogEntry, McpClientRef, RequestLogOptions } from "./request-log";
