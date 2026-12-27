import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));

// A repository with X-App and its agent package at 1.2.0 and 0.5.0, as a release left them, and both release scripts.
function released_repository() {
  const folder = mkdtempSync(join(tmpdir(), "x-app-release-check-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Example User", "-c", "user.email=user@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8" }).trim();
  const versions = (app: string, agent: string) => {
    writeFileSync(join(folder, "package.json"), `{\n  "name": "x-app",\n  "version": "${app}"\n}\n`);
    writeFileSync(join(folder, "packages/agent/package.json"), `{\n  "name": "agent",\n  "version": "${agent}"\n}\n`);
  };
  const commit = (message: string, file: string) => {
    writeFileSync(join(folder, file), message);
    git("add", ".");
    git("commit", "-q", "-F", file);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  mkdirSync(join(folder, "packages/agent"), { recursive: true });
  mkdirSync(join(folder, "scripts"));
  for (const script of ["cut_release.sh", "queued_release_check.sh"]) copyFileSync(join(scripts, script), join(folder, "scripts", script));
  versions("1.2.0", "0.5.0");
  commit("chore(release): 1.2.0", "notes.txt");
  // A release pull request raising the given versions, cut from main as it is now.
  const release = (app: string, agent: string) => {
    const base = git("rev-parse", "HEAD");
    git("checkout", "-q", "-b", `release-${app}-${agent}`);
    versions(app, agent);
    const head = commit(`chore(release): ${app}`, "notes.txt");
    git("checkout", "-q", "main");
    return { base, head };
  };
  const check = (base: string, head: string, title: string) =>
    spawnSync("bash", ["scripts/queued_release_check.sh", base, head, title], { cwd: folder, encoding: "utf8" });
  return { commit, release, check, git };
}

describe("the merge queue's release check", () => {
  it("passes a release that raises what cut_release.sh raises on the main it lands on", () => {
    const repository = released_repository();
    repository.commit("feat(agent): a reader", "packages/agent/reader.txt");
    const { base, head } = repository.release("1.2.1", "0.5.1");
    const result = repository.check(base, head, "chore(release): 1.2.1");
    expect(result.status).toBe(0);
  });

  it("fails a release that leaves the agent package where a change to it landed after the cut", () => {
    const repository = released_repository();
    repository.commit("fix: words", "words.txt");
    const { head } = repository.release("1.2.1", "0.5.0");
    const base = repository.commit("feat(agent): a reader", "packages/agent/reader.txt");
    const result = repository.check(base, head, "chore(release): 1.2.1");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("must make the agent package 0.5.1, but it makes 0.5.0");
  });

  it("fails a patch release when a breaking commit landed after the cut", () => {
    const repository = released_repository();
    repository.commit("fix: words", "words.txt");
    const { head } = repository.release("1.2.1", "0.5.0");
    const base = repository.commit("feat(table)!: columns by id", "table.txt");
    const result = repository.check(base, head, "chore(release): 1.2.1");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("makes X-App 1.2.1, but on the main it lands on cut_release.sh makes 1.3.0");
  });

  it("sees a breaking commit whose title comes before a long history", () => {
    const repository = released_repository();
    repository.commit(`fix: words\n\n${"A long line of reasons.\n".repeat(20_000)}`, "words.txt");
    const base = repository.commit("feat(table)!: columns by id", "table.txt");
    const { head } = repository.release("1.3.0", "0.5.0");
    expect(repository.check(base, head, "chore(release): 1.3.0").stdout).toContain("package.json: 1.3.0, as cut_release.sh makes it");
  });

  it("passes any pull request that is not a release", () => {
    const repository = released_repository();
    const head = repository.commit("fix: words", "words.txt");
    expect(repository.check(head, head, "fix: words").status).toBe(0);
  });
});
