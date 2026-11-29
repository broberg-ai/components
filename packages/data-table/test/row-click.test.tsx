// @vitest-environment happy-dom
/** @jsxImportSource preact */
// F094.9 — onRowClick: the whole row opens the record, and nothing nested in the
// row is hijacked by it. Asked by buzzalert for an owner-reported defect.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { DataTable, type Column, type RowAction } from "../src/preact";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), get length() { return store.size; } });

let mobile = false;
beforeEach(() => {
  mobile = false;
  store.clear();
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: mobile && q.includes("max-width: 767px"), media: q, addEventListener() {}, removeEventListener() {} }));
});
afterEach(cleanup);

type Alarm = { id: string; title: string; site: string };
const ROWS: Alarm[] = [
  { id: "a1", title: "Brand i køkken", site: "Hovedkontor" },
  { id: "a2", title: "Vand i kælder", site: "Lager" },
  { id: "a3", title: "Dør åben", site: "Butik" },
];
const columns: Column<Alarm>[] = [
  { id: "title", header: "Titel", hideable: false, cell: (r) => <a href={`#/alarm/${r.id}`} data-testid={`link-${r.id}`}>{r.title}</a> },
  { id: "site", header: "Sted" },
];
const actions: RowAction<Alarm>[] = [{ label: "Kvittér", onSelect: vi.fn() }];
const tid = (id: string) => screen.getByTestId(id);

function setup(extra: Record<string, unknown> = {}) {
  const onRowClick = vi.fn();
  render(<DataTable columns={columns} rows={ROWS} getRowId={(r) => r.id} onRowClick={onRowClick} rowActions={actions} selectable onReorder={() => {}} {...extra} />);
  return onRowClick;
}

describe("AC0 — a click on a cell opens the row", () => {
  it("table: clicking a plain cell calls onRowClick with that row", () => {
    const onRowClick = setup();
    fireEvent.click(tid("data-table-cell-a2-site-td"));
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick.mock.calls[0][0]).toBe(ROWS[1]);
  });
  it("mobile card: clicking a field calls onRowClick with that row", () => {
    mobile = true;
    const onRowClick = setup();
    fireEvent.click(tid("data-table-cell-a3-site-td"));
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick.mock.calls[0][0]).toBe(ROWS[2]);
  });
});

describe("AC1 — nested controls keep their own click", () => {
  it.each([
    ["the link in a cell", "link-a1"],
    ["the selection checkbox", "data-table-select-a1"],
    ["the row-actions trigger", "data-table-actions-a1"],
    ["the drag handle", "row-drag-a1"],
  ])("%s does not open the row", (_name, id) => {
    const onRowClick = setup();
    fireEvent.click(tid(id));
    expect(onRowClick).not.toHaveBeenCalled();
  });
  it("choosing a row action runs the action, not onRowClick", () => {
    const onRowClick = setup();
    fireEvent.click(tid("data-table-actions-a1"));
    fireEvent.click(tid("data-table-actions-a1-0"));
    expect(onRowClick).not.toHaveBeenCalled();
  });
  it("an element marked data-row-click-ignore does not open the row", () => {
    const cols: Column<Alarm>[] = [{ id: "title", header: "Titel", cell: (r) => <span data-row-click-ignore data-testid={`ign-${r.id}`}>{r.title}</span> }];
    const onRowClick = vi.fn();
    render(<DataTable columns={cols} rows={ROWS} getRowId={(r) => r.id} onRowClick={onRowClick} />);
    fireEvent.click(tid("ign-a1"));
    expect(onRowClick).not.toHaveBeenCalled();
  });
  it("mobile card: the checkbox and the actions trigger do not open the card", () => {
    mobile = true;
    const onRowClick = setup();
    fireEvent.click(tid("data-table-select-a1"));
    fireEvent.click(tid("data-table-actions-a1"));
    expect(onRowClick).not.toHaveBeenCalled();
  });
});

describe("AC2 — keyboard (D-4cd764)", () => {
  it("the row is focusable; Enter and Space open it", () => {
    const onRowClick = setup();
    const row = tid("data-table-row-a1");
    expect(row.getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(row, { key: "Enter" });
    fireEvent.keyDown(row, { key: " " });
    expect(onRowClick).toHaveBeenCalledTimes(2);
    expect(onRowClick.mock.calls.every((c) => c[0] === ROWS[0])).toBe(true);
  });
  it("ArrowDown / ArrowUp move focus between rows", () => {
    setup();
    const r1 = tid("data-table-row-a1");
    r1.focus();
    fireEvent.keyDown(r1, { key: "ArrowDown" });
    expect(document.activeElement).toBe(tid("data-table-row-a2"));
    fireEvent.keyDown(tid("data-table-row-a2"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(tid("data-table-row-a3"));
    fireEvent.keyDown(tid("data-table-row-a3"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(tid("data-table-row-a3"));
    fireEvent.keyDown(tid("data-table-row-a3"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(tid("data-table-row-a2"));
  });
  it("Enter on a nested control does not open the row", () => {
    const onRowClick = setup();
    fireEvent.keyDown(tid("link-a1"), { key: "Enter" });
    fireEvent.keyDown(tid("data-table-select-a1"), { key: " " });
    expect(onRowClick).not.toHaveBeenCalled();
  });
  it("mobile card: focusable, Enter opens it", () => {
    mobile = true;
    const onRowClick = setup();
    const card = tid("row-card-a2");
    expect(card.getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(card, { key: "Enter" });
    expect(onRowClick.mock.calls[0][0]).toBe(ROWS[1]);
  });
});

describe("AC3 — without onRowClick nothing changes", () => {
  it("no tabindex, no is-clickable, same data-testid", () => {
    render(<DataTable columns={columns} rows={ROWS} getRowId={(r) => r.id} />);
    const row = tid("data-table-row-a1");
    expect(row.getAttribute("tabindex")).toBeNull();
    expect(row.className.includes("is-clickable")).toBe(false);
    expect(row.getAttribute("role")).toBeNull();
  });
  it("with onRowClick: is-clickable on the row, still no role, same data-testid", () => {
    setup();
    const row = tid("data-table-row-a1");
    expect(row.className.split(" ").includes("is-clickable")).toBe(true);
    expect(row.getAttribute("role")).toBeNull();
  });
});
