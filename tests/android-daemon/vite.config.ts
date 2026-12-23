// The emulator test app's page (android-daemon.yml): built from X-App's own sources into app/www.
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL("./page", import.meta.url)),
  base: "./",
  plugins: [react()],
  build: { outDir: fileURLToPath(new URL("./app/www", import.meta.url)), emptyOutDir: true, target: "es2022" },
});
