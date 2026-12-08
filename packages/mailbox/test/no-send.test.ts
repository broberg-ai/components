// components-F114.1 AC3 — a mailbox READS. A reply leaves only through
// @broberg/mail createMailer({ transport }), the one sending chokepoint (D-9c45f5).
import { describe, expect, expectTypeOf, test } from 'vitest';
import type { MailProvider } from '../src/index';
import { createMemoryProvider } from '../src/memory';

describe('a mailbox cannot send', () => {
  test('the MailProvider interface has no send member', () => {
    expectTypeOf<'send' extends keyof MailProvider ? true : false>().toEqualTypeOf<false>();
  });
  test('the reference provider has no send at runtime, in either label model', async () => {
    for (const labels of ['multi', 'folder'] as const) {
      const p = createMemoryProvider({ labels }).provider as unknown as Record<string, unknown>;
      expect('send' in p).toBe(false);
      expect(typeof p.saveDraft).toBe('function');
    }
  });
});
