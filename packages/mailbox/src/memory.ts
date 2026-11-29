// In-memory MailProvider: the reference implementation the contract suite is proven against, and the
// stub Mail builds on until @broberg/mailbox is published (F002.3 puts it behind a named seam).
// The harness simulates what the SERVER does on its own (new mail, deletes, expired cursors, revoked auth).
import {
  type Capabilities, type Change, type ChangePage, type Draft, type DraftRef, type Label, type MailOp, type MailProvider,
  type MailQuery, type Message, type MessageMeta, type OpResult, type Thread, type Unwatch,
  LABELS, MailProviderError,
} from './index';

export interface MemoryOptions {
  labels?: 'multi' | 'folder';
  /** The owner's own address — used as From on sent mail. */
  self?: string;
  /** Changes kept for incremental sync; older cursors expire (like Gmail's historyId window). */
  historyLimit?: number;
}

type Stored = Message & { draftId?: string };

export interface MemoryHarness {
  /** A message arrives at the server. Returns its id. */
  deliver(m: Partial<Message> & { subject: string }): string;
  /** The message is deleted on the server (by another client). */
  deleteOnServer(id: string): void;
  /** The server forgets its history; every cursor issued before now expires. */
  expireCursors(): void;
  /** The user revoked access; every call now throws auth_revoked. */
  revokeAuth(): void;
  /** The next call throws rate_limited with this delay. */
  rateLimitNext(retryAfterMs: number): void;
  /** Read a message bypassing the provider (the "server's" view). */
  peek(id: string): Stored | undefined;
}

let seqId = 0;
const nextId = (p: string) => `${p}${(++seqId).toString(36)}`;

export function createMemoryProvider(opts: MemoryOptions = {}): { provider: MailProvider; harness: MemoryHarness } {
  const mode = opts.labels ?? 'multi';
  const self = opts.self ?? 'owner@example.invalid';
  const historyLimit = opts.historyLimit ?? 1000;
  const messages = new Map<string, Stored>();
  const log: { seq: number; change: Change }[] = [];
  let seq = 0;
  let floor = 0; // cursors below this are expired
  let epoch = 1;
  let revoked = false;
  let rateLimit: number | null = null;
  const watchers = new Set<() => void>();

  const record = (change: Change) => {
    log.push({ seq: ++seq, change });
    while (log.length > historyLimit) floor = log.shift()!.seq;
    for (const w of watchers) queueMicrotask(w);
  };
  const guard = () => {
    if (revoked) throw new MailProviderError('auth_revoked', 'Access was revoked; reconnect the account.');
    if (rateLimit !== null) {
      const ms = rateLimit; rateLimit = null;
      throw new MailProviderError('rate_limited', 'Too many requests.', { retryAfterMs: ms });
    }
  };
  const meta = (m: Stored): MessageMeta => {
    const { text: _t, html: _h, draftId: _d, ...rest } = m;
    return structuredClone(rest);
  };
  const touch = (m: Stored) => record({ kind: 'upsert', id: m.id, threadId: m.threadId });
  const setLabels = (m: Stored, labels: string[]) => {
    m.labels = mode === 'folder' ? labels.slice(-1) : [...new Set(labels)];
  };

  const store = (m: Partial<Message> & { subject: string }): Stored => {
    const id = m.id ?? nextId('m');
    const s: Stored = {
      id, threadId: m.threadId ?? nextId('t'), rfcMessageId: m.rfcMessageId ?? `${id}@memory.invalid`,
      inReplyTo: m.inReplyTo ?? null, references: m.references ?? [], from: m.from ?? { email: 'sender@example.invalid' },
      to: m.to ?? [{ email: self }], cc: m.cc ?? [], subject: m.subject, date: m.date ?? Date.now(),
      snippet: m.snippet ?? (m.text ?? '').slice(0, 120), labels: [], read: m.read ?? false, starred: m.starred ?? false,
      attachments: m.attachments ?? [], text: m.text ?? '', html: m.html ?? null,
    };
    setLabels(s, m.labels ?? [LABELS.inbox]);
    messages.set(id, s);
    touch(s);
    return s;
  };

  const harness: MemoryHarness = {
    deliver: (m) => store(m).id,
    deleteOnServer: (id) => { if (messages.delete(id)) record({ kind: 'remove', id }); },
    expireCursors: () => { epoch++; floor = seq; log.length = 0; },
    revokeAuth: () => { revoked = true; },
    rateLimitNext: (ms) => { rateLimit = ms; },
    peek: (id) => messages.get(id),
  };

  const capabilities = (): Capabilities => ({
    labels: mode, threads: mode === 'multi' ? 'native' : 'derived', wake: 'push', serverSearch: true, drafts: true,
  });

  const provider: MailProvider = {
    capabilities,

    async listLabels(): Promise<Label[]> {
      guard();
      const sys = [LABELS.inbox, LABELS.sent, LABELS.trash, LABELS.draft, LABELS.archive].map((id) => ({ id, name: id, system: true }));
      const user = new Set<string>();
      for (const m of messages.values()) for (const l of m.labels) if (!sys.some((s) => s.id === l)) user.add(l);
      return [...sys, ...[...user].map((id) => ({ id, name: id, system: false }))];
    },

    async listChanges(cursor, o): Promise<ChangePage> {
      guard();
      const pageSize = Math.max(1, o?.pageSize ?? 100);
      if (cursor === null || cursor.startsWith('full:')) {
        // Full sync: walk current messages in a stable order; the cursor remembers the position AND where
        // incremental sync must resume afterwards, so a full sync interrupted mid-way loses nothing.
        const [, e, at, startSeq] = cursor === null ? ['full', String(epoch), '0', String(seq)] : cursor.split(':');
        if (Number(e) !== epoch) throw new MailProviderError('cursor_expired', 'Full-sync cursor from an earlier epoch.');
        const ids = [...messages.keys()].sort();
        const from = Number(at);
        const slice = ids.slice(from, from + pageSize);
        const more = from + pageSize < ids.length;
        const changes: Change[] = slice.map((id) => ({ kind: 'upsert', id, threadId: messages.get(id)!.threadId }));
        return { changes, more, cursor: more ? `full:${epoch}:${from + pageSize}:${startSeq}` : `inc:${epoch}:${startSeq}` };
      }
      const [kind, e, s] = cursor.split(':');
      const at = Number(s);
      if (kind !== 'inc' || Number(e) !== epoch || at < floor) {
        throw new MailProviderError('cursor_expired', 'Cursor is older than the server history; resync with listChanges(null).');
      }
      const pending = log.filter((l) => l.seq > at);
      const page = pending.slice(0, pageSize);
      const last = page.length ? page[page.length - 1]!.seq : at;
      return { changes: page.map((p) => p.change), cursor: `inc:${epoch}:${last}`, more: pending.length > page.length };
    },

    async getMessage(id, parts) {
      guard();
      const m = messages.get(id);
      if (!m) throw new MailProviderError('not_found', `Message ${id} no longer exists.`);
      return parts === 'full' ? { ...meta(m), text: m.text, html: m.html } : { ...meta(m), text: null, html: null };
    },

    async getThread(id): Promise<Thread> {
      guard();
      const msgs = [...messages.values()].filter((m) => m.threadId === id).sort((a, b) => a.date - b.date);
      if (!msgs.length) throw new MailProviderError('not_found', `Thread ${id} no longer exists.`);
      return { id, messages: msgs.map(meta) };
    },

    async search(q: MailQuery) {
      guard();
      const t = q.text?.toLowerCase();
      return [...messages.values()]
        .filter((m) => !m.draftId)
        .filter((m) => !t || `${m.subject}\n${m.text ?? ''}`.toLowerCase().includes(t))
        .filter((m) => !q.from || m.from.email.toLowerCase() === q.from.toLowerCase())
        .filter((m) => !q.label || m.labels.includes(q.label))
        .filter((m) => q.after === undefined || m.date >= q.after)
        .filter((m) => q.before === undefined || m.date < q.before)
        .sort((a, b) => b.date - a.date)
        .slice(0, q.limit ?? 50)
        .map(meta);
    },

    async apply(ops: MailOp[]): Promise<OpResult[]> {
      guard();
      return ops.map((o) => {
        const m = messages.get(o.id);
        if (!m) return { id: o.id, op: o.op, status: 'not_found', reason: 'Message no longer exists.' };
        switch (o.op) {
          case 'markRead': m.read = true; break;
          case 'markUnread': m.read = false; break;
          case 'star': m.starred = true; break;
          case 'unstar': m.starred = false; break;
          case 'archive':
            setLabels(m, mode === 'folder' ? [LABELS.archive] : m.labels.filter((l) => l !== LABELS.inbox)); break;
          case 'trash': setLabels(m, [LABELS.trash]); break;
          case 'addLabel':
            if (o.label === LABELS.sent || o.label === LABELS.draft) {
              return { id: o.id, op: o.op, status: 'rejected', reason: `Label ${o.label} is set by the provider only.` };
            }
            setLabels(m, [...m.labels, o.label]); break;
          case 'removeLabel':
            if (mode === 'folder') return { id: o.id, op: o.op, status: 'rejected', reason: 'A folder cannot be removed from a message; move it instead.' };
            setLabels(m, m.labels.filter((l) => l !== o.label)); break;
        }
        touch(m);
        return { id: o.id, op: o.op, status: 'ok' };
      });
    },

    async saveDraft(d: Draft): Promise<DraftRef> {
      guard();
      const existing = d.draftId ? [...messages.values()].find((m) => m.draftId === d.draftId) : undefined;
      if (d.draftId && !existing) throw new MailProviderError('not_found', `Draft ${d.draftId} no longer exists.`);
      const parent = d.replyTo ? messages.get(d.replyTo) : undefined;
      if (d.replyTo && !parent) throw new MailProviderError('not_found', `Cannot reply: message ${d.replyTo} no longer exists.`);
      const body = {
        subject: d.subject, text: d.text, html: d.html ?? null, to: d.to, cc: d.cc ?? [], from: { email: self },
        threadId: parent?.threadId, labels: [LABELS.draft], read: true,
        inReplyTo: parent?.rfcMessageId ?? null,
        references: parent ? [...parent.references, ...(parent.rfcMessageId ? [parent.rfcMessageId] : [])] : [],
      };
      if (existing) {
        Object.assign(existing, { subject: body.subject, text: body.text, html: body.html, to: body.to, cc: body.cc });
        touch(existing);
        return { draftId: existing.draftId!, id: existing.id };
      }
      const s = store(body);
      s.draftId = nextId('d');
      return { draftId: s.draftId, id: s.id };
    },

    async watch(onWake): Promise<Unwatch> {
      guard();
      watchers.add(onWake);
      return async () => { watchers.delete(onWake); };
    },
  };

  return { provider, harness };
}
