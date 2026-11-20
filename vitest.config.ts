import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      thresholds: {
        autoUpdate: (new_threshold) => Math.floor(new_threshold),
        lines: 92,
        statements: 90,
        functions: 89,
        branches: 85,
        lines: 90,
        statements: 88,
        functions: 87,
        branches: 83,
      },
    },
  },
});
