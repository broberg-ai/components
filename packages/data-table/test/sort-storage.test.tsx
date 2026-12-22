// @vitest-environment happy-dom
/** @jsxImportSource preact */
// F094.13 — the table remembers the user's sorting (firstcoat #100272, the owner's words: «og også hvilken
// der er aktiv som sortering»). Every «reload» below is an unmount and a fresh mount on the same storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { DataTable, type Column, type DataTableProps } from "../src/preact";
import { readSort, saveSort } from "../src/index";

let mobile = false;
const store = new Map<string, string>();
const working = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
beforeEach(() => {
  mobile = false;
  store.clear();
  vi.stubGlobal("localStorage", working);
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: mobile && q.includes("max-width: 767px"), media: q, addEventListener() {}, removeEventListener() {} }));
});
afterEach(cleanup);

type Row = { id: string; name: string; size: number };
const ROWS: Row[] = [{ id: "a", name: "Bog", size: 2 }, { id: "b", name: "Ark", size: 3 }, { id: "c", name: "Ås", size: 1 }];
const columns: Column<Row>[] = [
  { id: "name", header: "Navn", sortable: true },
  { id: "size", header: "Størrelse", sortable: true },
  { id: "id", header: "ID" },
];
const el = (p: Partial<DataTableProps<Row>> = {}) => <DataTable columns={columns} rows={ROWS} getRowId={(r) => r.id} sortStorageKey="files" {...p} />;
const tid = (id: string) => screen.getByTestId(id);
const order = () => screen.queryAllByTestId(/^(data-table-row|row-card)-/).map((e) => e.getAttribute("data-testid")!.slice(-1)).join("");
const aria = (id: string) => tid(`data-table-header-${id}`).getAttribute("aria-sort");
const reload = (p: Partial<DataTableProps<Row>> = {}) => { cleanup(); render(el(p)); };

describe("sortStorageKey", () => {
  it("a header click is stored, and a fresh table opens in that order with aria-sort", () => {
    render(el());
    expect(order()).toBe("abc");
    fireEvent.click(tid("data-table-sort-size"));
    expect(JSON.parse(store.get("files")!)).toEqual({ columnId: "size", dir: "asc" });
    reload();
    expect([order(), aria("size")]).toEqual(["cab", "ascending"]);
    fireEvent.click(tid("data-table-sort-size"));
    reload();
    expect([order(), aria("size")]).toEqual(["bac", "descending"]);
  });

  it("taking the sorting off removes the entry — a fresh table is unsorted", () => {
    store.set("files", '{"columnId":"size","dir":"desc"}');
    render(el());
    fireEvent.click(tid("data-table-sort-size"));
    expect(store.has("files")).toBe(false);
    reload();
    expect(order()).toBe("abc");
  });

  it("the phone's dropdown and direction button are stored too, and read back on a phone", () => {
    mobile = true;
    render(el());
    fireEvent.click(tid("data-table-mobile-sort"));
    fireEvent.click(tid("data-table-mobile-sort-size"));
    fireEvent.click(tid("data-table-mobile-sort-dir"));
    reload();
    expect(order()).toBe("bac");
    expect(tid("data-table-mobile-sort").textContent).toContain("Størrelse");
    fireEvent.click(tid("data-table-mobile-sort"));
    fireEvent.click(tid("data-table-mobile-sort-none"));
    expect(store.has("files")).toBe(false);
  });

  it("another key (another user on the same computer) has its own sorting, also when the key changes while open", () => {
    store.set("anna", '{"columnId":"size","dir":"asc"}');
    const v = render(el({ sortStorageKey: "anna" }));
    expect(order()).toBe("cab");
    v.rerender(el({ sortStorageKey: "bo" }));
    expect(order()).toBe("abc");
    expect(store.has("anna")).toBe(true);
  });

  it("a column that is gone or no longer sortable is ignored: unsorted, and no header claims otherwise", () => {
    for (const columnId of ["removed", "id"]) {
      store.set("files", JSON.stringify({ columnId, dir: "desc" }));
      reload({ onReorder: () => {} });
      expect([columnId, order()]).toEqual([columnId, "abc"]);
      expect(document.querySelector("[aria-sort=ascending],[aria-sort=descending]")).toBeNull();
      expect(tid("row-drag-a").getAttribute("aria-disabled")).toBeNull(); // unsorted for real: rows can be moved
    }
  });

  it("columns that arrive after the first render still get the stored sorting", () => {
    store.set("files", '{"columnId":"size","dir":"asc"}');
    const v = render(el({ columns: [] }));
    v.rerender(el());
    expect(order()).toBe("cab");
  });

  it("a value that is not a sorting is ignored", () => {
    for (const raw of ["{", "null", "[]", '"size"', '{"columnId":"size"}', '{"columnId":"size","dir":"up"}', '{"columnId":1,"dir":"asc"}']) {
      store.set("files", raw);
      expect([raw, readSort("files")]).toEqual([raw, null]);
      reload();
      expect([raw, order()]).toEqual([raw, "abc"]);
    }
  });

  it("storage that throws never breaks the table: it opens, and it still sorts", () => {
    const boom = () => { throw new Error("blocked"); };
    vi.stubGlobal("localStorage", { getItem: boom, setItem: boom, removeItem: boom });
    render(el());
    for (const expected of ["cab", "bac", "abc"]) { fireEvent.click(tid("data-table-sort-size")); expect(order()).toBe(expected); }
    expect([saveSort("files", { columnId: "size", dir: "asc" }), saveSort("files", null), readSort("files")]).toEqual([false, false, null]);
  });

  it("without the prop nothing is read or written", () => {
    const spy = { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal("localStorage", spy);
    render(el({ sortStorageKey: undefined }));
    fireEvent.click(tid("data-table-sort-size"));
    expect([spy.getItem, spy.setItem, spy.removeItem].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it("manual: the app owns the sorting — a stored one is neither shown nor overwritten", () => {
    store.set("files", '{"columnId":"size","dir":"desc"}');
    const onSortChange = vi.fn();
    render(el({ manual: true, onSortChange }));
    expect([order(), aria("size")]).toEqual(["abc", "none"]);
    fireEvent.click(tid("data-table-sort-name"));
    expect(onSortChange.mock.calls).toEqual([[{ columnId: "name", dir: "asc" }]]);
    expect(store.get("files")).toBe('{"columnId":"size","dir":"desc"}');
  });
});
