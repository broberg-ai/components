// @vitest-environment happy-dom
/** @jsxImportSource preact */
// F094.11 — a column hidden by default (vn-leker #60766: «Land» and «IP-hash» start hidden in the approved mockup).
// The user's stored choice always wins — including a stored EMPTY list («show everything»).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { DataTable, type Column } from "../src/preact";
import { readHiddenColumns } from "../src/index";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), get length() { return store.size; } });
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
});
afterEach(cleanup);

type Rev = { id: string; when: string; who: string; country: string; ip: string };
const ROWS: Rev[] = [{ id: "1", when: "2026-12-04", who: "Anna", country: "DK", ip: "a1b2" }];
const columns: Column<Rev>[] = [
  { id: "when", header: "Tidspunkt", hideable: false },
  { id: "who", header: "Hvem" },
  { id: "country", header: "Land", defaultHidden: true },
  { id: "ip", header: "IP-hash", defaultHidden: true },
];
const shown = () => [...document.querySelectorAll("[data-testid^='data-table-header-']")].map((e) => e.getAttribute("data-testid")!.replace("data-table-header-", ""));
const tid = (id: string) => screen.getByTestId(id);

describe("F094.11 — defaultHidden", () => {
  it("with nothing stored, defaultHidden columns start hidden and are offered unchecked", () => {
    render(<DataTable columns={columns} rows={ROWS} getRowId={(r) => r.id} columnStorageKey="rev" />);
    expect(shown()).toEqual(["when", "who"]);
    fireEvent.click(tid("data-table-columns"));
    expect(tid("data-table-columns-country").getAttribute("aria-checked")).toBe("false");
    expect(tid("data-table-columns-who").getAttribute("aria-checked")).toBe("true");
  });
  it("switching one on shows it and saves the choice", () => {
    render(<DataTable columns={columns} rows={ROWS} getRowId={(r) => r.id} columnStorageKey="rev" />);
    fireEvent.click(tid("data-table-columns"));
    fireEvent.click(tid("data-table-columns-country"));
    expect(shown()).toEqual(["when", "who", "country"]);
    expect(store.get("rev")).toBe('["ip"]');
  });
  it("a stored EMPTY list wins — the user showed everything, defaults never come back", () => {
    store.set("rev", "[]");
    render(<DataTable columns={columns} rows={ROWS} getRowId={(r) => r.id} columnStorageKey="rev" />);
    expect(shown()).toEqual(["when", "who", "country", "ip"]);
  });
  it("a stored list wins over the defaults", () => {
    store.set("rev", '["who"]');
    render(<DataTable columns={columns} rows={ROWS} getRowId={(r) => r.id} columnStorageKey="rev" />);
    expect(shown()).toEqual(["when", "country", "ip"]);
  });
  it("without a storage key the defaults apply and nothing is written", () => {
    render(<DataTable columns={columns} rows={ROWS} getRowId={(r) => r.id} />);
    expect(shown()).toEqual(["when", "who"]);
    expect(store.size).toBe(0);
  });
  it("defaultHidden on a hideable:false column is ignored (it could never be switched back on)", () => {
    const cols: Column<Rev>[] = [{ id: "when", header: "Tidspunkt", hideable: false, defaultHidden: true }, { id: "who", header: "Hvem" }];
    render(<DataTable columns={cols} rows={ROWS} getRowId={(r) => r.id} columnStorageKey="rev" />);
    expect(shown()).toEqual(["when", "who"]);
  });
});

describe("readHiddenColumns — nothing stored is not the same as an empty choice", () => {
  const s = (v: string | null) => ({ getItem: () => v, setItem() {} });
  it("null when nothing is stored, no storage, or unreadable JSON", () => {
    expect(readHiddenColumns("k", s(null))).toBeNull();
    expect(readHiddenColumns("k", null)).toBeNull();
    expect(readHiddenColumns("k", s("{not json"))).toBeNull();
  });
  it("[] for a stored empty list, the strings for a stored list", () => {
    expect(readHiddenColumns("k", s("[]"))).toEqual([]);
    expect(readHiddenColumns("k", s('["a",2,"b"]'))).toEqual(["a", "b"]);
  });
});
