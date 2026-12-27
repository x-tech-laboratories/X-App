// The Application Standard's rules for a repository's files and settings, read from the whole checkout rather than a
// change: package.json, the layout and config folder, the CI and Dependabot workflows, the tracking files, the icon, the screenshots and
// the page's CSS. Each finding names its rule from X-App's conformance plan, so `x-app-check`'s `tree` check holds them
// to the repository's baseline and the Standards Matrix can be read from them.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { LintFinding } from "./change_checks.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// A checkout: its tracked paths, and each file's text, null where it cannot be read.
export interface Tree {
  paths: readonly string[];
  read: (path: string) => string | null;
}

type Manifest = { type?: string; license?: string; engines?: { node?: string }; scripts?: Record<string, string>; dependencies?: Record<string, string> };

// ── Helpers ──────────────────────────────────────────────────────────────────

function finding(rule: string, file: string, line = 1): LintFinding {
  return { rule, file, line, severity: "warning" };
}

function manifest_of(tree: Tree): Manifest | null {
  try {
    return JSON.parse(tree.read("package.json") ?? "null") as Manifest | null;
  } catch {
    return null;
  }
}

// Whether the checkout is an app on X-App's base, by any of its entry files, which the layout, CI, icon and style rules are for.
export function is_x_app(tree: Tree): boolean {
  return entry_files.some((path) => tree.paths.includes(path)) && Boolean(manifest_of(tree)?.dependencies?.["@x-tech-laboratories/x-app"]);
}

// Whether that app is one object, which its app.json beside src/app.ts tells.
export function is_one_object_app(tree: Tree): boolean {
  return is_x_app(tree) && tree.paths.includes("app.json");
}

// ── Rules ────────────────────────────────────────────────────────────────────

export const standard_scripts = ["dev:server", "dev:web", "build", "start", "test", "coverage", "lint"];
const shared_files = ["nix/flake.nix", "README.md"];
// An app that is one object, whose entry points, server config and conformance test X-App writes; and the earlier layout, which has its own.
export const app_files = ["app.json", ...shared_files];
export const earlier_app_files = ["src/app.ts", "src/server/main.ts", "src/web/main.tsx", "nix/shell.nix", "config.example.json", ...shared_files];
const entry_files = ["src/app.ts", "src/app.tsx", "src/server/main.ts", "src/web/main.tsx"];
const app_tsconfig = "@x-tech-laboratories/x-app/config/tsconfig/app.json";
const hexagon = "M63 32 47.5 58.847 16.5 58.847 1 32 16.5 5.153 47.5 5.153";

function manifest_findings(tree: Tree, app: boolean): LintFinding[] {
  const manifest = manifest_of(tree);
  if (!manifest) return [finding("code/esm-only", "package.json")];
  const findings: LintFinding[] = [];
  if (manifest.type !== "module") findings.push(finding("code/esm-only", "package.json"));
  if (manifest.license !== "GPL-3.0-or-later") findings.push(finding("code/licence", "package.json"));
  if (manifest.engines?.node !== ">=24") findings.push(finding("stack/versions", "package.json"));
  if (app) for (const script of standard_scripts.filter((name) => !manifest.scripts?.[name])) findings.push(finding("layout/scripts", `package.json#${script}`));
  const licence = tree.read("LICENSE");
  if (!licence || !/GNU GENERAL PUBLIC LICENSE/.test(licence) || !/Version 3/.test(licence)) findings.push(finding("code/licence", "LICENSE"));
  return findings;
}

function layout_findings(tree: Tree): LintFinding[] {
  const is_one_object = is_one_object_app(tree);
  const findings = (is_one_object ? app_files : earlier_app_files).filter((path) => !tree.paths.includes(path)).map((path) => finding("layout/files", path));
  if (is_one_object && !tree.paths.includes("src/app.ts") && !tree.paths.includes("src/app.tsx")) findings.push(finding("layout/files", "src/app.ts"));
  if (!is_one_object && !tree.paths.some((path) => path.startsWith("tests/"))) findings.push(finding("layout/files", "tests/"));
  for (const path of tree.paths.filter((each) => !each.includes("/"))) {
    if (/^(?:vite|vitest|electron\.vite)\.config\.[cm]?[jt]s$/.test(path) || /^tsconfig\..+\.json$/.test(path)) findings.push(finding("layout/config-folder", path));
  }
  try {
    const root = JSON.parse(tree.read("tsconfig.json") ?? "{}") as Record<string, unknown>;
    const allowed = is_one_object ? ["extends", "$schema"] : ["references", "files", "$schema"];
    if (Object.keys(root).some((key) => !allowed.includes(key)) || (is_one_object && root.extends !== app_tsconfig)) findings.push(finding("layout/config-folder", "tsconfig.json"));
  } catch {
    findings.push(finding("layout/config-folder", "tsconfig.json"));
  }
  return findings;
}

function workflow_findings(tree: Tree, app: boolean): LintFinding[] {
  const findings: LintFinding[] = [];
  if (app) {
    const ci = tree.read(".github/workflows/ci.yml");
    if (ci === null) findings.push(finding("ci/workflow", ".github/workflows/ci.yml"));
    else for (const needed of ["merge_group", "pull_request", "pull-requests: read", "cancel-in-progress:", "github.event_name != 'pull_request'", "actions/app-ci@", "actions/app-nix@"]) if (!ci.includes(needed)) findings.push(finding("ci/workflow", `.github/workflows/ci.yml#${needed}`));
  }
  const dependabot = tree.read(".github/dependabot.yml");
  if (dependabot === null || !dependabot.includes("@x-tech-laboratories/*") || !/cooldown/.test(dependabot)) findings.push(finding("ci/dependabot", ".github/dependabot.yml"));
  if (app && !tree.paths.includes(".github/workflows/dependabot-auto-merge.yml")) findings.push(finding("ci/dependabot", ".github/workflows/dependabot-auto-merge.yml"));
  return findings;
}

function tracking_findings(tree: Tree): LintFinding[] {
  const findings = tree.paths.filter((path) => /^changelog(?:\.md)?$/i.test(path)).map((path) => finding("tracking/files", path));
  (tree.read("ROADMAP.md") ?? "").split("\n").forEach((line, index) => {
    if (/^\s*[-*] \[[ xX]\]/.test(line)) findings.push(finding("tracking/files", "ROADMAP.md", index + 1));
  });
  return findings;
}

function icon_findings(tree: Tree): LintFinding[] {
  const icon = tree.read("resources/icon.svg");
  if (icon === null) return [finding("brand/icon", "resources/icon.svg")];
  const findings: LintFinding[] = [];
  if (!/viewBox="0 0 64 64"/.test(icon)) findings.push(finding("brand/icon", "resources/icon.svg#viewBox"));
  if (!icon.replace(/\s+/g, " ").includes(hexagon)) findings.push(finding("brand/icon", "resources/icon.svg#hexagon"));
  if (!/<title>[^<]+<\/title>/.test(icon)) findings.push(finding("brand/icon", "resources/icon.svg#title"));
  return findings;
}

const screenshots_folder = "docs/public/assets/screenshots/";
const picture = /!\[([^\]]*)\]\(<?([^)\s>]+)[^)]*\)|<img\b[^>]*>/g;

// The screenshots a page shows, each with its line, its path in the checkout and the words saying what is on it.
function screenshots_in(text: string): { line: number; path: string; words: string }[] {
  return text.split("\n").flatMap((line, index) =>
    [...line.matchAll(picture)].flatMap((match) => {
      const attribute = (name: string) => new RegExp(`\\b${name}=["']([^"']*)["']`).exec(match[0])?.[1] ?? "";
      const name = /(?:^|\/)assets\/screenshots\/([^?#]+)/.exec(match[2] ?? attribute("src"))?.[1];
      return name ? [{ line: index + 1, path: screenshots_folder + name, words: (match[1] ?? attribute("alt")).trim() }] : [];
    }),
  );
}

// The README and the docs each show the app in use, every screenshot in its folder and described.
function screenshot_findings(tree: Tree): LintFinding[] {
  const findings: LintFinding[] = [];
  const pages = tree.paths.filter((path) => path.startsWith("docs/") && /\.mdx?$/.test(path));
  for (const [place, paths] of [["README.md", ["README.md"]], ["docs/", pages]] as const) {
    let shown = 0;
    for (const path of paths) {
      for (const screenshot of screenshots_in(tree.read(path) ?? "")) {
        if (tree.paths.includes(screenshot.path) && screenshot.words) shown += 1;
        else findings.push(finding("docs/screenshots", path, screenshot.line));
      }
    }
    if (!shown) findings.push(finding("docs/screenshots", place));
  }
  return findings;
}

const raw_colour = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\(/;
const shadow = /\bbox-shadow\s*:(?!\s*none\b)/;
const circle = /\bborder-radius\s*:\s*(?:50%|\d{3,}px)/;

// The page's own CSS draws on Halon's tokens: no raw colours outside a var() fallback, no shadows, no circles.
function style_findings(tree: Tree): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const path of tree.paths.filter((each) => each.startsWith("src/") && each.endsWith(".css"))) {
    let in_comment = false;
    (tree.read(path) ?? "").split("\n").forEach((raw, index) => {
      let line = raw;
      if (in_comment) {
        if (!line.includes("*/")) return;
        line = line.slice(line.indexOf("*/") + 2);
        in_comment = false;
      }
      line = line.replace(/\/\*.*?\*\//g, "");
      if (line.includes("/*")) {
        line = line.slice(0, line.indexOf("/*"));
        in_comment = true;
      }
      const code = line.replace(/var\([^()]*\)/g, "var()");
      if (raw_colour.test(code)) findings.push(finding("style/tokens-only", path, index + 1));
      if (shadow.test(code)) findings.push(finding("style/flat-cards", path, index + 1));
      if (circle.test(code)) findings.push(finding("style/no-circular-pictures", path, index + 1));
    });
  }
  return findings;
}

// Every finding of the tree checks, the app-only rules where the checkout is an app on X-App's base.
export function tree_findings(tree: Tree): LintFinding[] {
  const app = is_x_app(tree);
  return [
    ...manifest_findings(tree, app),
    ...(app ? layout_findings(tree) : []),
    ...workflow_findings(tree, app),
    ...tracking_findings(tree),
    ...(app ? icon_findings(tree) : []),
    ...(app ? screenshot_findings(tree) : []),
    ...(app ? style_findings(tree) : []),
  ];
}
