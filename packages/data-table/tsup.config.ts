import { fileURLToPath } from "node:url";
import { defineConfig } from "tsup";

const SHIM = fileURLToPath(new URL("./src/react-jsx-runtime.ts", import.meta.url));
const UI_EXTERNALS = ["preact", "preact/hooks", "preact/jsx-runtime", "react", "react/jsx-runtime", "@broberg/ui-controls-core"];

export default defineConfig([
  {
    entry: { index: "src/index.ts" },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    treeshake: true,
  },
  {
    entry: { preact: "src/preact.tsx" },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    treeshake: true,
    external: UI_EXTERNALS,
    esbuildOptions(options) {
      options.jsx = "automatic";
      options.jsxImportSource = "preact";
    },
  },
  {
    // F094.10 — the SAME src/preact.tsx, compiled against React: its hooks come from react (left as an
    // external import, never bundled — two copies of React break hooks), its JSX goes through
    // react-jsx-runtime.ts (Preact spellings → React DOM). One implementation, two builds.
    entry: { react: "src/react.ts" },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    treeshake: false, // rollup tree-shaking drops the "use client" banner Next needs
    external: ["react", "react/jsx-runtime", "@broberg/ui-controls-core"],
    // preact is a peer, so tsup would leave these imports alone; they must reach the plugin below instead.
    noExternal: ["preact/hooks", "preact/jsx-runtime"],
    banner: { js: '"use client";' },
    esbuildOptions(options) {
      options.jsx = "automatic";
      options.jsxImportSource = "preact";
    },
    esbuildPlugins: [
      {
        name: "preact-to-react",
        setup(build) {
          build.onResolve({ filter: /^preact\/hooks$/ }, () => ({ path: "react", external: true }));
          build.onResolve({ filter: /^preact\/jsx-runtime$/ }, () => ({ path: SHIM }));
        },
      },
    ],
  },
]);
