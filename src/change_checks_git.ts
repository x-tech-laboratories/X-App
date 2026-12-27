// Reads a change for the change checks from git: the files changed since a base with the lines each added, the commits
// since it, package.json and vitest.config.ts before and after, the licence each new dependency declares as installed, and
// the advisories npm audit reports against the lockfile before and after, and the migrations the last release shipped.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { run_program } from "./agent/programs.ts";
import { compare_app_files, facts_of, read_app_file, text_of_link, type AppFacts } from "./app_files.ts";
import { is_one_object_app, tree_findings, type Tree } from "./tree_checks.ts";
import { new_dependencies, advisories_of, migration_file, lint_baseline_path, type Advisory, type LintFinding, type AdvisoryReports, type AppFilesReport, type BeforeAndAfter, type Change, type ChangedFile, type Commit, type Manifest } from "./change_checks.ts";

// ── Git ──────────────────────────────────────────────────────────────────────

async function git(args: string[], folder: string): Promise<string> {
  const result = await run_program(["git", "-c", "core.quotePath=false", ...args], { cwd: folder, stdout: "keep", stderr: "keep" });
  if (result.exit_code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || `exit ${result.exit_code}`}`);
  return result.stdout;
}

// A file's text at a commit, or null where it does not exist there.
async function file_at(folder: string, commit: string, path: string): Promise<string | null> {
  return git(["show", `${commit}:${path}`], folder).catch(() => null);
}

function file_on_disk(folder: string, path: string): string | null {
  const full = join(folder, path);
  return existsSync(full) ? readFileSync(full, "utf8") : null;
}

// The owner/name of a GitHub remote's address over ssh or https, or "" for anything else.
export function repository_of_remote(url: string): string {
  return /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1] ?? "";
}

// ── Reading ──────────────────────────────────────────────────────────────────

export interface ReadChangeOptions {
  // Whether uncommitted and untracked files count too, for a checkout being worked in; otherwise base...HEAD.
  working_tree?: boolean;
  // The repository as owner/name; read from the origin remote when left out.
  repository?: string;
}

const status_of: Record<string, ChangedFile["status"]> = { A: "added", M: "modified", D: "deleted", R: "renamed", C: "added", T: "modified" };

// Every file changed since the branch left the base, with the lines each added and its text after the change.
export async function read_changed_files(folder: string, base: string, working_tree = false): Promise<ChangedFile[]> {
  const range = working_tree ? [base] : [`${base}...HEAD`];
  const files = new Map<string, ChangedFile>();
  for (const line of (await git(["diff", "--no-ext-diff", "--name-status", "--find-renames", ...range], folder)).split("\n").filter(Boolean)) {
    const [code = "M", ...paths] = line.split("\t");
    const path = paths.at(-1)!;
    const status = status_of[code.charAt(0)] ?? "modified";
    files.set(path, { path, status, added: [], ...(status === "renamed" && paths.length > 1 ? { from: paths[0]!, is_same: code === "R100" } : {}) });
  }

  let current: ChangedFile | undefined;
  let in_header = false;
  let next_line = 0;
  for (const line of (await git(["diff", "--no-ext-diff", "--unified=0", "--no-color", "--find-renames", "--src-prefix=a/", "--dst-prefix=b/", ...range], folder)).split("\n")) {
    if (line.startsWith("diff --git ")) {
      in_header = true;
      current = undefined;
    } else if (in_header && line.startsWith("+++ ")) current = files.get(line.slice(6));
    else if (line.startsWith("@@")) {
      in_header = false;
      next_line = Number(/\+(\d+)/.exec(line)?.[1] ?? 0);
    } else if (!in_header && line.startsWith("+") && current) current.added.push({ line: next_line++, text: line.slice(1) });
  }

  for (const file of files.values()) {
    if (file.status === "deleted") continue;
    const text = working_tree ? file_on_disk(folder, file.path) : await file_at(folder, "HEAD", file.path);
    if (text !== null) file.text = text;
  }
  if (working_tree) {
    for (const path of (await git(["ls-files", "--others", "--exclude-standard"], folder)).split("\n").filter(Boolean)) {
      const text = readFileSync(join(folder, path), "utf8");
      files.set(path, { path, status: "added", added: text.split("\n").map((each, index) => ({ line: index + 1, text: each })), text });
    }
  }
  return [...files.values()];
}

// The commits since the base, merges left out, oldest last as git lists them.
export async function read_commits(folder: string, base: string): Promise<Commit[]> {
  const log = await git(["log", "--no-merges", "--format=%H%x00%an%x00%B%x1e", `${base}..HEAD`], folder);
  return log
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha = "", author = "", message = ""] = entry.split("\x00");
      return { sha, author, message: message.trim() };
    });
}

// The licence a package installed in the folder declares, or null when it is not installed or does not say.
export function installed_licence(folder: string, name: string): string | null {
  const text = file_on_disk(folder, join("node_modules", name, "package.json"));
  if (text === null) return null;
  const licence = (JSON.parse(text) as { license?: unknown }).license;
  if (typeof licence === "string" && licence) return licence;
  if (licence && typeof licence === "object" && typeof (licence as { type?: unknown }).type === "string") return (licence as { type: string }).type;
  return null;
}

function parse_or_null(text: string | null): Manifest | null {
  try {
    return text === null ? null : (JSON.parse(text) as Manifest);
  } catch {
    return null;
  }
}

// Where an app keeps its vitest config, as the standard lays it out, then where X-App and older apps keep it.
export const vitest_config_paths = ["config/vitest.config.ts", "vitest.config.ts"];

// The vitest config before and after, each from the first of those places that holds one, so a config moved into config/ still compares.
async function read_vitest_config(folder: string, base: string, after: (path: string) => Promise<string | null>): Promise<BeforeAndAfter> {
  const first = async (read: (path: string) => Promise<string | null>) => {
    for (const path of vitest_config_paths) {
      const text = await read(path);
      if (text !== null) return text;
    }
    return null;
  };
  return { before: await first((path) => file_at(folder, base, path)), after: await first(after) };
}

// ── Advisories ───────────────────────────────────────────────────────────────

// The advisories npm audit reports against the lockfile in a folder, from the registry; dev dependencies left out when asked.
export async function audit_folder(folder: string, omit_dev = false): Promise<Advisory[]> {
  const result = await run_program(["npm", "audit", "--package-lock-only", "--json", ...(omit_dev ? ["--omit=dev"] : [])], { cwd: folder, stdout: "keep", stderr: "keep" });
  let report: unknown;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    throw new Error(`npm audit gave no report: ${result.stderr.trim() || `exit ${result.exit_code}`}`);
  }
  const error = (report as { error?: { summary?: string } }).error;
  if (error) throw new Error(`npm audit failed: ${error.summary ?? "no reason given"}`);
  return advisories_of(report);
}

// The advisories against the base's lockfile, audited in a folder of its own holding the base's manifests; null where the base has no lockfile.
async function audit_base(folder: string, base: string): Promise<Advisory[] | null> {
  const lock = await file_at(folder, base, "package-lock.json");
  const manifest = await file_at(folder, base, "package.json");
  if (lock === null || manifest === null) return null;
  const copy = mkdtempSync(join(tmpdir(), "x-app-check-audit-"));
  try {
    writeFileSync(join(copy, "package-lock.json"), lock);
    writeFileSync(join(copy, "package.json"), manifest);
    const workspaces = (parse_or_null(manifest) as { workspaces?: unknown } | null)?.workspaces;
    for (const workspace of Array.isArray(workspaces) ? workspaces.filter((each): each is string => typeof each === "string" && !each.includes("*")) : []) {
      const text = await file_at(folder, base, `${workspace}/package.json`);
      if (text === null) continue;
      mkdirSync(dirname(join(copy, workspace, "package.json")), { recursive: true });
      writeFileSync(join(copy, workspace, "package.json"), text);
    }
    return await audit_folder(copy);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

// The advisories before and after a change, read when the advisories check asks for them, since npm audit asks the registry.
export async function read_advisories(folder: string, base: string): Promise<AdvisoryReports> {
  return { before: await audit_base(folder, base), after: await audit_folder(folder), shipped: await audit_folder(folder, true) };
}

// ── Lint ─────────────────────────────────────────────────────────────────────

// The findings of the repository's own oxlint, with its own config, run on the checkout.
export async function run_lint(folder: string): Promise<LintFinding[]> {
  const result = await run_program([join(folder, "node_modules", ".bin", "oxlint"), "--format", "json"], { cwd: folder, stdout: "keep", stderr: "keep" });
  let report: { diagnostics?: { code?: string; filename?: string; severity?: string; labels?: { span?: { line?: number } }[] }[] };
  try {
    report = JSON.parse(result.stdout) as typeof report;
  } catch {
    throw new Error(`oxlint gave no report: ${result.stderr.trim() || `exit ${result.exit_code}`}`);
  }
  return (report.diagnostics ?? []).map((each) => ({ rule: each.code ?? "unknown", file: each.filename ?? "", line: each.labels?.[0]?.span?.line ?? 0, severity: each.severity === "error" ? "error" : "warning" }));
}

// ── Migrations ───────────────────────────────────────────────────────────────

// The last release tag before the base, a v and a number, with the migrations it holds; null where there is none.
export async function read_released_migrations(folder: string, base: string): Promise<{ tag: string; paths: string[] } | null> {
  const tag = (await git(["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", base], folder).catch(() => "")).trim();
  if (!tag) return null;
  const paths = (await git(["ls-tree", "-r", "--name-only", tag], folder)).split("\n").filter((path) => migration_file.test(path));
  return { tag, paths };
}

// ── Tree ─────────────────────────────────────────────────────────────────────

// The checkout's tracked files as they are on disk.
export async function read_tree(folder: string): Promise<Tree> {
  const paths = (await git(["ls-files"], folder)).split("\n").filter(Boolean);
  return { paths, read: (path) => file_on_disk(folder, path) };
}

export async function run_tree(folder: string): Promise<LintFinding[]> {
  return tree_findings(await read_tree(folder));
}

// Whether the repository was an app that is one object at a commit.
async function was_one_object(folder: string, commit: string, package_json: string | null): Promise<boolean> {
  const paths = (await git(["ls-tree", "-r", "--name-only", commit], folder)).split("\n").filter(Boolean);
  return is_one_object_app({ paths, read: (path) => (path === "package.json" ? package_json : null) });
}

// ── X-App's files ────────────────────────────────────────────────────────────

// A file's text at a commit, a link as the files' templates give one, or null where there is none.
async function app_file_at(folder: string, commit: string, path: string): Promise<string | null> {
  const text = await file_at(folder, commit, path);
  const is_link = text !== null && (await git(["ls-tree", commit, "--", path], folder)).startsWith("120000 ");
  return is_link ? text_of_link(text) : text;
}

// The facts at the base, null where its app.json gives none, which the change may be there to put right.
function facts_or_null(app_json: string, package_json: string): AppFacts | null {
  try {
    return facts_of(app_json, package_json);
  } catch {
    return null;
  }
}

// The files X-App writes for an app that is one object, compared at the base and after the change.
async function read_app_files(folder: string, base: string, working_tree: boolean, package_json: BeforeAndAfter, was_one: boolean, is_one: boolean): Promise<AppFilesReport> {
  const read = async (path: string) => (working_tree ? read_app_file(folder, path) : app_file_at(folder, "HEAD", path));
  if (!is_one) throw new Error("the app was one object and no longer is: that takes app.json, which npx x-app facts writes, beside src/app.ts, and X-App in package.json");
  const old_app = was_one ? await file_at(folder, base, "app.json") : null;
  return compare_app_files(
    { facts: old_app === null ? null : facts_or_null(old_app, package_json.before!), read: (path) => app_file_at(folder, base, path) },
    { facts: facts_of((await read("app.json"))!, package_json.after!), read },
  );
}

// The whole change since the base, as the change checks take it, with the base resolved to its commit.
export async function read_change(folder: string, base: string, options: ReadChangeOptions = {}): Promise<Change> {
  const working_tree = options.working_tree ?? false;
  const after = (path: string) => (working_tree ? Promise.resolve(file_on_disk(folder, path)) : file_at(folder, "HEAD", path));
  const package_json = { before: await file_at(folder, base, "package.json"), after: await after("package.json") };
  const added = new_dependencies(parse_or_null(package_json.before), parse_or_null(package_json.after));
  const one_object = { before: await was_one_object(folder, base, package_json.before), after: working_tree ? is_one_object_app(await read_tree(folder)) : await was_one_object(folder, "HEAD", package_json.after) };
  const repository = options.repository ?? repository_of_remote(await git(["remote", "get-url", "origin"], folder).catch(() => ""));
  return {
    repository,
    base: (await git(["rev-parse", "--verify", `${base}^{commit}`], folder)).trim(),
    files: await read_changed_files(folder, base, working_tree),
    commits: await read_commits(folder, base),
    package_json,
    vitest_config: await read_vitest_config(folder, base, after),
    licences: Object.fromEntries(added.map((name) => [name, installed_licence(folder, name)])),
    ...(existsSync(join(folder, "package-lock.json")) ? { advisories: () => read_advisories(folder, base) } : {}),
    lint_baseline: { before: await file_at(folder, base, lint_baseline_path), after: await after(lint_baseline_path) },
    one_object,
    ...(one_object.before || one_object.after ? { app_files: () => read_app_files(folder, base, working_tree, package_json, one_object.before, one_object.after) } : {}),
    ...(existsSync(join(folder, "node_modules", ".bin", "oxlint")) ? { lint: () => run_lint(folder) } : {}),
    tree: () => run_tree(folder),
    released_migrations: await read_released_migrations(folder, base),
  };
}
