/**
 * @broberg/mail-connect (components-F114.2) — a user connects THEIR OWN mailbox
 * (Google Workspace or Microsoft 365) from inside your app: OAuth 2.0
 * authorization code + PKCE, no admin delegation.
 *
 * Extracted from mailworker F010.1/F010.2/F010.5, which run in production.
 * The rules it carries, unchanged:
 *   - What is STORED is what the provider ANSWERED: the address from the Gmail
 *     profile / Graph /me and the scopes actually granted (a user can untick
 *     boxes) — never what we asked for.
 *   - The refresh token is only ever stored sealed (@broberg/seal, bound to the
 *     account) and is never logged or returned in an error.
 *   - `state` is single-use and time-boxed. A wrong, expired or replayed state
 *     stores nothing.
 *   - A revoked or expired grant turns the connection `reconnect_needed`.
 *
 * A library: the app owns its routes, its session and its cookie. `start()`
 * gives the URL to redirect to and a sealed `flow` for an httpOnly cookie;
 * `finish()` takes the callback's query and that cookie back.
 */
import type { Sealer } from '@broberg/seal';

export type Provider = 'google' | 'microsoft';
export type Level = 'read' | 'draft' | 'send';

export interface Connection {
  /** The address the PROVIDER reported, lower-cased. */
  account: string;
  provider: Provider;
  /** The scopes the provider GRANTED (Microsoft: short names, e.g. "Mail.Read"). */
  scopes: string[];
  connectedAt: string;
  lastUsedAt: string | null;
  status: 'ok' | 'reconnect_needed';
}

/** A row as the store keeps it: the connection plus its sealed refresh token. */
export interface StoredConnection extends Connection {
  sealedRefreshToken: string;
}

/**
 * Where connections live — your database, a file, memory. Every method is async
 * so a database fits. `consumeState` must be atomic per hash: it returns true
 * the first time a hash is seen before `expiresAt`, false after.
 */
export interface ConnectionStore {
  list(): Promise<StoredConnection[]>;
  get(account: string): Promise<StoredConnection | null>;
  /** Insert or replace by account. */
  put(row: StoredConnection): Promise<void>;
  update(account: string, patch: Partial<Connection>): Promise<void>;
  remove(account: string): Promise<void>;
  consumeState(stateHash: string, expiresAt: number, now: number): Promise<boolean>;
}

export interface ProviderConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface MailConnectConfig {
  sealer: Sealer;
  store: ConnectionStore;
  /** Configure only the providers you use — `providers()` lists exactly these (ship dark). */
  google?: ProviderConfig;
  microsoft?: ProviderConfig;
  /** Called once when a connection turns reconnect_needed — notify the user. */
  onReconnectNeeded?: (connection: Connection) => void | Promise<void>;
  fetch?: typeof fetch;
  now?: () => Date;
}

export type FinishResult =
  | { ok: true; connection: Connection }
  | { ok: false; code: 'not_configured' | 'bad_state' | 'denied' | 'no_refresh_token' | 'missing_read_scope' | 'provider_error' };

export type AccessResult =
  | { ok: true; accessToken: string; connection: Connection }
  | { ok: false; code: 'not_connected' | 'not_configured' | 'reconnect' | 'provider_error' };

export type DisconnectResult =
  | { ok: true; revokedAtProvider: boolean }
  | { ok: false; code: 'not_connected' | 'provider_error' };

/** Scopes per level: read · + drafts and labels · + send. */
export const GOOGLE_SCOPES: Record<Level, string[]> = {
  read: ['https://www.googleapis.com/auth/gmail.readonly'],
  draft: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.modify'],
  send: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.send'],
};
/** offline_access gives the refresh token; User.Read gives the address. */
export const MICROSOFT_SCOPES: Record<Level, string[]> = {
  read: ['offline_access', 'User.Read', 'Mail.Read'],
  draft: ['offline_access', 'User.Read', 'Mail.Read', 'Mail.ReadWrite'],
  send: ['offline_access', 'User.Read', 'Mail.Read', 'Mail.ReadWrite', 'Mail.Send'],
};
const READ_SCOPE: Record<Provider, string> = { google: GOOGLE_SCOPES.read[0]!, microsoft: 'Mail.Read' };

/** How long a user may sit on the provider's consent screen. */
export const FLOW_TTL_MS = 10 * 60_000;

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';
const GMAIL_PROFILE = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';
const MS_AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const GRAPH_ME = 'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName';

const FLOW_AAD = 'mail-connect:flow';
const refreshAad = (account: string) => `mail-connect:refresh:${account}`;

interface Flow {
  provider: Provider;
  state: string;
  verifier: string;
  level: Level;
  exp: number;
}

const enc = new TextEncoder();
function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const random = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
/** Constant time for equal-length strings. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
/** Graph answers «https://graph.microsoft.com/Mail.Read» — the short name is kept. */
const shortScope = (s: string) => s.replace(/^https:\/\/graph\.microsoft\.com\//i, '');
const publicOf = ({ sealedRefreshToken: _drop, ...c }: StoredConnection): Connection => c;

/** For tenants that block user consent: their administrator approves the app for everyone. */
export function adminConsentUrl(microsoft: ProviderConfig): string {
  return `https://login.microsoftonline.com/organizations/v2.0/adminconsent?${new URLSearchParams({
    client_id: microsoft.clientId,
    redirect_uri: microsoft.redirectUri,
    scope: 'https://graph.microsoft.com/.default',
  })}`;
}

export function createMailConnect(cfg: MailConnectConfig) {
  const fetchFn = cfg.fetch ?? fetch;
  const now = cfg.now ?? (() => new Date());
  const configOf = (p: Provider): ProviderConfig | undefined => (p === 'google' ? cfg.google : cfg.microsoft);

  /** A network failure is a provider_error — never the thrown message, which can carry a URL with a code. */
  const call = (url: string, init?: RequestInit): Promise<Response | null> => fetchFn(url, init).then((r) => r, () => null);

  const tokenRequest = (p: Provider, c: ProviderConfig, body: Record<string, string>) =>
    call(p === 'google' ? GOOGLE_TOKEN : `${MS_AUTHORITY}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, ...body }),
    });

  /** The address the provider reports for this access token — 'unauthorized' when it refuses it. */
  async function addressOf(p: Provider, accessToken: string): Promise<string | null | 'unauthorized'> {
    const res = await call(p === 'google' ? GMAIL_PROFILE : GRAPH_ME, { headers: { authorization: `Bearer ${accessToken}` } });
    if (!res) return null;
    if (res.status === 401 || res.status === 403) return 'unauthorized';
    if (!res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { emailAddress?: string; mail?: string | null; userPrincipalName?: string };
    const a = p === 'google' ? body.emailAddress : (body.mail ?? body.userPrincipalName);
    return a ? a.toLowerCase() : null;
  }

  async function markReconnect(row: StoredConnection): Promise<void> {
    if (row.status === 'reconnect_needed') return;
    await cfg.store.update(row.account, { status: 'reconnect_needed' });
    await cfg.onReconnectNeeded?.({ ...publicOf(row), status: 'reconnect_needed' });
  }

  return {
    /** The providers this app has configured — show only these buttons. */
    providers(): Provider[] {
      return (['google', 'microsoft'] as const).filter((p) => configOf(p));
    },

    /**
     * Begin a connection. Redirect the user to `url`; keep `flow` in a short-lived
     * httpOnly cookie and hand it back to `finish`. Throws if the provider is not configured.
     */
    async start(provider: Provider, level: Level = 'read'): Promise<{ url: string; flow: string }> {
      const c = configOf(provider);
      if (!c) throw new Error(`@broberg/mail-connect: ${provider} is not configured`);
      const flow: Flow = { provider, state: random(32), verifier: random(48), level, exp: now().getTime() + FLOW_TTL_MS };
      const challenge = b64url(await sha256(flow.verifier));
      const common = {
        client_id: c.clientId,
        redirect_uri: c.redirectUri,
        response_type: 'code',
        state: flow.state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      };
      const url =
        provider === 'google'
          ? `${GOOGLE_AUTH}?${new URLSearchParams({ ...common, scope: GOOGLE_SCOPES[level].join(' '), access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' })}`
          : `${MS_AUTHORITY}/authorize?${new URLSearchParams({ ...common, scope: MICROSOFT_SCOPES[level].join(' '), response_mode: 'query', prompt: 'select_account' })}`;
      return { url, flow: await cfg.sealer.seal(JSON.stringify(flow), { aad: FLOW_AAD }) };
    },

    /** The provider's callback: its query (`code`, `state`, `error`) and the `flow` from `start`. */
    async finish(provider: Provider, query: { code?: string | null; state?: string | null; error?: string | null }, flowCookie: string | undefined | null): Promise<FinishResult> {
      const c = configOf(provider);
      if (!c) return { ok: false, code: 'not_configured' };
      let flow: Flow;
      try {
        flow = JSON.parse(await cfg.sealer.open(flowCookie ?? '', { aad: FLOW_AAD })) as Flow;
      } catch {
        // A missing, tampered or foreign cookie: the flow cannot be trusted, so nothing is stored.
        return { ok: false, code: 'bad_state' };
      }
      const t = now().getTime();
      if (flow.provider !== provider || !query.state || !same(query.state, flow.state) || t > flow.exp) return { ok: false, code: 'bad_state' };
      if (!(await cfg.store.consumeState(hex(await sha256(flow.state)), flow.exp, t))) return { ok: false, code: 'bad_state' };
      if (query.error || !query.code) return { ok: false, code: 'denied' };

      const res = await tokenRequest(provider, c, { code: query.code, redirect_uri: c.redirectUri, grant_type: 'authorization_code', code_verifier: flow.verifier });
      if (!res || !res.ok) return { ok: false, code: 'provider_error' };
      const tok = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; scope?: string };
      if (!tok.access_token || !tok.refresh_token) return { ok: false, code: 'no_refresh_token' };
      const scopes = (tok.scope ?? '').split(' ').filter(Boolean).map(provider === 'microsoft' ? shortScope : (s: string) => s).sort();
      if (!scopes.includes(READ_SCOPE[provider])) return { ok: false, code: 'missing_read_scope' };

      const account = await addressOf(provider, tok.access_token);
      if (!account || account === 'unauthorized') return { ok: false, code: 'provider_error' };
      const connection: Connection = { account, provider, scopes, connectedAt: now().toISOString(), lastUsedAt: null, status: 'ok' };
      await cfg.store.put({ ...connection, sealedRefreshToken: await cfg.sealer.seal(tok.refresh_token, { aad: refreshAad(account) }) });
      return { ok: true, connection };
    },

    /**
     * A fresh access token for the account. Never stored. A revoked or expired
     * grant marks the connection reconnect_needed (and calls onReconnectNeeded once).
     */
    async accessToken(account: string): Promise<AccessResult> {
      const row = await cfg.store.get(account.toLowerCase());
      if (!row) return { ok: false, code: 'not_connected' };
      const c = configOf(row.provider);
      if (!c) return { ok: false, code: 'not_configured' };
      const refresh = await cfg.sealer.open(row.sealedRefreshToken, { aad: refreshAad(row.account) });
      const res = await tokenRequest(row.provider, c, {
        refresh_token: refresh,
        grant_type: 'refresh_token',
        ...(row.provider === 'microsoft' ? { scope: row.scopes.join(' ') } : {}),
      });
      if (!res) return { ok: false, code: 'provider_error' };
      if (!res.ok) {
        const err = ((await res.json().catch(() => ({}))) as { error?: string }).error;
        if (err === 'invalid_grant' || err === 'interaction_required') {
          await markReconnect(row);
          return { ok: false, code: 'reconnect' };
        }
        return { ok: false, code: 'provider_error' };
      }
      const tok = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string };
      if (!tok.access_token) return { ok: false, code: 'provider_error' };
      const who = await addressOf(row.provider, tok.access_token);
      if (who === 'unauthorized') {
        await markReconnect(row);
        return { ok: false, code: 'reconnect' };
      }
      if (!who) return { ok: false, code: 'provider_error' };
      const used: Connection = { ...publicOf(row), status: 'ok', lastUsedAt: now().toISOString() };
      // Microsoft rotates the refresh token: the new one is stored at once, sealed.
      if (tok.refresh_token && tok.refresh_token !== refresh) {
        await cfg.store.put({ ...used, sealedRefreshToken: await cfg.sealer.seal(tok.refresh_token, { aad: refreshAad(row.account) }) });
      } else {
        await cfg.store.update(row.account, { status: 'ok', lastUsedAt: used.lastUsedAt });
      }
      return { ok: true, accessToken: tok.access_token, connection: used };
    },

    /**
     * Disconnect. Google: revoke at Google FIRST, then delete here (a token Google
     * no longer knows is already gone). Microsoft has no per-app revoke endpoint:
     * deleted here, and `revokedAtProvider: false` says so — the user removes the
     * app at myapps.microsoft.com if they want it gone there too.
     */
    async disconnect(account: string): Promise<DisconnectResult> {
      const row = await cfg.store.get(account.toLowerCase());
      if (!row) return { ok: false, code: 'not_connected' };
      if (row.provider === 'google') {
        const refresh = await cfg.sealer.open(row.sealedRefreshToken, { aad: refreshAad(row.account) });
        const res = await call(GOOGLE_REVOKE, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refresh }) });
        if (!res || (!res.ok && res.status !== 400)) return { ok: false, code: 'provider_error' };
        await cfg.store.remove(row.account);
        return { ok: true, revokedAtProvider: true };
      }
      await cfg.store.remove(row.account);
      return { ok: true, revokedAtProvider: false };
    },

    /** Every connection, without its token. */
    async list(): Promise<Connection[]> {
      return (await cfg.store.list()).map(publicOf);
    },

    /**
     * Take over a connection made elsewhere (mailworker's existing ones) without
     * asking the user to connect again. The token is sealed here, like any other.
     */
    async adopt(connection: Connection, refreshToken: string): Promise<void> {
      const account = connection.account.toLowerCase();
      await cfg.store.put({ ...connection, account, sealedRefreshToken: await cfg.sealer.seal(refreshToken, { aad: refreshAad(account) }) });
    },
  };
}
export type MailConnect = ReturnType<typeof createMailConnect>;

/** In memory — for tests and single-process apps. A restart forgets every connection. */
export function memoryStore(): ConnectionStore {
  const rows = new Map<string, StoredConnection>();
  const states = new Map<string, number>();
  return {
    async list() {
      return [...rows.values()];
    },
    async get(account) {
      return rows.get(account) ?? null;
    },
    async put(row) {
      rows.set(row.account, row);
    },
    async update(account, patch) {
      const r = rows.get(account);
      if (r) rows.set(account, { ...r, ...patch });
    },
    async remove(account) {
      rows.delete(account);
    },
    async consumeState(hash, expiresAt, t) {
      for (const [h, exp] of states) if (exp < t) states.delete(h);
      if (states.has(hash)) return false;
      states.set(hash, expiresAt);
      return true;
    },
  };
}
