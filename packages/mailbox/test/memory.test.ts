// components-F114.1 — the contract suite from broberg-ai/mail (R1–R16), run here
// under vitest against the in-memory reference provider, in both label models.
import { describe, expect, test } from 'vitest';
import { runMailProviderContract } from '../src/contract';
import { MailProviderError, isMailProviderError } from '../src/index';
import { createMemoryProvider } from '../src/memory';

const vt = { describe, test, expect };
runMailProviderContract('memory (Gmail-style labels)', async () => createMemoryProvider({ labels: 'multi' }), vt);
runMailProviderContract('memory (IMAP-style folders)', async () => createMemoryProvider({ labels: 'folder' }), vt);

describe('isMailProviderError', () => {
  test('recognises an error from another copy of the package by name + code, not instanceof', () => {
    const foreign = Object.assign(new Error('x'), { name: 'MailProviderError', code: 'not_found' });
    expect(foreign instanceof MailProviderError).toBe(false);
    expect(isMailProviderError(foreign, 'not_found')).toBe(true);
    expect(isMailProviderError(foreign, 'invalid')).toBe(false);
  });
  test('rejects look-alikes without a string code', () => {
    expect(isMailProviderError({ name: 'MailProviderError' })).toBe(false);
    expect(isMailProviderError({ name: 'MailProviderError', code: 404 })).toBe(false);
    expect(isMailProviderError(new Error('x'))).toBe(false);
    expect(isMailProviderError(null)).toBe(false);
  });
});
