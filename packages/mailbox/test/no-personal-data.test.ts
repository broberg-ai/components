// components-F114.1 AC2 — no personal data in any error or log line. A marked
// address, name, subject and body go in; every error path is driven; every
// error message, code and console call is searched for them.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { MailProviderError, isMailProviderError } from '../src/index';
import { createMemoryProvider } from '../src/memory';

const MARK = ['anne.privat@kunde-hemmelig.dk', 'Anne Hemmeligsen', 'Kontrakt-zebra-7Q4', 'cpr 010101-1234 kroppen'];

afterEach(() => vi.restoreAllMocks());

describe('no personal data leaves through errors or logs', () => {
  test('every error path, every console call', async () => {
    const said: string[] = [];
    for (const k of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void said.push(a.map(String).join(' ')));
    const { provider, harness } = createMemoryProvider({ labels: 'folder', self: MARK[0] });
    const id = harness.deliver({ subject: MARK[2]!, text: MARK[3]!, from: { name: MARK[1], email: MARK[0]! }, to: [{ email: MARK[0]! }] });
    const errors: unknown[] = [];
    const grab = (p: Promise<unknown>) => p.then(() => undefined, (e) => void errors.push(e));

    harness.deleteOnServer(id);
    await grab(provider.getMessage(id, 'full'));
    await grab(provider.getThread('t-gone'));
    await grab(provider.saveDraft({ to: [{ email: MARK[0]!, name: MARK[1] }], subject: MARK[2]!, text: MARK[3]!, replyTo: id }));
    await grab(provider.saveDraft({ draftId: 'd-gone', to: [{ email: MARK[0]! }], subject: MARK[2]!, text: MARK[3]! }));
    const results = await provider.apply([{ op: 'markRead', id }, { op: 'removeLabel', id, label: MARK[2]! }]);
    harness.expireCursors();
    await grab(provider.listChanges('inc:0:0'));
    harness.rateLimitNext(1500);
    await grab(provider.listLabels());
    harness.revokeAuth();
    await grab(provider.search({ text: MARK[2], from: MARK[0] }));

    expect(errors.length).toBe(7);
    expect(errors.every((e) => isMailProviderError(e))).toBe(true);
    const text = JSON.stringify([
      ...errors.map((e) => ({ m: (e as MailProviderError).message, c: (e as MailProviderError).code, s: String(e) })),
      results,
      said,
    ]);
    for (const m of MARK) expect(text, `«${m}» leaked`).not.toContain(m);
  });
});
