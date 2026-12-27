import { describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";

import {
  advisories_of,
  check_advisories,
  brings_rules,
  check_lint,
  count_lint,
  format_lint_baseline,
  parse_lint_baseline,
  x_tech_options,
  check_comments,
  check_commits,
  check_descriptions,
  descriptions_in,
  description_max_length,
  check_coverage,
  check_dependencies,
  check_leftovers,
  check_migrations,
  check_secrets,
  check_tests,
  check_title,
  check_x_app,
  code_only,
  create_check_registry,
  is_wrapping_repository,
  licence_allowed,
  needs_trailer,
  overview_lines,
  new_dependencies,
  read_thresholds,
  secret_kind,
  type Change,
  type ChangedFile,
} from "../src/change_checks.ts";

function changed(path: string, lines: string[], status: ChangedFile["status"] = "modified", first_line = 1): ChangedFile {
  return { path, status, added: lines.map((text, index) => ({ line: first_line + index, text })) };
}

function change_of(parts: Partial<Change> = {}): Change {
  return { repository: "", files: [], commits: [], package_json: { before: null, after: null }, vitest_config: { before: null, after: null }, licences: {}, ...parts };
}

// Made from pieces so no whole key or token sits in this file.
const token = ["gh", "p_", "x".repeat(36)].join("");
const key_header = ["-----BEGIN", "OPENSSH", "PRIVATE", "KEY-----"].join(" ");

// ============================================================================
// Commits
// ============================================================================

describe("the commits check", () => {
  const good = { sha: "a".repeat(40), message: "feat(board): add swimlanes\n\nAssisted-by: Claude Code" };

  it("wants Conventional Commits, the trailer where it is needed and no AI mention elsewhere", () => {
    expect(check_commits([good], true).outcome).toBe("passed");
    expect(check_commits([{ sha: "b".repeat(40), message: "Added swimlanes" }], true).findings).toEqual(['bbbbbbb "Added swimlanes" is not a Conventional Commit', "bbbbbbb has no Assisted-by trailer"]);
    expect(check_commits([good], false).findings).toEqual(["aaaaaaa has an Assisted-by trailer, which only x-tech-laboratories repositories carry"]);
    expect(check_commits([{ sha: "c".repeat(40), message: "fix: lanes\n\nCo-Authored-By: Claude" }], false).findings).toEqual(["ccccccc mentions AI outside the trailer"]);
  });

  it("asks no trailer of a bot's commits, and reads CLAUDE.md as a file name", () => {
    const bump = { sha: "f".repeat(40), author: "dependabot[bot]", message: "build(deps): bump yaml from 2.8.0 to 2.9.1\n\nSigned-off-by: dependabot[bot] <support@github.com>" };
    expect(check_commits([bump], true).outcome).toBe("passed");
    expect(check_commits([{ ...bump, author: "Example User" }], true).findings).toEqual(["fffffff has no Assisted-by trailer"]);
    expect(check_commits([{ ...good, message: "fix: restore CLAUDE.md as a link to AGENTS.md\n\nAssisted-by: Claude Code" }], true).outcome).toBe("passed");
    expect(check_commits([{ ...good, message: "fix: lanes\n\nAssisted-by: Claude Code\nCo-authored-by: Claude <noreply@anthropic.com>" }], true).findings).toEqual(["aaaaaaa mentions AI outside the trailer"]);
  });

  it("names a commit whose subject holds a secret by its sha alone, never repeating the subject", () => {
    const result = check_commits([{ sha: "9".repeat(40), message: `rotated ${token}` }], false);
    expect(result.findings).toEqual(["9999999's subject is not a Conventional Commit"]);
    expect(result.findings.join("\n")).not.toContain(token);
  });

  it("takes another trailer and organisation, or no rules at all", () => {
    const options = { commit_trailer: "Signed-off-by", trailer_organisations: ["acme"], ai_mention: null };
    expect(needs_trailer("Acme/tool", options)).toBe(true);
    expect(needs_trailer("x-tech-laboratories/X-App")).toBe(true);
    expect(needs_trailer("someone/else")).toBe(false);
    expect(check_commits([{ sha: "d".repeat(40), message: "fix: a\n\nSigned-off-by: Example User" }], true, options).outcome).toBe("passed");
    expect(check_commits([{ sha: "e".repeat(40), message: "fix: by Claude" }], false, { commit_trailer: null, ai_mention: null }).outcome).toBe("passed");
    expect(needs_trailer("x-tech-laboratories/X-App", { commit_trailer: null })).toBe(false);
  });
});

// ============================================================================
// Secrets
// ============================================================================

describe("the secrets check", () => {
  it("finds keys and tokens in added lines, environment files, commit messages and other texts", () => {
    const files = [changed("src/a.ts", [`const token = "${token}";`]), changed(".env", ["NAME=value"], "added"), changed(".env.example", ["NAME="], "added")];
    const commits = [{ sha: "f".repeat(40), message: `fix: rotate ${token}` }];
    expect(check_secrets(files, [{ name: "report", text: key_header }], commits).findings).toEqual([
      "src/a.ts:1 holds a GitHub token",
      ".env is an environment file, which keeps secrets",
      "fffffff's message holds a GitHub token",
      "the report holds a private key",
    ]);
    expect(check_secrets([changed("src/a.ts", ['const label = "Password";'])]).outcome).toBe("passed");
  });

  it("names only the kind of secret, never its value", () => {
    const result = check_secrets([changed("src/a.ts", [`const token = "${token}";`])]);
    expect(result.findings.join("\n")).not.toContain(token);
    expect(secret_kind(["AKIA", "A".repeat(16)].join(""))).toBe("an AWS key");
    expect(secret_kind("nothing here")).toBeNull();
  });
});

// ============================================================================
// Leftovers and comments
// ============================================================================

describe("the leftovers check", () => {
  it("finds debug output, commented-out code and TODOs without an issue in code", () => {
    const files = [changed("src/a.ts", ["console.log(lanes);", "// const old = 1;", "// TODO tidy this", "// TODO tidy this, #12", "debugger;"]), changed("README.md", ["console.log in docs is fine"]), changed("tests/fixtures/a.ts", ["debugger;"])];
    expect(check_leftovers(files).findings).toEqual(["src/a.ts:1 logs to the console", "src/a.ts:2 leaves code commented out", "src/a.ts:3 leaves a TODO without an issue", "src/a.ts:5 stops in the debugger"]);
  });
});

describe("code without its strings", () => {
  it("blanks strings and regular expressions, so checks read only the code around them", () => {
    expect(code_only('const pattern = /\\bdebugger\\b/; log("TODO later");')).toBe('const pattern = /./; log("");');
    expect(code_only("const half = total / 2 / count;")).toBe("const half = total / 2 / count;");
    expect(check_leftovers([changed("src/a.ts", ['[/\\bdebugger\\b/, "stops in the debugger"],', 'const note = "TODO";'])]).outcome).toBe("passed");
  });

  it("blanks a class holding a slash, and reads a line of many [] in linear time", () => {
    expect(code_only("const ok = /[/]x/.test(path);")).toBe("const ok = /./.test(path);");
    const started = performance.now();
    expect(code_only(`x = /${"[]".repeat(40)}`)).toBe(`x = /${"[]".repeat(40)}`);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("the comments check", () => {
  it("lets a file's overview start after a #! line, even one the change left alone", () => {
    expect(check_comments([changed("src/cli.ts", ["#!/usr/bin/env node", "// The overview,", "// at length."])]).outcome).toBe("passed");
    expect(check_comments([{ ...changed("src/cli.ts", ["// The overview,", "// at length."], "modified", 2), text: "#!/usr/bin/env node\n// The overview,\n// at length.\n" }]).outcome).toBe("passed");
  });

  it("finds the opening comment in the file's text, so an edit inside a long overview passes", () => {
    const text = "// One,\n// two,\n// three,\n// four.\n\n// Two lines\n// in a row.\nconst a = 1;\n";
    const edited = { ...changed("src/a.ts", ["// three,", "// four.", "", "// Two lines", "// in a row."], "modified", 3), text };
    expect(check_comments([edited]).findings).toEqual(["src/a.ts:6 has a comment 2 lines long"]);
    expect(overview_lines(edited)).toEqual({ first: 1, last: 4 });
    expect(overview_lines({ ...changed("src/a.ts", ["const a = 1;"]), text: "const a = 1;\n" })).toEqual({ first: 1, last: 0 });
  });

  it("fails a comment of more than one line, but not banners, the file's opening comment or separate one-liners", () => {
    const file = changed("src/a.ts", ["// The file's overview,", "// which may run long.", "", "// ── Lanes ──────", "// One line.", "const a = 1;", "// Two lines", "// in a row.", "/* a block"]);
    expect(check_comments([file, changed("docs/a.md", ["# One", "# Two"])]).findings).toEqual(["src/a.ts:7 has a comment 2 lines long", "src/a.ts:9 opens a block comment"]);
  });
});

// ============================================================================
// Descriptions
// ============================================================================

describe("the descriptions check", () => {
  const long = "x".repeat(description_max_length + 1);
  const fits = "x".repeat(description_max_length);

  it("finds descriptions as a hint property or attribute and as the third argument of shown()", () => {
    const text = [`const a = { hint: "${fits}" };`, `<SettingRow label="A" hint='${long}'>`, "shown(", `  'Clear My Day',`, "  { kind: 'switch' },", `  "It\\'s short."`, ")"].join("\n");
    expect(descriptions_in(text)).toEqual([
      { line: 1, length: description_max_length },
      { line: 2, length: description_max_length + 1 },
      { line: 6, length: 11 },
    ]);
  });

  it("warns on a description the change writes longer than the length, and leaves lines it did not add alone", () => {
    const text = `const a = { hint: "${long}" };\nconst b = { hint: "${long}" };\nconst c = { hint: "${fits}" };\n`;
    const result = check_descriptions([{ ...changed("src/settings.ts", [`const b = { hint: "${long}" };`, `const c = { hint: "${fits}" };`], "modified", 2), text }]);
    expect(result).toEqual({ gate: "descriptions", outcome: "warning", findings: [`src/settings.ts:2 has a description ${description_max_length + 1} characters long, over ${description_max_length}`] });
  });

  it("is a named check that is not among the default ones", async () => {
    const text = `const a = { hint: "${long}" };\n`;
    const results = await create_check_registry().run(["descriptions"], change_of({ files: [{ ...changed("src/a.ts", [`const a = { hint: "${long}" };`]), text }] }));
    expect(results[0]!.outcome).toBe("warning");
    const { default_checks } = await import("../src/change_checks_cli.ts");
    expect(default_checks).not.toContain("descriptions");
  });
});

// ============================================================================
// X-App, coverage and dependencies
// ============================================================================

describe("the x-app check", () => {
  it("knows the libraries X-App's SQLite, MCP, sign-in, mail, key and emoji modules wrap", () => {
    const sources = ["@sqlite.org/sqlite-wasm", "@modelcontextprotocol/server", "@fastify/session", "nodemailer", "sshpk", "emojibase", "emojibase-data/en/data.json"];
    const files = [changed("src/a.ts", sources.map((source) => `import x from "${source}";`)), changed("src/b.ts", ['import cors from "@fastify/cors";', 'import semver from "semver";'])];
    expect(check_x_app(files, false).findings).toHaveLength(sources.length);
  });

  it("fails an app's import of a library X-App wraps, but not X-App's own", () => {
    const files = [changed("src/a.ts", ['import { eq } from "drizzle-orm";', 'import { Editor } from "@tiptap/react";', 'import { x } from "@x-tech-laboratories/x-app/drizzle";', 'const m = await import("marked/lib");'])];
    expect(check_x_app(files, false).findings).toEqual([
      "src/a.ts:1 imports drizzle-orm, which X-App wraps; import it from X-App",
      "src/a.ts:2 imports @tiptap/react, which X-App wraps; import it from X-App",
      "src/a.ts:4 imports marked/lib, which X-App wraps; import it from X-App",
    ]);
    expect(check_x_app(files, true).outcome).toBe("passed");
    expect(check_x_app(files, false, { wrapped_libraries: ["left-pad"] }).outcome).toBe("passed");
  });

  it("knows the wrapping repository whatever its case", () => {
    expect(is_wrapping_repository("X-Tech-Laboratories/x-app")).toBe(true);
    expect(is_wrapping_repository("someone/X-App")).toBe(false);
  });
});

describe("the coverage check", () => {
  const config = (lines: number, exclude = "") => `coverage: { ${exclude}thresholds: { lines: ${lines}, statements: 50, functions: 50, branches: 50 } }`;

  it("reads the floor and fails one lowered or code newly left out", () => {
    expect(read_thresholds(config(60))).toEqual({ lines: 60, statements: 50, functions: 50, branches: 50 });
    expect(check_coverage(config(60), config(65)).outcome).toBe("passed");
    expect(check_coverage(config(60), config(55)).findings).toEqual(["the lines floor went from 60 to 55"]);
    expect(check_coverage(config(60), "coverage: {}").findings).toContain("the lines floor went from 60 to nothing");
    expect(check_coverage(config(60), config(60, 'exclude: ["src/daemon/**"], ')).findings).toEqual(['"src/daemon/**" was newly left out of coverage']);
    expect(check_coverage(config(60), null).findings).toEqual(["the vitest config was deleted"]);
    expect(check_coverage(null, config(60)).outcome).toBe("passed");
    expect(check_coverage(null, null).outcome).toBe("skipped");
  });

  it("holds the floor in package.json where there is no vitest config, and across a move from one to the other", () => {
    const floor = (coverage_floor?: unknown) => JSON.stringify({ "x-app-check": { coverage_floor } });
    const moved = (before: string | null, after: string | null, old_config: string | null = null, new_config: string | null = null) => check_coverage(old_config, new_config, { before, after });

    expect(moved(floor(60), floor(61)).outcome).toBe("passed");
    expect(moved(floor(60), floor({ lines: 60, statements: 60, functions: 60, branches: 55 })).findings).toEqual(["the branches floor went from 60 to 55"]);
    expect(moved(floor(60), floor()).findings).toEqual(["coverage_floor was taken out of package.json"]);
    expect(moved(floor(), floor(50), config(60)).findings).toEqual(["the lines floor went from 60 to 50"]);
    expect(moved(floor(), floor(60), config(60)).outcome).toBe("passed");
    expect(moved(floor(70), floor(70), null, config(60)).outcome).toBe("failed");
    expect(moved(floor(), floor(0)).outcome).toBe("passed");
    expect(() => moved(floor(60), floor("60"))).toThrow("must be a percentage");
  });

  it("names coverage_floor to an app that is one object and holds no floor", () => {
    const none = { before: "{}", after: "{}" };
    expect(check_coverage(config(60), null, none, true).findings).toEqual(['the vitest config was deleted; move its floor to coverage_floor under "x-app-check" in package.json']);
    expect(check_coverage(null, null, none, true)).toEqual({ gate: "coverage", outcome: "skipped", findings: ['package.json has no coverage_floor under "x-app-check"; npm run coverage writes one'] });
  });
});

describe("the dependencies check", () => {
  const licences: Record<string, string> = { yaml: "ISC", shady: "SSPL-1.0", dual: "(MIT OR GPL-2.0-only)", odd: "SEE LICENSE IN LICENSE.md" };
  const licence_of = (name: string) => licences[name] ?? null;

  it("names new dependencies with their licences, failing one whose licence is not allowed", () => {
    expect(check_dependencies({ dependencies: {} }, { dependencies: { yaml: "^2" } }, licence_of)).toEqual({ gate: "dependencies", outcome: "warning", findings: ["yaml is new, licensed ISC"] });
    expect(check_dependencies({}, { devDependencies: { shady: "1", yaml: "2" } }, licence_of).findings).toEqual(["shady is new, licensed SSPL-1.0, which is not among the allowed licences"]);
    expect(check_dependencies({ dependencies: { yaml: "^2" } }, { dependencies: { yaml: "^2.1" } }, () => null).outcome).toBe("passed");
    expect(check_dependencies(null, { dependencies: { unknown: "1" } }, licence_of).findings).toEqual(["unknown is new, licensed as it does not say"]);
  });

  it("reads SPDX expressions, and takes a licence written exactly as allowed", () => {
    expect(licence_allowed("(MIT OR GPL-2.0-only)", ["MIT"])).toBe(true);
    expect(licence_allowed("MIT AND SSPL-1.0", ["MIT"])).toBe(false);
    expect(licence_allowed("GPL-2.0-only", ["GPL-3.0-or-later"])).toBe(false);
    expect(licence_allowed("SEE LICENSE IN LICENSE.md", ["MIT"])).toBe(false);
    expect(check_dependencies(null, { dependencies: { odd: "1", dual: "1" } }, licence_of, { allowed_licences: ["MIT", "SEE LICENSE IN LICENSE.md"] }).outcome).toBe("warning");
  });

  it("lists only the names new to either kind of dependency", () => {
    expect(new_dependencies({ dependencies: { a: "1" } }, { dependencies: { a: "1", b: "1" }, devDependencies: { c: "1" } })).toEqual(["b", "c"]);
    expect(new_dependencies(null, null)).toEqual([]);
  });
});

// ============================================================================
// Registry
// ============================================================================

describe("the migrations check", () => {
  const released = { tag: "v1.2.0", paths: ["src/shared/notes/migrations/20260101_start/migration.sql"] };
  const path = released.paths[0]!;

  it("fails a change that edits, deletes or moves a released migration", () => {
    expect(check_migrations([changed(path, ["ALTER TABLE notes ADD x;"])], released).findings).toEqual([`edits ${path}, which v1.2.0 released; add a new migration instead`]);
    expect(check_migrations([changed(path, [], "deleted")], released).findings).toEqual([`deletes ${path}, which v1.2.0 released; add a new migration instead`]);
    expect(check_migrations([{ ...changed("src/shared/notes/migrations/20260102_start/migration.sql", [], "renamed"), from: path }], released).findings).toEqual([`moves ${path}, which v1.2.0 released; add a new migration instead`]);
  });

  it("passes a released migration moved as it is, and fails one renamed or edited on the way", () => {
    const moved = { ...changed("migrations/20260101_start/migration.sql", [], "renamed"), from: path };
    expect(check_migrations([{ ...moved, is_same: true }], released).outcome).toBe("passed");
    expect(check_migrations([moved], released).outcome).toBe("failed");
    expect(check_migrations([{ ...moved, path: "migrations/20260102_start/migration.sql", is_same: true }], released).outcome).toBe("failed");
  });

  it("passes a new migration and one not yet released, and skips a repository with no release", () => {
    expect(check_migrations([changed("src/shared/notes/migrations/20260201_more/migration.sql", ["CREATE TABLE b (id);"], "added"), changed("src/shared/notes/migrations/20260115_unreleased/migration.sql", ["x"])], released).outcome).toBe("passed");
    expect(check_migrations([changed(path, ["x"])], null).outcome).toBe("skipped");
  });
});

describe("the tests check", () => {
  const feat = [{ sha: "a".repeat(40), message: "feat(notes): pin a note" }];

  it("warns when a feature, fix or speed-up changes code under src/ and no test", () => {
    expect(check_tests([changed("src/notes.ts", ["x"])], feat)).toEqual({ gate: "tests", outcome: "warning", findings: ["changes behaviour in src/notes.ts with no test changed"] });
    expect(check_tests([changed("src/notes.ts", ["x"])], [], "fix: pins stay put").outcome).toBe("warning");
    const many = Array.from({ length: 7 }, (_, index) => changed(`src/f${index}.ts`, ["x"]));
    expect(check_tests(many, feat).findings[0]).toContain("src/f4.ts and 2 more");
  });

  it("passes a change with a test, one of another type, and one outside src/", () => {
    expect(check_tests([changed("src/notes.ts", ["x"]), changed("tests/notes.test.ts", ["it()"])], feat).outcome).toBe("passed");
    expect(check_tests([changed("src/notes.ts", ["x"])], [{ sha: "b".repeat(40), message: "refactor: split notes" }]).outcome).toBe("passed");
    expect(check_tests([changed("docs/notes.md", ["x"]), changed("src/old.ts", [], "deleted")], feat).outcome).toBe("passed");
  });
});

describe("the title check", () => {
  it("wants a Conventional Commit with no AI mention, never repeating a secret", () => {
    expect(check_title("feat(notes): pin a note").outcome).toBe("passed");
    expect(check_title("Pin a note").findings).toEqual(['"Pin a note" is not a Conventional Commit']);
    expect(check_title("feat: written by Claude").findings).toEqual(["the title mentions AI"]);
    const token = `ghp_${"a".repeat(36)}`;
    expect(check_title(`add ${token}`).findings).toEqual(["the title holds a GitHub token", "the title is not a Conventional Commit"]);
  });

  it("skips a change with no pull request, as in a merge queue", () => {
    expect(check_title(undefined).outcome).toBe("skipped");
  });
});

describe("the check registry", () => {
  it("runs the built-in checks on a described change by name", async () => {
    const change = change_of({
      repository: "x-tech-laboratories/X-Fitness",
      files: [changed("src/a.ts", ['import { eq } from "drizzle-orm";', "console.log(eq);"])],
      commits: [{ sha: "a".repeat(40), message: "feat: a" }],
      package_json: { before: '{"dependencies":{}}', after: '{"dependencies":{"yaml":"^2"}}' },
      vitest_config: { before: "lines: 80", after: "lines: 70" },
      licences: { yaml: "ISC" },
    });
    const registry = create_check_registry();
    const results = await registry.run(["commits", "secrets", "leftovers", "comments", "coverage", "x-app", "dependencies"], change);
    expect(results.map((result) => [result.gate, result.outcome])).toEqual([
      ["commits", "failed"],
      ["secrets", "passed"],
      ["leftovers", "failed"],
      ["comments", "passed"],
      ["coverage", "failed"],
      ["x-app", "failed"],
      ["dependencies", "warning"],
    ]);
    expect(results[0]!.findings).toEqual(["aaaaaaa has no Assisted-by trailer"]);
  });

  it("takes an app's own checks, skips unknown names and fails a check that throws", async () => {
    const registry = create_check_registry();
    registry.add("firmware", () => ({ gate: "anything", outcome: "passed", findings: [] }));
    registry.add("broken", () => {
      throw new Error("no compiler");
    });
    expect(registry.has("firmware")).toBe(true);
    expect(registry.names()).toContain("dependencies");
    expect(await registry.run(["firmware", "broken", "vibes"], change_of())).toEqual([
      { gate: "firmware", outcome: "passed", findings: [] },
      { gate: "broken", outcome: "failed", findings: ["the check could not run: no compiler"] },
      { gate: "vibes", outcome: "skipped", findings: ["there is no check called vibes"] },
    ]);
  });

  it("fails the dependencies check on a package.json that is not JSON", async () => {
    const [result] = await create_check_registry().run(["dependencies"], change_of({ package_json: { before: null, after: "{" } }));
    expect(result!.outcome).toBe("failed");
  });
});

// ============================================================================
// Advisories
// ============================================================================

describe("the advisories check", () => {
  const advisory = (name: string, id: string, severity: "moderate" | "high" | "critical") => ({ package: name, id, title: `${name} is weak`, severity });
  const ws = advisory("ws", "GHSA-1", "high");
  const glob = advisory("glob", "GHSA-2", "moderate");
  const tar = advisory("tar", "GHSA-3", "critical");

  it("reads each package's own advisories from an npm audit report, once each", () => {
    const report = {
      vulnerabilities: {
        ws: { via: [{ source: 1, name: "ws", title: "ws is weak", url: "GHSA-1", severity: "high" }] },
        tar: { via: [{ source: 3, name: "tar", title: "tar is weak", url: "", severity: "critical" }, "minipass"] },
        "electron-builder": { via: ["tar", { source: 1, name: "ws", title: "ws is weak", url: "GHSA-1", severity: "high" }, { name: "odd", severity: "bad" }] },
      },
    };
    expect(advisories_of(report)).toEqual([{ package: "tar", id: "3", title: "tar is weak", severity: "critical" }, { package: "ws", id: "GHSA-1", title: "ws is weak", severity: "high" }]);
    expect(advisories_of(null)).toEqual([]);
  });

  it("fails on an advisory the change adds, whatever its severity", () => {
    expect(check_advisories({ before: [ws], after: [ws, glob], shipped: [] }).findings).toEqual(["adds glob: glob is weak (moderate, GHSA-2)"]);
    expect(check_advisories({ before: null, after: [glob], shipped: [] }).outcome).toBe("failed");
  });

  it("fails on a high or critical advisory in what ships, however old", () => {
    const result = check_advisories({ before: [ws, tar, glob], after: [ws, tar, glob], shipped: [ws, glob] });
    expect(result).toEqual({ gate: "advisories", outcome: "failed", findings: ["ships ws: ws is weak (high, GHSA-1)"] });
  });

  it("names the advisories it lets through as a warning, and passes with none", () => {
    expect(check_advisories({ before: [tar, glob], after: [tar, glob], shipped: [glob] })).toEqual({
      gate: "advisories",
      outcome: "warning",
      findings: ["still has tar: tar is weak (critical, GHSA-3)", "still has glob: glob is weak (moderate, GHSA-2)"],
    });
    expect(check_advisories({ before: [ws], after: [], shipped: [] }).outcome).toBe("passed");
  });

  it("runs from the registry with the change's reader, or is skipped without one", async () => {
    const [read] = await create_check_registry().run(["advisories"], change_of({ advisories: async () => ({ before: [], after: [ws], shipped: [ws] }) }));
    expect(read!.findings).toEqual(["adds ws: ws is weak (high, GHSA-1)"]);
    const [none] = await create_check_registry().run(["advisories"], change_of({}));
    expect(none!.outcome).toBe("skipped");
  });
});

// ============================================================================
// Lint
// ============================================================================

describe("the lint check", () => {
  const warning = (rule: string, file: string, line: number) => ({ rule, file, line, severity: "warning" as const });
  const findings = [warning("import(extensions)", "src/a.ts", 3), warning("import(extensions)", "src/a.ts", 9), warning("eslint(no-console)", "src/b.ts", 1)];

  it("counts warnings by rule and file, leaving errors out, and writes them back as read", () => {
    const counts = count_lint([...findings, { rule: "eslint(no-eval)", file: "src/c.ts", line: 2, severity: "error" }]);
    expect(counts).toEqual({ "eslint(no-console)": { "src/b.ts": 1 }, "import(extensions)": { "src/a.ts": 2 } });
    expect(parse_lint_baseline(format_lint_baseline(counts))).toEqual(counts);
    expect(parse_lint_baseline("{}")).toEqual({});
    expect(parse_lint_baseline(null)).toBeNull();
  });

  it("passes at the baseline and fails above it, naming the lines", () => {
    const baseline = count_lint(findings);
    expect(check_lint(findings, baseline, baseline).outcome).toBe("passed");
    expect(check_lint([...findings, warning("eslint(no-console)", "src/b.ts", 7)], baseline, baseline).findings).toEqual(["src/b.ts has 2 eslint(no-console) findings where the baseline allows 1: lines 1, 7"]);
    expect(check_lint([...findings, warning("import(extensions)", "src/new.ts", 1)], baseline, baseline).findings).toEqual(["src/new.ts has 1 import(extensions) finding where the baseline allows 0: line 1"]);
  });

  it("fails until a fixed finding leaves the baseline, and on a baseline that grew", () => {
    const baseline = count_lint(findings);
    expect(check_lint(findings.slice(1), baseline, baseline).findings).toEqual(["src/a.ts is down to 1 import(extensions) finding from 2; lower config/conformance-baseline.json with x-app-check --write-baseline"]);
    expect(check_lint(findings, { "import(extensions)": { "src/a.ts": 1 } }, baseline).findings).toEqual([
      "config/conformance-baseline.json lets src/b.ts grow from 0 to 1 eslint(no-console) findings; the baseline only falls",
      "config/conformance-baseline.json lets src/a.ts grow from 1 to 2 import(extensions) findings; the baseline only falls",
    ]);
    expect(check_lint(findings, null, baseline).outcome).toBe("passed");
  });

  it("lets a change that brings rules in baseline a rule the base's baseline did not hold, and nothing else", () => {
    const baseline = count_lint(findings);
    expect(check_lint(findings, { "import(extensions)": { "src/a.ts": 1 } }, baseline, "lint", true).findings).toEqual(["config/conformance-baseline.json lets src/a.ts grow from 1 to 2 import(extensions) findings; the baseline only falls"]);
    const change = (paths: string[], before: string, after: string) => ({ files: paths.map((path) => ({ path, status: "modified" as const, added: [] })), package_json: { before, after } }) as unknown as Change;
    const on = (version: string) => JSON.stringify({ dependencies: { "@x-tech-laboratories/x-app": version } });
    expect(brings_rules(change([".oxlintrc.json"], on("^1.0.0"), on("^1.0.0")))).toBe(true);
    expect(brings_rules(change(["package.json"], on("^1.0.0"), on("^1.1.0")))).toBe(true);
    expect(brings_rules(change(["src/a.ts"], on("^1.0.0"), on("^1.0.0")))).toBe(false);
  });

  it("fails on any error, baseline or not, and is skipped without a baseline", () => {
    const error = { rule: "react(no-danger)", file: "src/page.tsx", line: 4, severity: "error" as const };
    expect(check_lint([error], {}, {}).findings).toEqual(["src/page.tsx:4 breaks react(no-danger), which no baseline excuses"]);
    expect(check_lint([error], null, null).outcome).toBe("failed");
    expect(check_lint(findings, null, null)).toEqual({ gate: "lint", outcome: "skipped", findings: ["there is no config/conformance-baseline.json; write one with x-app-check --write-baseline"] });
  });

  it("takes no baseline as an empty one in an app that is one object, and only there", async () => {
    const run = async (before: boolean, after: boolean, baseline: string | null = null) => (await create_check_registry().run(["lint", "tree"], change_of({ lint: async () => findings, tree: async () => findings, one_object: { before, after }, lint_baseline: { before: null, after: baseline } }))).map((each) => each.outcome);
    const held = format_lint_baseline(count_lint(findings), count_lint(findings));

    expect(await run(false, false)).toEqual(["skipped", "skipped"]);
    expect(await run(true, true)).toEqual(["failed", "failed"]);
    expect(await run(true, true, held)).toEqual(["failed", "failed"]);
    expect(await run(false, true, held)).toEqual(["passed", "passed"]);
  });

  it("runs from the registry with the change's linter, or is skipped without one", async () => {
    const [ran] = await create_check_registry().run(["lint"], change_of({ lint: async () => findings, lint_baseline: { before: null, after: format_lint_baseline(count_lint(findings)) } }));
    expect(ran!.outcome).toBe("passed");
    const [none] = await create_check_registry().run(["lint"], change_of({}));
    expect(none!.outcome).toBe("skipped");
  });

  it("ships a preset whose restricted imports are the libraries X-App wraps", () => {
    const preset = JSON.parse(readFileSync(new URL("../config/oxlint.json", import.meta.url), "utf8")) as { rules: Record<string, [string, { paths: { name: string }[]; patterns: { group: string[] }[] }] | string> };
    const [, restricted] = preset.rules["no-restricted-imports"] as [string, { paths: { name: string }[]; patterns: { group: string[] }[] }];
    const named = [...restricted.paths.map((each) => each.name), ...restricted.patterns.flatMap((each) => each.group)];
    for (const library of x_tech_options.wrapped_libraries) expect(named).toContain(library.endsWith("/") ? `${library}*` : library);
    for (const rule of ["no-eval", "no-new-func", "react/no-danger", "react/jsx-no-target-blank"]) expect(preset.rules[rule]).toBe("error");
  });
});
