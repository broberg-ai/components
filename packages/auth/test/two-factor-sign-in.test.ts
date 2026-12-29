// Security review 2026-W53, H3 — with 2FA on, every sign-in that proves only a mailbox or another
// account must stop at the second factor. Driven through real Better Auth, over HTTP requests.
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuth } from "../src/index.js";
import { buildTwoFactorPlugin, type TwoFactorConfig } from "../src/two-factor.js";

const BASE = "http://localhost:3000";
const EMAIL = "bruger@example.com";
const PASSWORD = "korrekt-hest-batteri-haefteklamme";

/** RFC 6238 — see two-factor-enrolment.test.ts, where it is checked against the RFC's own vector. */
function appCode(secret: string): string {
  let bits = "";
  for (const c of secret.replace(/=+$/, "")) bits += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const at = Buffer.alloc(8); at.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac("sha1", key).update(at).digest(), o = h[19]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** What a browser keeps: the last value of each cookie, and nothing that is expired. */
function keep(jar: Map<string, string>, res: Response) {
  for (const c of res.headers.getSetCookie()) {
    const [pair, ...attrs] = c.split(";"), i = pair!.indexOf("=");
    if (attrs.some((a) => /^\s*max-age=0$/i.test(a)) || i === pair!.length - 1) jar.delete(pair!.slice(0, i)); else jar.set(pair!.slice(0, i), pair!.slice(i + 1));
  }
  return res;
}

async function setup(o: { twoFactor?: boolean; cfg?: Partial<TwoFactorConfig>; cookieCache?: boolean } = {}) {
  const store: Record<string, Array<Record<string, unknown>>> = { user: [], session: [], account: [], verification: [], twoFactor: [] };
  const mails: string[] = [];
  const auth = createAuth({
    database: memoryAdapter(store), baseURL: BASE, secret: "test-only-not-a-real-key-korrekt-hest-batteri", emailPassword: true,
    magicLink: { mailer: { send: async (m: { text?: string }) => { mails.push(/https?:\S+/.exec(m.text!)![0]); return { ok: true, id: "x" }; } } as never },
    socials: { github: { clientId: "id", clientSecret: "secret", getUserInfo: async () => ({ user: { id: "gh-1", email: EMAIL, name: "B", emailVerified: true }, data: { id: "gh-1" } }) } as never },
    plugins: [buildTwoFactorPlugin({ issuer: "Test", ...o.cfg })],
    extend: { rateLimit: { enabled: false }, ...(o.cookieCache ? { session: { cookieCache: { enabled: true, maxAge: 300 } } } : {}), account: { accountLinking: { trustedProviders: ["github"] } } },
  });
  const call = async (jar: Map<string, string>, path: string, body?: unknown) => keep(jar, await auth.handler(new Request(path.startsWith("http") ? path : `${BASE}/api/auth${path}`, {
    method: body ? "POST" : "GET", redirect: "manual",
    headers: { origin: BASE, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })));
  const owner = new Map<string, string>();
  await call(owner, "/sign-up/email", { email: EMAIL, password: PASSWORD, name: "B" });
  store.user[0]!.emailVerified = true;
  let secret = "";
  if (o.twoFactor !== false) {
    const { totpURI } = (await (await call(owner, "/two-factor/enable", { password: PASSWORD })).json()) as { totpURI: string };
    secret = new URL(totpURI).searchParams.get("secret")!;
    await call(owner, "/two-factor/verify-totp", { code: appCode(secret) });
    expect(store.user[0]!.twoFactorEnabled).toBe(true);
  }
  const signedInAs = async (jar: Map<string, string>) => ((await (await call(jar, "/get-session")).json()) as { user?: { email: string } } | null)?.user?.email ?? null;
  const link = async (jar: Map<string, string>, callbackURL?: string) => {
    await call(jar, "/sign-in/magic-link", { email: EMAIL, ...(callbackURL ? { callbackURL } : {}) });
    const url = new URL(mails.at(-1)!);
    if (!callbackURL) url.searchParams.delete("callbackURL");
    return call(jar, url.toString());
  };
  return { store, call, link, signedInAs, code: () => appCode(secret), sessions: () => store.session.length };
}

describe("W53 H3 — a magic link does not go around two-factor", () => {
  it("2FA on: the link gives the second step and no session; the code then signs in", async () => {
    const t = await setup(), jar = new Map<string, string>(), before = t.sessions();
    const res = await t.link(jar);
    expect(await res.json()).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
    expect([await t.signedInAs(jar), t.sessions()]).toEqual([null, before]);
    expect((await t.call(jar, "/two-factor/verify-totp", { code: "000000" })).status).toBe(401);
    expect(await t.signedInAs(jar)).toBe(null);
    expect((await t.call(jar, "/two-factor/verify-totp", { code: t.code() })).status).toBe(200);
    expect(await t.signedInAs(jar)).toBe(EMAIL);
  });

  it("a link that returns to a page goes there with twoFactorRedirect=true, or to challengeURL when it is set", async () => {
    const t = await setup(), jar = new Map<string, string>();
    const res = await t.link(jar, "/konto?fane=2");
    expect([res.status, res.headers.get("location"), await t.signedInAs(jar)]).toEqual([302, `${BASE}/konto?fane=2&twoFactorRedirect=true`, null]);
    const own = await setup({ cfg: { challengeURL: "/to-faktor" } });
    expect((await own.link(new Map(), "/konto?fane=2")).headers.get("location")).toBe(`${BASE}/to-faktor?callbackURL=${encodeURIComponent(`${BASE}/konto?fane=2`)}&twoFactorRedirect=true`);
  });

  it("the answer carries no session cookie at all, also not the signed cache that is believed without the database", async () => {
    const t = await setup({ cookieCache: true });
    const live = (r: Response) => r.headers.getSetCookie().filter((c) => /session_(token|data)=[^;]/.test(c));
    expect(live(await t.link(new Map()))).toEqual([]);
    expect(live(await t.link(new Map(), "/konto"))).toEqual([]);
  });

  it("a device the user has trusted is not asked again", async () => {
    const t = await setup(), jar = new Map<string, string>();
    await t.link(jar);
    await t.call(jar, "/two-factor/verify-totp", { code: t.code(), trustDevice: true });
    await t.call(jar, "/sign-out", {});
    expect(await t.signedInAs(jar)).toBe(null);
    const res = await t.link(jar, "/konto");
    expect([res.headers.get("location"), await t.signedInAs(jar)]).toEqual([`${BASE}/konto`, EMAIL]);
  });

  it("CONTROL: without 2FA the link signs in as before, and a used link is still refused", async () => {
    const t = await setup({ twoFactor: false }), jar = new Map<string, string>();
    const res = await t.link(jar, "/konto");
    expect([res.status, res.headers.get("location"), await t.signedInAs(jar)]).toEqual([302, `${BASE}/konto`, EMAIL]);
    expect((await t.call(new Map(), "/magic-link/verify?token=nej&callbackURL=/konto")).headers.get("location")).toContain("error=INVALID_TOKEN");
  });

  it("CONTROL: a password still gives the second step", async () => {
    const t = await setup(), jar = new Map<string, string>();
    expect(await (await t.call(jar, "/sign-in/email", { email: EMAIL, password: PASSWORD })).json()).toMatchObject({ twoFactorRedirect: true });
    expect(await t.signedInAs(jar)).toBe(null);
  });
});

describe("W53 H3 — nor does a social login", () => {
  it.each([[true, null], [false, EMAIL]])("GitHub with 2FA %s signs in as %s", async (twoFactor, who) => {
    const t = await setup({ twoFactor }), jar = new Map<string, string>();
    const start = (await (await t.call(jar, "/sign-in/social", { provider: "github", callbackURL: "/konto" })).json()) as { url: string };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ access_token: "at", token_type: "bearer" }));
    const res = await t.call(jar, `/callback/github?code=c&state=${encodeURIComponent(new URL(start.url).searchParams.get("state")!)}`);
    fetchMock.mockRestore();
    expect(new URL(res.headers.get("location")!, BASE).href).toBe(`${BASE}/konto${twoFactor ? "?twoFactorRedirect=true" : ""}`);
    expect(await t.signedInAs(jar)).toBe(who);
  });
});
