// The files a one-object app's repository must hold itself, since GitHub, Nix or an editor looks for them there, and which
// are the same in every app but for a few facts: the workflows, Dependabot's settings, the licence, the Nix flake and the
// like. `x-app-new` starts an app with them, `x-app files` writes them again after X-App changes one, and the `files`
// change check tells one changed by hand from one that is only behind. X-App rewrites only what a comment marks as its
// own: a whole file by its first line, and its parts of a file an app adds to. Everything else is the app's and stays.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import type { AppFilesReport } from "./change_checks.ts";
import { edit_lines } from "./diff_rows.ts";
import { is_one_object_app } from "./tree_checks.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// What the files say of the app, from its app.json and package.json.
export interface AppFacts {
  name: string;
  display_name: string;
  // Whether its flake has a desktop package.
  desktop_package: boolean;
  // Whether it builds for the desktop and for Android.
  desktop: boolean;
  android: boolean;
}

export interface AppFile {
  path: string;
  // The file as a new app starts with it; for a link, as `text_of_link` gives it.
  text: string;
  is_link?: boolean;
  // What a file's text marks as X-App's, by which a change to it is told from one to the app's own lines; null for nothing.
  x_app_part: (text: string) => string | null;
  // The text with X-App's part as it is now and all of the app's own kept, or null where the two cannot be told apart.
  update: (text: string) => string | null;
  // The text to write where `update` gives none and the person asked for it.
  replace: (text: string) => string;
}

// ── Facts ────────────────────────────────────────────────────────────────────

function parse_app_json(text: string): { name?: unknown; display_name?: unknown; desktop?: unknown } | null {
  try {
    return JSON.parse(text) as { name?: unknown; display_name?: unknown; desktop?: unknown } | null;
  } catch {
    return null;
  }
}

// Reads the facts, saying what to do about an app.json that gives none.
export function facts_of(app_json: string, package_json: string): AppFacts {
  const app = parse_app_json(app_json);
  if (typeof app?.name !== "string" || typeof app?.display_name !== "string") throw new Error("app.json is not as npx x-app facts writes it; run that first");
  const { scripts } = JSON.parse(package_json) as { scripts?: Record<string, string> };
  return {
    name: app.name,
    display_name: app.display_name,
    desktop_package: app.desktop !== false,
    desktop: Object.hasOwn(scripts ?? {}, "build:desktop"),
    android: Object.hasOwn(scripts ?? {}, "build:android"),
  };
}

// ── Lines ────────────────────────────────────────────────────────────────────

const filled_lines = (text: string): string[] => text.split("\n").map((line) => line.trimEnd()).filter(Boolean);

// Whether two texts hold the very same lines, in any order, blank ones left out.
const have_same_lines = (one: string, other: string): boolean => filled_lines(one).sort().join("\n") === filled_lines(other).sort().join("\n");

const with_unix_ends = (text: string): string => text.replaceAll("\r\n", "\n");

// A file read without regard to its line ends, which it keeps.
function with_any_line_ends(file: AppFile): AppFile {
  const kept_ends = (change: (text: string) => string | null) => (text: string) => {
    const plain = with_unix_ends(text);
    const changed = change(plain);
    if (changed === null) return null;
    if (changed === plain) return text;
    return text.includes("\r\n") ? changed.replaceAll("\n", "\r\n") : changed;
  };
  return { ...file, x_app_part: (text) => file.x_app_part(with_unix_ends(text)), update: kept_ends(file.update), replace: (text) => kept_ends(file.replace)(text)! };
}

// ── Marked parts ─────────────────────────────────────────────────────────────

interface Part {
  text: string;
  // What the app may write below the part, such as "jobs"; nothing at the end of a file that takes no more.
  below?: string;
  // The indentation of the markers round it, as the lines beside them have.
  start_indent?: string;
  end_indent?: string;
}

const start_words = "── X-App's part, written by npx x-app files ──";
const end_words = (below?: string): string => (below ? `── The app's own ${below} go below ──` : "── End of X-App's part ──");
const start_marker = /^\s*(?:#|<!--) ── X-App's part, written by /;
const end_marker = /^\s*(?:#|<!--) ── (?:The app's own .+ go below|End of X-App's part) ──/;

function marked(part: Part, is_markdown: boolean): string {
  const comment = (words: string) => (is_markdown ? `<!-- ${words} -->` : `# ${words}`);
  return `${part.start_indent ?? ""}${comment(start_words)}\n${part.text}${part.end_indent ?? ""}${comment(end_words(part.below))}\n`;
}

// A text cut into X-App's parts, with their markers, and the app's own text round them; null where the markers do not pair up.
function cut_at_markers(text: string): { parts: string[]; own: string[] } | null {
  const parts: string[] = [];
  const own: string[] = [""];
  let part: string | null = null;
  for (const line of text.split(/(?<=\n)/)) {
    if (start_marker.test(line)) {
      if (part !== null) return null;
      part = line;
    } else if (end_marker.test(line)) {
      if (part === null) return null;
      parts.push(part + line);
      own.push("");
      part = null;
    } else if (part !== null) part += line;
    else own[own.length - 1] += line;
  }
  return part === null && parts.length > 0 ? { parts, own } : null;
}

const is_marker = (line: string): boolean => start_marker.test(line) || end_marker.test(line);
const without_markers = (text: string): string => text.split("\n").filter((line) => !is_marker(line)).join("\n");

// How the app's own lines of a file without markers go round X-App's part.
interface Merge {
  // Whether nothing of the app's is lost by it.
  is_safe: (text: string) => boolean;
  merge: (text: string) => string;
}

// A file the app adds to, made of X-App's parts; one without them is written only where nothing of the app's can be lost.
function file_with_parts(path: string, parts: readonly Part[], options: { above?: string; merge_of?: (fresh: string) => Merge } = {}): AppFile {
  const written = parts.map((part) => marked(part, path.endsWith(".md")));
  const fresh = written.join("");
  const { is_safe, merge } = options.merge_of?.(fresh) ?? { is_safe: (text) => have_same_lines(text, without_markers(fresh)), merge: () => fresh };
  return {
    path,
    text: (options.above ?? "") + fresh,
    x_app_part: (text) => cut_at_markers(text)?.parts.join("") ?? null,
    update: (text) => {
      const found = cut_at_markers(text);
      if (found?.parts.length === written.length) return found.own.map((own, index) => own + (written[index] ?? "")).join("");
      return !text.split("\n").some(is_marker) && is_safe(text) ? merge(text) : null;
    },
    replace: (text) => merge(without_markers(text)),
  };
}

// Ignored paths: what is not X-App's goes below its part. A path taken back with ! counts on what stands above it.
const ignored_paths = (fresh: string): Merge => {
  const shared = new Set(fresh.split("\n"));
  return {
    is_safe: (text) => !text.split("\n").some((line) => line.startsWith("!")),
    merge: (text) => {
      const blocks = text.split(/\n\s*\n/).map((block) => block.split("\n").filter((line) => line !== "" && !shared.has(line)));
      return fresh + blocks.filter((lines) => lines.length > 0).map((lines) => `${lines.join("\n")}\n`).join("\n");
    },
  };
};

// Markdown whose shared sections X-App writes, found by their headings.
const shared_sections = (fresh: string): Merge => {
  const headings = fresh.split("\n").filter((line) => line.startsWith("## "));
  const is_shared = (section: string) => headings.some((heading) => section.startsWith(`${heading}\n`));
  const sections_of = (text: string) => text.split(/^(?=## )/m);
  return {
    is_safe: (text) => {
      const shared = sections_of(text).filter(is_shared).join("");
      return shared === "" || have_same_lines(shared, without_markers(fresh));
    },
    merge: (text) => {
      const sections = sections_of(text);
      const first = sections.findIndex(is_shared);
      const own = (some: readonly string[]) => some.filter((section) => !is_shared(section)).join("").trimEnd();
      const above = own(first < 0 ? sections : sections.slice(0, first));
      const below = own(first < 0 ? [] : sections.slice(first));
      return `${above ? `${above}\n\n` : ""}${fresh}${below ? `\n${below}\n` : ""}`;
    },
  };
};

// ── Other files ──────────────────────────────────────────────────────────────

const whole_file_marker = "# ── X-App's file, written by npx x-app files ──\n";

// A file that is X-App's from its first line, which says so.
function whole_file(path: string, body: string): AppFile {
  const text = whole_file_marker + body;
  const is_marked = (given: string) => given.startsWith(whole_file_marker);
  return { path, text, x_app_part: (given) => (is_marked(given) ? given : null), update: (given) => (is_marked(given) || have_same_lines(given, body) ? text : null), replace: () => text };
}

// A file that cannot say whose it is, so only one that says what X-App writes is taken for X-App's.
function unmarked_file(path: string, text: string, is_same = (given: string) => given === text): AppFile {
  return { path, text, x_app_part: (given) => (is_same(given) ? text : null), update: (given) => (is_same(given) ? given : null), replace: () => text };
}

// Whether a text is JSON that says the same as another.
function is_same_json(text: string, other: string): boolean {
  try {
    return JSON.stringify(JSON.parse(text)) === JSON.stringify(JSON.parse(other));
  } catch {
    return false;
  }
}

// How a link reads where a file's text is asked for.
export const text_of_link = (target: string): string => `link to ${target}`;

// A link to another of the app's files; a file of the app's own in its place says something X-App cannot move.
const link_file = (path: string, target: string): AppFile => ({ ...unmarked_file(path, text_of_link(target)), is_link: true });

const lint_preset = "./node_modules/@x-tech-laboratories/x-app/config/oxlint.json";

// The lint config, which is the app's own but for extending X-App's preset.
function lint_file(): AppFile {
  const extends_preset = (text: string) => (/"extends"\s*:\s*\[([^\]]*)\]/.exec(text.replace(/^\s*\/\/.*$/gm, ""))?.[1] ?? "").includes(`"${lint_preset}"`);
  const text = `{\n  "extends": ["${lint_preset}"]\n}\n`;
  return {
    path: ".oxlintrc.json",
    text,
    x_app_part: (given) => (extends_preset(given) ? lint_preset : null),
    update: (given) => (extends_preset(given) ? given : null),
    replace: () => text,
  };
}

// ── CI ───────────────────────────────────────────────────────────────────────

// Every push to main that ships something builds the Android package, signed with the key x-app-android-key made.
const android_job = `
  android:
    needs: ci
    if: \${{ github.event_name == 'push' && !failure() && !cancelled() }}
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-android@main
        with:
          release: push
          keystore-base64: \${{ secrets.ANDROID_KEYSTORE_BASE64 }}
          keystore-password: \${{ secrets.ANDROID_KEYSTORE_PASSWORD }}
          key-alias: \${{ secrets.ANDROID_KEY_ALIAS }}
`;

// Every push to main that ships something builds the desktop app's AppImage and Flatpak bundle.
const linux_job = `
  linux:
    needs: ci
    if: \${{ github.event_name == 'push' && !failure() && !cancelled() }}
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-linux@main
`;

// Each push to main is published as the latest release, v<version>.<run>, with every package the jobs above built.
function release_job(options: AppFacts): string {
  const needs = [...(options.android ? ["android"] : []), ...(options.desktop ? ["linux"] : [])];
  return `
  release:
    needs: [${needs.join(", ")}]
    if: \${{ !cancelled() && ${needs.map((job) => `needs.${job}.result == 'success'`).join(" && ")} }}
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-release@main
`;
}

// The CI workflow, cut where an app adds to its ci job, to its nix job and to the jobs.
function ci_parts(facts: AppFacts): Part[] {
  const packages = facts.android || facts.desktop ? `${facts.android ? android_job : ""}${facts.desktop ? linux_job : ""}${release_job(facts)}` : "";
  return [
    { below: "inputs of app-ci and steps after it", end_indent: "        ", text: `name: CI

on:
  # A push of these alone ships nothing, so it starts nothing.
  push:
    branches: [main]
    paths-ignore: [docs/**, tests/**, .github/**, nix/**, "**.md"]
  merge_group:
  pull_request:
    branches: [main]
  workflow_dispatch:

# A push to a pull request cancels the run it replaces; a merge queue run or a release is never cancelled.
concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: \${{ github.event_name == 'pull_request' }}

jobs:
  # Checked once, in the merge queue; skipped on the pull request, which the ruleset takes as passed, and on the queue's push.
  ci:
    if: github.event_name != 'pull_request' && (github.event_name != 'push' || github.actor != 'github-merge-queue[bot]')
    runs-on: ubuntu-latest
    # The merge queue's run reads the pull request's title, to check it as it lands.
    permissions:
      contents: read
      pull-requests: read
    outputs:
      nix: \${{ steps.ci.outputs.nix }}
    steps:
      - id: ci
        uses: x-tech-laboratories/X-App/.github/actions/app-ci@main
` },
    { below: "steps of the nix job", start_indent: "  ", end_indent: "      ", text: `
  # Builds the deployed package${facts.desktop_package ? " and the desktop app" : ""}, so a dependency bump that breaks either fails here.
  nix:
    needs: ci
    if: needs.ci.outputs.nix != 'false'
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-nix@main
        with:
          targets: ./nix#default${facts.desktop_package ? " ./nix#desktop" : ""}
` },
    { below: "jobs", start_indent: "  ", end_indent: "  ", text: packages },
  ];
}

// ── Dependabot ───────────────────────────────────────────────────────────────

// The packages to ignore come last, so an app's own go on from them below, and entries for other folders after those.
const dependabot_part = `version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule:
      interval: weekly
    groups:
      # X-App and Halon in one pull request, so the Halon peer of X-App matches.
      x-tech:
        patterns: ["@x-tech-laboratories/*"]
      # Third-party patch and minor updates in one pull request; a major update comes on its own.
      npm:
        patterns: ["*"]
        exclude-patterns: ["@x-tech-laboratories/*"]
        update-types: [minor, patch]
    # Our own releases skip the default 3-day cooldown.
    cooldown:
      exclude: ["@x-tech-laboratories/*"]
    ignore:
      # The types follow the Node runtime, 24 in CI and the flakes, so their majors move with it by hand.
      - dependency-name: "@types/node"
        update-types: ["version-update:semver-major"]
`;

// ── Other workflows ──────────────────────────────────────────────────────────

const auto_merge_workflow = `name: Dependabot auto-merge

on: pull_request

concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  auto-merge:
    if: github.event.pull_request.user.login == 'dependabot[bot]'
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-dependabot-auto-merge@main
        with:
          github-token: \${{ secrets.GITHUB_TOKEN }}
`;

const upgrade_workflow = `name: X-App upgrade

# Keeps one "Update to X-App" issue open while the app is behind the latest X-App or a file X-App writes for it is.
on:
  schedule:
    - cron: "17 6 * * 1"
  workflow_dispatch:

jobs:
  upgrade-issue:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      issues: write
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-upgrade-issue@main
`;

const nix_cache_workflow = `# Builds this app's Nix packages and publishes them to the nix-cache release as a signed binary cache, through X-App's
# shared workflow.
name: nix-cache

on:
  push:
    branches: [main]
    # These alone change no package a host installs.
    paths-ignore: [docs/**, tests/**, .github/**, "**.md"]
  workflow_dispatch:

concurrency:
  group: nix-cache
  cancel-in-progress: false

jobs:
  nix-cache:
    permissions:
      contents: write
    uses: x-tech-laboratories/X-App/.github/workflows/nix-cache.yml@main
    secrets: inherit
`;

const lock_update_workflow = `# Updates the flake lock weekly and merges it once CI passes, through X-App's shared workflow.
name: nix-lock-update

on:
  schedule:
    # 22:55 in Jamaica, which keeps no daylight saving.
    - cron: "55 3 * * 1"
  workflow_dispatch:

concurrency:
  group: nix-lock-update
  cancel-in-progress: false

jobs:
  nix-lock-update:
    permissions:
      actions: write
      contents: write
      pull-requests: write
    uses: x-tech-laboratories/X-App/.github/workflows/nix-lock-update.yml@main
    with:
      app-id: \${{ vars.X_APPS_BOT_ID }}
    secrets: inherit
`;

const code_analysis_workflow = `name: Code analysis

# CodeQL's security and quality queries, weekly and by hand, never on a push: alerts to code scanning, findings to one issue.
on:
  schedule:
    - cron: "23 5 * * 3"
  workflow_dispatch:

permissions: {}

jobs:
  analysis:
    permissions:
      contents: read
      actions: read
      issues: write
      security-events: write
    uses: x-tech-laboratories/X-App/.github/workflows/code-analysis.yml@main
`;

// ── Nix ──────────────────────────────────────────────────────────────────────

// Text as Nix reads it between double quotes.
const nix_text = (text: string): string => text.replace(/["\\]|\$(?=\{)/g, (found) => `\\${found}`);

// The desktop app on the system's WebKit, one of a flake's packages wherever it has this input.
const wpe_node_input = `    # Not following nixpkgs: WPE-Node's binary cache has WPE WebKit built against its own, which takes hours to build.
    wpe-node.url = "github:WPE-Node/wpe-node";
`;

function flake_parts(facts: AppFacts): Part[] {
  return [
    {
      below: "inputs",
      end_indent: "    ",
      text: `{
  description = "${nix_text(facts.display_name)}";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    x-app.url = "github:x-tech-laboratories/X-App";
${facts.desktop_package ? wpe_node_input : ""}`,
    },
    {
      below: "outputs, laid over X-App's,",
      start_indent: "    ",
      end_indent: "      ",
      text: `  };

  outputs =
    inputs:
    inputs.nixpkgs.lib.recursiveUpdate (inputs.x-app.lib.app_flake inputs ../.) {
`,
    },
    { start_indent: "      ", text: "    };\n}\n" },
  ];
}

// ── Instructions for agents ──────────────────────────────────────────────────

const agents_part = (facts: AppFacts): string => `## X-Tech standards

- Follow the [Application Standard](https://x-tech-laboratories.github.io/standards/application/) and the
  [Design Guidelines](https://x-tech-laboratories.github.io/standards/design/), whose source is \`src/content/docs/standards/\`
  in [x-tech-laboratories.github.io](https://github.com/x-tech-laboratories/x-tech-laboratories.github.io). Ask before
  changing either, since a change applies to every X-app.
- **Look in X-App before building anything.** Before adding a feature, widget, helper or style, search X-App for it: the
  module table in its [README](https://github.com/x-tech-laboratories/X-App#readme), its
  [guides](https://github.com/x-tech-laboratories/X-App/tree/main/docs/guides), its source, by what the thing does and
  not only by name, [its decisions](https://github.com/x-tech-laboratories/X-App/blob/main/docs/decisions.md), its open and closed
  issues, its merged pull requests and its unmerged branches. Do the same in
  [Halon](https://github.com/x-tech-laboratories/Halon) for styling. Search \`origin/main\` after a \`git fetch\`, since a local
  checkout may be weeks behind.
  Use what is there; where it falls short, extend it there rather than writing a second one.
- **Say which kind of missing it is.** Report a gap as one of: not in X-App; in X-App but not connected to the app; or
  connected but broken. Name the file or pull request that shows it. "Missing" alone hides what is already built.
- **A follow-up is an issue.** Work a pull request leaves for later is filed as an issue before it merges, and the pull
  request links it; a line in its description is lost once it lands.
- **An app's code is only its own subject.** An app keeps its records, rules and outside services, declared through X-App.
  Anything another app could use, such as saving, syncing, history, forms, lists or a page's layout, goes into X-App, or
  Halon for styling, with tests, a README row and its guide, and the app then uses it. If that is out of reach, open an
  issue for it in X-App and say so.

## Keeping up with X-App

- Before other work, run \`npx x-app-upgrade\`. When X-App has moved on, update first, in a pull request of its own:
  move to the latest X-App, fix what Breaking lists, stop using what Deprecated lists, adopt what Added lists wherever
  ${facts.display_name} could use it, and drop ${facts.display_name}'s own workarounds for what Fixed lists.
- The weekly "Update to X-App" issue holds the same list; the update closes it.
- Run \`npx x-app files\` in that pull request. It writes the files X-App keeps for the app, such as the workflows and the
  marked part of this file, which nobody changes by hand; the app's own lines go outside the marked parts.
`;

// Download and install badges at the top of an app's README, matching the targets it ships.
function readme_badges_part(facts: AppFacts): string {
  const repo = `https://github.com/x-tech-laboratories/${facts.display_name}`;
  const download = `${repo}/releases/latest/download`;
  const badges = [
    ...(facts.desktop || facts.android ? [`[![Latest release](https://img.shields.io/github/v/release/x-tech-laboratories/${facts.display_name}?style=for-the-badge&logo=github&label=Release)](${repo}/releases/latest)`] : []),
    ...(facts.desktop
      ? [
          `[![Download AppImage](https://img.shields.io/badge/Linux-AppImage-blue?style=for-the-badge&logo=appimage&logoColor=white)](${download}/${facts.name}-x86_64.AppImage)`,
          `[![Download Flatpak](https://img.shields.io/badge/Linux-Flatpak-4A90D9?style=for-the-badge&logo=flatpak&logoColor=white)](${download}/${facts.name}-x86_64.flatpak)`,
        ]
      : []),
    ...(facts.android ? [`[![Download Android APK](https://img.shields.io/badge/Android-APK-3DDC84?style=for-the-badge&logo=android&logoColor=white)](${download}/${facts.name}.apk)`] : []),
    `[![Nix Flake](https://img.shields.io/badge/Nix-Flake-5277C3?style=for-the-badge&logo=nixos&logoColor=white)](nix/flake.nix)`,
  ].join("\n");
  const obtainium = facts.android ? `\n\n<a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/${repo}"><img alt="Get it on Obtainium" src="https://x-tech-laboratories.github.io/obtainium.png" height="48"></a>` : "";
  return `${badges}${obtainium}\n`;
}

// Lines in an unmarked README that belong to the download badges block X-App writes.
const is_download_badge_line = (line: string): boolean => /obtainium:\/\/add\/|\/releases\/latest(?:\/download\/|\))|\]\(nix\/flake\.nix\)/.test(line);

// Leading badge paragraphs (AI readiness, Liberapay/Ko-fi) that stay above X-App's download badges.
const is_header_badge_paragraph = (paragraph: string): boolean => paragraph.split("\n").every((line) => /^\[!\[AI readiness\]|^<a href="https:\/\/(?:liberapay\.com|ko-fi\.com)\//.test(line.trim()));

// Places X-App's marked download badges after the README heading and any top-of-file status/donate badges, replacing
// unmanaged download or Obtainium badges while keeping all of the app's own prose and sections.
const readme_badges = (fresh: string): Merge => ({
  is_safe: (text) => text.startsWith("# "),
  merge: (text) => {
    const paragraphs = text
      .trimEnd()
      .split(/\n{2,}/)
      .map((block) => block.split("\n").filter((line) => !is_download_badge_line(line)).join("\n").trim())
      .filter(Boolean);
    let split = paragraphs.length > 0 && paragraphs[0]!.startsWith("# ") ? 1 : 0;
    while (split < paragraphs.length && is_header_badge_paragraph(paragraphs[split]!)) split += 1;
    const above = paragraphs.slice(0, split).join("\n\n");
    const below = paragraphs.slice(split).join("\n\n");
    return `${above ? `${above}\n\n` : ""}${fresh}${below ? `\n${below}\n` : ""}`;
  },
});

// ── Every file ───────────────────────────────────────────────────────────────

const ignored = (facts: AppFacts): string[] => [".claude/", "node_modules", "out/", "dist/", "result", "result-*", "*.tsbuildinfo", "dev-data/", "coverage/", ...(facts.android ? ["android/", "capacitor.config.json"] : [])];

const tsconfig = `${JSON.stringify({ extends: "@x-tech-laboratories/x-app/config/tsconfig/app.json" }, null, 2)}\n`;

// Every file X-App writes for an app, `about` being what a new app's AGENTS.md opens with.
export function app_files(facts: AppFacts, about = `# Instructions for AI agents\n\n`): AppFile[] {
  return [
    file_with_parts(".github/workflows/ci.yml", ci_parts(facts)),
    whole_file(".github/workflows/nix-cache.yml", nix_cache_workflow),
    whole_file(".github/workflows/nix-lock-update.yml", lock_update_workflow),
    whole_file(".github/workflows/x-app-upgrade.yml", upgrade_workflow),
    whole_file(".github/workflows/code-analysis.yml", code_analysis_workflow),
    whole_file(".github/workflows/dependabot-auto-merge.yml", auto_merge_workflow),
    file_with_parts(".github/dependabot.yml", [{ below: "ignored packages, then entries for other folders,", text: dependabot_part }]),
    file_with_parts(".gitignore", [{ below: "ignored paths", text: `${ignored(facts).join("\n")}\n` }], { merge_of: ignored_paths }),
    unmarked_file("tsconfig.json", tsconfig, (given) => is_same_json(given, tsconfig)),
    lint_file(),
    file_with_parts("nix/flake.nix", flake_parts(facts)),
    unmarked_file("LICENSE", readFileSync(new URL("../LICENSE", import.meta.url), "utf8")),
    file_with_parts("AGENTS.md", [{ below: "instructions", text: `\n${agents_part(facts)}\n` }], { above: about, merge_of: shared_sections }),
    link_file("CLAUDE.md", "AGENTS.md"),
    file_with_parts("README.md", [{ text: readme_badges_part(facts) }], { above: `# ${facts.display_name}\n\n`, merge_of: readme_badges }),
  ].map(with_any_line_ends);
}

// ── Reading ──────────────────────────────────────────────────────────────────

// A file's text in a folder, a link as `text_of_link` gives it, or null where there is none.
export function read_app_file(folder: string, path: string): string | null {
  const target = join(folder, path);
  const found = lstatSync(target, { throwIfNoEntry: false });
  if (!found) return null;
  return found.isSymbolicLink() ? text_of_link(readlinkSync(target)) : readFileSync(target, "utf8");
}

const is_current = (file: AppFile, text: string | null): boolean => text !== null && file.update(text) === text;

// The files X-App writes for the app in a folder, or null where it is no app that is one object.
function app_files_of(folder: string): AppFile[] | null {
  const read = (path: string) => (existsSync(join(folder, path)) ? readFileSync(join(folder, path), "utf8") : null);
  const paths = ["app.json", "src/app.ts", "src/app.tsx"].filter((path) => read(path) !== null);
  return is_one_object_app({ paths, read }) ? app_files(facts_of(read("app.json")!, read("package.json")!)) : null;
}

const behind_in = (folder: string, files: readonly AppFile[]): AppFile[] => files.filter((file) => !is_current(file, read_app_file(folder, file.path)));

// The paths of the files not as X-App writes them, app.json alone where it gives no facts, or null where the app is not one object.
export function files_behind(folder: string): string[] | null {
  try {
    const files = app_files_of(folder);
    return files && behind_in(folder, files).map((file) => file.path);
  } catch {
    return ["app.json"];
  }
}

// ── Comparing a change ───────────────────────────────────────────────────────

// An app's files on one side of a change; no facts where it was no one-object app yet.
export interface AppFilesSide {
  facts: AppFacts | null;
  read: (path: string) => Promise<string | null>;
}

// The files a change leaves unlike X-App's: altered by it, in what was marked X-App's or the facts that is made from, or only behind.
export async function compare_app_files(before: AppFilesSide, after: AppFilesSide & { facts: AppFacts }): Promise<AppFilesReport> {
  const report: AppFilesReport = { by_hand: [], behind: [] };
  const old_files = before.facts && app_files(before.facts);
  for (const [index, file] of app_files(after.facts).entries()) {
    const text = await after.read(file.path);
    if (is_current(file, text)) continue;
    const old_text = await before.read(file.path);
    const part_of = (given: string | null) => (given === null ? null : file.x_app_part(given));
    const has_new_facts = Boolean(old_files) && old_files![index]!.text !== file.text;
    const old_part = part_of(old_text);
    (part_of(text) !== old_part || (has_new_facts && old_part !== null) ? report.by_hand : report.behind).push(file.path);
  }
  return report;
}

// ── The command ──────────────────────────────────────────────────────────────

// What a file loses and gains, line by line.
function changes(before: string, after: string, most = Infinity): string {
  const lines = edit_lines(with_unix_ends(before), with_unix_ends(after)).filter((line) => line.kind !== "context");
  const left_out = lines.length > most ? `\n    … and ${lines.length - most} more lines` : "";
  return lines.slice(0, most).map((line) => `\n    ${line.kind === "added" ? "+" : "-"} ${line.text}`).join("") + left_out;
}

function why_kept(file: AppFile, text: string): string {
  if (file.is_link) return `it is to be a link to ${file.text.slice(text_of_link("").length)}. Move what it says there and delete it.`;
  if (text.startsWith(text_of_link(""))) return "it is a link. Make it a file of its own.";
  return `it is not marked as X-App's, or its markers are damaged. npx x-app files --replace ${file.path} would change it so; lines the app needs then go back outside X-App's parts:${changes(text, file.replace(text), 60)}`;
}

// What to write over a file's text, or null to keep the file: a link is never written through.
function updated_text(file: AppFile, text: string | null, is_replaced: boolean): string | null {
  if (text === null) return file.text;
  if (text.startsWith(text_of_link(""))) return null;
  return file.update(text) ?? (is_replaced ? file.replace(text) : null);
}

// `x-app files [--check] [--replace <path>]...`: writes every file that is missing or behind, saying what became of each.
export function run_files(app_folder: string, args: readonly string[], say: (line: string) => void): void {
  const { values } = parseArgs({ args: [...args], options: { check: { type: "boolean" }, replace: { type: "string", multiple: true } } });
  const files = app_files_of(app_folder);
  if (!files) throw new Error("x-app files is for an app that is one object, with app.json beside src/app.ts.");
  const replaced = values.replace ?? [];
  const unknown = replaced.filter((path) => !files.some((file) => file.path === path && !file.is_link));
  if (unknown.length > 0) throw new Error(`X-App writes no ${unknown.join(", ")}.`);
  const behind = behind_in(app_folder, files);
  if (behind.length === 0) return say("Every file X-App writes is up to date.");

  if (values.check) {
    for (const { path } of behind) say(`${path} ${read_app_file(app_folder, path) === null ? "is missing" : "differs"}`);
    throw new Error("Run npx x-app files, which writes them.");
  }

  let kept = 0;
  for (const file of behind) {
    const text = read_app_file(app_folder, file.path);
    const updated = updated_text(file, text, replaced.includes(file.path));
    if (updated === null) {
      kept += 1;
      say(`Kept ${file.path}: ${why_kept(file, text!)}`);
      continue;
    }
    // Said before writing, so nothing goes unseen.
    say(text === null ? `Wrote ${file.path}` : `Writing ${file.path}:${changes(text, updated)}`);
    write_app_file(app_folder, { ...file, text: updated });
  }
  if (kept > 0) throw new Error(`${kept} of the files X-App writes ${kept === 1 ? "was" : "were"} kept, for the reasons above.`);
}

// Writes one file or link into a folder and gives its path there.
export function write_app_file(folder: string, file: Pick<AppFile, "path" | "text" | "is_link">): string {
  const target = join(folder, file.path);
  mkdirSync(dirname(target), { recursive: true });
  if (file.is_link) symlinkSync(file.text.slice(text_of_link("").length), target);
  else writeFileSync(target, file.text);
  return target;
}
