# @broberg/data-table

The fleet's data table for Stack B (Vite + Preact + Tailwind + `@broberg/theme`, no shadcn — D-7598d1) and, since 0.7.0, Stack A (React / Next.js). Built after shadcn's dashboard table, which Christian asked for as the standard way to show tables in Stack B apps.

**0.11.0 — the choice follows the user (F094.14).** `userStorage` makes the hidden columns and the sorting the same on every device the user signs in on. The table opens at once with the browser's copy, then takes the user's stored choice, unless they have chosen again meanwhile. See [The same choice on every device](#the-same-choice-on-every-device). Without it nothing changes.

**0.10.0 — the sorting is remembered (F094.13).** `sortStorageKey="files-sort"` works like `columnStorageKey`: the table opens with the sorting it was left with, chosen from a header or from the phone's «Sortér efter». Taking the sorting off removes the entry. A stored column that is gone or no longer `sortable`, and a storage that throws, mean «unsorted». Without the prop nothing changes. No effect with `manual`, where the app owns the sorting.
**Both keys are per browser, not per person.** Where people share a computer, put the user's id in the key: `` columnStorageKey={`files-columns:${user.id}`} sortStorageKey={`files-sort:${user.id}`} ``. A choice that follows the user to another device: `userStorage` (0.11.0).

**0.9.0 — sorting on a phone (F094.12).** Below 768px, where there are no headers, a control above the cards chooses the column («Sortér efter», with «Ingen sortering») and a button turns the direction. It is there whenever a visible column is `sortable`; nothing to switch on. It is the same sort as the headers, so in `manual` mode it calls `onSortChange` and `onPageChange(0)`. Keyboard: Enter opens, arrows move, Enter chooses, Escape closes. **This adds a control to the phone view of an existing table**; from 768px and up nothing changes.
Also: `pager="auto"` leaves out rows-per-page and the page buttons while all rows fit the smallest page size, and «Tilpas kolonner» is gone when no column may be hidden (it opened an empty menu).

**0.8.0 — a column can start hidden (F094.11).** `{ id: "ip", header: "IP-hash", defaultHidden: true }` starts hidden and is offered, unchecked, under «Tilpas kolonner». It applies only while nothing is stored under `columnStorageKey`: once the user has chosen — even «show everything» (a stored empty list) — their choice wins. Ignored on a `hideable: false` column. Without `defaultHidden` nothing changes. Core: `readHiddenColumns(key)` returns `null` when nothing is stored, `[]` for a stored empty choice.

**0.7.0 adds React (F094.10).** `@broberg/data-table/react` is the same table for Stack A (React 19 / Next 16) — not a copy: the one component in `src/preact.tsx` is compiled a second time against React, and a test renders both builds with the same props and requires identical markup. Same props, same `data-testid`s, same CSS, same phone layout. The React entry is a client component (`"use client"`), safe under the Next App Router: localStorage and the phone check are read after mount, so the server and the first client render match and hydration is clean. A cell renderer returns a `ReactNode`. React and Preact are both optional peers — install the one you use.

```tsx
"use client";
import { DataTable, type Column } from "@broberg/data-table/react";
import "@broberg/theme/css/palettes.css";
import "@broberg/data-table/css/data-table.css";

const columns: Column<Revision>[] = [
  { id: "when", header: "Tidspunkt", sortable: true, hideable: false },
  { id: "who", header: "Hvem", cell: "badge" },
  { id: "field", header: "Felt" },
];

<DataTable columns={columns} rows={revisions} getRowId={(r) => r.id} searchable columnStorageKey="revision-log-columns" />
```

Also in 0.7.0, for both entries: the saved column choice and the phone layout are applied in a layout effect right after mount instead of during the first render. The result before the first paint is the same; a Preact app sees no difference.

**0.3.0 adds drag handles (F094.2).** Pass `onReorder` and every row gets a handle (`data-testid="row-drag-<id>"`) in its own first column, or in the card's top on a phone. Drag with a mouse or a finger, or from the keyboard: Space/Enter lifts, ↑/↓ moves, Space/Enter drops, Escape puts it back, and a live region says each step aloud. `onReorder(ids)` gets **all** row ids in the new order — the table keeps nothing; you save it and pass the rows back. The handles are switched off while the table is sorted or searched (the order on screen is then not the stored one), and say so. Without `onReorder` nothing changes: no column, no handle, same output as 0.2.0. No drag-and-drop library.

**0.2.0 adds the phone layout (F094.3).** Below 768px every row is a card: the first visible column is the card's title, the other visible columns are stacked as label + value, and the checkbox and ⋮ menu sit in the card's top. Search, select-all, «Tilpas kolonner» and the pager work the same over cards. Nothing scrolls sideways. **This changes what a phone renders** compared with 0.1.x (a table before, cards now). Each card has `data-testid="row-card-<id>"`. Sorting on a phone came in 0.9.0.

```ts
import { DataTable, type Column } from "@broberg/data-table/preact";
import "@broberg/theme/css/palettes.css";
import "@broberg/data-table/css/data-table.css";

const columns: Column<Doc>[] = [
  { id: "title", header: "Titel", sortable: true, hideable: false },
  { id: "type", header: "Type", cell: "badge" },
  { id: "status", header: "Status", cell: "status", statusTone: (v) => (v === "Done" ? "done" : "pending") },
  { id: "target", header: "Mål", cell: "number", sortable: true },
  { id: "reviewer", header: "Ansvarlig", cell: "select", options: [{ value: "eddie", label: "Eddie Lake" }] },
];

<DataTable
  columns={columns}
  rows={docs}
  getRowId={(d) => d.id}
  selectable
  onSelectionChange={(ids) => …}
  onCellChange={(rowId, columnId, value) => save(rowId, columnId, value)}
  rowActions={[{ label: "Rediger", onSelect: edit }, "separator", { label: "Slet", onSelect: remove, destructive: true }]}
  columnStorageKey="docs-table-columns"
/>
```

**See it running:** `examples/data-table` rebuilds shadcn dashboard-01's table (tabs with counts via app-shell `PageTabs`, every cell type, the ⋮ menu) with invented data — `pnpm --filter data-table-example dev`, then open http://localhost:5194 (`PORT` to change). The example supplies the page padding and font itself: in an app those belong to the app, not the table.

## What it does

| | |
|---|---|
| Sort | Click a sortable header: ascending → descending → unsorted. `aria-sort` on the header. Danish text order (Æ Ø Å last), numbers numerically, empty values last in both directions. On a phone: a dropdown and a direction button above the cards. |
| Sort value | Sorting reads the RAW value: `accessor(row)`, else `row[id]`. A `cell` function only draws. For «22/12 09:20» or «1,2 MB» let the accessor return the time or the bytes as a number (or a `Date`) and let `cell` write the text. |
| New rows | Sort, search, page, hidden columns and selection survive new `rows` as long as the same table stays mounted and `getRowId` is stable. A selected row that disappears from `rows` stays in the ids `onSelectionChange` gives you. |
| Search | One box, case-insensitive, across every visible text-like column. A select cell is searched by its **label**, not its stored value. |
| Pages | Rows per page (custom dropdown, default 10/20/30/40/50), «Side x af y», first/previous/next/last disabled at the edges. A search always lands on page 1. |
| Selection | Checkbox per row; select-all in the header selects **the current page** and shows the indeterminate state when some are selected. «x af y rækker valgt» counts the filtered rows. `onSelectionChange(ids)`. |
| Columns | «Tilpas kolonner» toggles columns (stays open for several toggles). With `columnStorageKey` the choice is remembered in localStorage; without it nothing is written. `hideable: false` keeps a column out of the menu. |
| Remembered sorting | `sortStorageKey` keeps column and direction in localStorage. Same rules as `columnStorageKey`; not with `manual`. |
| Reorder | `onReorder(ids)` adds a drag handle per row: pointer (mouse + touch) and keyboard, live-region announcements, off while sorted or searched. `moveRow(items, from, to)` is the pure core. |
| Row menu | ⋮ per row with your actions, `"separator"` and `destructive: true` (red). The action receives the row. |
| Cells | `text` (default), `badge`, `status` (icon by `statusTone`: done / progress / pending / error), `number` (right-aligned, tabular figures, Danish formatting), `select` (custom dropdown with a tick on the current value → `onCellChange`, only when the value actually changes), or a function returning your own markup. |

### The same choice on every device

The package has no server. You give it two calls to yours; it does the rest.

```tsx
import { DataTable, type UserStorage } from "@broberg/data-table/react";   // UserStorage is in "@broberg/data-table" for Preact

// ONCE, outside the component: a new object on every render cannot keep saves in order.
const url = (key: string) => `/api/table-settings/${encodeURIComponent(key)}`;
const ok = (r: Response) => { if (!r.ok) throw new Error(`table settings: ${r.status}`); return r; };
const userStorage: UserStorage = {
  load: async (key) => (await ok(await fetch(url(key))).json()).value,            // null = never saved
  save: async (key, value) => ok(await fetch(url(key), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }) })),
  onError: (error) => reportError(error),                                          // the table goes on with the browser's copy
};

<DataTable … columnStorageKey="files-columns" sortStorageKey="files-sort" userStorage={userStorage} />
```

```ts
// Your server (Hono). One row per user and key: primary key (user_id, key), value as JSON.
app.get("/api/table-settings/:key", async (c) => c.json({ value: await settings.get(c.get("user").id, c.req.param("key")) ?? null }));
app.put("/api/table-settings/:key", async (c) => {
  const key = c.req.param("key"), body = await c.req.text();
  if (key.length > 100 || body.length > 4000) return c.json({ error: "too_large" }, 413);
  await settings.set(c.get("user").id, key, JSON.parse(body).value);
  return c.json({ ok: true });
});
```

- **The user comes from the session, never from the key or the body.** Otherwise one user can change another's tables.
- Nothing saved yet: what this browser remembers becomes the user's choice. `defaultHidden` columns are not saved until the user chooses.
- Changes are saved one at a time per key, the last one last. A table that is opened again waits for a save under way.
- Saved values are `string[]` (hidden columns) and `{ columnId, dir }` or `"unsorted"`. Anything else goes to `onError` and is ignored.
- Many tables on one page ask once each. If that is too many calls, fetch them together inside your `load`.
- A choice made on one device shows on another the next time a table is opened there, not while it is open.

**The app owns the data.** The table never writes anything back; it calls `onCellChange`, `onSelectionChange` and your row actions, and renders the rows you pass.

## Server-driven lists — `manual` (0.5.0)

For lists too big to load at once (BID: 20 000 users). The table does no searching,
sorting or paging itself: `rows` is the current page, shown as given, and every change
is reported so the app can fetch the next page.

```tsx
<DataTable
  manual columns={columns} rows={users} getRowId={(u) => u.id}
  total={total}                         // rows in total → «Side x af y»
  page={page} onPageChange={setPage}    // 0-BASED: page 0 is «Side 1»
  pageSize={size} onPageSizeChange={setSize}
  sort={sort} onSortChange={setSort}    // { columnId, dir: "asc" | "desc" } | null
  search={q} onSearchChange={setQ}      // called once typing pauses (searchDebounceMs, default 300)
  loading={fetching}                    // spinner over the rows; the rows stay visible
/>
```

Sorting, searching and changing the page size also call `onPageChange(0)`. Drag-to-reorder
is off in this mode (the server owns the order). Same testids, `aria-sort` and keyboard as
always. Without `manual` nothing changes.

## The whole row opens the record — `onRowClick` (0.6.0)

```tsx
<DataTable columns={columns} rows={alarms} getRowId={(a) => a.id}
  onRowClick={(a) => setOpen(a)} />   // pair with Drawer from @broberg/app-shell
```

- A click anywhere in the row (or the card, on a phone) calls `onRowClick(row)`.
- A click on something interactive **inside** the row keeps its own behaviour and does not open the row: links, buttons, inputs and checkboxes (the selection box), the row menu, the drag handle, editable cells. Mark anything else with `data-row-click-ignore`.
- Keyboard: the row is focusable; **Enter**/**Space** open it, **ArrowUp**/**ArrowDown** move between rows. Keys typed into a nested control are left alone.
- Without `onRowClick` the rows are exactly as before (no `tabindex`, no `is-clickable`). The row keeps `data-testid="<prefix>-row-<id>"`.

## Rules it follows

- **No native `select`, `dialog` or `option`** (D-4cd764). Every dropdown is a button plus a menu/listbox: arrows move, Enter or Space chooses, Escape closes, a click outside closes.
- **Every interactive element has a `data-testid`** under one prefix (`testId`, default `data-table`): `-search`, `-columns`, `-columns-<col>`, `-sort-<col>`, `-header-<col>`, `-select-all`, `-select-<row>`, `-row-<row>`, `-cell-<row>-<col>` (select trigger), `-cell-<row>-<col>-option-<value>`, `-actions-<row>`, `-actions-<row>-<n>`, `-live` (reorder announcements), `row-drag-<row>` (unprefixed, like `row-card-<row>`), `-mobile-sort`, `-mobile-sort-<col>`, `-mobile-sort-none`, `-mobile-sort-dir`, `-page-size`, `-page-size-<n>`, `-page-first|prev|next|last`, `-page-label`, `-selected-label`, `-empty`.
- **Colours are theme tokens only**; the CSS contains no colour literal (a test enforces it).
- **Labels are Danish by default**; `locale="en"` switches the whole table (texts and numbers) to English (0.4.0, F094.7). `labels` still overrides any single text, and `numberLocale` (e.g. `"da-DK"`) sets the number format on its own, since a user's Format can differ from the language. `LABELS_DA` and `LABELS_EN` are exported; `DEFAULT_LABELS` stays (= the Danish set).

## The core, without Preact

`@broberg/data-table` exports the operations as pure functions: `nextSort`, `sortRows`, `compareValues`, `filterRows`, `paginate`, `selectionState`, `toggleAll`, `toggleOne`, `moveRow`, `loadHiddenColumns`, `saveHiddenColumns`, `readSort`, `saveSort`. A storage that throws (private window, blocked site data) reads as «nothing saved» and never crashes the table.
