// @broberg/data-table — the framework-free core (F094.1).
//
// Five table operations as pure functions: sort, filter, paginate, select and
// column visibility. The Preact component (`@broberg/data-table/preact`) only
// renders what these return, so the behaviour is tested here once, without a DOM.
//
// Chosen over @tanstack/table-core (F094): that engine is built around a
// per-framework adapter and owns its own state; we need a small slice of it, and
// state we own is state we can mutation-test.

export type SortDir = "asc" | "desc";
export interface SortState {
  columnId: string;
  dir: SortDir;
}

/** A click on a sortable header cycles ascending → descending → unsorted. */
export function nextSort(current: SortState | null, columnId: string): SortState | null {
  if (!current || current.columnId !== columnId) return { columnId, dir: "asc" };
  if (current.dir === "asc") return { columnId, dir: "desc" };
  return null;
}

const collator = new Intl.Collator("da", { numeric: true, sensitivity: "base" });

/** Numbers compare as numbers, everything else as Danish text; empty values sort last. */
export function compareValues(a: unknown, b: unknown): number {
  const emptyA = a === null || a === undefined || a === "";
  const emptyB = b === null || b === undefined || b === "";
  if (emptyA || emptyB) return emptyA === emptyB ? 0 : emptyA ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  return collator.compare(String(a), String(b));
}

/** Stable: rows that compare equal keep their original order. Never mutates `rows`. */
export function sortRows<T>(rows: readonly T[], sort: SortState | null, getValue: (row: T, columnId: string) => unknown): T[] {
  if (!sort) return rows.slice();
  const sign = sort.dir === "asc" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((x, y) => {
      const a = getValue(x.row, sort.columnId);
      const b = getValue(y.row, sort.columnId);
      const emptyA = a === null || a === undefined || a === "";
      const emptyB = b === null || b === undefined || b === "";
      // Empty values stay last in BOTH directions; flipping them to the top on
      // "descending" would bury the real rows under blanks.
      if (emptyA !== emptyB) return emptyA ? 1 : -1;
      return sign * compareValues(a, b) || x.index - y.index;
    })
    .map((x) => x.row);
}

/** Case-insensitive substring match against every text the row offers. An empty query keeps all rows. */
export function filterRows<T>(rows: readonly T[], query: string, getTexts: (row: T) => readonly unknown[]): T[] {
  const q = query.trim().toLocaleLowerCase("da");
  if (!q) return rows.slice();
  return rows.filter((row) =>
    getTexts(row).some((v) => v !== null && v !== undefined && String(v).toLocaleLowerCase("da").includes(q)),
  );
}

export interface Page<T> {
  rows: T[];
  /** Clamped into range, so a filter that shrinks the result never leaves you on page 7 of 2. */
  pageIndex: number;
  pageCount: number;
}

/** `pageCount` is at least 1, so «Side 1 af 1» reads correctly on an empty table. */
export function paginate<T>(rows: readonly T[], pageIndex: number, pageSize: number): Page<T> {
  const size = Math.max(1, Math.floor(pageSize));
  const pageCount = Math.max(1, Math.ceil(rows.length / size));
  const index = Math.min(Math.max(0, Math.floor(pageIndex)), pageCount - 1);
  return { rows: rows.slice(index * size, index * size + size), pageIndex: index, pageCount };
}

export type SelectionState = "none" | "some" | "all";

/** What the select-all checkbox shows for `ids`: unchecked, indeterminate or checked. */
export function selectionState(ids: readonly string[], selected: ReadonlySet<string>): SelectionState {
  let hits = 0;
  for (const id of ids) if (selected.has(id)) hits++;
  if (hits === 0) return "none";
  return hits === ids.length ? "all" : "some";
}

/** Select-all on `ids`: if all of them are selected, clears them; otherwise selects them. Other ids are kept. */
export function toggleAll(ids: readonly string[], selected: ReadonlySet<string>): Set<string> {
  const next = new Set(selected);
  if (selectionState(ids, selected) === "all") for (const id of ids) next.delete(id);
  else for (const id of ids) next.add(id);
  return next;
}

export function toggleOne(id: string, selected: ReadonlySet<string>): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/**
 * F094.2 — the order after moving the item at `from` to `to`. Indices outside
 * the list are clamped; the input is never mutated.
 */
export function moveRow<T>(items: readonly T[], from: number, to: number): T[] {
  const out = [...items];
  if (from < 0 || from >= out.length) return out;
  const target = Math.max(0, Math.min(out.length - 1, to));
  const [moved] = out.splice(from, 1);
  out.splice(target, 0, moved);
  return out;
}

/** The subset of `storage` this package uses, so a test or an SSR caller can pass its own. */
export interface ColumnStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): ColumnStorage | null {
  try {
    const s = (globalThis as { localStorage?: ColumnStorage }).localStorage;
    return s ?? null;
  } catch {
    // A private window or blocked site data can make the accessor itself throw.
    return null;
  }
}

/** The hidden column ids saved under `key`; anything unreadable counts as «nothing saved». */
/**
 * F094.11 — the stored hidden columns, or null when NOTHING is stored (no storage, no entry, unreadable).
 * Distinct from [] — a stored empty list is the user's choice «show everything», which defaults must not override.
 */
export function readHiddenColumns(key: string, storage: ColumnStorage | null = defaultStorage()): string[] | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : null;
  } catch {
    return null; // unreadable entry (corrupt JSON, blocked storage) counts as nothing stored — defaults apply
  }
}

export function loadHiddenColumns(key: string, storage: ColumnStorage | null = defaultStorage()): string[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** Returns false when the choice could not be saved (no storage, quota, blocked). */
export function saveHiddenColumns(key: string, hidden: readonly string[], storage: ColumnStorage | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify([...hidden]));
    return true;
  } catch {
    return false;
  }
}

/** What remembering a sorting needs on top of ColumnStorage: «unsorted» is no entry at all. */
export interface SortStorage extends ColumnStorage {
  removeItem(key: string): void;
}

/** F094.13 — the sorting saved under `key`; nothing saved, not a sorting, or unreadable = null (unsorted). */
export function readSort(key: string, storage: ColumnStorage | null = defaultStorage()): SortState | null {
  if (!storage) return null;
  try {
    const v = JSON.parse(storage.getItem(key) ?? "null") as Partial<SortState> | null;
    return typeof v?.columnId === "string" && (v.dir === "asc" || v.dir === "desc") ? { columnId: v.columnId, dir: v.dir } : null;
  } catch {
    return null; // corrupt JSON or blocked storage: the table opens unsorted
  }
}

/** Saves the sorting; null removes it. Returns false when it could not be saved (no storage, quota, blocked). */
export function saveSort(key: string, sort: SortState | null, storage: SortStorage | null = defaultStorage() as SortStorage | null): boolean {
  if (!storage) return false;
  try {
    if (sort) storage.setItem(key, JSON.stringify(sort));
    else storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

// ---- F094.14: the choice follows the user -----------------------------------------------------------

/**
 * The signed-in user's own settings, kept by YOUR server: localStorage is one browser on one device. Create it
 * once, outside the component. The server must take the user from the session, never from the key.
 */
export interface UserStorage {
  /** What was last saved under `key`; null or undefined when nothing ever was. */
  load(key: string): Promise<unknown>;
  /** Hidden columns: `string[]`. Sorting: `{ columnId, dir }` or `"unsorted"`. Plain JSON. */
  save(key: string, value: unknown): Promise<unknown>;
  /** A load or save failed, or the server answered something else than above. The table goes on with the browser's copy. */
  onError(error: unknown, key: string): void;
}

/** One save at a time per key, so an early one that is slow cannot land on top of a later one. */
const saving = new WeakMap<UserStorage, Map<string, { next?: { value: unknown }; done: Promise<void> }>>();

export function saveUserValue(storage: UserStorage, key: string, value: unknown): void {
  let keys = saving.get(storage);
  if (!keys) saving.set(storage, (keys = new Map()));
  const running = keys.get(key);
  if (running) { running.next = { value }; return; } // only the latest choice matters
  const mine: { next?: { value: unknown }; done: Promise<void> } = { done: Promise.resolve() };
  keys.set(key, mine);
  mine.done = (async () => {
    for (let now: { value: unknown } | undefined = { value }; now; now = mine.next) {
      mine.next = undefined;
      try { await storage.save(key, now.value); } catch (e) { storage.onError(e, key); }
    }
    keys.delete(key);
  })();
}

/** Waits for a save that is under way: a table opened again at once must not get the choice before last. */
export async function loadUserValue(storage: UserStorage, key: string): Promise<unknown> {
  await saving.get(storage)?.get(key)?.done;
  return storage.load(key);
}

/** undefined = not something this package saved. */
export function parseHiddenColumns(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : undefined;
}
export function parseSort(v: unknown): SortState | "unsorted" | undefined {
  if (v === "unsorted") return v;
  const s = v as Partial<SortState> | null;
  return typeof s?.columnId === "string" && (s.dir === "asc" || s.dir === "desc") ? { columnId: s.columnId, dir: s.dir } : undefined;
}
