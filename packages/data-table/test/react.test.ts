// @vitest-environment happy-dom
// F094.10 — @broberg/data-table/react: the SAME component as ./preact, compiled against React (see
// vitest.react.config.ts, which mirrors the ./react build). vn-leker's revision log is the first consumer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { h, render as preactRender } from "preact";
import { act as preactAct } from "preact/test-utils";
import { DataTable, type Column, type DataTableProps } from "../src/react";
import { DataTable as PreactTable } from "../src/preact.tsx?impl=preact";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = new Map<string, string>();
let mobile = false;
beforeEach(() => {
  store.clear();
  mobile = false;
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), get length() { return store.size; } });
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: mobile && q.includes("max-width: 767px"), media: q, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); document.body.innerHTML = ""; });

type Rev = { id: string; when: string; who: string; field: string; amount: number; state: string };
const REVS: Rev[] = Array.from({ length: 13 }, (_, i) => ({
  id: `r${i + 1}`, when: `2026-12-${String(i + 1).padStart(2, "0")}`, who: i % 2 ? "Anna" : "Bo", field: i % 3 ? "Pris" : "Titel", amount: (i + 1) * 1000, state: i % 2 ? "done" : "pending",
}));
const columns: Column<Rev>[] = [
  { id: "when", header: "Tidspunkt", sortable: true, hideable: false },
  { id: "who", header: "Hvem", cell: "badge" },
  { id: "field", header: "Felt" },
  { id: "amount", header: "Beløb", cell: "number" },
  { id: "state", header: "Status", cell: "status", statusTone: (v) => (v === "done" ? "done" : "pending") },
];
const tid = (id: string) => screen.getByTestId(id);
const el = (props: Partial<DataTableProps<Rev>> = {}) =>
  createElement(DataTable<Rev>, { columns, rows: REVS, getRowId: (r: Rev) => r.id, searchable: true, selectable: true, ...props } as DataTableProps<Rev>);

/** Markup with attributes in a fixed order, so two renderers can be compared byte for byte. */
function canonical(root: Element): string {
  const walk = (n: Node): string => {
    if (n.nodeType === 3) return n.textContent ?? "";
    if (n.nodeType !== 1) return "";
    const e = n as Element;
    // React mirrors an input's value/checked into the ATTRIBUTE, Preact sets only the PROPERTY — the field
    // holds the same either way, so compare the live properties instead of those two attributes.
    const isInput = e.tagName === "INPUT";
    const attrs = [...e.attributes].filter((a) => !(isInput && (a.name === "value" || a.name === "checked")))
      .map((a) => `${a.name}="${a.value}"`)
      .concat(isInput ? [`:value="${(e as HTMLInputElement).value}"`, `:checked="${(e as HTMLInputElement).checked}"`] : [])
      .sort().join(" ");
    return `<${e.tagName.toLowerCase()}${attrs ? " " + attrs : ""}>${[...e.childNodes].map(walk).join("")}</${e.tagName.toLowerCase()}>`;
  };
  return [...root.childNodes].map(walk).join("");
}

describe("AC1 — ONE implementation: ./react and ./preact render the same markup for the same props", () => {
  const cases: [string, Partial<DataTableProps<Rev>>][] = [
    ["desktop, default", {}],
    ["manual mode, page 2, loading", { manual: true, total: 2000, page: 1, pageSize: 10, sort: { columnId: "when", dir: "desc" }, loading: true, rows: REVS.slice(0, 10) }],
    ["english, row click", { locale: "en", onRowClick: () => {} }],
    ["pager auto with few rows", { pager: "auto", rows: REVS.slice(0, 3) }], // F094.12; the phone cases above cover the sort control
  ];
  for (const [name, extra] of cases) for (const phone of [false, true]) {
    it(`${name}${phone ? ", phone" : ""}`, () => {
      mobile = phone;
      const props = { columns, rows: REVS, getRowId: (r: Rev) => r.id, searchable: true, selectable: true, ...extra } as DataTableProps<Rev>;
      const r = document.createElement("div");
      document.body.appendChild(r);
      act(() => { render(createElement(DataTable<Rev>, props), { container: r }); });
      const p = document.createElement("div");
      document.body.appendChild(p);
      preactAct(() => { preactRender(h(PreactTable as never, props as never), p); });
      const a = canonical(r), b = canonical(p);
      if (a !== b) { let i = 0; while (a[i] === b[i]) i++; throw new Error(`differs at ${i}:\nreact : ${a.slice(Math.max(0, i - 120), i + 160)}\npreact: ${b.slice(Math.max(0, i - 120), i + 160)}`); }
      expect(canonical(r)).toContain("data-testid=\"data-table-search\"");
      expect(r.querySelector(phone ? "table" : "[data-testid^='row-card-']")).toBeNull();
    });
  }
});

describe("AC2 — Next.js-safe: server render + hydrate with no warning", () => {
  for (const phone of [false, true]) it(`hydrates cleanly${phone ? " on a phone" : ""}, with saved hidden columns in storage`, async () => {
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a); });
    store.set("rev-cols", '["field"]');
    mobile = false;
    const html = renderToString(el({ columnStorageKey: "rev-cols" }));
    expect(html).toContain('data-testid="data-table-search"');
    mobile = phone;
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.appendChild(host);
    await act(async () => { hydrateRoot(host, el({ columnStorageKey: "rev-cols" }), { onRecoverableError: (e) => errors.push(e) }); });
    spy.mockRestore();
    expect(errors).toEqual([]);
    // After mount the saved choice and the phone layout apply.
    expect(host.querySelector("[data-testid='data-table-header-field']")).toBeNull();
    expect(!!host.querySelector("[data-testid^='row-card-']")).toBe(phone);
  });
});

describe("AC3 — React behaviour: manual mode, remembered columns, phone layout", () => {
  it("manual mode shows the page as given and reports sort, page and debounced search", () => {
    vi.useFakeTimers();
    const calls = { sort: [] as unknown[], page: [] as number[], search: [] as string[] };
    const page = REVS.slice(0, 10).reverse();
    render(el({ manual: true, total: 2000, page: 2, pageSize: 10, pageSizes: [10, 50], rows: page,
      onSortChange: (s) => calls.sort.push(s), onPageChange: (p) => calls.page.push(p), onSearchChange: (q) => calls.search.push(q) }));
    expect([...document.querySelectorAll("[data-testid$='-when-td']")].map((e) => e.textContent)).toEqual(page.map((r) => r.when));
    expect(tid("data-table-page-label").textContent).toBe("Side 3 af 200");
    fireEvent.click(tid("data-table-sort-when"));
    expect(calls.sort).toEqual([{ columnId: "when", dir: "asc" }]);
    fireEvent.click(tid("data-table-page-next"));
    expect(calls.page).toContain(3);
    fireEvent.change(tid("data-table-search"), { target: { value: "Anna" } });
    expect(calls.search).toEqual([]);
    act(() => { vi.advanceTimersByTime(300); });
    expect(calls.search).toEqual(["Anna"]);
  });
  it("the search field accepts typing (value + onChange, no read-only warning)", () => {
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a); });
    render(el());
    fireEvent.change(tid("data-table-search"), { target: { value: "Titel" } });
    spy.mockRestore();
    expect((tid("data-table-search") as HTMLInputElement).value).toBe("Titel");
    expect(errors).toEqual([]);
  });
  it("«Tilpas kolonner» hides a column, saves it under columnStorageKey, and a fresh mount reads it", () => {
    const v = render(el({ columnStorageKey: "rev-cols" }));
    fireEvent.click(tid("data-table-columns"));
    fireEvent.click(tid("data-table-columns-field"));
    expect(screen.queryByTestId("data-table-header-field")).toBeNull();
    expect(store.get("rev-cols")).toBe('["field"]');
    v.unmount();
    render(el({ columnStorageKey: "rev-cols" }));
    expect(screen.queryByTestId("data-table-header-field")).toBeNull();
    expect(tid("data-table-header-who")).toBeTruthy();
  });
  it("on a phone (<768px, e.g. 393px) every row is a card and there is no table", () => {
    mobile = true;
    render(el({ rows: REVS.slice(0, 2) }));
    expect(document.querySelector("table")).toBeNull();
    expect(screen.queryAllByTestId(/^row-card-/).map((e) => e.getAttribute("data-testid"))).toEqual(["row-card-r1", "row-card-r2"]);
  });
  it("a cell renderer may return a React node", () => {
    const cols: Column<Rev>[] = [{ id: "who", header: "Hvem", cell: (r): ReactNode => createElement("strong", { "data-testid": `who-${r.id}` }, r.who) }];
    render(createElement(DataTable<Rev>, { columns: cols, rows: REVS.slice(0, 1), getRowId: (r: Rev) => r.id }));
    expect(tid("who-r1").tagName).toBe("STRONG");
  });
});

describe("F094.11 — defaultHidden in ./react", () => {
  const cols: Column<Rev>[] = [...columns.slice(0, 2), { id: "field", header: "Felt", defaultHidden: true }];
  it("starts hidden with nothing stored, a stored [] wins, and SSR + hydrate stays clean", async () => {
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a); });
    const html = renderToString(el({ columns: cols, columnStorageKey: "d" }));
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.appendChild(host);
    await act(async () => { hydrateRoot(host, el({ columns: cols, columnStorageKey: "d" }), { onRecoverableError: (e) => errors.push(e) }); });
    spy.mockRestore();
    expect(errors).toEqual([]);
    expect(host.querySelector("[data-testid='data-table-header-field']")).toBeNull();
    store.set("d", "[]");
    render(el({ columns: cols, columnStorageKey: "d" }));
    expect(screen.getAllByTestId("data-table-header-field").length).toBeGreaterThan(0);
  });
});

describe("F094.13 — sortStorageKey in ./react", () => {
  it("SSR + hydrate stays clean with a stored sorting, which is then applied", async () => {
    store.set("s", '{"columnId":"when","dir":"desc"}');
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a); });
    const props = { rows: REVS.slice(0, 3), sortStorageKey: "s" };
    const host = document.createElement("div");
    host.innerHTML = renderToString(el(props));
    document.body.appendChild(host);
    await act(async () => { hydrateRoot(host, el(props), { onRecoverableError: (e) => errors.push(e) }); });
    spy.mockRestore();
    expect(errors).toEqual([]);
    expect([...host.querySelectorAll("[data-testid^='data-table-row-']")].map((e) => e.getAttribute("data-testid")!.slice(15))).toEqual(["r3", "r2", "r1"]);
  });
});

describe("F094.14 — userStorage in ./react", () => {
  it("SSR + hydrate stays clean, the user's stored choices are applied, and a new one is saved", async () => {
    const errors: unknown[] = [], saved: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a); });
    const db: Record<string, unknown> = { s: { columnId: "when", dir: "desc" }, c: ["who", "field"] };
    const userStorage = { load: async (k: string) => db[k] ?? null, save: async (k: string, v: unknown) => { saved.push([k, v]); }, onError: (e: unknown) => { errors.push(e); } };
    const props = { rows: REVS.slice(0, 3), sortStorageKey: "s", columnStorageKey: "c", userStorage };
    const host = document.createElement("div");
    host.innerHTML = renderToString(el(props));
    document.body.appendChild(host);
    await act(async () => { hydrateRoot(host, el(props), { onRecoverableError: (e) => errors.push(e) }); });
    const ids = (prefix: string) => [...host.querySelectorAll(`[data-testid^='${prefix}']`)].map((e) => e.getAttribute("data-testid")!.slice(prefix.length));
    expect(ids("data-table-row-")).toEqual(["r3", "r2", "r1"]);
    expect(ids("data-table-header-")).not.toContain("who");
    await act(async () => { fireEvent.click(host.querySelector("[data-testid='data-table-sort-when']")!); });
    spy.mockRestore();
    expect(saved).toEqual([["s", "unsorted"]]);
    expect(errors).toEqual([]);
  });
});
