// X-App's workflows and shared actions: none holds a runner while it waits for checks, and other owners' actions are pinned.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const folder = join(import.meta.dirname, "../.github/workflows");
const code_of = (file: string): string => readFileSync(join(folder, file), "utf8").replace(/^\s*#.*$/gm, "");

describe("the shared workflows", () => {
  it("hold no runner while waiting for checks, and commit the lock update to main", () => {
    const waiting = readdirSync(folder).filter((file) => /gh pr checks\b.*--watch|gh run watch\b/.test(code_of(file)));
    expect(waiting).toEqual([]);
    expect(code_of("nix-lock-update.yml")).toContain("git push origin HEAD:main");
    expect(code_of("nix-lock-update.yml")).not.toContain("gh pr");
  });

  it("use other owners' actions by full commit, as the shared actions do", () => {
    const github_folder = join(folder, "..");
    const files = readdirSync(github_folder, { recursive: true, encoding: "utf8" }).filter((file) => /\.ya?ml$/.test(file));
    const used = files.flatMap((file) => [...readFileSync(join(github_folder, file), "utf8").matchAll(/^\s*(?:- )?uses:\s*["']?([^\s"']+)/gm)].map((match) => `${file}: ${match[1]}`));
    expect(used).toContainEqual(expect.stringMatching(/^actions\/app-nix\/action\.yml: cachix\//));
    expect(used.filter((use) => !/: (?:\.\/|actions\/|github\/|x-tech-laboratories\/)|@[0-9a-f]{40}$/i.test(use))).toEqual([]);
  });
});
