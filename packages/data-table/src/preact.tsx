/** @jsxImportSource preact */
// @broberg/data-table/preact — the Stack B table (F094.1).
//
// Renders what the core computes: search → sort → paginate, plus selection,
// remembered column visibility, a ⋮-menu per row and typed cells. No native
// <select> or <dialog> anywhere (D-4cd764): every dropdown is a button + a
// listbox/menu driven by @broberg/ui-controls-core's keyboard reducer, and it
// closes on Escape and on a click outside. Every interactive element carries a
// data-testid under one prefix, so Lens can drive it.
import type { ComponentChild, JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { makeOutsideClickHandler, selectKeyReducer, type SelectState } from "@broberg/ui-controls-core";
import {
  filterRows,
  readHiddenColumns,
  readSort,
  moveRow,
  nextSort,
  paginate,
  saveHiddenColumns,
  loadUserValue,
  parseHiddenColumns,
  parseSort,
  saveSort,
  saveUserValue,
  selectionState,
  sortRows,
  toggleAll,
  toggleOne,
  type SortState,
  type UserStorage,
} from "./index";

import {
  DEFAULT_LABELS,
  LABELS_DA,
  LABELS_EN,
  LOCALE_LABELS,
  LOCALE_NUMBERS,
  type Column as ColumnOf,
  type DataTableLabels,
  type DataTableLocale,
  type DataTableProps as DataTablePropsOf,
  type RowAction,
  type SelectOption,
  type StatusTone,
} from "./model";

export { DEFAULT_LABELS, LABELS_DA, LABELS_EN, type DataTableLabels, type DataTableLocale, type RowAction, type SelectOption, type StatusTone };
export type Column<T> = ColumnOf<T, ComponentChild>;
export type DataTableProps<T> = DataTablePropsOf<T, ComponentChild>;

// F094.9 — what counts as "a control of its own" inside a clickable row.
const ROW_CLICK_IGNORE =
  'a[href], button, input, select, textarea, label, summary, [contenteditable=""], [contenteditable="true"], ' +
  '[role="button"], [role="checkbox"], [role="menu"], [role="menuitem"], [role="option"], [role="listbox"], [data-row-click-ignore]';

/** True when the event came from a control nested inside `row`, not from the row itself. */
function fromNestedControl(target: EventTarget | null, row: Element): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== row) {
    if (el.matches(ROW_CLICK_IGNORE)) return true;
    el = el.parentElement;
  }
  return false;
}

const valueOf = <T,>(col: Column<T>, row: T): unknown =>
  col.accessor ? col.accessor(row) : (row as Record<string, unknown>)[col.id];


// ── icons: stroke, currentColor, no emoji (D-9d5cce) ──
const Icon = ({ d, label }: { d: string; label?: string }) => (
  <svg class="bdt-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden={label ? undefined : "true"} role={label ? "img" : undefined} aria-label={label}>
    <path d={d} />
  </svg>
);
const ICON = {
  up: "M12 19V5M5 12l7-7 7 7",
  down: "M12 5v14M19 12l-7 7-7-7",
  both: "M7 15l5 5 5-5M7 9l5-5 5 5",
  check: "M20 6 9 17l-5-5",
  dots: "M12 5h.01M12 12h.01M12 19h.01",
  chevron: "m6 9 6 6 6-6",
  first: "m11 17-5-5 5-5M18 17l-5-5 5-5",
  prev: "m15 18-6-6 6-6",
  next: "m9 18 6-6-6-6",
  last: "m13 17 5-5-5-5M6 17l5-5-5-5",
  columns: "M12 3v18M3 3h18v18H3z",
  grip: "M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01",
};
const STATUS_ICON: Record<StatusTone, string> = {
  done: "M22 11.08V12a10 10 0 1 1-5.93-9.14M22 4 12 14.01l-3-3",
  progress: "M21 12a9 9 0 1 1-6.22-8.56",
  pending: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z",
  error: "M12 8v4M12 16h.01M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z",
};

// ── F094.3: below 768px every row is a card (same breakpoint as @broberg/app-shell) ──
const MOBILE_QUERY = "(max-width: 767px)";
function useIsMobile(): boolean {
  // F094.10 — read AFTER mount, never during render: a server (Next.js) has no window, so the first render
  // must be the same on server and client or React hydration fails on every phone. A layout effect runs
  // before the browser paints, so the phone still never sees the desktop table.
  const [mobile, setMobile] = useState(false);
  useLayoutEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(MOBILE_QUERY);
    const on = () => setMobile(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return mobile;
}

// ── one dropdown, used by every menu in the table ──
interface MenuItem {
  key: string;
  label: string;
  testId: string;
  checked?: boolean;
  destructive?: boolean;
  separatorBefore?: boolean;
}

function Dropdown(props: {
  triggerTestId: string;
  triggerLabel: ComponentChild;
  ariaLabel: string;
  items: MenuItem[];
  role: "menu" | "listbox";
  /** Keep the panel open after a choice (multi-toggle, e.g. «Tilpas kolonner»). */
  stayOpen?: boolean;
  align?: "start" | "end";
  triggerClass?: string;
  onChoose: (key: string) => void;
}) {
  const [state, setState] = useState<SelectState>({ open: false, highlighted: -1 });
  const [pos, setPos] = useState<JSX.CSSProperties | undefined>(undefined);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  // The panel is position:fixed at the trigger, not absolute inside it. The
  // table sits in a frame that scrolls sideways (overflow-x), and an overflow
  // other than visible clips EVERY descendant — so an absolute ⋮-menu or cell
  // dropdown in the last rows opened cut off inside the frame. Fixed escapes
  // it; makeOutsideClickHandler already closes on scroll and resize, which is
  // what keeps a fixed panel from drifting away from its trigger.
  useEffect(() => {
    if (!state.open) return;
    const r = trigger.current?.getBoundingClientRect();
    if (r) {
      const vw = (globalThis as { innerWidth?: number }).innerWidth ?? r.right;
      setPos(props.align === "end"
        ? { position: "fixed", top: `${r.bottom + 4}px`, right: `${Math.max(0, vw - r.right)}px` }
        : { position: "fixed", top: `${r.bottom + 4}px`, left: `${r.left}px` });
    }
    const h = makeOutsideClickHandler(() => [wrap.current], () => setState((s) => ({ ...s, open: false })));
    h.attach();
    return () => h.detach();
  }, [state.open]);

  const choose = (index: number) => {
    const item = props.items[index];
    if (!item) return;
    props.onChoose(item.key);
    if (!props.stayOpen) {
      setState({ open: false, highlighted: index });
      trigger.current?.focus();
    }
  };

  const onKeyDown = (e: JSX.TargetedKeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowDown", "ArrowUp", "Enter", " ", "Spacebar", "Escape"].includes(e.key)) return;
    e.preventDefault();
    const { state: next, intent } = selectKeyReducer(state, e.key, props.items.length);
    if (intent.type === "select") {
      choose(intent.index);
      if (props.stayOpen) setState({ open: true, highlighted: intent.index });
      return;
    }
    setState(next);
  };

  const base = props.triggerTestId;
  return (
    <div class="bdt-dropdown" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        class={props.triggerClass ?? "bdt-button"}
        data-testid={base}
        aria-label={props.ariaLabel}
        aria-haspopup={props.role}
        aria-expanded={state.open ? "true" : "false"}
        aria-activedescendant={state.open && state.highlighted >= 0 ? `${base}-opt-${state.highlighted}` : undefined}
        onClick={() => setState((s) => ({ open: !s.open, highlighted: s.open ? s.highlighted : -1 }))}
        onKeyDown={onKeyDown}
      >
        {props.triggerLabel}
      </button>
      {state.open && (
        <div class={`bdt-panel bdt-panel-${props.align ?? "start"}`} style={pos} role={props.role} data-testid={`${base}-panel`}>
          {/* One flat list, every element keyed — a nested array of unkeyed pairs makes React warn (F094.10). */}
          {props.items.flatMap((item, i) => [
            ...(item.separatorBefore ? [<div class="bdt-separator" role="separator" key={`sep-${item.key}`} />] : []),
            <div
              key={item.key}
              id={`${base}-opt-${i}`}
              class={`bdt-item${i === state.highlighted ? " is-highlighted" : ""}${item.destructive ? " is-destructive" : ""}`}
              role={props.role === "menu" ? (item.checked === undefined ? "menuitem" : "menuitemcheckbox") : "option"}
              aria-checked={props.role === "menu" && item.checked !== undefined ? item.checked : undefined}
              aria-selected={props.role === "listbox" ? !!item.checked : undefined}
              data-testid={item.testId}
              onMouseEnter={() => setState((s) => ({ ...s, highlighted: i }))}
              onClick={() => choose(i)}
            >
              <span class="bdt-check">{item.checked ? <Icon d={ICON.check} /> : null}</span>
              <span>{item.label}</span>
            </div>,
          ])}
        </div>
      )}
    </div>
  );
}

// ── the indeterminate checkbox: `indeterminate` is a DOM property, not an attribute ──
function Checkbox(props: { state: "none" | "some" | "all"; label: string; testId: string; onToggle: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = props.state === "some";
  }, [props.state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      class="bdt-checkbox"
      aria-label={props.label}
      aria-checked={props.state === "some" ? "mixed" : props.state === "all" ? "true" : "false"}
      checked={props.state === "all"}
      data-testid={props.testId}
      onChange={props.onToggle}
    />
  );
}

/**
 * F094.14 — keeps one choice in step with the user's own storage. Returns what to call when the user chooses.
 * `apply` puts a stored choice on screen and in the browser's copy; `own` is that copy, null when there is none.
 */
function useUserChoice<V>(storage: UserStorage | undefined, key: string | undefined, c: { parse: (v: unknown) => V | undefined; own: () => V | null; apply: (v: V) => void }) {
  const now = useRef({ storage, ...c });
  now.current = { storage, ...c };
  const chosen = useRef(false); // in this view, for this key
  useEffect(() => {
    chosen.current = false;
    const s = now.current.storage;
    if (!s || !key) return;
    let open = true;
    loadUserValue(s, key).then((stored) => {
      if (!open || chosen.current) return; // the newest choice wins, not the slowest answer
      if (stored === null || stored === undefined) {
        const own = now.current.own();
        if (own !== null) saveUserValue(s, key, own);
        return;
      }
      const v = now.current.parse(stored);
      if (v === undefined) throw new Error("userStorage.load answered something the table never saved");
      now.current.apply(v);
    }).catch((e) => s.onError(e, key));
    return () => { open = false; };
  }, [key, storage !== undefined]);
  return (v: V) => {
    chosen.current = true;
    if (now.current.storage && key) saveUserValue(now.current.storage, key, v);
  };
}

export function DataTable<T>(props: DataTableProps<T>) {
  const p = props.testId ?? "data-table";
  const locale: DataTableLocale = props.locale ?? "da";
  const L: DataTableLabels = { ...LOCALE_LABELS[locale], ...props.labels };
  const numberFormat = useMemo(() => new Intl.NumberFormat(props.numberLocale ?? LOCALE_NUMBERS[locale]), [props.numberLocale, locale]);
  const pageSizes = props.pageSizes ?? [10, 20, 30, 40, 50];

  const manual = props.manual === true;
  const [query, setQuery] = useState(manual ? (props.search ?? "") : "");
  const [localSort, setLocalSort] = useState<SortState | null>(null);
  const [localPageIndex, setPageIndex] = useState(0);
  const [localPageSize, setLocalPageSize] = useState(props.initialPageSize ?? pageSizes[0] ?? 10);
  // In manual mode the app owns sort, page and size; the table only reports changes.
  // F094.13 — a remembered sorting can name a column that is gone or no longer sortable: then the table is unsorted.
  const sort = manual ? (props.sort ?? null) : localSort && props.columns.some((c) => c.id === localSort.columnId && c.sortable) ? localSort : null;
  const pageIndex = manual ? Math.max(0, props.page ?? 0) : localPageIndex;
  const pageSize = manual ? (props.pageSize ?? localPageSize) : localPageSize;
  const setSort = (next: SortState | null) => {
    if (manual) { props.onSortChange?.(next); return; }
    setLocalSort(next);
    if (props.sortStorageKey) saveSort(props.sortStorageKey, next);
    saveUserSort(next ?? "unsorted");
  };
  const saveUserSort = useUserChoice<SortState | "unsorted">(props.userStorage, manual ? undefined : props.sortStorageKey, {
    parse: parseSort,
    own: () => readSort(props.sortStorageKey!),
    apply: (v) => { const s = v === "unsorted" ? null : v; setLocalSort(s); saveSort(props.sortStorageKey!, s); },
  });
  // Read after mount, like the hidden columns below, and again when the key changes (another user).
  useLayoutEffect(() => {
    if (props.sortStorageKey && !manual) setLocalSort(readSort(props.sortStorageKey));
  }, [props.sortStorageKey, manual]);
  const goToPage = (n: number) => { if (manual) props.onPageChange?.(n); else setPageIndex(n); };
  const setPageSize = (n: number) => { if (manual) props.onPageSizeChange?.(n); else setLocalPageSize(n); };
  // Search: typed text shows at once; the app hears it once typing pauses.
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (searchTimer.current) clearTimeout(searchTimer.current); }, []);
  const onSearchInput = (q: string) => {
    setQuery(q);
    if (!manual) { setPageIndex(0); return; }
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => { props.onSearchChange?.(q); props.onPageChange?.(0); }, props.searchDebounceMs ?? 300);
  };
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  // F094.10 — the saved choice is read after mount, not during render: the server has no localStorage, and
  // a first render that differs from the server's breaks React hydration. Layout effect = before paint.
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  useLayoutEffect(() => {
    const stored = props.columnStorageKey ? readHiddenColumns(props.columnStorageKey) : null;
    // F094.11 — the user's stored choice wins; only when there is none do the defaultHidden columns start hidden.
    setHidden(new Set(stored ?? props.columns.filter((c) => c.defaultHidden && c.hideable !== false).map((c) => c.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per storage key; a re-render with new column objects must not reset the user's toggles
  }, [props.columnStorageKey]);
  const saveUserColumns = useUserChoice<string[]>(props.userStorage, props.columnStorageKey, {
    parse: parseHiddenColumns,
    own: () => readHiddenColumns(props.columnStorageKey!),
    apply: (v) => { setHidden(new Set(v)); saveHiddenColumns(props.columnStorageKey!, v); },
  });

  // F094.2 — a row being moved; `from`/`over` are indices within the current page.
  type Drag = { id: string; from: number; over: number; via: "pointer" | "keyboard" };
  const [drag, setDragState] = useState<Drag | null>(null);
  // Handlers read the ref, not the render's `drag`: two key presses inside one
  // frame both saw the old position and the second arrow was lost (Lens, Chromium).
  const dragRef = useRef<Drag | null>(null);
  const setDrag = (d: Drag | null) => { dragRef.current = d; setDragState(d); };
  const [announce, setAnnounce] = useState("");
  const rowsRef = useRef<HTMLElement | null>(null);
  const setRowsEl = (el: HTMLElement | null) => { rowsRef.current = el; };
  // Moving the lifted row re-inserts its DOM node, and a re-inserted node loses
  // focus — so a keyboard drag would stop listening after its first arrow. A
  // layout effect, because a plain effect waits for the next frame and a fast
  // second key press landed on <body> in between (measured in Chromium via Lens).
  useLayoutEffect(() => {
    if (drag?.via !== "keyboard") return;
    const row = [...(rowsRef.current?.querySelectorAll<HTMLElement>("[data-reorder-id]") ?? [])].find((el) => el.dataset.reorderId === drag.id);
    const h = row?.querySelector<HTMLElement>(".bdt-drag-handle");
    if (h && h.ownerDocument.activeElement !== h) h.focus();
  }, [drag]);

  const shown = props.columns.filter((c) => !hidden.has(c.id));
  const searchCols = shown.filter((c) => c.searchable ?? (c.cell === undefined || ["text", "badge", "status", "select"].includes(c.cell as string)));

  const filtered = useMemo(
    () => manual ? props.rows : filterRows(props.rows, query, (row) => searchCols.map((c) => {
      const v = valueOf(c, row);
      // A select cell is searched by what the user SEES, not by the stored value.
      return c.cell === "select" ? (c.options?.find((o) => o.value === v)?.label ?? v) : v;
    })),
    [props.rows, query, searchCols.map((c) => c.id).join("|"), manual],
  );
  const sorted = useMemo(
    () => manual ? filtered : sortRows(filtered, sort, (row, id) => {
      const col = props.columns.find((c) => c.id === id);
      return col ? valueOf(col, row) : undefined;
    }),
    [filtered, sort, props.columns, manual],
  );
  const page = manual
    ? { rows: props.rows, pageIndex, pageCount: Math.max(1, Math.ceil((props.total ?? props.rows.length) / Math.max(1, pageSize))) }
    : paginate(sorted, pageIndex, pageSize);
  useEffect(() => {
    if (!manual && page.pageIndex !== pageIndex) setPageIndex(page.pageIndex);
  }, [page.pageIndex, pageIndex, manual]);

  const canReorder = !manual && !!props.onReorder && sort === null && query.trim() === "";
  const pageRows = drag ? moveRow(page.rows, drag.from, drag.over) : page.rows;
  const pageTotal = page.rows.length;

  const drop = (d: Drag) => {
    setDrag(null);
    setAnnounce(L.dragDropped(d.over + 1, pageTotal));
    if (d.over === d.from) return;
    const offset = page.pageIndex * pageSize;
    props.onReorder?.(moveRow(props.rows.map(props.getRowId), offset + d.from, offset + d.over));
  };
  const cancel = () => {
    setDrag(null);
    setAnnounce(L.dragCancelled);
  };
  // Where the pointer would insert the row: how many OTHER rows have their middle above it.
  const overFromPointer = (id: string, y: number): number => {
    const els = [...(rowsRef.current?.querySelectorAll<HTMLElement>("[data-reorder-id]") ?? [])];
    return els.filter((el) => {
      if (el.dataset.reorderId === id) return false;
      const r = el.getBoundingClientRect();
      return r.top + r.height / 2 < y;
    }).length;
  };

  // Move/up/cancel are heard on the window, not the handle: the preview re-inserts
  // row nodes as the pointer moves, and a re-inserted node loses its pointer
  // capture — measured in Chromium via Lens, where the drop then never arrived
  // and the row stayed lifted. happy-dom does not model capture, so only a real
  // browser shows it.
  useEffect(() => {
    if (drag?.via !== "pointer") return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const over = overFromPointer(d.id, e.clientY);
      if (over !== d.over) setDrag({ ...d, over });
    };
    const up = () => { if (dragRef.current) drop(dragRef.current); };
    const stop = () => cancel();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", stop);
    };
  }, [drag?.via]);

  const dragHandle = (id: string, index: number) => (
    <button
      type="button"
      class={`bdt-drag-handle${drag?.id === id ? " is-lifted" : ""}`}
      data-testid={`row-drag-${id}`}
      aria-label={canReorder ? L.dragHandle : L.dragDisabled}
      title={canReorder ? undefined : L.dragDisabled}
      aria-disabled={canReorder ? undefined : "true"}
      aria-pressed={drag?.id === id && drag.via === "keyboard" ? "true" : undefined}
      onPointerDown={(e) => {
        if (!canReorder || dragRef.current || e.button > 0) return;
        e.preventDefault();
        setDrag({ id, from: index, over: index, via: "pointer" });
      }}
      onKeyDown={(e) => {
        if (!canReorder) return;
        const drag = dragRef.current;
        const lift = e.key === " " || e.key === "Enter" || e.key === "Spacebar";
        if (!drag) {
          if (!lift) return;
          e.preventDefault();
          setDrag({ id, from: index, over: index, via: "keyboard" });
          setAnnounce(L.dragLifted(index + 1, pageTotal));
          return;
        }
        if (drag.id !== id || drag.via !== "keyboard") return;
        if (lift) { e.preventDefault(); drop(drag); return; }
        if (e.key === "Escape") { e.preventDefault(); cancel(); return; }
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const over = Math.max(0, Math.min(pageTotal - 1, drag.over + (e.key === "ArrowUp" ? -1 : 1)));
          setDrag({ ...drag, over });
          setAnnounce(L.dragMoved(over + 1, pageTotal));
        }
      }}
      // Leaving the handle ends the move — by Tab or by a click elsewhere. The re-insert
      // above also blurs it, but refocuses before the next task, so check after one.
      onBlur={() => {
        setTimeout(() => {
          const d = dragRef.current;
          if (d?.via !== "keyboard" || d.id !== id) return;
          const now = rowsRef.current?.ownerDocument.activeElement;
          if (!(now instanceof HTMLElement) || !now.classList.contains("bdt-drag-handle") || now.closest("[data-reorder-id]")?.getAttribute("data-reorder-id") !== id) cancel();
        }, 0);
      }}
    >
      <Icon d={ICON.grip} />
    </button>
  );

  const filteredIds = filtered.map(props.getRowId);
  const pageIds = page.rows.map(props.getRowId);
  const selectedVisible = filteredIds.filter((id) => selected.has(id)).length;

  const updateSelection = (next: Set<string>) => {
    setSelected(next);
    props.onSelectionChange?.([...next]);
  };

  const toggleColumn = (id: string) => {
    const next = new Set(hidden);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setHidden(next);
    if (props.columnStorageKey) saveHiddenColumns(props.columnStorageKey, [...next]);
    saveUserColumns([...next]);
  };

  const renderCell = (col: Column<T>, row: T, rowId: string): ComponentChild => {
    const v = valueOf(col, row);
    if (typeof col.cell === "function") return col.cell(row);
    switch (col.cell) {
      case "badge":
        return <span class="bdt-badge">{v === null || v === undefined ? "" : String(v)}</span>;
      case "status": {
        const tone = col.statusTone?.(v) ?? "pending";
        return (
          <span class={`bdt-status bdt-status-${tone}`} data-tone={tone}>
            <Icon d={STATUS_ICON[tone]} />
            {v === null || v === undefined ? "" : String(v)}
          </span>
        );
      }
      case "number":
        return typeof v === "number" ? numberFormat.format(v) : v === null || v === undefined ? "" : String(v);
      case "select": {
        const options = col.options ?? [];
        const current = options.find((o) => o.value === v);
        return (
          <Dropdown
            triggerTestId={`${p}-cell-${rowId}-${col.id}`}
            triggerClass="bdt-cell-select"
            triggerLabel={[<span key="label">{current?.label ?? (v === null || v === undefined ? "" : String(v))}</span>, <Icon key="chevron" d={ICON.chevron} />]}
            ariaLabel={col.header}
            role="listbox"
            items={options.map((o) => ({ key: o.value, label: o.label, testId: `${p}-cell-${rowId}-${col.id}-option-${o.value}`, checked: o.value === v }))}
            onChoose={(value) => {
              if (value !== v) props.onCellChange?.(rowId, col.id, value);
            }}
          />
        );
      }
      default:
        return v === null || v === undefined ? "" : String(v);
    }
  };

  const alignOf = (c: Column<T>) => c.align ?? (c.cell === "number" ? "right" : "left");
  const actions = props.rowActions ?? [];
  const colSpan = shown.length + (props.selectable ? 1 : 0) + (actions.length ? 1 : 0) + (props.onReorder ? 1 : 0);

  const rowMenu = (row: T, id: string) => (
    <Dropdown
      triggerTestId={`${p}-actions-${id}`}
      triggerClass="bdt-icon-button"
      triggerLabel={<Icon d={ICON.dots} />}
      ariaLabel={L.rowActions}
      role="menu"
      align="end"
      items={(() => {
        const out: MenuItem[] = [];
        let sep = false;
        actions.forEach((a, i) => {
          if (a === "separator") { sep = out.length > 0; return; }
          out.push({ key: String(i), label: a.label, testId: `${p}-actions-${id}-${i}`, destructive: a.destructive, separatorBefore: sep });
          sep = false;
        });
        return out;
      })()}
      onChoose={(key) => {
        const a = actions[Number(key)];
        if (a && a !== "separator") a.onSelect(row);
      }}
    />
  );
  const isMobile = useIsMobile();
  const primary = shown[0];

  // F094.9 — handlers for a clickable row/card. Undefined without onRowClick,
  // so the markup is byte-for-byte what it was.
  const rowClick = (row: T) => {
    const open = props.onRowClick;
    if (!open) return {};
    return {
      tabIndex: 0,
      onClick: (e: MouseEvent) => {
        if (fromNestedControl(e.target, e.currentTarget as Element)) return;
        open(row);
      },
      onKeyDown: (e: KeyboardEvent) => {
        const self = e.currentTarget as HTMLElement;
        if (e.target !== self) return; // keys typed into a nested control are theirs
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open(row);
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const sibling = (e.key === "ArrowDown" ? self.nextElementSibling : self.previousElementSibling) as HTMLElement | null;
          if (sibling && sibling.classList.contains("is-clickable")) sibling.focus();
        }
      },
    };
  };
  const clickable = props.onRowClick ? " is-clickable" : "";

  // F094.12 — a control that can do nothing is not drawn.
  const rowTotal = manual ? (props.total ?? props.rows.length) : filtered.length;
  const showPager = props.pager !== "auto" || rowTotal > Math.min(pageSize, ...pageSizes);
  const hideable = props.columns.filter((c) => c.hideable !== false);
  const showSearch = props.searchable !== false;
  // The phone has no headers to click. The column sorted by stays in the list even when it was hidden
  // afterwards — otherwise the control would say «no sorting» over sorted rows.
  const sortable = props.columns.filter((c) => c.sortable && (!hidden.has(c.id) || c.id === sort?.columnId));
  const sortedBy = sort ? sortable.find((c) => c.id === sort.columnId) : undefined;
  const sortBy = (next: SortState | null) => { setSort(next); goToPage(0); };

  return (
    <div class={`bdt-root${isMobile ? " is-mobile" : ""}`} data-testid={p}>
      {(showSearch || hideable.length > 0) && <div class="bdt-toolbar">
        {showSearch && (
          <input
            type="search"
            class="bdt-search"
            placeholder={L.search}
            aria-label={L.search}
            value={query}
            data-testid={`${p}-search`}
            onInput={(e) => onSearchInput((e.currentTarget as HTMLInputElement).value)}
          />
        )}
        {hideable.length > 0 && <Dropdown
          triggerTestId={`${p}-columns`}
          triggerLabel={[<Icon key="icon" d={ICON.columns} />, <span key="label">{L.columns}</span>, <Icon key="chevron" d={ICON.chevron} />]}
          ariaLabel={L.columns}
          role="menu"
          stayOpen
          align="end"
          items={hideable
            .map((c) => ({ key: c.id, label: c.header, testId: `${p}-columns-${c.id}`, checked: !hidden.has(c.id) }))}
          onChoose={toggleColumn}
        />}
      </div>}

      {isMobile && sortable.length > 0 && (
        <div class="bdt-mobile-sort">
          <Dropdown
            triggerTestId={`${p}-mobile-sort`}
            triggerLabel={[
              <span key="by" class="bdt-label">{L.sortBy}</span>,
              <span key="label" class="bdt-mobile-sort-value">{sortedBy?.header ?? L.sortNone}</span>,
              <Icon key="chevron" d={ICON.chevron} />,
            ]}
            ariaLabel={`${L.sortBy}: ${sortedBy?.header ?? L.sortNone}`}
            role="listbox"
            items={[
              { key: "", label: L.sortNone, testId: `${p}-mobile-sort-none`, checked: !sortedBy },
              ...sortable.map((c) => ({ key: c.id, label: c.header, testId: `${p}-mobile-sort-${c.id}`, checked: c.id === sortedBy?.id })),
            ]}
            onChoose={(id) => {
              if (id === (sort?.columnId ?? "")) return; // the same choice again changes nothing, the direction included
              sortBy(id ? { columnId: id, dir: "asc" } : null);
            }}
          />
          <button type="button" class="bdt-icon-button" data-testid={`${p}-mobile-sort-dir`} disabled={!sort}
            aria-label={sort?.dir === "desc" ? L.sortDescending : L.sortAscending}
            onClick={() => { if (sort) sortBy({ columnId: sort.columnId, dir: sort.dir === "asc" ? "desc" : "asc" }); }}>
            <Icon d={sort?.dir === "desc" ? ICON.down : sort ? ICON.up : ICON.both} />
          </button>
        </div>
      )}

      {isMobile ? (
        <div class="bdt-cards" data-testid={`${p}-cards`} ref={setRowsEl} aria-busy={props.loading ? "true" : undefined}>
          {props.loading && <div class="bdt-loading" data-testid={`${p}-loading`} role="status" aria-label={L.loading}><span class="bdt-spinner" /></div>}
          {props.selectable && page.rows.length > 0 && (
            <label class="bdt-cards-head">
              <Checkbox state={selectionState(pageIds, selected)} label={L.selectAll} testId={`${p}-select-all`}
                onToggle={() => updateSelection(toggleAll(pageIds, selected))} />
              <span>{L.selectAll}</span>
            </label>
          )}
          {page.rows.length === 0 ? (
            <div class="bdt-empty" data-testid={`${p}-empty`}>{L.empty}</div>
          ) : (
            pageRows.map((row, index) => {
              const id = props.getRowId(row);
              const rest = shown.slice(1);
              return (
                <article key={id} class={`bdt-card${selected.has(id) ? " is-selected" : ""}${drag?.id === id ? " is-dragging" : ""}${clickable}`}
                  data-testid={`row-card-${id}`} data-reorder-id={props.onReorder ? id : undefined} {...rowClick(row)}>
                  <div class="bdt-card-top">
                    {props.onReorder && dragHandle(id, index)}
                    {props.selectable && (
                      <Checkbox state={selected.has(id) ? "all" : "none"} label={L.selectRow} testId={`${p}-select-${id}`}
                        onToggle={() => updateSelection(toggleOne(id, selected))} />
                    )}
                    <div class="bdt-card-title" data-testid={`${p}-cell-${id}-${primary?.id}-td`}>
                      {primary ? renderCell(primary, row, id) : null}
                    </div>
                    {actions.length > 0 && rowMenu(row, id)}
                  </div>
                  {rest.length > 0 && (
                    <dl class="bdt-card-body">
                      {rest.map((c) => (
                        <div class="bdt-card-field" key={c.id}>
                          <dt>{c.header}</dt>
                          <dd class={c.cell === "number" ? "bdt-num" : undefined} data-testid={`${p}-cell-${id}-${c.id}-td`}>{renderCell(c, row, id)}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </article>
              );
            })
          )}
        </div>
      ) : (
      <div class="bdt-scroll">
        {props.loading && <div class="bdt-loading" data-testid={`${p}-loading`} role="status" aria-label={L.loading}><span class="bdt-spinner" /></div>}
        <table class="bdt-table" aria-busy={props.loading ? "true" : undefined}>
          <thead>
            <tr>
              {props.onReorder && <th class="bdt-th bdt-col-drag"><span class="bdt-sr">{L.dragHandle}</span></th>}
              {props.selectable && (
                <th class="bdt-th bdt-col-select">
                  <Checkbox state={selectionState(pageIds, selected)} label={L.selectAll} testId={`${p}-select-all`}
                    onToggle={() => updateSelection(toggleAll(pageIds, selected))} />
                </th>
              )}
              {shown.map((c) => {
                const dir = sort?.columnId === c.id ? sort.dir : null;
                return (
                  <th
                    key={c.id}
                    class={`bdt-th bdt-align-${alignOf(c)}`}
                    aria-sort={c.sortable ? (dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none") : undefined}
                    data-testid={`${p}-header-${c.id}`}
                  >
                    {c.sortable ? (
                      <button type="button" class="bdt-sort" data-testid={`${p}-sort-${c.id}`}
                        onClick={() => sortBy(nextSort(sort, c.id))}>
                        <span>{c.header}</span>
                        <Icon d={dir === "asc" ? ICON.up : dir === "desc" ? ICON.down : ICON.both} />
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
              {actions.length > 0 && <th class="bdt-th bdt-col-actions"><span class="bdt-sr">{L.rowActions}</span></th>}
            </tr>
          </thead>
          <tbody ref={setRowsEl}>
            {page.rows.length === 0 ? (
              <tr><td class="bdt-empty" colSpan={colSpan} data-testid={`${p}-empty`}>{L.empty}</td></tr>
            ) : (
              pageRows.map((row, index) => {
                const id = props.getRowId(row);
                const cls = [selected.has(id) ? "is-selected" : "", drag?.id === id ? "is-dragging" : "", clickable.trim()].filter(Boolean).join(" ");
                return (
                  <tr key={id} class={cls || undefined} data-testid={`${p}-row-${id}`} data-reorder-id={props.onReorder ? id : undefined} {...rowClick(row)}>
                    {props.onReorder && <td class="bdt-td bdt-col-drag">{dragHandle(id, index)}</td>}
                    {props.selectable && (
                      <td class="bdt-td bdt-col-select">
                        <Checkbox state={selected.has(id) ? "all" : "none"} label={L.selectRow} testId={`${p}-select-${id}`}
                          onToggle={() => updateSelection(toggleOne(id, selected))} />
                      </td>
                    )}
                    {shown.map((c) => (
                      <td key={c.id} class={`bdt-td bdt-align-${alignOf(c)}${c.cell === "number" ? " bdt-num" : ""}`}
                        data-testid={`${p}-cell-${id}-${c.id}-td`}>
                        {renderCell(c, row, id)}
                      </td>
                    ))}
                    {actions.length > 0 && (
                      <td class="bdt-td bdt-col-actions">
                        {rowMenu(row, id)}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      )}

      {props.onReorder && <div class="bdt-sr" aria-live="assertive" data-testid={`${p}-live`}>{announce}</div>}

      {(showPager || props.selectable) && <div class="bdt-footer">
        <div class="bdt-selected" data-testid={`${p}-selected-label`}>
          {props.selectable ? L.selected(selectedVisible, rowTotal) : null}
        </div>
        {showPager && <div class="bdt-pager">
          <span class="bdt-label">{L.rowsPerPage}</span>
          <Dropdown
            triggerTestId={`${p}-page-size`}
            triggerLabel={[<span key="label">{String(pageSize)}</span>, <Icon key="chevron" d={ICON.chevron} />]}
            ariaLabel={L.rowsPerPage}
            role="listbox"
            align="end"
            items={pageSizes.map((n) => ({ key: String(n), label: String(n), testId: `${p}-page-size-${n}`, checked: n === pageSize }))}
            onChoose={(key) => { setPageSize(Number(key)); goToPage(0); }}
          />
          <span class="bdt-label" data-testid={`${p}-page-label`}>{L.page(page.pageIndex + 1, page.pageCount)}</span>
          {([
            ["first", L.first, ICON.first, 0, page.pageIndex === 0],
            ["prev", L.previous, ICON.prev, page.pageIndex - 1, page.pageIndex === 0],
            ["next", L.next, ICON.next, page.pageIndex + 1, page.pageIndex >= page.pageCount - 1],
            ["last", L.last, ICON.last, page.pageCount - 1, page.pageIndex >= page.pageCount - 1],
          ] as const).map(([key, label, icon, target, disabled]) => (
            <button key={key} type="button" class="bdt-icon-button" aria-label={label} disabled={disabled}
              data-testid={`${p}-page-${key}`} onClick={() => goToPage(target)}>
              <Icon d={icon} />
            </button>
          ))}
        </div>}
      </div>}
    </div>
  );
}
