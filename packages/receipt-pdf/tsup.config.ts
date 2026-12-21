import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  sourcemap: false, // the fonts are base64 in the bundle; a map would ship them twice more
  treeshake: true,
});
