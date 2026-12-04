// F094.10 — the JSX runtime ./react is built with. The table is written ONCE (src/preact.tsx) in Preact's
// dialect; the ./react build compiles that same file with `preact/hooks` → `react` and this runtime in
// place of `preact/jsx-runtime`. It translates the few spellings where Preact and React DOM differ, for
// host elements only (a string type) — so there is one implementation and nothing to keep in sync.
import { Fragment, jsx as reactJsx, jsxs as reactJsxs } from "react/jsx-runtime";

/** Preact attribute → React DOM prop. Only the ones the table uses; anything else passes unchanged. */
const RENAME: Record<string, string> = {
  class: "className",
  "stroke-width": "strokeWidth",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
};

export function toReactProps(type: unknown, props: Record<string, unknown> | null): Record<string, unknown> | null {
  if (typeof type !== "string" || !props) return props;
  let out: Record<string, unknown> | null = null;
  for (const from in RENAME) {
    if (from in props) {
      out ??= { ...props };
      out[RENAME[from]!] = out[from];
      delete out[from];
    }
  }
  const p = out ?? props;
  // A text field with value + onInput: in React the per-keystroke event is onChange, and a value without
  // onChange is a read-only field (React warns and blocks typing). Preact's onInput is that same event.
  if (type === "input" && "value" in p && typeof p.onInput === "function" && !("onChange" in p)) {
    out ??= { ...props };
    out.onChange = out.onInput;
    delete out.onInput;
  }
  return out ?? props;
}

export function jsx(type: never, props: Record<string, unknown>, key?: string) {
  return reactJsx(type, toReactProps(type, props) as never, key);
}
export function jsxs(type: never, props: Record<string, unknown>, key?: string) {
  return reactJsxs(type, toReactProps(type, props) as never, key);
}
export { Fragment };
/** For a dev-mode JSX transform: static children (a fixed list written in JSX) go through jsxs, as in production. */
export const jsxDEV = (type: never, props: Record<string, unknown>, key?: string, isStaticChildren?: boolean) =>
  isStaticChildren ? jsxs(type, props, key) : jsx(type, props, key);
