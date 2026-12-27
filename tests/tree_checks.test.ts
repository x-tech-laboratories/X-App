import { describe, expect, it } from "vitest";

import { check_lint, count_lint, create_check_registry, format_lint_baseline, parse_lint_baseline, type Change, type LintFinding } from "../src/change_checks.ts";
import { is_x_app, tree_findings, type Tree } from "../src/tree_checks.ts";

const gpl = "GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n";
const icon = '<svg viewBox="0 0 64 64"><title>X-Notes</title><path d="M63 32 47.5 58.847 16.5 58.847 1 32 16.5 5.153 47.5 5.153Z"/></svg>';
const manifest = {
  type: "module",
  license: "GPL-3.0-or-later",
  engines: { node: ">=24" },
  scripts: Object.fromEntries(["dev:server", "dev:web", "build", "start", "test", "coverage", "lint"].map((name) => [name, "x"])),
  dependencies: { "@x-tech-laboratories/x-app": "^0.210.0" },
};

// An app laid out as the standard asks, with any file replaced or added.
function app_tree(files: Record<string, string | null> = {}): Tree {
  const all: Record<string, string | null> = {
    "package.json": JSON.stringify(manifest),
    LICENSE: gpl,
    "README.md": "# X-Notes\n\n![The notes, newest first](docs/public/assets/screenshots/notes.png)\n",
    "docs/index.md": "![The notes, newest first](/assets/screenshots/notes.png)\n",
    "docs/public/assets/screenshots/notes.png": "",
    "tsconfig.json": JSON.stringify({ references: [{ path: "config/tsconfig.web.json" }] }),
    "config.example.json": "{}",
    "src/app.ts": "",
    "src/server/main.ts": "",
    "src/web/main.tsx": "",
    "src/web/app.css": ".page { color: var(--text, #222); }\n",
    "tests/app.test.ts": "",
    "nix/flake.nix": "",
    "nix/shell.nix": "",
    "resources/icon.svg": icon,
    ".github/workflows/ci.yml": "on: [push, pull_request, merge_group]\nconcurrency:\n  cancel-in-progress: true\nif: github.event_name != 'pull_request'\npermissions:\n  contents: read\n  pull-requests: read\nuses: x-tech-laboratories/X-App/.github/actions/app-ci@main\nuses: x-tech-laboratories/X-App/.github/actions/app-nix@main\n",
    ".github/workflows/dependabot-auto-merge.yml": "",
    ".github/dependabot.yml": 'cooldown:\n  exclude: ["@x-tech-laboratories/*"]\n',
    ...files,
  };
  const present = Object.entries(all).filter(([, text]) => text !== null);
  return { paths: present.map(([path]) => path), read: (path) => present.find(([each]) => each === path)?.[1] ?? null };
}

const rules = (findings: LintFinding[]) => findings.map((each) => `${each.rule} ${each.file}${each.line > 1 ? `:${each.line}` : ""}`);

describe("tree checks", () => {
  it("find nothing in an app laid out as the standard asks", () => {
    expect(is_x_app(app_tree())).toBe(true);
    expect(tree_findings(app_tree())).toEqual([]);
  });

  it("find package.json and licence drift", () => {
    const loose = { ...manifest, type: "commonjs", license: "MIT", engines: { node: ">=20" }, scripts: { build: "x" } };
    expect(rules(tree_findings(app_tree({ "package.json": JSON.stringify(loose), LICENSE: "MIT License" })))).toEqual([
      "code/esm-only package.json",
      "code/licence package.json",
      "stack/versions package.json",
      "layout/scripts package.json#dev:server",
      "layout/scripts package.json#dev:web",
      "layout/scripts package.json#start",
      "layout/scripts package.json#test",
      "layout/scripts package.json#coverage",
      "layout/scripts package.json#lint",
      "code/licence LICENSE",
    ]);
    expect(rules(tree_findings(app_tree({ "package.json": "not json" })))).toEqual(["code/esm-only package.json"]);
  });

  it("find missing files, tool configs at the root and a root tsconfig that holds more than references", () => {
    const findings = rules(tree_findings(app_tree({ "src/server/main.ts": null, "tests/app.test.ts": null, "vite.config.ts": "", "tsconfig.web.json": "{}", "tsconfig.json": '{"compilerOptions":{}}' })));
    expect(findings).toEqual(["layout/files src/server/main.ts", "layout/files tests/", "layout/config-folder vite.config.ts", "layout/config-folder tsconfig.web.json", "layout/config-folder tsconfig.json"]);
    expect(rules(tree_findings(app_tree({ "tsconfig.json": "{" })))).toEqual(["layout/config-folder tsconfig.json"]);
  });

  it("take an app that is one object, with no entry point of its own", () => {
    const one_object = { "app.json": "{}", "src/server/main.ts": null, "src/web/main.tsx": null, "tsconfig.json": '{"extends":"@x-tech-laboratories/x-app/config/tsconfig/app.json"}' };
    expect(tree_findings(app_tree(one_object))).toEqual([]);
    const in_tsx = app_tree({ ...one_object, "src/app.ts": null, "src/app.tsx": "" });
    expect(is_x_app(in_tsx)).toBe(true);
    expect(tree_findings(in_tsx)).toEqual([]);
    expect(rules(tree_findings(app_tree({ ...one_object, "tsconfig.json": '{"extends":"./other.json"}' })))).toEqual(["layout/config-folder tsconfig.json"]);
  });

  it("find CI and Dependabot set up otherwise than X-App's actions", () => {
    expect(rules(tree_findings(app_tree({ ".github/workflows/ci.yml": "on: [push]\n", ".github/dependabot.yml": null, ".github/workflows/dependabot-auto-merge.yml": null })))).toEqual([
      "ci/workflow .github/workflows/ci.yml#merge_group",
      "ci/workflow .github/workflows/ci.yml#pull_request",
      "ci/workflow .github/workflows/ci.yml#pull-requests: read",
      "ci/workflow .github/workflows/ci.yml#cancel-in-progress:",
      "ci/workflow .github/workflows/ci.yml#github.event_name != 'pull_request'",
      "ci/workflow .github/workflows/ci.yml#actions/app-ci@",
      "ci/workflow .github/workflows/ci.yml#actions/app-nix@",
      "ci/dependabot .github/dependabot.yml",
      "ci/dependabot .github/workflows/dependabot-auto-merge.yml",
    ]);
    expect(rules(tree_findings(app_tree({ ".github/workflows/ci.yml": null })))).toEqual(["ci/workflow .github/workflows/ci.yml"]);
  });

  it("find a changelog and checkboxes in the roadmap", () => {
    expect(rules(tree_findings(app_tree({ "CHANGELOG.md": "", "ROADMAP.md": "# Roadmap\n\nSync first.\n- [ ] sync\n- [x] backups\n" })))).toEqual(["tracking/files CHANGELOG.md", "tracking/files ROADMAP.md:4", "tracking/files ROADMAP.md:5"]);
  });

  it("find an icon off the X-Tech hexagon", () => {
    expect(rules(tree_findings(app_tree({ "resources/icon.svg": '<svg viewBox="0 0 32 32"><path d="M1 1Z"/></svg>' })))).toEqual(["brand/icon resources/icon.svg#viewBox", "brand/icon resources/icon.svg#hexagon", "brand/icon resources/icon.svg#title"]);
    expect(rules(tree_findings(app_tree({ "resources/icon.svg": null })))).toEqual(["brand/icon resources/icon.svg"]);
  });

  it("find a README and docs that do not show the app in use", () => {
    expect(rules(tree_findings(app_tree({ "README.md": "# X-Notes\n![Build](https://example.org/badge.svg)", "docs/index.md": null })))).toEqual(["docs/screenshots README.md", "docs/screenshots docs/"]);
    const shown = { "README.md": '<img width="300" src="docs/public/assets/screenshots/notes.png" alt="The notes">', "docs/index.md": "# Notes", "docs/user/index.mdx": "| ![The notes](../public/assets/screenshots/notes.png) |" };
    expect(tree_findings(app_tree(shown))).toEqual([]);
  });

  it("find a screenshot that is gone or says nothing of what it shows", () => {
    const docs = "![The notes](/assets/screenshots/notes.png)\n\n![](/assets/screenshots/notes.png)\n![Settings](/assets/screenshots/settings.png)";
    expect(rules(tree_findings(app_tree({ "docs/index.md": docs })))).toEqual(["docs/screenshots docs/index.md:3", "docs/screenshots docs/index.md:4"]);
  });

  it("find raw colours, shadows and circles in the page's CSS, but not in comments or var() fallbacks", () => {
    const css = [".a { color: #ff0000; }", ".b { background: rgba(0, 0, 0, 0.5); }", ".c { box-shadow: 0 1px 2px var(--shadow); }", ".d { box-shadow: none; }", ".e { border-radius: 50%; }", ".f { border-radius: 9999px; }", "/* #fff in a comment */", "/* a comment", "   over #000 lines */ .g { color: var(--text, #000); }", ".h { border-radius: var(--radius-default); }"].join("\n");
    expect(rules(tree_findings(app_tree({ "src/web/app.css": css })))).toEqual([
      "style/tokens-only src/web/app.css",
      "style/tokens-only src/web/app.css:2",
      "style/flat-cards src/web/app.css:3",
      "style/no-circular-pictures src/web/app.css:5",
      "style/no-circular-pictures src/web/app.css:6",
    ]);
  });

  it("hold an app without its src/app.ts to every app rule", () => {
    const app = app_tree({ "src/app.ts": null, "docs/index.md": "# X-Notes\n" });
    expect(is_x_app(app)).toBe(true);
    expect(rules(tree_findings(app))).toEqual(["layout/files src/app.ts", "docs/screenshots docs/"]);
  });

  it("hold a library to the rules for any repository only", () => {
    const library = app_tree({ "src/app.ts": null, "src/server/main.ts": null, "src/web/main.tsx": null, "src/web/app.css": ".a { color: #f00; }", "resources/icon.svg": null, ".github/workflows/ci.yml": null });
    expect(is_x_app(library)).toBe(false);
    expect(tree_findings(library)).toEqual([]);
  });
});

describe("the tree check", () => {
  const change = (findings: LintFinding[], after: string | null): Change => ({ repository: "", files: [], commits: [], package_json: { before: null, after: null }, vitest_config: { before: null, after: null }, licences: {}, lint_baseline: { before: null, after }, tree: async () => findings });
  const icon_finding: LintFinding = { rule: "brand/icon", file: "resources/icon.svg", line: 1, severity: "warning" };

  it("holds the findings to the baseline's tree section, apart from its lint section", async () => {
    const baseline = format_lint_baseline({}, count_lint([icon_finding]));
    expect(parse_lint_baseline(baseline, "tree")).toEqual({ "brand/icon": { "resources/icon.svg": 1 } });
    expect(parse_lint_baseline(baseline)).toEqual({});
    const [held] = await create_check_registry().run(["tree"], change([icon_finding], baseline));
    expect(held!.outcome).toBe("passed");
    const [over] = await create_check_registry().run(["tree"], change([icon_finding], format_lint_baseline({})));
    expect(over).toEqual({ gate: "tree", outcome: "failed", findings: ["resources/icon.svg has 1 brand/icon finding where the baseline allows 0: line 1"] });
    expect(check_lint([], null, null, "tree").outcome).toBe("skipped");
    const [none] = await create_check_registry().run(["tree"], { ...change([], null), tree: undefined });
    expect(none!.outcome).toBe("skipped");
  });
});
