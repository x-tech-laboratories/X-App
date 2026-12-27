import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../.github/actions/app-ci/changed.sh", import.meta.url));

let folder: string;

const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8" }).trim();

function commit(files: string[]): void {
  for (const file of files) {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    writeFileSync(join(folder, file), `${file}\n`);
  }
  git("add", "--all");
  git("commit", "--quiet", "--message", "change");
}

// Runs changed.sh as a step of the event would and reads the outputs it wrote.
function outputs(event: string, payload: object = {}, actor = "someone"): string {
  const output = join(mkdtempSync(join(tmpdir(), "x-app-changed-out-")), "output");
  const event_path = `${output}.json`;
  writeFileSync(output, "");
  writeFileSync(event_path, JSON.stringify(payload));
  execFileSync("bash", [script], { cwd: folder, env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_ACTOR: actor, GITHUB_OUTPUT: output, GITHUB_EVENT_PATH: event_path } });
  return readFileSync(output, "utf8").trim().replaceAll("\n", " ");
}

// A pull request's checkout: its files merged into a main that moved on meanwhile.
function on_pull_request(files: string[]): string {
  git("checkout", "--quiet", "-b", "change");
  commit(files);
  git("checkout", "--quiet", "main");
  commit(["src/landed_meanwhile.ts"]);
  git("merge", "--quiet", "--no-ff", "--message", "merge", "change");
  return outputs("pull_request");
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "x-app-changed-"));
  git("init", "--quiet", "--initial-branch", "main");
  commit(["src/app.ts", "docs/index.md"]);
});

describe("what a run has to check", () => {
  it("is nothing for docs, Markdown, the licence and Dependabot's settings", () => {
    expect(on_pull_request(["docs/shot.png", "README.md", "LICENSE", ".github/dependabot.yml"])).toBe("code=false nix=false");
  });

  it("is the Nix packages alone for Nix files", () => {
    expect(on_pull_request(["nix/flake.lock", "docs/guide.md"])).toBe("code=false nix=true");
  });

  it("is no Nix package for tests or another workflow", () => {
    expect(on_pull_request(["tests/app.test.ts", ".github/workflows/android.yml"])).toBe("code=true nix=false");
  });

  it("leaves the Nix packages of a source change to the merge queue", () => {
    expect(on_pull_request(["src/more.ts"])).toBe("code=true nix=false");
  });

  it("is everything for the dependencies", () => {
    expect(on_pull_request(["docs/guide.md", "package-lock.json"])).toBe("code=true nix=true");
  });

  it("counts a source file moved into docs", () => {
    const base = git("rev-parse", "HEAD");
    git("mv", "src/app.ts", "docs/app.ts");
    git("commit", "--quiet", "--message", "move");
    expect(outputs("merge_group", { merge_group: { base_sha: base } })).toBe("code=true nix=true");
  });

  it("is what the queued commit changed since the commit it lands on", () => {
    const base = git("rev-parse", "HEAD");
    commit(["docs/guide.md"]);
    expect(outputs("merge_group", { merge_group: { base_sha: base } })).toBe("code=false nix=false");
    commit(["src/more.ts"]);
    expect(outputs("merge_group", { merge_group: { base_sha: base } })).toBe("code=true nix=true");
  });

  it("is nothing on the merge queue's own push, and everything on any other push", () => {
    expect(outputs("push", {}, "github-merge-queue[bot]")).toBe("code=false nix=false");
    expect(outputs("push")).toBe("code=true nix=true");
  });

  it("is everything when what changed cannot be worked out", () => {
    expect(outputs("workflow_dispatch", {}, "github-merge-queue[bot]")).toBe("code=true nix=true");
    expect(outputs("pull_request")).toBe("code=true nix=true");
    expect(outputs("merge_group", { merge_group: { base_sha: "0123456789012345678901234567890123456789" } })).toBe("code=true nix=true");
    expect(outputs("merge_group")).toBe("code=true nix=true");
  });
});
