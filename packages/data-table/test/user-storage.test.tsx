// @vitest-environment happy-dom
/** @jsxImportSource preact */
// F094.14 — the choice of columns and sorting follows the user (owner, 23 Dec 2026: «Ja, samme valg på alle
// mine enheder»). A device is its own localStorage; the user's store is shared between them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { DataTable, type Column, type DataTableProps } from "../src/preact";
import type { UserStorage } from "../src/index";

type Row = { id: string; name: string; size: number };
const ROWS: Row[] = [{ id: "a", name: "Bog", size: 2 }, { id: "b", name: "Ark", size: 3 }, { id: "c", name: "Ås", size: 1 }];
const columns: Column<Row>[] = [
  { id: "name", header: "Navn", sortable: true },
  { id: "size", header: "Størrelse", sortable: true },
  { id: "ip", header: "IP", accessor: (r: Row) => r.id, defaultHidden: true } as Column<Row>,
];
const KEYS = { columnStorageKey: "t:cols", sortStorageKey: "t:sort" };
let mobile = false;
const device = () => {
  const m = new Map<string, string>();
  return { map: m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
type Device = ReturnType<typeof device>;
/** The user's settings on the server. JSON in, JSON out, as over a network. */
const server = (seed: Record<string, unknown> = {}) => {
  const db = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  const errors: unknown[] = [];
  const storage: UserStorage = {
    load: vi.fn(async (k: string) => (db.has(k) ? JSON.parse(db.get(k)!) : null)),
    save: vi.fn(async (k: string, v: unknown) => void db.set(k, JSON.stringify(v))),
    onError: (e) => void errors.push(e),
  };
  return { db, errors, storage, get: (k: string) => (db.has(k) ? JSON.parse(db.get(k)!) : undefined) };
};
const open = (d: Device, userStorage?: UserStorage, p: Partial<DataTableProps<Row>> = {}) => {
  cleanup();
  vi.stubGlobal("localStorage", d);
  return render(<DataTable columns={columns} rows={ROWS} getRowId={(r) => r.id} {...KEYS} userStorage={userStorage} {...p} />);
};
beforeEach(() => {
  mobile = false;
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: mobile && q.includes("max-width: 767px"), media: q, addEventListener() {}, removeEventListener() {} }));
});
afterEach(cleanup);
const tid = (id: string) => screen.getByTestId(id);
const order = () => screen.queryAllByTestId(/^(data-table-row|row-card)-/).map((e) => e.getAttribute("data-testid")!.slice(-1)).join("");
const headers = () => screen.queryAllByTestId(/^data-table-header-/).map((e) => e.getAttribute("data-testid")!.replace("data-table-header-", "")).join();
const sortBy = (id: string) => fireEvent.click(tid(`data-table-sort-${id}`));
const toggle = (id: string) => { if (!screen.queryByTestId(`data-table-columns-${id}`)) fireEvent.click(tid("data-table-columns")); fireEvent.click(tid(`data-table-columns-${id}`)); };
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("userStorage", () => {
  it("columns and sorting chosen on the computer are what the phone opens with", async () => {
    const s = server(), computer = device(), phone = device();
    open(computer, s.storage);
    sortBy("size"); toggle("name");
    await waitFor(() => expect([s.get("t:sort"), s.get("t:cols")]).toEqual([{ columnId: "size", dir: "asc" }, ["ip", "name"]]));
    open(phone, s.storage);
    await waitFor(() => expect([order(), headers()]).toEqual(["cab", "size"]));
    mobile = true;
    open(phone, s.storage);
    expect(order()).toBe("cab"); // at once this time: the phone has its own copy now
  });

  it("taking the sorting off, and showing everything, follow too", async () => {
    const s = server({ "t:sort": { columnId: "size", dir: "desc" }, "t:cols": ["ip"] }), a = device(), b = device();
    for (const d of [a, b]) { open(d, s.storage); await waitFor(() => expect(order()).toBe("bac")); }
    open(a, s.storage);
    sortBy("size"); toggle("ip"); // desc → off; nothing hidden
    await waitFor(() => expect([s.get("t:sort"), s.get("t:cols")]).toEqual(["unsorted", []]));
    open(b, s.storage);
    await waitFor(() => expect([order(), headers()]).toEqual(["abc", "name,size,ip"]));
  });

  it("draws at once from the browser's own copy, before the server has answered", () => {
    const d = device(); d.map.set("t:sort", '{"columnId":"size","dir":"asc"}');
    open(d, { load: () => new Promise(() => {}), save: async () => {}, onError: () => {} });
    expect(order()).toBe("cab");
  });

  it("a choice made while the server is slow stands, and is saved", async () => {
    let answer!: (v: unknown) => void;
    const s = server();
    s.storage.load = (k) => (k === "t:sort" ? new Promise((r) => { answer = r; }) : Promise.resolve(null));
    open(device(), s.storage);
    await settle();
    sortBy("name");
    answer({ columnId: "size", dir: "asc" }); // «cab»: an order the user's own choice does not give
    await settle(); await settle();
    expect(order()).toBe("bac"); // Ark, Bog, Ås
    expect(s.get("t:sort")).toEqual({ columnId: "name", dir: "asc" });
  });

  it("nothing on the server yet: what this browser remembers becomes the user's choice; defaults are not uploaded", async () => {
    const s = server(), d = device(); d.map.set("t:sort", '{"columnId":"size","dir":"asc"}');
    open(d, s.storage);
    await waitFor(() => expect(s.get("t:sort")).toEqual({ columnId: "size", dir: "asc" }));
    expect(s.db.has("t:cols")).toBe(false);
    expect(headers()).toBe("name,size");
  });

  it("quick changes are saved one at a time, and the last one is what the server ends with", async () => {
    const s = server(); let running = 0, most = 0; const seen: unknown[] = [];
    s.storage.save = async (_k, v) => { most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 5)); seen.push(v); running--; };
    open(device(), s.storage, { columnStorageKey: undefined });
    await settle();
    sortBy("size"); sortBy("size"); sortBy("name");
    await waitFor(() => expect(seen.at(-1)).toEqual({ columnId: "name", dir: "asc" }));
    expect(most).toBe(1);
  });

  it("a table opened again while its last choice is still being saved does not get the old one back", async () => {
    const s = server({ "t:sort": { columnId: "size", dir: "asc" } }), d = device(), put = s.storage.save;
    s.storage.save = async (k, v) => { await new Promise((r) => setTimeout(r, 15)); await put(k, v); };
    open(d, s.storage); await waitFor(() => expect(order()).toBe("cab"));
    sortBy("name");
    open(d, s.storage);
    await new Promise((r) => setTimeout(r, 40));
    expect(order()).toBe("bac");
  });

  it("a server that fails, or answers nonsense, is told to the app; the table keeps the browser's copy", async () => {
    for (const bad of [async () => { throw new Error("500"); }, () => { throw new Error("sync"); }, async () => ({ columnId: 7 }), async () => "x"] as Array<UserStorage["load"]>) {
      const s = server(), d = device(); d.map.set("t:sort", '{"columnId":"size","dir":"asc"}'); d.map.set("t:cols", '["name"]');
      s.storage.load = bad;
      open(d, s.storage);
      await waitFor(() => expect(s.errors).toHaveLength(2));
      expect([order(), headers()]).toEqual(["cab", "size,ip"]);
    }
    const s = server(); s.storage.save = async () => { throw new Error("offline"); };
    open(device(), s.storage); await settle();
    sortBy("size");
    await waitFor(() => expect(s.errors).toHaveLength(1));
    expect(order()).toBe("cab");
  });

  it("a stored sorting on a column that is gone means unsorted, and manual never asks for a sorting", async () => {
    const s = server({ "t:sort": { columnId: "gone", dir: "asc" } });
    open(device(), s.storage); await settle(); await settle();
    expect([order(), s.errors]).toEqual(["abc", []]);
    const m = server({ "t:sort": { columnId: "size", dir: "asc" } });
    open(device(), m.storage, { manual: true, total: 3 }); await settle();
    expect(vi.mocked(m.storage.load).mock.calls.map(([k]) => k)).toEqual(["t:cols"]);
  });

  it("without storage keys nothing is asked or saved", async () => {
    const s = server();
    open(device(), s.storage, { columnStorageKey: undefined, sortStorageKey: undefined });
    sortBy("size"); toggle("name"); await settle();
    expect([vi.mocked(s.storage.load).mock.calls.length, vi.mocked(s.storage.save).mock.calls.length]).toEqual([0, 0]);
  });
});
