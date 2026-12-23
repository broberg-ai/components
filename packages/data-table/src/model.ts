// @broberg/data-table — F094.10. The table's public model (columns, props, labels), framework-free.
// ./preact and ./react bind `Node` to their own renderable type; nothing here imports a UI library.
import type { SortState, UserStorage } from "./index";

export type StatusTone = "done" | "progress" | "pending" | "error";

export interface SelectOption {
  value: string;
  label: string;
}

export interface Column<T, Node = unknown> {
  id: string;
  header: string;
  /** Defaults to `row[id]`. */
  accessor?: (row: T) => unknown;
  /** How the value is drawn. A function renders whatever it returns. Default "text". */
  cell?: "text" | "badge" | "status" | "number" | "select" | ((row: T) => Node);
  sortable?: boolean;
  /** Numbers default to "right". */
  align?: "left" | "right";
  /** May the user hide it under «Tilpas kolonner»? Default true. */
  hideable?: boolean;
  /**
   * F094.11 — start hidden, offered (unchecked) under «Tilpas kolonner». Applies only while nothing is stored
   * under columnStorageKey: a stored choice — even «show everything» — always wins. Ignored when hideable is false.
   */
  defaultHidden?: boolean;
  /** Does the search box look in this column? Default true for text, badge, status, select. */
  searchable?: boolean;
  /** For cell "select": the choices. */
  options?: SelectOption[];
  /** For cell "status": which icon a value gets. Default "pending". */
  statusTone?: (value: unknown) => StatusTone;
}

export type RowAction<T> =
  | { label: string; onSelect: (row: T) => void; destructive?: boolean }
  | "separator";

export interface DataTableLabels {
  search: string;
  columns: string;
  /** e.g. «3 af 12 rækker valgt». */
  selected: (selected: number, total: number) => string;
  rowsPerPage: string;
  /** e.g. «Side 2 af 5». */
  page: (page: number, pageCount: number) => string;
  first: string;
  previous: string;
  next: string;
  last: string;
  selectAll: string;
  selectRow: string;
  rowActions: string;
  empty: string;
  /** F094.12 — the phone's sort control. */
  sortBy: string;
  sortNone: string;
  /** The direction button's name: what it is now, and what a press does. */
  sortAscending: string;
  sortDescending: string;
  /** F094.8 — spoken while a page is being fetched (manual mode). */
  loading: string;
  /** F094.2 — the drag handle's name when it can be used. */
  dragHandle: string;
  /** …and when it cannot: says WHY (sorted or filtered). */
  dragDisabled: string;
  /** Spoken in the live region. Positions are 1-based within the page. */
  dragLifted: (position: number, total: number) => string;
  dragMoved: (position: number, total: number) => string;
  dragDropped: (position: number, total: number) => string;
  dragCancelled: string;
}

export const LABELS_DA: DataTableLabels = {
  search: "Søg…",
  columns: "Tilpas kolonner",
  selected: (s, t) => `${s} af ${t} rækker valgt`,
  rowsPerPage: "Rækker pr. side",
  page: (p, c) => `Side ${p} af ${c}`,
  first: "Første side",
  previous: "Forrige side",
  next: "Næste side",
  last: "Sidste side",
  selectAll: "Vælg alle",
  selectRow: "Vælg række",
  rowActions: "Handlinger",
  empty: "Ingen resultater.",
  sortBy: "Sortér efter",
  sortNone: "Ingen sortering",
  sortAscending: "Stigende. Skift til faldende",
  sortDescending: "Faldende. Skift til stigende",
  loading: "Henter …",
  dragHandle: "Flyt række — mellemrum løfter, pilene flytter",
  dragDisabled: "Kan ikke flyttes mens tabellen er sorteret eller filtreret",
  dragLifted: (p, t) => `Række løftet, position ${p} af ${t}. Pil op og ned flytter, mellemrum slipper, Escape fortryder.`,
  dragMoved: (p, t) => `Position ${p} af ${t}.`,
  dragDropped: (p, t) => `Række sluppet på position ${p} af ${t}.`,
  dragCancelled: "Flytning fortrudt.",
};

/** F094.7 — the same table in English. */
export const LABELS_EN: DataTableLabels = {
  search: "Search…",
  columns: "Columns",
  selected: (s, t) => `${s} of ${t} rows selected`,
  rowsPerPage: "Rows per page",
  page: (p, c) => `Page ${p} of ${c}`,
  first: "First page",
  previous: "Previous page",
  next: "Next page",
  last: "Last page",
  selectAll: "Select all",
  selectRow: "Select row",
  rowActions: "Actions",
  empty: "No results.",
  sortBy: "Sort by",
  sortNone: "No sorting",
  sortAscending: "Ascending. Switch to descending",
  sortDescending: "Descending. Switch to ascending",
  loading: "Loading …",
  dragHandle: "Move row — space lifts, arrows move",
  dragDisabled: "Cannot be moved while the table is sorted or filtered",
  dragLifted: (p, t) => `Row lifted, position ${p} of ${t}. Up and down arrows move, space drops, Escape cancels.`,
  dragMoved: (p, t) => `Position ${p} of ${t}.`,
  dragDropped: (p, t) => `Row dropped at position ${p} of ${t}.`,
  dragCancelled: "Move cancelled.",
};

/** Kept so existing imports do not break — the Danish set, the default when no locale is given. */
export const DEFAULT_LABELS: DataTableLabels = LABELS_DA;

/** F094.7 — the built-in text set. "da" is the default, so an upgrade never changes a consumer's language. */
export type DataTableLocale = "da" | "en";
export const LOCALE_LABELS: Record<DataTableLocale, DataTableLabels> = { da: LABELS_DA, en: LABELS_EN };
export const LOCALE_NUMBERS: Record<DataTableLocale, string> = { da: "da-DK", en: "en-GB" };

export interface DataTableProps<T, Node = unknown> {
  columns: Column<T, Node>[];
  rows: T[];
  getRowId: (row: T) => string;
  /** Prefix for every data-testid. Default "data-table". */
  testId?: string;
  searchable?: boolean;
  selectable?: boolean;
  onSelectionChange?: (ids: string[]) => void;
  rowActions?: RowAction<T>[];
  onCellChange?: (rowId: string, columnId: string, value: string) => void;
  /**
   * F094.2 — gives every row a drag handle. Called with ALL row ids in their new
   * order after a drop. Off while the table is sorted or filtered: then the order
   * on screen is not the stored one, and a drop would save an order nobody saw.
   */
  onReorder?: (ids: string[]) => void;
  /** Remember hidden columns in localStorage under this key. Without it, nothing is stored. */
  columnStorageKey?: string;
  /**
   * F094.13 — remember the sorting in localStorage under this key: written on every change, removed when the
   * sorting is taken off. Without it, nothing is stored. localStorage is per BROWSER, so put the user's id in
   * the key when people share a computer. No effect with `manual`: there the app owns the sorting.
   */
  sortStorageKey?: string;
  /**
   * F094.14 — makes the choices under the two keys above follow the signed-in user to every device. The table
   * opens at once with the browser's copy, then takes the user's stored choice, unless they have chosen again
   * meanwhile. Without it, everything stays in the browser.
   */
  userStorage?: UserStorage;
  pageSizes?: number[];
  initialPageSize?: number;
  /**
   * F094.12 — "auto" leaves out rows-per-page and the page buttons while ALL rows fit the smallest page
   * size. (Not «while there is one page»: a user who chose 50 per page could then not choose 10 again.)
   * Default "always".
   */
  pager?: "always" | "auto";
  labels?: Partial<DataTableLabels>;
  /** F094.7 — built-in text set; default "da". `labels` still wins, field by field. */
  locale?: DataTableLocale;
  /** F094.7 — number format (BCP-47, e.g. "da-DK"). Defaults from `locale`; a user's Format may differ from the language. */
  numberLocale?: string;
  /**
   * F094.8 — SERVER-DRIVEN mode, for lists fetched page by page (BID: 20 000 users).
   * The table does no searching, sorting or paging of its own: `rows` IS the current
   * page, shown as given. Every change is reported through the callbacks below and
   * the app fetches the next page. Drag-to-reorder is off (the server owns the order).
   * Without `manual` nothing changes.
   */
  manual?: boolean;
  /** manual: rows in total on the server — drives «Side x af y». */
  total?: number;
  /** manual: the current sort, or null. */
  sort?: SortState | null;
  onSortChange?: (sort: SortState | null) => void;
  /** manual: the current page, 0-BASED (page 0 is «Side 1»). */
  page?: number;
  onPageChange?: (page: number) => void;
  /** manual: rows per page. */
  pageSize?: number;
  onPageSizeChange?: (pageSize: number) => void;
  /** manual: the current search text. */
  search?: string;
  /** manual: called after the user stops typing for `searchDebounceMs` (default 300). */
  onSearchChange?: (q: string) => void;
  searchDebounceMs?: number;
  /** manual: a page is being fetched — a spinner covers the rows, which stay visible. */
  loading?: boolean;
  /**
   * F094.9 — the whole row (or card, on a phone) opens the record. A click on
   * anything interactive inside the row — a link, button, checkbox, the row
   * menu, the drag handle, an editable cell, or an element marked
   * `data-row-click-ignore` — keeps its own behaviour and does NOT call this.
   * The row becomes focusable: Enter/Space open it, ArrowUp/ArrowDown move
   * between rows. Without it, rows are exactly as before.
   */
  onRowClick?: (row: T) => void;
}

