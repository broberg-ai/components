// MailProvider — the one interface every mail source implements (Gmail, Microsoft Graph, IMAP, Mail Edge).
// Spec: docs/specs/mail-provider.md. Everything above this interface must not know which provider it talks to.
// @broberg/mailbox (components-F114.1) — moved here from broberg-ai/mail packages/mail-provider @ 18a1949, unchanged.

export type MessageId = string;
export type ThreadId = string;
export type LabelId = string;

export interface Address {
  name?: string;
  email: string;
}

export interface AttachmentMeta {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

/** What a list or an index needs. Never contains the body. */
export interface MessageMeta {
  id: MessageId;
  threadId: ThreadId;
  /** RFC 5322 Message-ID header, without angle brackets. Null only when the provider truly has none. */
  rfcMessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  from: Address;
  to: Address[];
  cc: Address[];
  subject: string;
  /** Epoch milliseconds (UTC). */
  date: number;
  snippet: string;
  labels: LabelId[];
  read: boolean;
  starred: boolean;
  attachments: AttachmentMeta[];
}

export interface Message extends MessageMeta {
  text: string | null;
  html: string | null;
}

export interface Thread {
  id: ThreadId;
  messages: MessageMeta[];
}

export interface Label {
  id: LabelId;
  name: string;
  /** Provider-owned (Inbox, Sent, Trash …) — cannot be renamed or removed. */
  system: boolean;
}

/**
 * A change is a HINT, never the truth. `upsert` means "this message is new or its metadata changed —
 * fetch it". `remove` means "this message is gone". Changes are idempotent: delivering the same change
 * twice must be harmless, so a consumer that re-reads a page after a crash loses nothing and breaks nothing.
 */
export type Change = { kind: 'upsert'; id: MessageId; threadId: ThreadId } | { kind: 'remove'; id: MessageId };

export interface ChangePage {
  changes: Change[];
  /** Opaque. Persist it after every page — it is the resume point. */
  cursor: string;
  /** True when another page is waiting right now. Keep calling with `cursor` until false. */
  more: boolean;
}

export interface Capabilities {
  /** 'multi': a message can carry many labels (Gmail). 'folder': exactly one location (IMAP, Graph folders). */
  labels: 'multi' | 'folder';
  /** 'native': the provider groups threads. 'derived': threads are built from Message-ID/References. */
  threads: 'native' | 'derived';
  /** How the provider wakes us: 'push' (Gmail Pub/Sub, Graph webhooks), 'idle' (IMAP IDLE), 'poll' (nothing). */
  wake: 'push' | 'idle' | 'poll';
  serverSearch: boolean;
  drafts: boolean;
}

export interface MailQuery {
  text?: string;
  from?: string;
  label?: LabelId;
  /** Epoch ms, inclusive. */
  after?: number;
  /** Epoch ms, exclusive. */
  before?: number;
  limit?: number;
}

export type MailOp =
  | { op: 'markRead' | 'markUnread' | 'star' | 'unstar' | 'archive' | 'trash'; id: MessageId }
  | { op: 'addLabel' | 'removeLabel'; id: MessageId; label: LabelId };

export interface OpResult {
  id: MessageId;
  op: MailOp['op'];
  status: 'ok' | 'not_found' | 'rejected';
  /** Human-readable, from the provider. Present when status is not 'ok'. */
  reason?: string;
}

export interface OutgoingAttachment {
  name: string;
  mimeType: string;
  content: Uint8Array;
}

export interface Draft {
  /** Set to update an existing draft; omit to create one. */
  draftId?: string;
  to: Address[];
  cc?: Address[];
  bcc?: Address[];
  subject: string;
  text: string;
  html?: string;
  /** Reply to this message: the draft is placed in its thread with In-Reply-To and References. */
  replyTo?: MessageId;
  attachments?: OutgoingAttachment[];
}

export interface DraftRef {
  draftId: string;
  id: MessageId;
}

export type Unwatch = () => Promise<void>;

export interface MailProvider {
  capabilities(): Capabilities;
  listLabels(): Promise<Label[]>;
  /** null = start from scratch (full sync). Throws MailProviderError('cursor_expired') when the cursor is too old. */
  listChanges(cursor: string | null, opts?: { pageSize?: number }): Promise<ChangePage>;
  /** Throws MailProviderError('not_found') when the message is gone. 'meta' never returns a body. */
  getMessage(id: MessageId, parts: 'meta' | 'full'): Promise<Message>;
  getThread(id: ThreadId): Promise<Thread>;
  search(query: MailQuery): Promise<MessageMeta[]>;
  /** Per-op results; one failing op never stops the others. Throws only for auth/transport failures. */
  apply(ops: MailOp[]): Promise<OpResult[]>;
  /** Drafts live at the provider so they can be continued in Gmail. Sending is NOT here: it goes through
   *  @broberg/mail createMailer({ transport }) — the one sending chokepoint (D-9c45f5). Each adapter
   *  package exports its MailTransport next to its provider. */
  saveDraft(draft: Draft): Promise<DraftRef>;
  /** onWake carries no data — call listChanges. The consumer runs its own slow safety-net poll; wake can be lost. */
  watch(onWake: () => void): Promise<Unwatch>;
}

export type MailProviderErrorCode =
  | 'auth_revoked' // the account must be reconnected; retrying will not help
  | 'cursor_expired' // start again with listChanges(null)
  | 'not_found'
  | 'rate_limited' // retry after retryAfterMs
  | 'transient' // retry with backoff
  | 'invalid'; // the request itself is wrong; do not retry

export class MailProviderError extends Error {
  readonly code: MailProviderErrorCode;
  readonly retryAfterMs?: number;
  constructor(code: MailProviderErrorCode, message: string, opts?: { retryAfterMs?: number }) {
    super(message);
    this.name = 'MailProviderError';
    this.code = code;
    if (opts?.retryAfterMs !== undefined) this.retryAfterMs = opts.retryAfterMs;
  }
}

/** Checks name + code, never instanceof: two installed copies of the package must still recognise each other. */
export const isMailProviderError = (e: unknown, code?: MailProviderErrorCode): e is MailProviderError =>
  typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'MailProviderError' &&
  typeof (e as { code?: unknown }).code === 'string' && (code === undefined || (e as { code: string }).code === code);

/** Every adapter factory takes a token SUPPLIER, never a token string, so refresh and auth_revoked live in one
 *  place (@broberg/mail-connect). Adapters never log body, subject or addresses — only ids and error codes. */
export type AccessTokenSupplier = () => Promise<string>;

/** Well-known label ids every provider maps its own names onto. */
export const LABELS = { inbox: 'INBOX', sent: 'SENT', trash: 'TRASH', draft: 'DRAFT', archive: 'ARCHIVE' } as const;
