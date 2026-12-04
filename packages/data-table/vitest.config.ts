import { defineConfig } from "vitest/config";
// test/react*.test.ts run under vitest.react.config.ts (F094.10) — they need the React build of the component.
export default defineConfig({ test: { environment: "node", exclude: ["test/react*.test.ts", "node_modules/**"] }, esbuild: { jsx: "automatic", jsxImportSource: "preact" } });
