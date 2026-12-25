import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../.github/actions/app-release/release_notes.sh", import.meta.url));

// A repository with one commit per message given, returning the first commit's sha.
function repository_with(messages: string[]): { folder: string; first: string } {
  const folder = mkdtempSync(join(tmpdir(), "x-app-release-notes-sh-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Example User", "-c", "user.email=user@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  messages.forEach((message, index) => {
    writeFileSync(join(folder, "file.txt"), String(index));
    git("add", ".");
    git("commit", "-q", "-m", message);
  });
  return { folder, first: git("rev-list", "--max-parents=0", "HEAD") };
}

const notes = (folder: string, from: string) => execFileSync("bash", [script, from, "HEAD"], { cwd: folder, encoding: "utf8" });

describe("an app's release notes", () => {
  it("groups the commits since the last release, newest first, as X-App's releases do, footers included", () => {
    const { folder, first } = repository_with([
      "chore: start",
      "feat(table): sorting",
      "feat(fold)!: chevrons\n\nDeprecated: FoldTriangle, use FoldIcon",
      "fix: tags keep their order\n\nBREAKING CHANGE: tag ids are strings",
      "refactor(sync): one engine",
      "docs: words",
    ]);
    expect(notes(folder, first)).toBe(
      [
        "## Breaking\n\n- tags keep their order: tag ids are strings\n- **fold:** chevrons\n",
        "## Deprecated\n\n- FoldTriangle, use FoldIcon\n",
        "## Added\n\n- **fold:** chevrons\n- **table:** sorting\n",
        "## Fixed\n\n- tags keep their order\n",
        "## Changed\n\n- **sync:** one engine\n",
      ].join("\n") + "\n",
    );
  });

  it("joins a footer's wrapped lines", () => {
    const { folder, first } = repository_with([
      "chore: start",
      "feat(ci)!: queue title\n\nBREAKING CHANGE: an app's ci job needs\na pull request permission too.\n\nDeprecated: old_one, use\nnew_one\nAssisted-by: Claude Code",
    ]);
    const text = notes(folder, first);
    expect(text).toContain("- **ci:** queue title: an app's ci job needs a pull request permission too.\n");
    expect(text).toContain("## Deprecated\n\n- old_one, use new_one\n");
  });

  it("says so when nothing users see changed", () => {
    const { folder, first } = repository_with(["chore: start", "docs: words", "ci: a job"]);
    expect(notes(folder, first)).toBe("No user-facing changes.\n");
  });

  it("links an Android app to Obtainium through the redirect page", () => {
    const obtainium = fileURLToPath(new URL("../.github/actions/app-release/obtainium_notes.sh", import.meta.url));
    const text = execFileSync("bash", [obtainium, "example/app"], { encoding: "utf8" });
    expect(text).toMatch(/^## Android\n/);
    expect(text).toContain("[Add it to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/example/app)");
  });
});
