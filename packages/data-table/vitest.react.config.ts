// F094.10 — React tests compile src/preact.tsx exactly as the ./react build does (tsup.config.ts):
// preact/hooks → react, JSX through src/react-jsx-runtime.ts. So the tests exercise what ships.
// An import of src/preact.tsx carrying `?impl=preact` is left on real Preact — the parity test renders
// BOTH builds of the one component in the same run and compares their markup.
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";

const SHIM = fileURLToPath(new URL("./src/react-jsx-runtime.ts", import.meta.url));
const SRC = fileURLToPath(new URL("./src/", import.meta.url));

const reactTwin: Plugin = {
  name: "data-table-react-twin",
  enforce: "pre",
  async resolveId(source, importer) {
    if (!importer || !importer.startsWith(SRC) || importer.includes("impl=preact") || importer === SHIM) return null;
    if (source === "preact/hooks") return this.resolve("react", importer, { skipSelf: true });
    if (source === "preact/jsx-runtime" || source === "preact/jsx-dev-runtime") return SHIM;
    return null;
  },
};

export default defineConfig({
  plugins: [reactTwin],
  test: { environment: "node", include: ["test/react*.test.ts"] },
  esbuild: { jsx: "automatic", jsxImportSource: "preact" },
});
