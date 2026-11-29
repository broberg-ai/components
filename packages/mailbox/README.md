# @broberg/mailbox

The one interface every mail **source** implements: Gmail, Microsoft Graph, IMAP, Mail Edge. Everything above it (sync, rules, AI) reads, syncs and labels mail without knowing which provider it talks to.

Written by Mail (broberg-ai/mail, spec `docs/specs/mail-provider.md`) and moved here unchanged, so every app reads mail the same way.

- **`MailProvider`**: capabilities, labels, incremental sync with an opaque cursor, messages and threads, search, batched operations, drafts, and a wake signal.
- **`MailProviderError`** with a string `code` (`auth_revoked`, `cursor_expired`, `not_found`, `rate_limited`, `transient`, `invalid`) and **`isMailProviderError`**, which checks `name` + `code` rather than `instanceof`, so two installed copies of the package still recognise each other.
- **A contract suite** (`@broberg/mailbox/contract`), R1–R16, that every adapter must pass. The test runner is injected, so it runs under vitest and bun alike.
- **An in-memory reference provider** (`@broberg/mailbox/memory`), the implementation the suite is proven against and the stub an app builds on until a real adapter exists.

**Reading only.** There is no `send`. A reply is `saveDraft({ replyTo })` here, sent through `@broberg/mail` `createMailer({ transport })`, the fleet's one sending chokepoint (D-9c45f5). `gmailTransport` there already threads replies (In-Reply-To + References).

```ts
import { type MailProvider, isMailProviderError, LABELS } from "@broberg/mailbox";

let cursor = await db.getCursor(account);              // null = full sync
for (;;) {
  try {
    const page = await provider.listChanges(cursor, { pageSize: 100 });
    for (const c of page.changes) c.kind === "upsert" ? await index(await provider.getMessage(c.id, "meta")) : await drop(c.id);
    cursor = page.cursor;
    await db.saveCursor(account, cursor);                 // after EVERY page — it is the resume point
    if (!page.more) break;
  } catch (e) {
    if (isMailProviderError(e, "cursor_expired")) { cursor = null; continue; }   // start again
    if (isMailProviderError(e, "auth_revoked")) return markReconnect(account);  // see @broberg/mail-connect
    throw e;
  }
}
```

Changes are hints, not truth: `upsert` means «fetch it», `remove` means «it is gone», and the same change delivered twice is harmless.

## Writing an adapter

Factories take an `AccessTokenSupplier = () => Promise<string>`, never a token string. Refresh and `auth_revoked` then live in one place, typically `@broberg/mail-connect`'s `accessToken(account)`. Adapters never log a body, subject or address, only ids and error codes.

Prove the adapter with the suite:

```ts
import { describe, expect, test } from "vitest";
import { runMailProviderContract } from "@broberg/mailbox/contract";

runMailProviderContract("gmail", async () => ({ provider: myGmail(), harness: myGmailHarness() }), { describe, test, expect });
```

A harness drives the server side (`deliver`, `deleteOnServer`; optionally `expireCursors`, `revokeAuth`, `rateLimitNext`). A rule a live account cannot exercise is skipped by name, with a line in the output, never silently.

## Rules (R1–R16)

Full sync complete across pages (R1) · incremental sync reports new mail once (R2) · re-reading a saved cursor is safe (R3) · an interrupted full sync resumes and misses nothing, including mail that arrived meanwhile (R4) · deletes arrive as `remove` (R5) · an expired cursor throws `cursor_expired` (R6) · `meta` never carries a body (R7) · `apply` is per-op (R8) · applied changes reach incremental sync (R9) · archive and the label model (R10) · reply drafts thread with In-Reply-To/References (R11) · a reply to a gone message creates nothing (R12) · `draftId` updates instead of duplicating (R13) · watch/unwatch (R14) · `auth_revoked` (R15) · `rate_limited` carries `retryAfterMs` (R16).

Every rule is pinned by its own mutation of the reference provider (`test/mutations.mjs`: 16 mutations, each turns exactly its rule red, no two alike).
