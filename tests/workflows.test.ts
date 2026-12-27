// The workflows every app calls: none holds a runner while it waits for checks, which need runners of their own.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const folder = join(import.meta.dirname, "../.github/workflows");
const code_of = (file: string): string => readFileSync(join(folder, file), "utf8").replace(/^\s*#.*$/gm, "");

describe("the shared workflows", () => {
  it("leave waiting for checks to GitHub's auto-merge", () => {
    const waiting = readdirSync(folder).filter((file) => /gh pr checks\b.*--watch|gh run watch\b/.test(code_of(file)));
    expect(waiting).toEqual([]);
    expect(code_of("nix-lock-update.yml")).toContain('gh pr merge "$PR" --auto');
  });
});
