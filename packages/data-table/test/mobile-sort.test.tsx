// @vitest-environment happy-dom
/** @jsxImportSource preact */
// F094.12 — sorting on a phone (firstcoat #99812): below 768px the headers are gone, so a control above
// the cards chooses column and direction. Plus: the pager and the column button step aside when idle.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { DataTable, type Column, type DataTableProps } from "../src/preact";

let mobile = true;
beforeEach(() => {
  mobile = true;
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: mobile && q.includes("max-width: 767px"), media: q, addEventListener() {}, removeEventListener() {} }));
});
afterEach(cleanup);

type File = { id: string; name: string; at: number; size: number | null };
const HOUR = 3_600_000;
// As text «9 KB» > «1,2 MB» and «2/1» > «10/1»: only the raw value sorts these right.
const FILES: File[] = [
  { id: "a", name: "Ås", at: 10 * HOUR, size: 9_000 },
  { id: "b", name: "Bog", at: 2 * HOUR, size: 1_200_000 },
  { id: "c", name: "Ark", at: 30 * HOUR, size: null },
];
const columns: Column<File>[] = [
  { id: "name", header: "Navn", sortable: true, hideable: false },
  { id: "when", header: "Ændret", sortable: true, accessor: (r) => r.at, cell: (r) => `t+${r.at / HOUR}` },
  { id: "size", header: "Størrelse", sortable: true, cell: (r) => (r.size === null ? "" : r.size > 1e6 ? "1,2 MB" : "9 KB") },
  { id: "kind", header: "Type", accessor: () => "fil" },
];
const el = (p: Partial<DataTableProps<File>> = {}) => <DataTable columns={columns} rows={FILES} getRowId={(r) => r.id} {...p} />;
const tid = (id: string) => screen.getByTestId(id);
const q = (id: string) => screen.queryByTestId(id);
const order = () => screen.queryAllByTestId(/^row-card-/).map((e) => e.getAttribute("data-testid")!.slice(9)).join("");
const pick = (id: string) => { fireEvent.click(tid("data-table-mobile-sort")); fireEvent.click(tid(`data-table-mobile-sort-${id}`)); };

describe("choosing column and direction on a phone", () => {
  it("offers the sortable columns and «Ingen sortering», says so, and direction waits for a column", () => {
    render(el());
    expect(order()).toBe("abc");
    const trigger = tid("data-table-mobile-sort");
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.getAttribute("aria-label")).toBe("Sortér efter: Ingen sortering");
    expect((tid("data-table-mobile-sort-dir") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(trigger);
    expect([...tid("data-table-mobile-sort-panel").querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(["Ingen sortering", "Navn", "Ændret", "Størrelse"]);
    expect(document.querySelector("select")).toBeNull();
  });

  it("sorts on the raw value under a cell function, empty last both ways, and back to unsorted", () => {
    render(el());
    pick("when");
    expect(order()).toBe("bac");
    expect(tid("data-table-mobile-sort").textContent).toContain("Ændret");
    pick("size");
    expect(order()).toBe("abc");
    const dir = tid("data-table-mobile-sort-dir");
    expect(dir.getAttribute("aria-label")).toBe("Stigende. Skift til faldende");
    fireEvent.click(dir);
    expect(order()).toBe("bac");
    expect(tid("data-table-mobile-sort-dir").getAttribute("aria-label")).toBe("Faldende. Skift til stigende");
    pick("size");
    expect(order()).toBe("bac"); // the same column again keeps the direction
    pick("none");
    expect(order()).toBe("abc");
  });

  it("works from the keyboard and closes on Escape", () => {
    render(el());
    const t = tid("data-table-mobile-sort");
    const key = (k: string) => fireEvent.keyDown(t, { key: k });
    key("Enter"); key("ArrowDown"); key("Escape");
    expect(q("data-table-mobile-sort-panel")).toBeNull();
    expect(order()).toBe("abc");
    key("Enter");
    for (let i = 0; i < 6 && t.getAttribute("aria-activedescendant") !== "data-table-mobile-sort-opt-2"; i++) key("ArrowDown");
    key("Enter");
    expect(order()).toBe("bac");
  });

  it("goes to page 1, like a click on a header", () => {
    render(el({ pageSizes: [2] }));
    fireEvent.click(tid("data-table-page-next"));
    pick("name");
    expect(tid("data-table-page-label").textContent).toBe("Side 1 af 2");
  });

  it("manual: reports the sort and page 0, and shows the sort it is given", () => {
    const onSortChange = vi.fn(), onPageChange = vi.fn();
    render(el({ manual: true, total: 90, page: 3, sort: { columnId: "size", dir: "desc" }, onSortChange, onPageChange }));
    expect(tid("data-table-mobile-sort").getAttribute("aria-label")).toBe("Sortér efter: Størrelse");
    fireEvent.click(tid("data-table-mobile-sort-dir"));
    expect(onSortChange).toHaveBeenLastCalledWith({ columnId: "size", dir: "asc" });
    pick("name");
    expect(onSortChange).toHaveBeenLastCalledWith({ columnId: "name", dir: "asc" });
    pick("none");
    expect(onSortChange).toHaveBeenLastCalledWith(null);
    expect(onPageChange.mock.calls).toEqual([[0], [0], [0]]);
    expect(order()).toBe("abc"); // the server owns the order
  });

  it("a sorted column that is hidden afterwards is still named; a hidden unsorted one is not offered", () => {
    render(el());
    pick("when");
    fireEvent.click(tid("data-table-columns"));
    fireEvent.click(tid("data-table-columns-when"));
    fireEvent.click(tid("data-table-columns-size"));
    fireEvent.click(tid("data-table-mobile-sort"));
    expect(tid("data-table-mobile-sort").getAttribute("aria-label")).toBe("Sortér efter: Ændret");
    expect(q("data-table-mobile-sort-when")).toBeTruthy();
    expect(q("data-table-mobile-sort-size")).toBeNull();
  });

  it("speaks English, and is absent on desktop and without a sortable column", () => {
    const { unmount } = render(el({ locale: "en" }));
    expect(tid("data-table-mobile-sort").getAttribute("aria-label")).toBe("Sort by: No sorting");
    unmount();
    const plain = render(el({ columns: columns.map((c) => ({ ...c, sortable: false })) }));
    expect(q("data-table-mobile-sort")).toBeNull();
    expect(document.querySelector(".bdt-mobile-sort")).toBeNull();
    plain.unmount();
    mobile = false;
    render(el());
    expect(q("data-table-mobile-sort")).toBeNull();
  });
});

describe("new rows every 15 seconds", () => {
  it("keep sort, page, search and selection when the ids are the same", () => {
    const onSelectionChange = vi.fn();
    const many = (bump: number): File[] => Array.from({ length: 5 }, (_, i) => ({ id: String(i), name: `Fil ${i}`, at: i, size: i + bump }));
    const props = { pageSizes: [2], selectable: true, onSelectionChange };
    const r = render(el({ ...props, rows: many(0) }));
    pick("name");
    fireEvent.click(tid("data-table-mobile-sort-dir"));
    fireEvent.input(tid("data-table-search"), { target: { value: "fil" } });
    fireEvent.click(tid("data-table-page-next"));
    fireEvent.click(tid("data-table-select-2"));
    expect(order()).toBe("21");
    r.rerender(el({ ...props, rows: many(100) }));
    expect(order()).toBe("21");
    expect(tid("data-table-page-label").textContent).toBe("Side 2 af 3");
    expect((tid("data-table-search") as HTMLInputElement).value).toBe("fil");
    expect((tid("data-table-select-2") as HTMLInputElement).checked).toBe(true);
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
  });
});

describe("controls with nothing to do step aside", () => {
  const rows = (n: number): File[] => Array.from({ length: n }, (_, i) => ({ id: String(i), name: `F${i}`, at: i, size: i }));

  it('pager="auto": hidden while everything fits the smallest size, back when it does not', () => {
    const r = render(el({ rows: rows(10), pager: "auto" }));
    expect([q("data-table-page-size"), q("data-table-page-label"), q("data-table-page-next")]).toEqual([null, null, null]);
    expect(document.querySelector(".bdt-footer")).toBeNull();
    r.rerender(el({ rows: rows(11), pager: "auto" }));
    expect(tid("data-table-page-label").textContent).toBe("Side 1 af 2");
    fireEvent.click(tid("data-table-page-size"));
    fireEvent.click(tid("data-table-page-size-50"));
    expect(tid("data-table-page-label").textContent).toBe("Side 1 af 1");
    expect(q("data-table-page-size")).toBeTruthy(); // one page now, but 10 is still a way back
  });

  it('pager="auto" counts the server\'s total in manual mode and keeps the selection line', () => {
    const r = render(el({ manual: true, total: 200, pager: "auto" }));
    expect(q("data-table-page-size")).toBeTruthy();
    r.rerender(el({ manual: true, total: 3, pager: "auto", selectable: true }));
    expect(q("data-table-page-size")).toBeNull();
    expect(tid("data-table-selected-label").textContent).toBe("0 af 3 rækker valgt");
  });

  it("without the prop the pager is always there", () => {
    render(el());
    expect(q("data-table-page-size")).toBeTruthy();
  });

  it("«Tilpas kolonner» is not drawn when no column may be hidden; no empty toolbar either", () => {
    render(el({ columns: columns.map((c) => ({ ...c, hideable: false })), searchable: false }));
    expect(q("data-table-columns")).toBeNull();
    expect(document.querySelector(".bdt-toolbar")).toBeNull();
  });
});
