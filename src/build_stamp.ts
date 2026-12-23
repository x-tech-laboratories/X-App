// Which build of an app is running: the commit it was built from, the release build number, the X-App version inside
// it, and its licence and source, read once at build time from the environment or the git checkout and written beside
// the build as build.json, which a host reads at start. A value nothing gave stays null, shown as Unknown, never guessed.

// ── Imports ──────────────────────────────────────────────────────────────────

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ── Stamp ────────────────────────────────────────────────────────────────────

export interface BuildStamp {
  // The full commit, and whether the tree had changes beyond it.
  commit: string | null;
  dirty: boolean;
  // The release's build number, such as "70" in "0.2.0 (build 70)".
  build: string | null;
  x_app_version: string | null;
  // The app's SPDX licence id and its source repository as a web address, from its package.json.
  license: string | null;
  repository: string | null;
}

export const build_stamp_file = "build.json";

export type RunGit = (args: readonly string[], cwd: string) => string | null;

function git(args: readonly string[], cwd: string): string | null {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
  } catch {
    return null;
  }
}

function read_json(file: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// A package.json repository as a web address: "git+https://…/X.git", { url }, or "github:owner/name".
export function repository_address(repository: unknown): string | null {
  const raw = typeof repository === "string" ? repository : repository && typeof repository === "object" ? (repository as { url?: unknown }).url : undefined;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const text = raw.trim();
  const shorthand = /^(github|gitlab|bitbucket):([\w.-]+\/[\w.-]+)$/.exec(text) ?? (/^([\w.-]+\/[\w.-]+)$/.test(text) ? ["", "github", text] : null);
  if (shorthand) return `https://${shorthand[1]}.${shorthand[1] === "bitbucket" ? "org" : "com"}/${shorthand[2]}`;
  const ssh = /^(?:git\+)?ssh:\/\/git@([^/]+)\/(.+?)(?:\.git)?$/.exec(text) ?? /^git@([^:]+):(.+?)(?:\.git)?$/.exec(text);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  const web = /^(?:git\+)?(https?:\/\/.+?)(?:\.git)?\/?$/.exec(text);
  return web ? web[1]! : null;
}

// A commit as Nix's flake gives it, whose dirtyRev ends in -dirty; anything but a hex commit is no commit.
function commit_of(text: string | undefined): { commit: string; dirty: boolean } | null {
  const match = /^([0-9a-f]{7,40})(-dirty)?$/i.exec(text?.trim() ?? "");
  return match ? { commit: match[1]!.toLowerCase(), dirty: match[2] !== undefined } : null;
}

// The stamp for the app whose package.json is in app_root: X_APP_COMMIT (Nix), else GITHUB_SHA (CI), else the checkout's
// HEAD; X_APP_BUILD_NUMBER, else GITHUB_RUN_NUMBER on GitHub Actions; X-App's version from its own package.json.
export function stamp_from(env: Readonly<Record<string, string | undefined>>, app_root: string, run_git: RunGit = git): BuildStamp {
  const app = read_json(join(app_root, "package.json")) ?? {};
  let found = commit_of(env.X_APP_COMMIT) ?? commit_of(env.GITHUB_SHA);
  if (!found && existsSync(join(app_root, ".git"))) {
    const head = commit_of(run_git(["rev-parse", "HEAD"], app_root) ?? undefined);
    if (head) found = { commit: head.commit, dirty: (run_git(["status", "--porcelain"], app_root) ?? "") !== "" };
  }
  const number = env.X_APP_BUILD_NUMBER ?? (env.GITHUB_ACTIONS === "true" ? env.GITHUB_RUN_NUMBER : undefined);
  return {
    commit: found?.commit ?? null,
    dirty: found?.dirty ?? false,
    build: number && /^\d+$/.test(number.trim()) ? number.trim() : null,
    x_app_version: x_app_version(),
    license: typeof app.license === "string" && app.license.trim() !== "" ? app.license.trim() : null,
    repository: repository_address(app.repository),
  };
}

// X-App's own version, from the package.json one folder up from this module, in src or in dist alike.
export function x_app_version(): string | null {
  const version = read_json(fileURLToPath(new URL("../package.json", import.meta.url)))?.version;
  return typeof version === "string" ? version : null;
}

// The nearest folder at or above start holding a package.json other than X-App's own.
export function app_root_of(start: string): string | null {
  for (let folder = start; ; folder = dirname(folder)) {
    const name = read_json(join(folder, "package.json"))?.name;
    if (name !== undefined && name !== "@x-tech-laboratories/x-app") return folder;
    if (dirname(folder) === folder) return null;
  }
}

function is_stamp(value: unknown): value is BuildStamp {
  const stamp = value as BuildStamp | null;
  return !!stamp && typeof stamp === "object" && typeof stamp.dirty === "boolean" && ["commit", "build", "x_app_version", "license", "repository"].every((key) => stamp[key as keyof BuildStamp] === null || typeof stamp[key as keyof BuildStamp] === "string");
}

// The running program's stamp: read now in a git checkout, as in development, where an older build.json may lie about;
// else the build.json its build left beside it or in out/web; else whatever the environment says.
export function read_build_stamp(script: string | undefined = process.argv[1], env: Readonly<Record<string, string | undefined>> = process.env): BuildStamp {
  const here = script ? dirname(script) : process.cwd();
  const root = app_root_of(here) ?? process.cwd();
  if (existsSync(join(root, ".git"))) return stamp_from(env, root);
  for (const file of [join(here, build_stamp_file), join(root, "out", "web", build_stamp_file), join(root, "out", "main", build_stamp_file)]) {
    const stamp = read_json(file);
    if (is_stamp(stamp)) return stamp;
  }
  return stamp_from(env, root);
}
