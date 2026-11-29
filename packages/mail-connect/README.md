# @broberg/mail-connect

A user connects **their own** Google Workspace or Microsoft 365 mailbox from inside your app: «Connect Google account», the provider's own consent screen, and back. No admin delegation, no service account.

Extracted from mailworker F010, which runs it in production. The rules it carries:

- **What is stored is what the provider answered**: the address from the Gmail profile / Graph `/me`, and the scopes actually granted (a user can untick boxes). Never what you asked for.
- **The refresh token is only ever stored sealed** ([`@broberg/seal`](../seal), bound to the account: a token copied to another row does not open). It never appears in a result or an error.
- **`state` is single-use and lasts 10 minutes.** A wrong, expired, replayed or foreign flow stores nothing.
- **A revoked or expired grant turns the connection `reconnect_needed`**, and `onReconnectNeeded` is called once, so you can tell the user.

It is a library. Your app owns the routes, the session and the cookie; the store is an interface.

```ts
import { createSealer, keysFromEnv } from "@broberg/seal";
import { createMailConnect, memoryStore } from "@broberg/mail-connect";

const mc = createMailConnect({
  sealer: createSealer({ keys: keysFromEnv(process.env.SEAL_KEYS), current: 1 }),
  store: myDbStore,                       // implements ConnectionStore — or memoryStore()
  google: { clientId, clientSecret, redirectUri: "https://app/connect/google/callback" },
  microsoft: { clientId, clientSecret, redirectUri: "https://app/connect/microsoft/callback" },
  onReconnectNeeded: (c) => notify(c.account, "Access expired — connect again"),
});

mc.providers();                          // ["google", "microsoft"] — only what you configured (ship dark)

// GET /connect/google/start
const { url, flow } = await mc.start("google", "read");   // "read" | "draft" | "send"
// set `flow` as a short-lived httpOnly cookie, redirect to `url`

// GET /connect/google/callback
const r = await mc.finish("google", { code, state, error }, flowCookie);
// { ok: true, connection } | { ok: false, code: "bad_state" | "denied" | "no_refresh_token" | "missing_read_scope" | "provider_error" | "not_configured" }

const t = await mc.accessToken("anne@kunde.dk");
// { ok: true, accessToken, connection } | { ok: false, code: "reconnect" | "not_connected" | "provider_error" | "not_configured" }

await mc.disconnect("anne@kunde.dk");    // Google: revoked at Google first. Microsoft: { revokedAtProvider: false }
await mc.list();                          // Connection[] — no tokens
```

## Scopes by level

| Level | Google | Microsoft |
|---|---|---|
| `read` | `gmail.readonly` | `offline_access User.Read Mail.Read` |
| `draft` | + `gmail.modify` (drafts, labels) | + `Mail.ReadWrite` |
| `send` | + `gmail.send` | + `Mail.Send` |

A grant without the read scope is refused (`missing_read_scope`). Microsoft scopes are stored by their short names (`Mail.Read`).

## Provider differences you should know

- **Microsoft rotates refresh tokens.** Every renewal that returns a new one stores it at once, sealed.
- **Microsoft has no per-app revoke endpoint.** `disconnect` deletes the connection here and returns `revokedAtProvider: false`; the user removes the app at myapps.microsoft.com if they want it gone there too. Tenants that block user consent: send their administrator `adminConsentUrl(microsoft)`.
- `invalid_grant` (both) and `interaction_required` (Microsoft) mean the user must connect again, and so does a 401/403 from the profile with a freshly renewed token.
- Google: Workspace accounts only, unless your Google app has passed Google's CASA review (private Gmail is a «restricted scope»).

## The store

```ts
interface ConnectionStore {
  list(): Promise<StoredConnection[]>;
  get(account: string): Promise<StoredConnection | null>;
  put(row: StoredConnection): Promise<void>;          // insert or replace by account
  update(account: string, patch: Partial<Connection>): Promise<void>;
  remove(account: string): Promise<void>;
  consumeState(stateHash: string, expiresAt: number, now: number): Promise<boolean>; // atomic: true once
}
```

`StoredConnection` is the connection plus `sealedRefreshToken` (a text column). `consumeState` gets a SHA-256 of the state, never the state. `memoryStore()` ships for tests and single-process apps; a restart forgets everything.

## Moving existing connections in

`adopt(connection, refreshToken)` takes over a connection made elsewhere (mailworker's) without asking the user to consent again. The token is sealed here.

## What it does not do

Read mail (that is `@broberg/mailbox`), push notifications, IMAP, private Gmail.

Runs on Node 20+, Bun and edge (Web Crypto only).
