import { defineConfig } from "bumpp";

export default defineConfig({
  files: ["package.json", "packages/mosaico-wired-flasher/package.json"],
  commit: "chore(release): v%s",
  tag: "v%s",
  push: true,
  all: false,
});
