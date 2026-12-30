import { defineConfig } from "tsdown";
export default defineConfig({
  entry: {
    index: "src/index.ts",
    protocol: "src/protocol/index.ts",
    bundle: "src/bundle/index.ts",
    media: "src/media/index.ts",
    mosaico: "src/extensions/mosaico/index.ts",
  },
  format: "esm",
  platform: "browser",
  target: "es2022",
  dts: true,
  sourcemap: true,
  clean: true,
});
