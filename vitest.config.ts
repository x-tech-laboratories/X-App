import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

import { coverage_ratchet } from "./src/config/vitest.ts";

export default defineConfig({
  // The agent package is read from its sources, so its tests and X-App's share one copy of each module.
  resolve: {
    alias: [{ find: /^@x-tech-laboratories\/x-app-agent\/(.*)$/, replacement: fileURLToPath(new URL("./packages/agent/src/$1.ts", import.meta.url)) }],
  },
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "packages/agent/tests/**/*.test.ts"],
    // Each test file makes its temporary folders in one of its own, removed when its tests end.
    setupFiles: ["tests/helpers/temporary_folders.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}", "packages/agent/src/**/*.ts"],
      thresholds: {
        autoUpdate: coverage_ratchet,
        lines: 93,
        statements: 91,
        functions: 90,
        branches: 85,
      },
    },
  },
});
