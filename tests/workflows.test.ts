// X-App's workflows and shared actions: none holds a runner while it waits for checks, and other owners' actions are pinned.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";
import { parse } from "yaml";

const folder = join(import.meta.dirname, "../.github/workflows");
const code_of = (file: string): string => readFileSync(join(folder, file), "utf8").replace(/^\s*#.*$/gm, "");

describe("the shared workflows", () => {
  it("leave waiting for checks to GitHub's auto-merge", () => {
    const waiting = readdirSync(folder).filter((file) => /gh pr checks\b.*--watch|gh run watch\b/.test(code_of(file)));
    expect(waiting).toEqual([]);
    expect(code_of("nix-lock-update.yml")).toContain('gh pr merge "$PR" --auto');
  });

  it("use other owners' actions by full commit, as the shared actions do", () => {
    const github_folder = join(folder, "..");
    const files = readdirSync(github_folder, { recursive: true, encoding: "utf8" }).filter((file) => /\.ya?ml$/.test(file));
    const used = files.flatMap((file) => [...readFileSync(join(github_folder, file), "utf8").matchAll(/^\s*(?:- )?uses:\s*["']?([^\s"']+)/gm)].map((match) => `${file}: ${match[1]}`));
    expect(used).toContainEqual(expect.stringMatching(/^actions\/app-nix\/action\.yml: cachix\//));
    expect(used.filter((use) => !/: (?:\.\/|actions\/|github\/|x-tech-laboratories\/)|@[0-9a-f]{40}$/i.test(use))).toEqual([]);
  });

  it("have code analysis trust this organisation's actions at a branch, and no other owner's", () => {
    const steps = parse(readFileSync(join(folder, "code-analysis.yml"), "utf8")).jobs.analyze.steps as { name?: string; run?: string; uses?: string }[];
    const trust = steps.findIndex((step) => step.name === "Trust the organisation's own actions");
    expect(trust).toBeGreaterThan(steps.findIndex((step) => step.uses?.startsWith("actions/checkout@")));
    expect(trust).toBeLessThan(steps.findIndex((step) => step.uses?.startsWith("github/codeql-action/init@")));

    const checkout = mkdtempSync(join(tmpdir(), "code-analysis-"));
    onTestFinished(() => rmSync(checkout, { recursive: true }));
    execFileSync("bash", ["-e", "-c", steps[trust].run!], { cwd: checkout });

    const pack = join(checkout, ".github/codeql/extensions/x-tech-trusted-owners");
    const described = parse(readFileSync(join(pack, "codeql-pack.yml"), "utf8"));
    expect(described).toMatchObject({ library: true, extensionTargets: { "codeql/actions-all": "*" } });
    expect(described.dataExtensions.map((file: string) => parse(readFileSync(join(pack, file), "utf8")))).toEqual([
      { extensions: [{ addsTo: { pack: "codeql/actions-all", extensible: "trustedActionsOwnerDataModel" }, data: [["x-tech-laboratories"]] }] },
    ]);
  });
});
