// components-F114.2 — the contract mailworker F010 measured, asserted against
// the package: what is stored is what the provider answered, the token only
// sealed, state single-use, revoked access → reconnect_needed.
import { describe, expect, it, vi } from 'vitest';
import { createSealer, generateKey } from '@broberg/seal';
import { FLOW_TTL_MS, GOOGLE_SCOPES, MICROSOFT_SCOPES, adminConsentUrl, createMailConnect, memoryStore, type ConnectionStore, type Provider } from '../src/index';

const REFRESH = 'REFRESH-1//0gHemmeligt-token-zebra-7Q4';
const ROTATED = 'REFRESH-2//0gRoteret-token-kvaeg-9X1';
const SECRET = 'csecret-do-not-leak';
const G = { clientId: 'cid.apps.googleusercontent.com', clientSecret: SECRET, redirectUri: 'https://app.test/connect/google/callback' };
const M = { clientId: 'ms-client-id', clientSecret: SECRET, redirectUri: 'https://app.test/connect/microsoft/callback' };

type Handler = (url: string, body: string) => Response | undefined;

function setup(o: { granted?: Partial<Record<Provider, string[]>>; override?: Handler } = {}) {
  const sealer = createSealer({ keys: { 1: generateKey() }, current: 1 });
  const store = memoryStore();
  const calls: { url: string; body: string; auth?: string }[] = [];
  let override: Handler = o.override ?? (() => undefined);
  let t = new Date('2026-11-29T10:00:00Z');
  const fake = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = String(init?.body ?? '');
    calls.push({ url: u, body, auth: (init?.headers as Record<string, string> | undefined)?.authorization });
    const x = override(u, body);
    if (x) return x;
    // Route on the parsed host + path, never a substring of the URL (CodeQL js/incomplete-url-substring-sanitization).
    const { host, pathname } = new URL(u);
    if (host === 'oauth2.googleapis.com' && pathname === '/revoke') return new Response('', { status: 200 });
    if (host === 'oauth2.googleapis.com' && pathname === '/token') return Response.json({ access_token: 'ya29.adgang', refresh_token: REFRESH, scope: (o.granted?.google ?? GOOGLE_SCOPES.read).join(' ') });
    if (host === 'gmail.googleapis.com' && pathname.endsWith('/users/me/profile')) return Response.json({ emailAddress: 'Anne@Kunde.dk' });
    if (host === 'login.microsoftonline.com' && pathname.endsWith('/token')) {
      const rotated = body.includes('grant_type=refresh_token');
      return Response.json({ access_token: 'eyJ.ms', refresh_token: rotated ? ROTATED : REFRESH, scope: (o.granted?.microsoft ?? MICROSOFT_SCOPES.read).map((s) => (s.startsWith('Mail') || s === 'User.Read' ? `https://graph.microsoft.com/${s}` : s)).join(' ') });
    }
    if (host === 'graph.microsoft.com' && pathname === '/v1.0/me') return Response.json({ mail: null, userPrincipalName: 'Bo@Firma.onmicrosoft.com' });
    return new Response('nej', { status: 404 });
  }) as unknown as typeof fetch;
  const onReconnectNeeded = vi.fn();
  const mc = createMailConnect({ sealer, store, google: G, microsoft: M, fetch: fake, now: () => t, onReconnectNeeded });
  const connect = async (p: Provider, level: 'read' | 'draft' | 'send' = 'read') => {
    const s = await mc.start(p, level);
    const state = new URL(s.url).searchParams.get('state')!;
    return { ...s, state, result: await mc.finish(p, { code: 'auth-code', state }, s.flow) };
  };
  return { mc, store, sealer, calls, connect, onReconnectNeeded, advance: (ms: number) => { t = new Date(t.getTime() + ms); }, setOverride: (f: Handler) => { override = f; } };
}

describe('AC0 — Google: what is stored is what Google answered', () => {
  it('start: PKCE S256, offline, consent, exactly the level\'s scopes', async () => {
    const { mc } = setup();
    const { url, flow } = await mc.start('google', 'draft');
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect([u.searchParams.get('code_challenge_method'), u.searchParams.get('access_type'), u.searchParams.get('prompt')]).toEqual(['S256', 'offline', 'consent']);
    expect(u.searchParams.get('scope')).toBe(GOOGLE_SCOPES.draft.join(' '));
    expect(u.searchParams.get('code_challenge')!.length).toBe(43);
    expect(flow.includes(u.searchParams.get('state')!)).toBe(false); // the flow is sealed, not readable
  });

  it('finish: the verifier is sent, the address is Gmail\'s (lower-cased), the scopes are the GRANTED ones', async () => {
    const s = setup({ granted: { google: GOOGLE_SCOPES.read } });
    const { result } = await s.connect('google', 'send'); // asked for send, granted only read
    expect(result).toEqual({ ok: true, connection: { account: 'anne@kunde.dk', provider: 'google', scopes: GOOGLE_SCOPES.read, connectedAt: '2026-11-29T10:00:00.000Z', lastUsedAt: null, status: 'ok' } });
    const tokenCall = s.calls.find((c) => c.url.includes('/token'))!;
    expect(new URLSearchParams(tokenCall.body).get('code_verifier')!.length).toBeGreaterThan(43);
  });

  it('the refresh token is stored ONLY sealed, and bound to the account', async () => {
    const s = setup();
    await s.connect('google');
    const row = (await s.store.get('anne@kunde.dk'))!;
    expect(row.sealedRefreshToken).not.toContain(REFRESH);
    expect(JSON.stringify(await s.store.list())).not.toContain(REFRESH);
    expect(await s.sealer.open(row.sealedRefreshToken, { aad: 'mail-connect:refresh:anne@kunde.dk' })).toBe(REFRESH);
    await expect(s.sealer.open(row.sealedRefreshToken, { aad: 'mail-connect:refresh:someone@else.dk' })).rejects.toThrow();
    expect(JSON.stringify(await s.mc.list())).not.toContain('sealedRefreshToken');
  });
});

describe('AC1 — Microsoft: same contract over Graph, rotating refresh tokens', () => {
  it('start: PKCE S256, select_account, the level\'s scopes incl. offline_access', async () => {
    const { mc } = setup();
    const u = new URL((await mc.start('microsoft', 'draft')).url);
    expect(u.origin + u.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect([u.searchParams.get('code_challenge_method'), u.searchParams.get('prompt'), u.searchParams.get('response_mode')]).toEqual(['S256', 'select_account', 'query']);
    expect(u.searchParams.get('scope')).toBe(MICROSOFT_SCOPES.draft.join(' '));
  });

  it('finish: address from Graph /me (userPrincipalName when mail is null), short scope names', async () => {
    const { result } = await setup().connect('microsoft');
    expect(result.ok && result.connection).toMatchObject({ account: 'bo@firma.onmicrosoft.com', provider: 'microsoft', scopes: ['Mail.Read', 'User.Read', 'offline_access'] });
  });

  it('a renewal that rotates the refresh token stores the NEW one, sealed', async () => {
    const s = setup();
    await s.connect('microsoft');
    const r = await s.mc.accessToken('bo@firma.onmicrosoft.com');
    expect(r.ok).toBe(true);
    const row = (await s.store.get('bo@firma.onmicrosoft.com'))!;
    expect(await s.sealer.open(row.sealedRefreshToken, { aad: 'mail-connect:refresh:bo@firma.onmicrosoft.com' })).toBe(ROTATED);
    expect(row.lastUsedAt).toBe('2026-11-29T10:00:00.000Z');
  });

  it.each(['invalid_grant', 'interaction_required'])('%s on renewal → reconnect_needed', async (err) => {
    const s = setup();
    await s.connect('microsoft');
    s.setOverride((u, body) => (u.endsWith('/token') && body.includes('refresh_token') ? Response.json({ error: err }, { status: 400 }) : undefined));
    expect(await s.mc.accessToken('bo@firma.onmicrosoft.com')).toEqual({ ok: false, code: 'reconnect' });
    expect((await s.store.get('bo@firma.onmicrosoft.com'))!.status).toBe('reconnect_needed');
  });

  it('adminConsentUrl names the client, the redirect and the .default scope', () => {
    const u = new URL(adminConsentUrl(M));
    expect([u.searchParams.get('client_id'), u.searchParams.get('redirect_uri'), u.searchParams.get('scope')]).toEqual([M.clientId, M.redirectUri, 'https://graph.microsoft.com/.default']);
  });
});

describe('AC2 — state is single-use and time-boxed; a bad flow stores NOTHING', () => {
  const nothingStored = async (store: ConnectionStore) => expect(await store.list()).toEqual([]);

  it('a replayed callback is bad_state the second time', async () => {
    const s = setup();
    const { flow, state, result } = await s.connect('google');
    expect(result.ok).toBe(true);
    await s.store.remove('anne@kunde.dk');
    expect(await s.mc.finish('google', { code: 'auth-code', state }, flow)).toEqual({ ok: false, code: 'bad_state' });
    await nothingStored(s.store);
  });

  it.each([
    ['a wrong state', async (s: ReturnType<typeof setup>, f: { flow: string; state: string }) => s.mc.finish('google', { code: 'c', state: f.state + 'x' }, f.flow)],
    ['no flow cookie', async (s: ReturnType<typeof setup>, f: { flow: string; state: string }) => s.mc.finish('google', { code: 'c', state: f.state }, undefined)],
    ['a tampered flow cookie', async (s: ReturnType<typeof setup>, f: { flow: string; state: string }) => s.mc.finish('google', { code: 'c', state: f.state }, f.flow.slice(0, -4) + 'AAAA')],
    ['a Google flow at the Microsoft callback', async (s: ReturnType<typeof setup>, f: { flow: string; state: string }) => s.mc.finish('microsoft', { code: 'c', state: f.state }, f.flow)],
  ])('%s → bad_state, nothing stored, no token request', async (_n, run) => {
    const s = setup();
    const st = await s.mc.start('google');
    const f = { flow: st.flow, state: new URL(st.url).searchParams.get('state')! };
    expect(await run(s, f)).toEqual({ ok: false, code: 'bad_state' });
    expect(s.calls.filter((c) => c.url.includes('/token'))).toEqual([]);
    await nothingStored(s.store);
  });

  it('an expired flow (past 10 min) → bad_state', async () => {
    const s = setup();
    const st = await s.mc.start('google');
    s.advance(FLOW_TTL_MS + 1);
    expect(await s.mc.finish('google', { code: 'c', state: new URL(st.url).searchParams.get('state')! }, st.flow)).toEqual({ ok: false, code: 'bad_state' });
    await nothingStored(s.store);
  });

  it('a denied consent → denied; a grant without the read scope → missing_read_scope; no refresh token → no_refresh_token', async () => {
    const s = setup();
    const st = await s.mc.start('google');
    expect(await s.mc.finish('google', { error: 'access_denied', state: new URL(st.url).searchParams.get('state')! }, st.flow)).toEqual({ ok: false, code: 'denied' });
    const noRead = setup({ granted: { google: ['https://www.googleapis.com/auth/gmail.send'] } });
    expect((await noRead.connect('google')).result).toEqual({ ok: false, code: 'missing_read_scope' });
    await nothingStored(noRead.store);
    const noRefresh = setup({ override: (u) => (u.includes('/token') ? Response.json({ access_token: 'a', scope: GOOGLE_SCOPES.read.join(' ') }) : undefined) });
    expect((await noRefresh.connect('google')).result).toEqual({ ok: false, code: 'no_refresh_token' });
    await nothingStored(noRefresh.store);
  });
});

describe('AC3 — use, revoke, reconnect', () => {
  it('accessToken renews with the stored refresh token and sets lastUsedAt; the access token is never stored', async () => {
    const s = setup();
    await s.connect('google');
    s.advance(60_000);
    const r = await s.mc.accessToken('Anne@Kunde.dk');
    expect(r).toMatchObject({ ok: true, accessToken: 'ya29.adgang', connection: { status: 'ok', lastUsedAt: '2026-11-29T10:01:00.000Z' } });
    expect(new URLSearchParams(s.calls.filter((c) => c.url.includes('/token')).at(-1)!.body).get('refresh_token')).toBe(REFRESH);
    expect(JSON.stringify(await s.store.list())).not.toContain('ya29.adgang');
  });

  it('a revoked grant (invalid_grant) → reconnect, status reconnect_needed, onReconnectNeeded ONCE', async () => {
    const s = setup();
    await s.connect('google');
    s.setOverride((u, body) => (u.includes('/token') && body.includes('refresh_token') ? Response.json({ error: 'invalid_grant' }, { status: 400 }) : undefined));
    expect(await s.mc.accessToken('anne@kunde.dk')).toEqual({ ok: false, code: 'reconnect' });
    expect(await s.mc.accessToken('anne@kunde.dk')).toEqual({ ok: false, code: 'reconnect' });
    expect((await s.store.get('anne@kunde.dk'))!.status).toBe('reconnect_needed');
    expect(s.onReconnectNeeded).toHaveBeenCalledTimes(1);
    expect(s.onReconnectNeeded.mock.calls[0]![0]).toMatchObject({ account: 'anne@kunde.dk', status: 'reconnect_needed' });
  });

  it('a 401 from the profile with a fresh token also → reconnect_needed', async () => {
    const s = setup();
    await s.connect('google');
    s.setOverride((u) => (u.includes('/users/me/profile') ? new Response('', { status: 401 }) : undefined));
    expect(await s.mc.accessToken('anne@kunde.dk')).toEqual({ ok: false, code: 'reconnect' });
  });

  it('Google disconnect revokes at Google FIRST, then deletes; a revoke failure deletes nothing', async () => {
    const s = setup();
    await s.connect('google');
    s.setOverride((u) => (u.includes('/revoke') ? new Response('', { status: 503 }) : undefined));
    expect(await s.mc.disconnect('anne@kunde.dk')).toEqual({ ok: false, code: 'provider_error' });
    expect(await s.store.get('anne@kunde.dk')).not.toBeNull();
    s.setOverride(() => undefined);
    expect(await s.mc.disconnect('anne@kunde.dk')).toEqual({ ok: true, revokedAtProvider: true });
    expect(new URLSearchParams(s.calls.filter((c) => c.url.includes('/revoke')).at(-1)!.body).get('token')).toBe(REFRESH);
    expect(await s.store.get('anne@kunde.dk')).toBeNull();
  });

  it('Microsoft disconnect deletes locally and says it did not revoke at Microsoft', async () => {
    const s = setup();
    await s.connect('microsoft');
    expect(await s.mc.disconnect('bo@firma.onmicrosoft.com')).toEqual({ ok: true, revokedAtProvider: false });
    expect(s.calls.some((c) => c.url.includes('revoke'))).toBe(false);
    expect(await s.store.get('bo@firma.onmicrosoft.com')).toBeNull();
  });

  it('adopt takes over an existing connection without a new consent — and it works', async () => {
    const s = setup();
    await s.mc.adopt({ account: 'Old@Kunde.dk', provider: 'google', scopes: GOOGLE_SCOPES.read, connectedAt: '2026-10-01T00:00:00.000Z', lastUsedAt: null, status: 'ok' }, REFRESH);
    expect(JSON.stringify(await s.store.list())).not.toContain(REFRESH);
    expect((await s.mc.accessToken('old@kunde.dk')).ok).toBe(true);
  });
});

describe('AC4 — a library: ship dark, store interface, nothing secret leaks', () => {
  it('providers() lists only what is configured; start on an unconfigured provider throws; finish says not_configured', async () => {
    const sealer = createSealer({ keys: { 1: generateKey() }, current: 1 });
    const onlyGoogle = createMailConnect({ sealer, store: memoryStore(), google: G });
    expect(onlyGoogle.providers()).toEqual(['google']);
    await expect(onlyGoogle.start('microsoft')).rejects.toThrow('microsoft is not configured');
    expect(await onlyGoogle.finish('microsoft', { code: 'c', state: 's' }, 'x')).toEqual({ ok: false, code: 'not_configured' });
    expect(createMailConnect({ sealer, store: memoryStore() }).providers()).toEqual([]);
  });

  it('no result ever carries a token or the client secret — also when the network throws', async () => {
    const results: unknown[] = [];
    const s = setup();
    results.push((await s.connect('google')).result, await s.mc.accessToken('anne@kunde.dk'));
    s.setOverride(() => {
      throw new Error(`network down at https://oauth2.googleapis.com/token?refresh_token=${REFRESH}&client_secret=${SECRET}`);
    });
    results.push(await s.mc.accessToken('anne@kunde.dk'), await s.mc.disconnect('anne@kunde.dk'), (await s.connect('google')).result);
    const said = JSON.stringify(results);
    for (const secret of [REFRESH, SECRET, 'auth-code']) expect(said).not.toContain(secret);
    expect(results.slice(2)).toEqual([{ ok: false, code: 'provider_error' }, { ok: false, code: 'provider_error' }, { ok: false, code: 'provider_error' }]);
  });
});
