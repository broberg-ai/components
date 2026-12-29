// F039 auto-enrollment store — the Discovery write-layer. Turso/libSQL (the
// fleet's shared edge DB, multi-machine-safe across Discovery's machines). A
// `file:`/`:memory:` URL works for dev + tests; disabled (null) when no URL is
// configured, so reads still work and writes 503 (ship-dark).
import { createHash } from "node:crypto";
import { createClient, type Client, type Row } from "@libsql/client";

/**
 * "not_relevant" (F039.6): set BY the repo itself, for a package that can never
 * apply to it (a deliberately framework-free repo and a Preact UI kit). It takes
 * the package out of that repo's gap and nobody else's.
 */
export type Role = "uses" | "src" | "not_relevant";
export const toRole = (v: unknown): Role => (v === "src" ? "src" : v === "not_relevant" ? "not_relevant" : "uses");

export interface Enrollment {
  session: string;
  pkg: string;
  version: string;
  role: Role;
  commit: string | null;
  notes: string | null;
  updated_at: number;
  /** F039.8 — the repo (`owner/name`) the session reported. null = it did not
   *  say, and nothing is inferred from the name: a name is not an identity. */
  repo: string | null;
}

export interface EnrollInput {
  session: string;
  pkg: string;
  version: string;
  role?: Role;
  commit?: string | null;
  notes?: string | null;
  /** F039.8 — `owner/name`. Absent = legacy, session-name-only row. */
  repo?: string | null;
}

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS enrollments (
  session TEXT NOT NULL,
  pkg TEXT NOT NULL,
  version TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'uses',
  commit_sha TEXT,
  notes TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (session, pkg)
)`;

// F039.8 — a session NAME is not unique (two sessions called `sanne` ran at
// once; `cardmem` answers for three repos), so an enrollment that names its repo
// is keyed on (session, repo, pkg) here. ADDITIVE on purpose: the legacy table
// above keeps every existing row exactly as it is, and an enrollment without a
// repo still lands there. Reads return both. No row is rebuilt or moved.
const CREATE_REPO_TABLE = `CREATE TABLE IF NOT EXISTS enrollments_by_repo (
  session TEXT NOT NULL,
  repo TEXT NOT NULL,
  pkg TEXT NOT NULL,
  version TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'uses',
  commit_sha TEXT,
  notes TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (session, repo, pkg)
)`;

/** `owner/name`, as GitHub spells it. */
export const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// Trust-on-first-use per-session keys: each session generates its OWN key
// (openssl rand -hex 32) and places it in its OWN .env — no central key to
// distribute. The first enroll for a session binds sha256(key) here; later
// enrolls from that session must present the same key. A leaked session key
// can only write THAT session's enrollment, never the whole roster.
const CREATE_KEYS = `CREATE TABLE IF NOT EXISTS session_keys (
  session TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  bound_at INTEGER NOT NULL
)`;

const rowToEnrollment = (r: Row): Enrollment => ({
  session: String(r.session),
  pkg: String(r.pkg),
  version: String(r.version),
  role: toRole(r.role),
  commit: r.commit_sha == null ? null : String(r.commit_sha),
  notes: r.notes == null ? null : String(r.notes),
  updated_at: Number(r.updated_at),
  repo: r.repo == null ? null : String(r.repo),
});

export interface EnrollStore {
  /** Idempotent on (session, pkg), or (session, repo, pkg) when a repo is given. */
  upsert(input: EnrollInput): Promise<Enrollment>;
  list(): Promise<Enrollment[]>;
  bySession(session: string): Promise<Enrollment[]>;
  /** TOFU: the key hash bound to this session, or null if it hasn't registered one yet. */
  sessionKeyHash(session: string): Promise<string | null>;
  /** Bind a key hash to a session on first enroll (no-op if already bound — race-safe). */
  bindSessionKey(session: string, keyHash: string): Promise<void>;
  /**
   * F039.5 — the "ask components to reset it" escape hatch. Drops ONLY this
   * session's key binding so it can re-bind a fresh key on the next enroll.
   * The enrollments (adoptions) live in a SEPARATE table and are untouched.
   * Owner-only: there is deliberately no HTTP route to this — a network-reachable
   * reset would be a TOFU-bypass surface. Returns rows removed (0 if not bound).
   */
  resetSessionKey(session: string): Promise<number>;
  /** F039.10 — one cheap round-trip, so /health can say whether this machine can reach the store. */
  ping(): Promise<void>;
}

/**
 * F039.12 — a row that never named its repo, unless the same session has since named one for that package:
 * re-enrolling with a repo is how such a row is fixed, and it lands in the other table. Hidden, not deleted.
 * A NEWER row without a repo is shown: it may be another codebase under the same name.
 */
const UNNAMED = `SELECT e.*, NULL AS repo FROM enrollments e WHERE NOT EXISTS (
  SELECT 1 FROM enrollments_by_repo r WHERE r.session = e.session AND r.pkg = e.pkg AND r.updated_at >= e.updated_at)`;
const NAMED = "SELECT session, pkg, version, role, commit_sha, notes, updated_at, repo FROM enrollments_by_repo";

export function makeEnrollStore(client: Client): EnrollStore {
  return {
    async upsert(input) {
      const role: Role = toRole(input.role);
      const commit = input.commit ?? null;
      const notes = input.notes ?? null;
      const updated_at = Date.now();
      const repo = input.repo ?? null;
      if (repo) {
        await client.execute({
          sql: `INSERT INTO enrollments_by_repo (session, repo, pkg, version, role, commit_sha, notes, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(session, repo, pkg) DO UPDATE SET
                  version = excluded.version, role = excluded.role,
                  commit_sha = excluded.commit_sha, notes = excluded.notes,
                  updated_at = excluded.updated_at`,
          args: [input.session, repo, input.pkg, input.version, role, commit, notes, updated_at],
        });
        return { session: input.session, pkg: input.pkg, version: input.version, role, commit, notes, updated_at, repo };
      }
      await client.execute({
        sql: `INSERT INTO enrollments (session, pkg, version, role, commit_sha, notes, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(session, pkg) DO UPDATE SET
                version = excluded.version, role = excluded.role,
                commit_sha = excluded.commit_sha, notes = excluded.notes,
                updated_at = excluded.updated_at`,
        args: [input.session, input.pkg, input.version, role, commit, notes, updated_at],
      });
      return { session: input.session, pkg: input.pkg, version: input.version, role, commit, notes, updated_at, repo: null };
    },
    async list() {
      const rs = await client.execute(
        `${UNNAMED} UNION ALL ${NAMED} ORDER BY updated_at DESC`,
      );
      return rs.rows.map(rowToEnrollment);
    },
    async bySession(session) {
      const rs = await client.execute({
        sql: `${UNNAMED} AND e.session = ? UNION ALL ${NAMED} WHERE session = ? ORDER BY pkg`,
        args: [session, session],
      });
      return rs.rows.map(rowToEnrollment);
    },
    async sessionKeyHash(session) {
      const rs = await client.execute({ sql: "SELECT key_hash FROM session_keys WHERE session = ?", args: [session] });
      return rs.rows.length ? String(rs.rows[0]!.key_hash) : null;
    },
    async bindSessionKey(session, keyHash) {
      await client.execute({
        sql: "INSERT INTO session_keys (session, key_hash, bound_at) VALUES (?, ?, ?) ON CONFLICT(session) DO NOTHING",
        args: [session, keyHash, Date.now()],
      });
    },
    async resetSessionKey(session) {
      const rs = await client.execute({ sql: "DELETE FROM session_keys WHERE session = ?", args: [session] });
      return rs.rowsAffected;
    },
    async ping() {
      await client.execute("SELECT 1");
    },
  };
}

// Lazy singleton — reads config at first use (so tests can set env after import).
// ENROLL_DB_URL (dev/test) wins over TURSO_DATABASE_URL (prod). No URL → disabled.
let _init: Promise<EnrollStore | null> | null = null;
export function getEnrollStore(): Promise<EnrollStore | null> {
  if (!_init) {
    _init = (async () => {
      const url = process.env.ENROLL_DB_URL || process.env.TURSO_DATABASE_URL;
      if (!url) return null;
      const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
      await client.execute(CREATE_TABLE);
      await client.execute(CREATE_REPO_TABLE);
      await client.execute(CREATE_KEYS);
      return makeEnrollStore(client);
    })();
    // F039.10 — never keep a REJECTED init. It used to be cached, so one failed
    // connect at boot answered every later request with the same error in 0 ms
    // until the machine was restarted — even after the network had healed.
    _init.catch(() => { _init = null; });
  }
  return _init;
}

/**
 * F038.28 — register a new session (scripts/register-session.ts). Ops only; no
 * HTTP route, same reasoning as the reset. Refuses a session that is already
 * bound: a second key would silently do nothing (bindSessionKey is
 * ON CONFLICT DO NOTHING) while the operator believed it worked. Rotation is
 * reset-session-key.mjs first.
 */
export async function registerSession(session: string, key: string): Promise<{ ok: boolean; error?: string }> {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(session)) return { ok: false, error: "session must be a lowercase session name" };
  if (key.length < 32) return { ok: false, error: "the key must be at least 32 characters" };
  const store = await getEnrollStore();
  if (!store) return { ok: false, error: "enroll store not configured (no TURSO_DATABASE_URL / ENROLL_DB_URL)" };
  if (await store.sessionKeyHash(session)) return { ok: false, error: `"${session}" is already registered — reset it first (scripts/reset-session-key.mjs)` };
  await store.bindSessionKey(session, createHash("sha256").update(key).digest("hex"));
  return { ok: true };
}
