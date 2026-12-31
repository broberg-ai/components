/**
 * F093.5 — bid #102736: the manifest is encrypted to a PUBLIC key, so whoever can write to the storage could plant
 * today's backup, and the nightly run skipped the database and said OK.
 */
import { beforeAll, describe, expect, test } from "vitest";
import {
  BackupSignatureError, backupFreshness, manifestKey, objectKey, openDbBackup, openDbBackupParts, readSignedManifest,
  runDbBackup, runDbBackupParts, type BackupStore,
} from "../src/index";

const pem = (label: string, der: ArrayBuffer) => `-----BEGIN ${label}-----\n${Buffer.from(der).toString("base64")}\n-----END ${label}-----\n`;
let publicKeyPem = "", privateKeyPem = "";
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"])) as CryptoKeyPair;
  publicKeyPem = pem("PUBLIC KEY", await crypto.subtle.exportKey("spki", pair.publicKey));
  privateKeyPem = pem("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", pair.privateKey));
});

const KEY = "k".repeat(32), OTHER = "o".repeat(32);
const now = Date.parse("2026-12-31T02:00:00Z"), today = "2026-12-31", yesterday = "2026-12-30", DAY = 86_400_000;
const memory = () => {
  const mem = new Map<string, Uint8Array>();
  const store: BackupStore = {
    upload: async (k, b) => void mem.set(k, b),
    get: async (k) => (mem.has(k) ? { bytes: mem.get(k)! } : null),
    delete: async (k) => void mem.delete(k),
  };
  return { mem, store };
};
type Opts = { signingKey?: string; now?: number; prefix?: string };
const KINDS = {
  file: (store: BackupStore, rows: { id: string }[], o: Opts) =>
    runDbBackup({ store, publicKeyPem, what: "t", now, source: { listTables: async () => ["user"], rows: async () => rows }, ...o }),
  parts: (store: BackupStore, rows: { id: string }[], o: Opts) =>
    runDbBackupParts({ store, publicKeyPem, what: "t", now, source: { listTables: async () => ["user"], async *pages() { yield rows; } }, ...o }),
};
const PLANTED = [{ id: "attacker" }], REAL = [{ id: "a" }, { id: "b" }, { id: "c" }];
const kinds = Object.keys(KINDS) as (keyof typeof KINDS)[];
const MODES = ["full", "manifest"] as const;

describe.each(kinds)("a signed backup (%s)", (kind) => {
  const run = KINDS[kind];

  test("a planted copy does not stand in for the database", async () => {
    for (const forger of [{}, { signingKey: OTHER }]) {
      const { store } = memory();
      await run(store, PLANTED, forger);
      const r = await run(store, REAL, { signingKey: KEY });
      expect([r.alreadyToday, r.tables.user]).toEqual([undefined, 3]);
      expect((await backupFreshness(store, now, undefined, { signingKey: KEY })).ok).toBe(true);
    }
  });

  test("our own copy still counts: one a day", async () => {
    const { store } = memory();
    await run(store, REAL, { signingKey: KEY });
    expect((await run(store, REAL, { signingKey: KEY })).alreadyToday).toBe(true);
  });

  test.each(MODES)("the probe (%s) is green for ours and says it is signed, red for a planted one", async (verify) => {
    const { store } = memory();
    await run(store, REAL, { signingKey: KEY });
    expect(await backupFreshness(store, now, undefined, { verify, signingKey: KEY })).toMatchObject({ ok: true, signed: true });
    for (const forger of [{}, { signingKey: OTHER }]) {
      const m = memory();
      await run(m.store, PLANTED, forger);
      expect(await backupFreshness(m.store, now, undefined, { verify, signingKey: KEY })).toEqual({ ok: false, reason: "manifest_signature", newest: today });
    }
  });

  test.each(MODES)("one changed number in the manifest is seen by the probe (%s)", async (verify) => {
    const { mem, store } = memory();
    await run(store, REAL, { signingKey: KEY });
    const m = JSON.parse(new TextDecoder().decode(mem.get(manifestKey(today))));
    m.tables.user = 4;
    mem.set(manifestKey(today), new TextEncoder().encode(JSON.stringify(m)));
    expect(await backupFreshness(store, now, undefined, { verify, signingKey: KEY })).toMatchObject({ ok: false, reason: "manifest_signature" });
  });

  test("a restore reads the manifest only when it is ours, and what it gets opens", async () => {
    const { mem, store } = memory();
    await run(store, REAL, { signingKey: KEY });
    const manifest = await readSignedManifest({ store, day: today, signingKey: KEY });
    const rows = kind === "file"
      ? (await openDbBackup({ cipher: mem.get(objectKey(today))!, manifest, privateKeyPem })).tables.user
      : (await openDbBackupParts({ store, manifest, privateKeyPem }).next()).value!.rows;
    expect(rows).toEqual(REAL);
    await expect(readSignedManifest({ store, day: today, signingKey: OTHER })).rejects.toThrow(BackupSignatureError);
    await expect(readSignedManifest({ store, day: yesterday, signingKey: KEY })).rejects.toThrow(/no manifest/);
  });

  test("an empty or short key is an error, never an unsigned run", async () => {
    for (const signingKey of [undefined, "", "k".repeat(31)]) {
      const { mem, store } = memory();
      await expect(run(store, REAL, { signingKey })).rejects.toThrow(/signingKey/);
      expect(mem.size).toBe(0);
      await expect(backupFreshness(store, now, undefined, { signingKey })).rejects.toThrow(/signingKey/);
      await expect(readSignedManifest({ store, day: today, signingKey: signingKey as string })).rejects.toThrow(/signingKey/);
    }
  });
});

test("a signature belongs to its own day and prefix", async () => {
  // An empty database in parts: nothing but the signature ties this manifest to its day.
  const { mem, store } = memory();
  const empty = { listTables: async () => [], async *pages() {} };
  await runDbBackupParts({ store, publicKeyPem, what: "t", source: empty, now: now - DAY, signingKey: KEY });
  const old = mem.get(manifestKey(yesterday))!;
  mem.set(manifestKey(today), old);
  mem.set(manifestKey(today, "other"), old);
  for (const prefix of ["db-backup", "other"]) for (const verify of MODES)
    expect(await backupFreshness(store, now, prefix, { verify, signingKey: KEY })).toMatchObject({ ok: false, reason: "manifest_signature" });
});

test("a manifest that is not an object is refused, not a crash", async () => {
  for (const text of ["null", "[]", "7", "{"]) {
    const { mem, store } = memory();
    mem.set(manifestKey(today), new TextEncoder().encode(text));
    await expect(readSignedManifest({ store, day: today, signingKey: KEY })).rejects.toThrow(BackupSignatureError);
    expect(await backupFreshness(store, now, undefined, { verify: "manifest", signingKey: KEY })).toMatchObject({ ok: false, reason: "manifest_signature" });
  }
});

test("without a signing key nothing is signed, and the probe does not claim it", async () => {
  const { mem, store } = memory();
  await KINDS.file(store, REAL, {});
  expect(JSON.parse(new TextDecoder().decode(mem.get(manifestKey(today))))).not.toHaveProperty("signature");
  expect(await backupFreshness(store, now)).not.toHaveProperty("signed");
});
