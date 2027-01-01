// The base app's Vitest config: tests in tests/, the base page run through Vite, coverage of src/ reported to the
// terminal, and one time zone for all runs.

// ── Imports ──────────────────────────────────────────────────────────────────

import react from "@vitejs/plugin-react";
import type { ViteUserConfig } from "vitest/config";

// ── Tests ────────────────────────────────────────────────────────────────────

export function vitest_config(): ViteUserConfig {
  // Tests read local dates, so every run uses the same time zone.
  process.env.TZ = "UTC";
  return {
    plugins: [react()],
    test: {
      include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
      // The base app's page imports Halon's stylesheets, which only Vite can load, so it runs through Vite.
      server: { deps: { inline: [/x-app\/dist\/app\/web/] } },
      coverage: { provider: "v8", include: ["src/**/*.{ts,tsx}"], reporter: ["text"] },
    },
  };
}
