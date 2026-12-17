// The base app's Vitest config: tests in tests/, the base page run through Vite, coverage of src/ reported to the
// terminal, one time zone for all runs, and a coverage floor that rises with a margin. An app merges its own floor into
// it, kept in its vitest.config.ts so autoUpdate can raise it there.

// ── Imports ──────────────────────────────────────────────────────────────────

import react from "@vitejs/plugin-react";
import type { ViteUserConfig } from "vitest/config";

// ── Coverage floor ───────────────────────────────────────────────────────────

// How far a run must beat the floor before the floor rises, and how far below the run it then sits.
const ratchet_step = 2;
const ratchet_margin = 1;

// The floor autoUpdate writes: raised only once a run beats it by two points, to one below the run's whole percent, so
// coverage that shifts a few tenths between runs never changes the floor.
export function coverage_ratchet(reached: number, floor: number): number {
  if (reached - floor < ratchet_step) return floor;
  return Math.max(floor, Math.floor(reached) - ratchet_margin);
}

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
      coverage: { provider: "v8", include: ["src/**/*.{ts,tsx}"], reporter: ["text"], thresholds: { autoUpdate: coverage_ratchet } },
    },
  };
}
