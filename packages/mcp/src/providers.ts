// F007.23 — the chat apps a fleet MCP server must connect from (owner, 17 Dec 2026:
// «ALLE vores MCP servere skal virke med ALLE LLM providere primært mistral, chatgpt og claude»).
//
// ONE table. oauth-web's defaults (redirect hosts, client-metadata hosts, pinned documents) and
// the provider probe both read it, so a provider added here is allowed AND tested.
// Every value was measured on the date given; nothing is guessed.

export interface McpClientProvider {
  /** Short id used in probe output: "claude" | "chatgpt" | "mistral". */
  id: string;
  /** Product name as a person knows it. */
  name: string;
  /** Hosts its OAuth callback (redirect_uri) lives on. */
  redirectHosts: readonly string[];
  /** Hosts its Client ID Metadata Document (CIMD) client_id may point at. Empty = it does not use CIMD. */
  clientMetadataHosts: readonly string[];
  /** Documents kept as a fallback for when the fetch fails (e.g. Cloudflare 403 from Fly). */
  pinnedClientMetadata: Readonly<Record<string, { client_name?: string; redirect_uris: string[] }>>;
  /** The CIMD client_id it sends to a server that returns `iss` (RFC 9207), if it uses CIMD. */
  cimdClientId?: string;
  /** The redirect_uri it registers with Dynamic Client Registration (DCR). */
  dcrRedirectUri: string;
  /** Where and when the values above were measured. */
  measured: string;
}

export const MCP_CLIENT_PROVIDERS: readonly McpClientProvider[] = [
  {
    id: "claude",
    name: "Claude (claude.ai)",
    redirectHosts: ["claude.ai", "claude.com"],
    clientMetadataHosts: ["claude.ai", "claude.com"],
    // F007.21 — fetched from cb-2 17 Dec 2026 (200); from Fly the same URL answers 403 (Cloudflare).
    pinnedClientMetadata: {
      "https://claude.ai/oauth/mcp-oauth-client-metadata": {
        client_name: "Claude",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      },
    },
    cimdClientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    dcrRedirectUri: "https://claude.ai/api/mcp/auth_callback",
    measured: "17 Dec 2026: CIMD document fetched from cb-2 (200) and from Fly (403, Cloudflare)",
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    redirectHosts: ["chatgpt.com", "chat.openai.com"],
    clientMetadataHosts: ["chatgpt.com"],
    // F007.23 — fetched from cb-2 AND from Fly (firstcoat, fra) 17 Dec 2026, both 200. Pinned as the
    // same cheap insurance as claude.ai's: used only if the fetch ever fails.
    pinnedClientMetadata: {
      "https://chatgpt.com/oauth/client.json": {
        client_name: "ChatGPT",
        redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
      },
    },
    cimdClientId: "https://chatgpt.com/oauth/client.json",
    dcrRedirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
    measured:
      "17 Dec 2026: https://chatgpt.com/oauth/client.json 200 from cb-2 and Fly; OpenAI's auth docs: stable client_id + redirect when the server returns iss, else https://chatgpt.com/oauth/{callback_id}/client.json + /connector/oauth/{callback_id}",
  },
  {
    id: "mistral",
    name: "Mistral Le Chat",
    redirectHosts: ["callback.mistral.ai"],
    clientMetadataHosts: [],
    pinnedClientMetadata: {},
    dcrRedirectUri: "https://callback.mistral.ai/v1/integrations_auth/oauth2_callback",
    measured: "17 Dec 2026: the redirect URI shown in Le Chat's «Add custom connector» form; DCR only",
  },
];

const flat = <T>(f: (p: McpClientProvider) => readonly T[]): T[] => [...new Set(MCP_CLIENT_PROVIDERS.flatMap(f))];

/** Every provider's callback hosts. */
export const PROVIDER_REDIRECT_HOSTS: readonly string[] = flat((p) => p.redirectHosts);
/** Every provider's CIMD hosts. */
export const PROVIDER_CLIENT_METADATA_HOSTS: readonly string[] = flat((p) => p.clientMetadataHosts);
/** Every provider's pinned CIMD documents. */
export const PROVIDER_PINNED_CLIENT_METADATA: Readonly<Record<string, { client_name?: string; redirect_uris: string[] }>> = Object.assign(
  {},
  ...MCP_CLIENT_PROVIDERS.map((p) => p.pinnedClientMetadata),
);
