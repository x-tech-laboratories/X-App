import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { compare_versions, format_notes, missing_releases, notes_of, parse_notes, publish_missing_releases, read_notes, read_release_points, release_points_of } from "../src/release_notes.ts";

describe("versions", () => {
  it("compares x.y.z numbers, not text", () => {
    expect(compare_versions("0.10.0", "0.9.0")).toBe(1);
    expect(compare_versions("v1.2.3", "1.2.3")).toBe(0);
    expect(compare_versions("1.2.3-rc.1", "1.2.4")).toBe(-1);
    expect(compare_versions("2", "1.9.9")).toBe(1);
  });
});

describe("notes from commits", () => {
  const commits = [
    { subject: "feat(table): range filters (#411)", body: "" },
    { subject: "feat(fold)!: chevrons in place of triangles (#405)", body: "Deprecated: FoldTriangle, use FoldIcon" },
    { subject: "fix: tags keep their order", body: "BREAKING CHANGE: tag ids are strings" },
    { subject: "refactor(sync): one engine", body: "" },
    { subject: "perf: faster lists", body: "" },
    { subject: "docs: words", body: "" },
    { subject: "Merge pull request #1", body: "" },
  ];

  it("groups Conventional Commits under Breaking, Deprecated, Added, Fixed and Changed", () => {
    expect(notes_of(commits)).toEqual({
      breaking: ["**fold:** chevrons in place of triangles (#405)", "tags keep their order: tag ids are strings"],
      deprecated: ["FoldTriangle, use FoldIcon"],
      added: ["**table:** range filters (#411)", "**fold:** chevrons in place of triangles (#405)"],
      fixed: ["tags keep their order"],
      changed: ["**sync:** one engine", "faster lists"],
    });
  });

  it("joins a footer's wrapped lines, up to a blank line or the next footer", () => {
    const body = "Intro.\n\nBREAKING CHANGE: an app's ci.yml needs pull-requests: read on its ci job,\nor the tree check reports it.\n\nDeprecated: old_one, use\nnew_one\nDeprecated: two, use three\nAssisted-by: Claude Code";
    expect(notes_of([{ subject: "feat(ci)!: queue title", body }])).toMatchObject({
      breaking: ["**ci:** queue title: an app's ci.yml needs pull-requests: read on its ci job, or the tree check reports it."],
      deprecated: ["old_one, use new_one", "two, use three"],
    });
  });

  it("writes Markdown that reads back the same, and says when nothing changed", () => {
    const notes = notes_of(commits);
    expect(format_notes(notes)).toContain("## Breaking\n\n- **fold:** chevrons in place of triangles (#405)\n");
    expect(parse_notes(format_notes(notes))).toEqual(notes);
    expect(format_notes(notes_of([]))).toBe("No user-facing changes.\n");
    expect(parse_notes("## Other\n\n- skipped\n* also skipped\n")).toEqual({ breaking: [], deprecated: [], added: [], fixed: [], changed: [] });
  });
});

describe("release points", () => {
  it("keeps the first commit of each rising version", () => {
    const history = [
      { sha: "a", version: "0.1.0" },
      { sha: "b", version: "0.1.0" },
      { sha: "c", version: null },
      { sha: "d", version: "0.2.0" },
      { sha: "e", version: "0.1.5" },
      { sha: "f", version: "0.3.0" },
    ];
    const points = release_points_of(history);
    expect(points).toEqual([
      { version: "0.1.0", sha: "a" },
      { version: "0.2.0", sha: "d" },
      { version: "0.3.0", sha: "f" },
    ]);
    expect(missing_releases(points, ["v0.2.0"], "0.1.0")).toEqual([{ version: "0.1.0", sha: "a" }, { version: "0.3.0", sha: "f" }]);
    expect(missing_releases(points, [], "0.2.0").map((point) => point.version)).toEqual(["0.2.0", "0.3.0"]);
  });

  it("reads them from git and publishes the missing ones through gh, the newest as latest", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-app-release-notes-"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Example User", "-c", "user.email=user@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    const commit = (version: string | null, message: string) => {
      if (version) writeFileSync(join(folder, "package.json"), JSON.stringify({ version }));
      else writeFileSync(join(folder, "a.ts"), message);
      git("add", ".");
      git("commit", "-q", "-m", message);
    };
    commit("0.1.0", "feat: start");
    commit(null, "fix: a bug");
    commit("0.2.0", "feat(table): sorting");
    writeFileSync(join(folder, "package.json"), "not json");
    git("commit", "-q", "-am", "chore: break the manifest");
    commit("0.3.0", "feat!: new shape");

    const points = await read_release_points(folder);
    expect(points.map((point) => point.version)).toEqual(["0.1.0", "0.2.0", "0.3.0"]);
    expect(await read_notes(folder, points[0]!.sha, points[1]!.sha)).toEqual({ breaking: [], deprecated: [], added: ["**table:** sorting"], fixed: ["a bug"], changed: [] });

    const bin = mkdtempSync(join(tmpdir(), "x-app-fake-gh-"));
    const calls = join(bin, "calls");
    // A stand-in gh: v0.1.0 is already released; each create is recorded with its notes.
    writeFileSync(join(bin, "gh"), `#!/bin/sh
if [ "$2" = "list" ]; then echo '[{"tagName":"v0.1.0"}]'; exit 0; fi
for argument; do case "$previous" in --notes-file) notes="$argument";; esac; previous="$argument"; done
echo "$* :: $(cat "$notes" | tr '\\n' ' ')" >> "${calls}"
`);
    chmodSync(join(bin, "gh"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      expect(await publish_missing_releases(folder, "x-tech-laboratories/X-App", "0.1.0")).toEqual(["0.2.0", "0.3.0"]);
      const made = readFileSync(calls, "utf8").trim().split("\n");
      expect(made[0]).toMatch(/^release create v0\.2\.0 .*--latest=false :: ## Added {2}- \*\*table:\*\* sorting {2}## Fixed {2}- a bug/);
      expect(made[1]).toMatch(/^release create v0\.3\.0 .*--latest :: ## Breaking/);
      writeFileSync(join(bin, "gh"), "#!/bin/sh\necho refused >&2\nexit 1\n");
      await expect(publish_missing_releases(folder, "x-tech-laboratories/X-App", "0.1.0")).rejects.toThrow("gh release failed: refused");
    } finally {
      process.env.PATH = path;
    }
  });
});
