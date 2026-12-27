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
function outputs(event: string, payload: object = {}, actor = "someone", watch = ""): string {
  const output = join(mkdtempSync(join(tmpdir(), "x-app-changed-out-")), "output");
  const event_path = `${output}.json`;
  writeFileSync(output, "");
  writeFileSync(event_path, JSON.stringify(payload));
  execFileSync("bash", [script], { cwd: folder, env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_ACTOR: actor, GITHUB_OUTPUT: output, GITHUB_EVENT_PATH: event_path, WATCH: watch } });
  return readFileSync(output, "utf8").trim().replaceAll("\n", " ");
}

// What the merge queue's run on a commit of these files has to check, without the watched output.
function queued(files: string[]): string {
  const base = git("rev-parse", "HEAD");
  commit(files);
  return outputs("merge_group", { merge_group: { base_sha: base } }).replace(" watched=false", "");
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "x-app-changed-"));
  git("init", "--quiet", "--initial-branch", "main");
  commit(["src/app.ts", "docs/index.md"]);
});

describe("what a run has to check", () => {
  it("is nothing for docs, Markdown, the licence and Dependabot's settings", () => {
    expect(queued(["docs/shot.png", "README.md", "LICENSE", ".github/dependabot.yml"])).toBe("code=false nix=false");
  });

  it("is the Nix packages alone for Nix files", () => {
    expect(queued(["nix/flake.lock", "docs/guide.md"])).toBe("code=false nix=true");
  });

  it("is no Nix package for tests or another workflow", () => {
    expect(queued(["tests/app.test.ts", ".github/workflows/android.yml"])).toBe("code=true nix=false");
  });

  it("is everything for source, dependencies or the CI workflow", () => {
    expect(queued(["src/more.ts"])).toBe("code=true nix=true");
    expect(queued(["docs/guide.md", "package-lock.json"])).toBe("code=true nix=true");
    expect(queued([".github/workflows/ci.yml"])).toBe("code=true nix=true");
  });

  it("counts a source file moved into docs", () => {
    const base = git("rev-parse", "HEAD");
    git("mv", "src/app.ts", "docs/app.ts");
    git("commit", "--quiet", "--message", "move");
    expect(outputs("merge_group", { merge_group: { base_sha: base } })).toBe("code=true nix=true watched=false");
  });

  it("tells whether a watched path changed", () => {
    const base = git("rev-parse", "HEAD");
    commit(["android/Main.java"]);
    const payload = { merge_group: { base_sha: base } };
    expect(outputs("merge_group", payload, "someone", "^(android/|src/phone[.]ts$)")).toBe("code=true nix=true watched=true");
    expect(outputs("merge_group", payload, "someone", "^src/phone[.]ts$")).toBe("code=true nix=true watched=false");
  });

  it("is nothing on a pull request, before the merge queue, and on the push the queue makes", () => {
    expect(outputs("pull_request")).toBe("code=false nix=false watched=false");
    expect(outputs("push", {}, "github-merge-queue[bot]")).toBe("code=false nix=false watched=false");
  });

  it("is everything on any other push, or when what changed cannot be worked out", () => {
    const everything = "code=true nix=true watched=true";
    expect(outputs("push")).toBe(everything);
    expect(outputs("workflow_dispatch", {}, "github-merge-queue[bot]")).toBe(everything);
    expect(outputs("merge_group", { merge_group: { base_sha: "0123456789012345678901234567890123456789" } })).toBe(everything);
    expect(outputs("merge_group")).toBe(everything);
  });
});
