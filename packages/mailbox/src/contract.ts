// The contract suite: every MailProvider adapter (memory, gmail, graph, imap, Mail Edge) must pass it.
// Spec: docs/specs/mail-provider.md — each test name carries the rule number (R1…) it proves.
// A harness drives the SERVER side. Optional abilities a live account cannot offer (expiring cursors,
// revoking auth on demand) are skipped by name, never silently — the skip is printed in the run.
// The test runner is INJECTED (bun:test or vitest), so the suite runs wherever the adapter lives.
import { type Change, type MailProvider, type Message, LABELS, MailProviderError, isMailProviderError } from './index';

/** The three functions the suite needs from a test runner — bun:test and vitest both fit. */
export interface TestApi {
  describe: (name: string, fn: () => void) => void;
  test: (name: string, fn: () => Promise<void> | void) => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  expect: (actual: unknown, message?: string) => any;
}

export interface ContractHarness {
  deliver(m: Partial<Message> & { subject: string }): string | Promise<string>;
  deleteOnServer(id: string): void | Promise<void>;
  expireCursors?(): void | Promise<void>;
  revokeAuth?(): void | Promise<void>;
  rateLimitNext?(retryAfterMs: number): void | Promise<void>;
}

export type ContractFactory = () => Promise<{ provider: MailProvider; harness: ContractHarness }>;

/** Drain listChanges to the end; returns all changes and the final cursor. */
export async function drain(p: MailProvider, cursor: string | null, pageSize = 2) {
  const all: Change[] = [];
  let c = cursor;
  for (let guard = 0; guard < 10_000; guard++) {
    const page = await p.listChanges(c, { pageSize });
    all.push(...page.changes);
    c = page.cursor;
    if (!page.more) return { changes: all, cursor: c };
  }
  throw new Error('listChanges never reported more=false');
}

const ids = (cs: Change[], kind?: Change['kind']) => new Set(cs.filter((c) => !kind || c.kind === kind).map((c) => c.id));
const expectCodeWith = (expect: TestApi['expect']) => async (p: Promise<unknown>, code: MailProviderError['code']) => {
  const err = await p.then(() => null, (e) => e);
  expect(err, `expected ${code}`).not.toBeNull();
  expect(isMailProviderError(err), `expected a MailProviderError, got ${String(err)}`).toBe(true);
  expect((err as MailProviderError).code).toBe(code);
  return err as MailProviderError;
};

export function runMailProviderContract(name: string, make: ContractFactory, { describe, test, expect }: TestApi) {
  const expectCode = expectCodeWith(expect);
  describe(`MailProvider contract — ${name}`, () => {
    test('R1 full sync returns every existing message exactly as upserts, across pages', async () => {
      const { provider, harness } = await make();
      const want = new Set<string>();
      for (let i = 0; i < 5; i++) want.add(await harness.deliver({ subject: `r1-${i}` }));
      const { changes } = await drain(provider, null, 2);
      expect(ids(changes, 'remove').size).toBe(0);
      for (const id of want) expect(ids(changes, 'upsert').has(id)).toBe(true);
    });

    test('R2 incremental sync after the final cursor reports a new message, and only once per read', async () => {
      const { provider, harness } = await make();
      await harness.deliver({ subject: 'r2-old' });
      const { cursor } = await drain(provider, null);
      const id = await harness.deliver({ subject: 'r2-new' });
      const page = await drain(provider, cursor);
      expect([...ids(page.changes, 'upsert')]).toContain(id);
      const again = await drain(provider, page.cursor);
      expect(ids(again.changes).has(id)).toBe(false);
    });

    test('R3 re-reading from a saved cursor is safe: same changes again, nothing lost (crash between page and persist)', async () => {
      const { provider, harness } = await make();
      const { cursor } = await drain(provider, null);
      const a = await harness.deliver({ subject: 'r3-a' });
      const b = await harness.deliver({ subject: 'r3-b' });
      const first = await drain(provider, cursor);
      const replay = await drain(provider, cursor);
      for (const id of [a, b]) {
        expect(ids(first.changes).has(id)).toBe(true);
        expect(ids(replay.changes).has(id)).toBe(true);
      }
    });

    test('R4 an interrupted full sync resumes from its page cursor and still misses nothing — also mail that arrived meanwhile', async () => {
      const { provider, harness } = await make();
      const want = new Set<string>();
      for (let i = 0; i < 6; i++) want.add(await harness.deliver({ subject: `r4-${i}` }));
      const p1 = await provider.listChanges(null, { pageSize: 2 });
      expect(p1.more).toBe(true);
      // components-F114.1: the id hint puts the new mail BEFORE the walk's position where a harness
      // can choose ids (memory can; a live account ignores it). Then only the incremental sync AFTER
      // the full sync can deliver it — which the suite must read, or «resumes from now» passes.
      want.add(await harness.deliver({ subject: 'r4-during', id: '0-r4-during' }));
      const rest = await drain(provider, p1.cursor, 2);
      const after = await drain(provider, rest.cursor, 2);
      const seen = new Set([...ids(p1.changes), ...ids(rest.changes), ...ids(after.changes)]);
      for (const id of want) expect(seen.has(id), `missing ${id}`).toBe(true);
    });

    test('R5 a message deleted on the server arrives as remove, and getMessage then says not_found', async () => {
      const { provider, harness } = await make();
      const id = await harness.deliver({ subject: 'r5' });
      const { cursor } = await drain(provider, null);
      await harness.deleteOnServer(id);
      const { changes } = await drain(provider, cursor);
      expect(ids(changes, 'remove').has(id)).toBe(true);
      await expectCode(provider.getMessage(id, 'meta'), 'not_found');
    });

    test('R6 an expired cursor throws cursor_expired, and listChanges(null) recovers the full set', async () => {
      const { provider, harness } = await make();
      if (!harness.expireCursors) return void console.warn('R6 skipped: harness cannot expire cursors');
      const id = await harness.deliver({ subject: 'r6' });
      const { cursor } = await drain(provider, null);
      await harness.expireCursors();
      await expectCode(provider.listChanges(cursor), 'cursor_expired');
      const { changes } = await drain(provider, null);
      expect(ids(changes).has(id)).toBe(true);
    });

    test("R7 getMessage('meta') never carries a body; 'full' does", async () => {
      const { provider, harness } = await make();
      const id = await harness.deliver({ subject: 'r7', text: 'body-marker-r7' });
      const meta = await provider.getMessage(id, 'meta');
      expect(meta.text).toBeNull();
      expect(meta.html).toBeNull();
      const full = await provider.getMessage(id, 'full');
      expect(full.text).toContain('body-marker-r7');
      expect(full.subject).toBe('r7');
    });

    test('R8 apply returns one result per op; a missing message fails alone and the rest are applied', async () => {
      const { provider, harness } = await make();
      const id = await harness.deliver({ subject: 'r8', read: false });
      const res = await provider.apply([{ op: 'markRead', id: 'does-not-exist' }, { op: 'markRead', id }, { op: 'star', id }]);
      expect(res.map((r) => r.status)).toEqual(['not_found', 'ok', 'ok']);
      const m = await provider.getMessage(id, 'meta');
      expect(m.read).toBe(true);
      expect(m.starred).toBe(true);
    });

    test('R9 every applied change is visible to incremental sync (other devices learn it)', async () => {
      const { provider, harness } = await make();
      const id = await harness.deliver({ subject: 'r9' });
      const { cursor } = await drain(provider, null);
      await provider.apply([{ op: 'markRead', id }]);
      const { changes } = await drain(provider, cursor);
      expect(ids(changes, 'upsert').has(id)).toBe(true);
    });

    test('R10 archive takes the message out of the inbox; labels follow the declared label model', async () => {
      const { provider, harness } = await make();
      const id = await harness.deliver({ subject: 'r10' });
      await provider.apply([{ op: 'archive', id }]);
      const m = await provider.getMessage(id, 'meta');
      expect(m.labels).not.toContain(LABELS.inbox);
      await provider.apply([{ op: 'addLabel', id, label: 'Økonomi' }]);
      const after = await provider.getMessage(id, 'meta');
      expect(after.labels).toContain('Økonomi');
      if (provider.capabilities().labels === 'folder') expect(after.labels).toEqual(['Økonomi']);
    });

    test('R11 a reply draft lands in the original thread with In-Reply-To and References set', async () => {
      const { provider, harness } = await make();
      if (!provider.capabilities().drafts) return void console.warn('R11 skipped: provider has no drafts');
      const orig = await harness.deliver({ subject: 'r11', rfcMessageId: 'r11-orig@example.invalid' });
      const om = await provider.getMessage(orig, 'meta');
      const d = await provider.saveDraft({ to: [om.from], subject: 'Re: r11', text: 'svar', replyTo: orig });
      const dm = await provider.getMessage(d.id, 'meta');
      expect(dm.threadId).toBe(om.threadId);
      expect(dm.inReplyTo).toBe('r11-orig@example.invalid');
      expect(dm.references).toContain('r11-orig@example.invalid');
      expect(dm.labels).toContain(LABELS.draft);
    });

    test('R12 a reply draft to a message that is gone throws not_found and creates nothing', async () => {
      const { provider, harness } = await make();
      if (!provider.capabilities().drafts) return void console.warn('R12 skipped: provider has no drafts');
      const orig = await harness.deliver({ subject: 'r12' });
      const { cursor } = await drain(provider, null);
      await harness.deleteOnServer(orig);
      const after = await drain(provider, cursor);
      await expectCode(provider.saveDraft({ to: [{ email: 'a@example.invalid' }], subject: 'Re: r12', text: 'x', replyTo: orig }), 'not_found');
      const again = await drain(provider, after.cursor);
      expect(again.changes.length).toBe(0);
    });

    test('R13 saving a draft twice with its draftId updates it instead of creating a second one', async () => {
      const { provider } = await make();
      if (!provider.capabilities().drafts) return void console.warn('R13 skipped: provider has no drafts');
      const a = await provider.saveDraft({ to: [{ email: 'a@example.invalid' }], subject: 'r13', text: 'v1' });
      const b = await provider.saveDraft({ draftId: a.draftId, to: [{ email: 'a@example.invalid' }], subject: 'r13', text: 'v2' });
      expect(b.draftId).toBe(a.draftId);
      const m = await provider.getMessage(b.id, 'full');
      expect(m.text).toBe('v2');
    });

    test('R14 watch wakes the consumer on new mail and stops after unwatch', async () => {
      const { provider, harness } = await make();
      let wakes = 0;
      const unwatch = await provider.watch(() => { wakes++; });
      await harness.deliver({ subject: 'r14' });
      await new Promise((r) => setTimeout(r, 20));
      expect(wakes).toBeGreaterThan(0);
      await unwatch();
      const n = wakes;
      await harness.deliver({ subject: 'r14-after' });
      await new Promise((r) => setTimeout(r, 20));
      expect(wakes).toBe(n);
    });

    test('R15 revoked access throws auth_revoked on every call (the account must be reconnected)', async () => {
      const { provider, harness } = await make();
      if (!harness.revokeAuth) return void console.warn('R15 skipped: harness cannot revoke auth');
      await harness.revokeAuth();
      await expectCode(provider.listChanges(null), 'auth_revoked');
      await expectCode(provider.apply([]), 'auth_revoked');
      await expectCode(provider.listLabels(), 'auth_revoked');
    });

    test('R16 rate limiting carries retryAfterMs so the consumer can wait the right time', async () => {
      const { provider, harness } = await make();
      if (!harness.rateLimitNext) return void console.warn('R16 skipped: harness cannot force rate limiting');
      await harness.rateLimitNext(1500);
      const err = await expectCode(provider.listLabels(), 'rate_limited');
      expect(err.retryAfterMs).toBe(1500);
    });
  });
}
