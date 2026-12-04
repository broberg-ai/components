// F094.10 — the parity test imports src/preact.tsx with `?impl=preact` to keep it on real Preact
// (vitest.react.config.ts). TypeScript does not know query suffixes; this tells it what that module is.
declare module "*preact.tsx?impl=preact" {
  export const DataTable: (props: never) => unknown;
}
