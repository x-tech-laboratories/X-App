import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { create_check_registry } from "../src/change_checks.ts";
import { default_checks, format_results, options_from_manifest, run_check_command, title_of_event } from "../src/change_checks_cli.ts";
import { read_released_migrations, audit_folder, installed_licence, read_advisories, read_change, run_lint, read_changed_files, read_commits, repository_of_remote } from "../src/change_checks_git.ts";
import { app_tree, manifest as app_manifest, one_object } from "./helpers/app_tree.ts";

// A repository with one commit holding a.ts, a package.json and a vitest config.
function make_repository(): { folder: string; base: string; git: (...args: string[]) => string } {
  const folder = mkdtempSync(join(tmpdir(), "x-libs-change-checks-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Example User", "-c", "user.email=user@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: folder, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(folder, "a.ts"), "const a = 1;\nconst b = 2;\n");
  writeFileSync(join(folder, "package.json"), JSON.stringify({ dependencies: {} }));
  writeFileSync(join(folder, "vitest.config.ts"), "thresholds: { lines: 80 }");
  git("add", ".");
  git("commit", "-q", "-m", "chore: start");
  return { folder, base: git("rev-parse", "HEAD"), git };
}

function capture(): { write(text: string): void; text: () => string } {
  let written = "";
  return { write: (text) => void (written += text), text: () => written };
}

// ============================================================================
// Reading git
// ============================================================================

describe("reading a change from git", () => {
  it("lists the files committed since the base with the lines each added and its text after", async () => {
    const { folder, base, git } = make_repository();
    writeFileSync(join(folder, "a.ts"), "const a = 1;\nconsole.log(a);\n++ not a header\nconst b = 2;\n");
    writeFileSync(join(folder, "gone.ts"), "x\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat: log a\n\nAssisted-by: Claude Code");
    writeFileSync(join(folder, "untracked.ts"), "debugger;\n");

    expect(await read_changed_files(folder, base)).toEqual([
      { path: "a.ts", status: "modified", added: [{ line: 2, text: "console.log(a);" }, { line: 3, text: "++ not a header" }], text: "const a = 1;\nconsole.log(a);\n++ not a header\nconst b = 2;\n" },
      { path: "gone.ts", status: "added", added: [{ line: 1, text: "x" }], text: "x\n" },
    ]);
    expect(await read_commits(folder, base)).toEqual([{ sha: git("rev-parse", "HEAD"), author: "Example User", message: "feat: log a\n\nAssisted-by: Claude Code" }]);
  });

  it("leaves out what the base changed after the branch left it", async () => {
    const { folder, base, git } = make_repository();
    git("checkout", "-q", "-b", "feature");
    writeFileSync(join(folder, "b.ts"), "const c = 3;\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat: c");
    git("checkout", "-q", "main");
    writeFileSync(join(folder, "a.ts"), "const a = 1;\n// a comment\n// over two lines\nconst b = 2;\n");
    git("commit", "-q", "-am", "feat: comment a");
    const moved = git("rev-parse", "HEAD");
    git("checkout", "-q", "feature");

    expect((await read_changed_files(folder, moved)).map(({ path }) => path)).toEqual(["b.ts"]);
    expect(base).not.toBe(moved);
  });

  it("counts uncommitted and untracked files in a working tree, and deleted files without text", async () => {
    const { folder, base, git } = make_repository();
    git("rm", "-q", "a.ts");
    mkdirSync(join(folder, "tests"));
    writeFileSync(join(folder, "tests", "a.test.ts"), "it('a', () => {});\n");

    expect(await read_changed_files(folder, base, true)).toEqual([
      { path: "a.ts", status: "deleted", added: [] },
      { path: "tests/a.test.ts", status: "added", added: [{ line: 1, text: "it('a', () => {});" }, { line: 2, text: "" }], text: "it('a', () => {});\n" },
    ]);
  });

  it("reads package.json, the vitest config and the licences of new dependencies", async () => {
    const { folder, base, git } = make_repository();
    writeFileSync(join(folder, "package.json"), JSON.stringify({ dependencies: { yaml: "^2", bare: "1", missing: "1" } }));
    for (const [name, manifest] of [["yaml", { license: "ISC" }], ["bare", { license: { type: "MIT" } }]] as const) {
      mkdirSync(join(folder, "node_modules", name), { recursive: true });
      writeFileSync(join(folder, "node_modules", name, "package.json"), JSON.stringify(manifest));
    }
    writeFileSync(join(folder, ".gitignore"), "node_modules\n");
    git("add", ".");
    git("commit", "-q", "-m", "build: add yaml");
    git("remote", "add", "origin", "git@github.com:x-tech-laboratories/X-Example.git");

    const change = await read_change(folder, base);
    expect(change.repository).toBe("x-tech-laboratories/X-Example");
    expect(change.licences).toEqual({ yaml: "ISC", bare: "MIT", missing: null });
    expect(change.vitest_config).toEqual({ before: "thresholds: { lines: 80 }", after: "thresholds: { lines: 80 }" });
    expect(change.package_json.before).toBe(JSON.stringify({ dependencies: {} }));
    expect((await read_change(folder, base, { repository: "someone/else", working_tree: true })).repository).toBe("someone/else");
    expect((await read_change(folder, "HEAD~1")).base).toBe(base);
    writeFileSync(join(folder, "node_modules", "bare", "package.json"), "{}");
    expect(installed_licence(folder, "bare")).toBeNull();
  });

  it("reads the vitest config from config/ first, comparing it with the root one it moved from", async () => {
    const { folder, base, git } = make_repository();
    mkdirSync(join(folder, "config"));
    git("mv", "vitest.config.ts", "config/vitest.config.ts");
    writeFileSync(join(folder, "config", "vitest.config.ts"), "thresholds: { lines: 70 }");
    git("add", ".");
    git("commit", "-q", "-m", "build: move the vitest config");
    expect((await read_change(folder, base)).vitest_config).toEqual({ before: "thresholds: { lines: 80 }", after: "thresholds: { lines: 70 }" });
    git("rm", "-q", "config/vitest.config.ts");
    git("commit", "-q", "-m", "build: drop the vitest config");
    expect((await read_change(folder, base)).vitest_config).toEqual({ before: "thresholds: { lines: 80 }", after: null });
  });

  it("reads the advisories before and after from npm audit, the base's workspaces included", async () => {
    const { folder, base, git } = make_repository();
    const bin = mkdtempSync(join(tmpdir(), "x-libs-fake-npm-"));
    // A stand-in npm: its report names ws when the lockfile mentions it, the workspace when it is there, and nothing for --omit=dev.
    writeFileSync(join(bin, "npm"), `#!/bin/sh
case "$*" in *--omit=dev*) echo '{"vulnerabilities":{}}'; exit 0;; esac
if grep -q ws package-lock.json; then echo '{"vulnerabilities":{"ws":{"via":[{"source":1,"name":"ws","title":"ws is weak","url":"GHSA-1","severity":"high"}]}}}'; exit 1; fi
if [ -f packages/agent/package.json ]; then echo '{"vulnerabilities":{}}'; exit 0; fi
echo '{"error":{"summary":"no workspace"}}'; exit 1
`);
    chmodSync(join(bin, "npm"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      mkdirSync(join(folder, "packages", "agent"), { recursive: true });
      writeFileSync(join(folder, "packages", "agent", "package.json"), "{}");
      writeFileSync(join(folder, "package.json"), JSON.stringify({ workspaces: ["packages/agent", "plugins/*"] }));
      writeFileSync(join(folder, "package-lock.json"), "{}");
      git("add", ".");
      git("commit", "-q", "-m", "build: lock");
      const locked = git("rev-parse", "HEAD");
      writeFileSync(join(folder, "package-lock.json"), '{"ws":1}');
      git("add", ".");
      git("commit", "-q", "-m", "build: add ws");

      expect(await read_advisories(folder, locked)).toEqual({ before: [], after: [{ package: "ws", id: "GHSA-1", title: "ws is weak", severity: "high" }], shipped: [] });
      expect((await read_advisories(folder, base)).before).toBeNull();
      const change = await read_change(folder, locked);
      expect((await change.advisories!()).after).toHaveLength(1);
      git("rm", "-q", "packages/agent/package.json");
      writeFileSync(join(folder, "package-lock.json"), "{}");
      await expect(audit_folder(folder)).rejects.toThrow("npm audit failed: no workspace");
      writeFileSync(join(bin, "npm"), "#!/bin/sh\necho oops >&2\nexit 1\n");
      await expect(audit_folder(folder)).rejects.toThrow("npm audit gave no report: oops");
    } finally {
      process.env.PATH = path;
    }
  });

  it("runs the repository's oxlint, reads the baseline before and after, and writes a new one", async () => {
    const { folder, base, git } = make_repository();
    const bin = join(folder, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(folder, ".gitignore"), "node_modules\n");
    // A stand-in oxlint reporting one warning and one error.
    writeFileSync(join(bin, "oxlint"), `#!/bin/sh
echo '{"diagnostics":[{"code":"eslint(no-console)","filename":"a.ts","severity":"warning","labels":[{"span":{"line":2}}]},{"code":"eslint(no-eval)","filename":"a.ts","severity":"error","labels":[{"span":{"line":3}}]},{}]}'
exit 1
`);
    chmodSync(join(bin, "oxlint"), 0o755);
    expect(await run_lint(folder)).toEqual([
      { rule: "eslint(no-console)", file: "a.ts", line: 2, severity: "warning" },
      { rule: "eslint(no-eval)", file: "a.ts", line: 3, severity: "error" },
      { rule: "unknown", file: "", line: 0, severity: "warning" },
    ]);
    const out = capture();
    expect(await run_check_command(["--write-baseline"], { cwd: folder, env: {}, out, err: capture() })).toBe(0);
    expect(out.text()).toBe("Wrote config/conformance-baseline.json; 1 lint error must still be fixed, since no baseline excuses one\n");
    git("add", ".");
    git("commit", "-q", "-m", "chore: baseline");
    const change = await read_change(folder, base);
    expect(change.lint_baseline!.before).toBeNull();
    expect(JSON.parse(change.lint_baseline!.after!)).toMatchObject({ lint: { "eslint(no-console)": { "a.ts": 1 }, unknown: { "": 1 } }, tree: { "code/esm-only": { "package.json": 1 } } });
    expect((await change.tree!()).map((each) => each.rule)).toContain("code/licence");
    expect((await change.lint!()).length).toBe(3);
    writeFileSync(join(bin, "oxlint"), "#!/bin/sh\necho broken >&2\nexit 2\n");
    await expect(run_lint(folder)).rejects.toThrow("oxlint gave no report: broken");
    const err = capture();
    expect(await run_check_command(["--write-baseline"], { cwd: folder, env: {}, out: capture(), err })).toBe(2);
    expect(err.text()).toContain("oxlint gave no report");
  });

  it("holds an app that is one object to its coverage floor and, without a baseline, to an empty one", async () => {
    const { folder, git } = make_repository();
    const lay_out = (floor: number | undefined, files: Record<string, string | null> = {}) => {
      const tree = app_tree({ ...one_object, "package.json": JSON.stringify({ ...app_manifest, "x-app-check": { coverage_floor: floor } }), ".gitignore": "node_modules\n", ...files });
      for (const path of tree.paths) {
        mkdirSync(dirname(join(folder, path)), { recursive: true });
        writeFileSync(join(folder, path), tree.read(path)!);
      }
      git("add", ".");
      git("commit", "-q", "-m", "feat: a step");
      return git("rev-parse", "HEAD");
    };
    const check = async (base: string, ...checks: string[]) => {
      const out = capture();
      const exit_code = await run_check_command(["--base", base, ...checks], { cwd: folder, env: {}, out, err: capture() });
      return { exit_code, text: out.text() };
    };
    mkdirSync(join(folder, "node_modules/.bin"), { recursive: true });
    writeFileSync(join(folder, "node_modules/.bin/oxlint"), "#!/bin/sh\necho '{\"diagnostics\":[]}'\n");
    chmodSync(join(folder, "node_modules/.bin/oxlint"), 0o755);

    const earlier = git("rev-parse", "HEAD");
    git("rm", "-q", "vitest.config.ts");
    const first = lay_out(90);
    expect((await read_change(folder, earlier)).one_object).toEqual({ before: false, after: true });
    expect((await read_change(folder, first, { working_tree: true })).one_object).toEqual({ before: true, after: true });
    const out = capture();
    expect(await run_check_command(["--write-baseline"], { cwd: folder, env: {}, out, err: capture() })).toBe(0);
    expect(out.text()).toContain("Nothing was found");
    expect(existsSync(join(folder, "config/conformance-baseline.json"))).toBe(false);
    expect((await check(earlier, "coverage", "lint", "tree")).exit_code).toBe(0);

    lay_out(80, { "src/app.css": ".page { color: #222; }\n" });
    const lowered = await check(first, "coverage", "tree");
    expect(lowered.exit_code).toBe(1);
    expect(lowered.text).toContain("the lines floor went from 90 to 80");
    expect(lowered.text).toContain("src/app.css has 1 style/tokens-only finding where the baseline allows 0");

    lay_out(undefined);
    expect((await check(earlier, "coverage")).text).toContain("the vitest config was deleted; move its floor to coverage_floor");
  });

  it("reads the repository from a GitHub remote over ssh or https", () => {
    expect(repository_of_remote("git@github.com:x-tech-laboratories/X-Dev.git")).toBe("x-tech-laboratories/X-Dev");
    expect(repository_of_remote("https://github.com/x-tech-laboratories/X-Dev\n")).toBe("x-tech-laboratories/X-Dev");
    expect(repository_of_remote("https://example.com/a/b")).toBe("");
  });

  it("says why when git refuses", async () => {
    const { folder } = make_repository();
    await expect(read_commits(folder, "no-such-ref")).rejects.toThrow(/git log failed/);
  });
});

// ============================================================================
// The command
// ============================================================================

describe("released migrations", () => {
  it("lists the migrations of the last release tag before the base, and names a renamed file's old path", async () => {
    const { folder, base, git } = make_repository();
    expect(await read_released_migrations(folder, base)).toBeNull();
    const migration = "src/shared/notes/migrations/20260101_start/migration.sql";
    mkdirSync(join(folder, "src/shared/notes/migrations/20260101_start"), { recursive: true });
    writeFileSync(join(folder, migration), "CREATE TABLE notes (id);\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat: notes");
    git("tag", "v1.0.0");
    writeFileSync(join(folder, "later.sql"), "x\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat: later");
    expect(await read_released_migrations(folder, "HEAD")).toEqual({ tag: "v1.0.0", paths: [migration] });

    const tagged = git("rev-parse", "HEAD");
    git("mv", "a.ts", "b.ts");
    git("commit", "-q", "-m", "refactor: rename a");
    expect((await read_changed_files(folder, tagged)).map(({ path, status, from }) => ({ path, status, from }))).toEqual([{ path: "b.ts", status: "renamed", from: "a.ts" }]);
  });
});

describe("x-app-check", () => {
  async function run(args: string[], folder: string, env: Record<string, string> = {}) {
    const out = capture();
    const err = capture();
    const code = await run_check_command(args, { cwd: folder, env, out, err });
    return { code, out: out.text(), err: err.text() };
  }

  it("fails on a failed check and prints each finding on its own line", async () => {
    const { folder, base, git } = make_repository();
    writeFileSync(join(folder, "b.ts"), "console.log(1);\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat: b\n\nAssisted-by: Claude Code");

    const result = await run(["--base", base], folder, { GITHUB_REPOSITORY: "x-tech-laboratories/X-Example" });
    expect(result.code).toBe(1);
    expect(result.out).toContain("✗ leftovers: failed\n    b.ts:1 logs to the console\n");
    expect(result.out).toContain("✓ commits: passed");
    expect(result.out.split("\n").filter((line) => /^\S /.test(line)).length).toBe(default_checks.length);
  });

  it("reads the pull request's title from --title or the GitHub event", async () => {
    const { folder, base, git } = make_repository();
    writeFileSync(join(folder, "b.ts"), "const b = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat: b\n\nAssisted-by: Claude Code");
    const event = join(folder, "..", `event-${Date.now()}.json`);
    writeFileSync(event, JSON.stringify({ pull_request: { title: "Add b" } }));
    expect(title_of_event(event)).toBe("Add b");
    expect(title_of_event(undefined)).toBeUndefined();

    expect((await run(["--base", base, "title"], folder, { GITHUB_EVENT_PATH: event })).out).toContain('✗ title: failed\n    "Add b" is not a Conventional Commit');
    expect((await run(["--base", base, "--title", "feat: b", "title"], folder, { GITHUB_EVENT_PATH: event })).code).toBe(0);
    expect((await run(["--base", base, "title"], folder)).out).toContain("- title: skipped");
  });

  it("checks a title given with --title and no GitHub event, as the merge queue does, never printing a secret in it", async () => {
    const { folder, base, git } = make_repository();
    writeFileSync(join(folder, "b.ts"), "const b = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat: b\n\nAssisted-by: Claude Code");
    const token = `ghp_${"a".repeat(36)}`;

    const result = await run(["--base", base, `--title=feat: add ${token}`, "title"], folder);

    expect(result.code).toBe(1);
    expect(result.out).toContain("the title holds a GitHub token");
    expect(result.out).not.toContain(token);
    expect((await run(["--base", base, "--title=-x", "title"], folder)).out).toContain('"-x" is not a Conventional Commit');
  });

  it("prints one JSON object with --json", async () => {
    const { folder, base, git } = make_repository();
    writeFileSync(join(folder, "b.ts"), "debugger;\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat: b\n\nAssisted-by: Claude Code");

    const result = await run(["--base", base, "--repository", "x-tech-laboratories/X-Example", "--json", "commits", "leftovers"], folder);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out)).toEqual({
      base,
      repository: "x-tech-laboratories/X-Example",
      results: [
        { gate: "commits", outcome: "passed", findings: [] },
        { gate: "leftovers", outcome: "failed", findings: ["b.ts:1 stops in the debugger"] },
      ],
    });
  });

  it("passes when only the named checks pass, and reads settings from package.json at the base", async () => {
    const { folder, base, git } = make_repository();
    writeFileSync(join(folder, "package.json"), JSON.stringify({ "x-app-check": { commit_trailer: "Signed-off-by", trailer_organisations: ["acme"] } }));
    git("add", ".");
    git("commit", "-q", "-m", "chore: settings\n\nSigned-off-by: Example User");
    const settled = git("rev-parse", "HEAD");
    writeFileSync(join(folder, "c.ts"), "const c = 3;\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat: c\n\nSigned-off-by: Example User");

    expect((await run(["--base", settled, "--repository", "acme/tool", "commits", "leftovers"], folder)).code).toBe(0);
    expect((await run(["--base", base, "--repository", "x-tech-laboratories/tool", "commits"], folder)).out).toContain("has no Assisted-by trailer");
  });

  it("adds the checks given with --also to the named or default ones, each run once", async () => {
    const { folder, base, git } = make_repository();
    writeFileSync(join(folder, "e.ts"), `const e = { hint: "${"x".repeat(200)}" };\n`);
    git("add", ".");
    git("commit", "-q", "-m", "feat: e\n\nAssisted-by: Claude Code");

    const named = await run(["--base", base, "--repository", "x-tech-laboratories/X-Example", "--also", "descriptions", "--also", "commits", "commits"], folder);
    expect(named.code).toBe(0);
    expect(named.out).toBe("✓ commits: passed\n! descriptions: warning\n    e.ts:1 has a description 200 characters long, over 150\n");
    const defaults = await run(["--base", base, "--repository", "x-tech-laboratories/X-Example", "--also", "descriptions"], folder);
    expect(defaults.out.split("\n").filter((line) => /^\S /.test(line)).length).toBe(default_checks.length + 1);
    expect((await run(["--also", "vibes"], folder)).err).toContain("no check called vibes");
  });

  it("refuses unknown checks and options, explains itself and reports a bad base", async () => {
    const { folder } = make_repository();
    expect((await run(["vibes"], folder)).err).toContain("no check called vibes");
    expect((await run(["--nope"], folder)).code).toBe(2);
    expect((await run(["--help"], folder)).out).toContain("Usage: x-app-check");
    const missing_base = await run(["--base", "no-such-ref"], folder);
    expect(missing_base.code).toBe(2);
    expect(missing_base.err).toContain("x-app-check:");
  });

  it("runs an app's own registry", async () => {
    const { folder, base } = make_repository();
    const registry = create_check_registry();
    registry.add("firmware", () => ({ gate: "firmware", outcome: "warning", findings: ["the build is large"] }));
    const out = capture();
    const code = await run_check_command(["--base", base, "firmware"], { cwd: folder, env: {}, out, err: capture(), registry });
    expect(code).toBe(0);
    expect(out.text()).toBe("! firmware: warning\n    the build is large\n");
  });

  it("runs an app's own default checks under its own name, handing them the base it worked out", async () => {
    const { folder, base, git } = make_repository();
    git("update-ref", "refs/remotes/origin/main", base);
    writeFileSync(join(folder, "d.ts"), "const d = 4;\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat: d");
    const registry = create_check_registry();
    const seen: (string | undefined)[] = [];
    registry.add("size", (change) => {
      seen.push(change.base);
      return { gate: "size", outcome: "passed", findings: [] };
    });
    const context = { cwd: folder, env: {}, err: capture(), registry, default_checks: ["size"], command_name: "x-dev-check" };
    const out = capture();

    expect(await run_check_command([], { ...context, out })).toBe(0);
    expect(seen).toEqual([base]);
    expect(out.text()).toBe("✓ size: passed\n");
    const help = capture();
    await run_check_command(["--help"], { ...context, out: help });
    expect(help.text()).toContain("Usage: x-dev-check");
    expect(help.text()).toContain("it runs: size.");
    await run_check_command(["vibes"], { ...context, out: capture() });
    expect(context.err.text()).toMatch(/^x-dev-check: no check called vibes/);
  });

  it("keeps only known settings of the right kind", () => {
    expect(options_from_manifest(null)).toEqual({});
    expect(options_from_manifest("{}")).toEqual({});
    expect(options_from_manifest(JSON.stringify({ "x-app-check": { commit_trailer: null, ai_mention: "robot", allowed_licences: ["MIT"], wrapped_libraries: [1], other: true } }))).toEqual({ commit_trailer: null, ai_mention: /robot/i, allowed_licences: ["MIT"] });
    expect(options_from_manifest(JSON.stringify({ "x-app-check": { ai_mention: null } }))).toEqual({ ai_mention: null });
  });

  it("marks each outcome", () => {
    expect(format_results([{ gate: "a", outcome: "skipped", findings: ["why"] }])).toBe("- a: skipped\n    why");
  });

  it("runs as a program", () => {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "..", "src", "change_checks_cli.ts"), "--help"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Checks: commits, secrets");
  });
});
