import { defineConfig } from "tsup";

export default defineConfig([
  {
    // Core (zero-dep) + the service-worker helper + the manifest/icon factory.
    // NOTE: no `clean` here. With multiple configs in this array, a per-config
    // `clean` races the sibling react/preact builds and can wipe their freshly
    // emitted .d.ts (the 0.2.1 tarball shipped without react.d.ts because of
    // this). dist is cleaned ONCE up front by the `build` script instead.
    entry: { index: "src/index.ts", sw: "src/sw.ts", manifest: "src/manifest.ts" },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    treeshake: true,
  },
  {
    // F021.9 — PNG icons: the raster subpath + the `pwa-icons` bin. Kept apart
    // so the core entries stay dependency-free; @resvg/resvg-js is an optional
    // peer, loaded only when this runs.
    entry: { raster: "src/raster.ts", bin: "src/bin.ts", "sw-bin": "src/sw-bin.ts" },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    treeshake: true,
    platform: "node",
    external: ["@resvg/resvg-js"],
  },
  {
    // F021.10 — a CLASSIC script (no import/export) for an unbundled service
    // worker: importScripts('/pwa-sw.global.js'). IIFE, as webpush's sw.global.
    entry: { "pwa-sw": "src/sw.global.ts" },
    format: ["iife"],
    dts: false,
    sourcemap: true,
  },
  {
    // React adapter — react stays external (optional peer).
    entry: { react: "src/react.tsx" },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    treeshake: true,
    external: ["react", "react/jsx-runtime"],
    esbuildOptions(options) {
      options.jsx = "automatic";
      options.jsxImportSource = "react";
    },
  },
  {
    // Preact adapter — preact stays external (optional peer).
    entry: { preact: "src/preact.tsx" },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    treeshake: true,
    external: ["preact", "preact/hooks", "preact/jsx-runtime"],
    esbuildOptions(options) {
      options.jsx = "automatic";
      options.jsxImportSource = "preact";
    },
  },
]);
