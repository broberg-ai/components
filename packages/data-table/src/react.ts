// @broberg/data-table/react — F094.10. The same table as ./preact for Stack A (React 19 / Next 16).
// ONE implementation: src/preact.tsx, compiled a second time against React (tsup: preact/hooks → react,
// JSX through ./react-jsx-runtime). This file gives the React-facing TYPES only — a cell renderer returns
// a ReactNode, and the public types come from the framework-free ./model.
import type { ReactNode } from "react";
import { DataTable as Impl } from "./preact";
import type { Column as ColumnOf, DataTableProps as DataTablePropsOf } from "./model";

export type { SortState, UserStorage } from "./index";
export { DEFAULT_LABELS, LABELS_DA, LABELS_EN, type DataTableLabels, type DataTableLocale, type RowAction, type SelectOption, type StatusTone } from "./model";
export type Column<T> = ColumnOf<T, ReactNode>;
export type DataTableProps<T> = DataTablePropsOf<T, ReactNode>;

/** The data table. Client component: it reads localStorage and matchMedia after mount, never during render. */
export const DataTable = Impl as unknown as <T>(props: DataTableProps<T>) => ReactNode;
