// Checks on a change, such as a pull request, that any repository's CI can run: its commit messages, secrets, debug
// leftovers and long comments in the lines it added, its coverage floor, imports of libraries X-App wraps, the licences
// of new dependencies, the npm advisories it brings in or ships, released migrations it edits, behaviour it changes with
// no test, and its pull request's title. Each check works on a change already described, so
// it runs anywhere and its tests need no repository; `change_checks_git` reads a change from git and `x-app-check` runs
// the checks from a CI job.

// ── Imports ──────────────────────────────────────────────────────────────────

import satisfies from "spdx-satisfies";

// ── Shapes ───────────────────────────────────────────────────────────────────

export type GateOutcome = "passed" | "failed" | "warning" | "skipped";

export interface GateResult {
  // The check's name, such as "secrets".
  gate: string;
  outcome: GateOutcome;
  // What it found, one line each, such as "src/a.ts:12 logs to the console".
  findings: string[];
}

export interface ChangedFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  // The path a renamed file had before the change.
  from?: string;
  // Whether a renamed file says exactly what it did.
  is_same?: boolean;
  // The lines the change added, each with its line number in the new file.
  added: { line: number; text: string }[];
  // The whole file after the change; left out for a deleted file.
  text?: string;
}

export interface Commit {
  sha: string;
  message: string;
  // The author's name as git keeps it, such as "dependabot[bot]"; left out where it is not known.
  author?: string;
}

// Whether a commit was written by a bot, such as Dependabot or a workflow, which carries no trailer of a tool's help.
export function is_bot_commit(commit: Commit): boolean {
  return commit.author?.endsWith("[bot]") ?? false;
}

// A file's text before and after the change, null where it does not exist.
export interface BeforeAndAfter {
  before: string | null;
  after: string | null;
}

export interface Change {
  // The repository as owner/name, such as "x-tech-laboratories/X-App", or "" when it is not known.
  repository: string;
  // The commit the change is measured from, as read_change resolved it.
  base?: string;
  files: ChangedFile[];
  commits: Commit[];
  package_json: BeforeAndAfter;
  vitest_config: BeforeAndAfter;
  // The licence each new dependency declares as installed, null where it does not say.
  licences: Record<string, string | null>;
  // Other text the change hands on, such as a run's report, searched for secrets too.
  texts?: { name: string; text: string }[];
  // Reads the advisories against the dependencies before and after the change; left out where none can be read.
  advisories?: () => Promise<AdvisoryReports>;
  // The lint baseline, config/conformance-baseline.json, before and after the change.
  lint_baseline?: BeforeAndAfter;
  // Whether the repository was, and is, an app that is one object, for which no baseline is an empty one.
  one_object?: { before: boolean; after: boolean };
  // Runs the repository's linter on the checkout; left out where it has none.
  lint?: () => Promise<LintFinding[]>;
  // Runs the tree checks on the whole checkout, the Application Standard's rules for its files and settings.
  tree?: () => Promise<LintFinding[]>;
  // Compares the files X-App writes for an app with what it writes now; left out but for an app that is or was one object.
  app_files?: () => Promise<AppFilesReport>;
  // The migrations the last release before the base shipped, and its tag; null where nothing was released.
  released_migrations?: { tag: string; paths: string[] } | null;
  // The pull request's title, which becomes the commit on main; left out where there is none, as in a merge queue.
  title?: string;
}

// The files X-App writes for an app that say something else: altered by the change itself, or only behind the X-App installed.
export interface AppFilesReport {
  by_hand: string[];
  behind: string[];
}

// One finding of the linter: its rule, such as "import(extensions)", where, and whether it is an error or a warning.
export interface LintFinding {
  rule: string;
  file: string;
  line: number;
  severity: "error" | "warning";
}

// The warnings a repository carries for now, counted by rule and file; the counts only fall.
export type LintBaseline = Record<string, Record<string, number>>;

export type Severity = "info" | "low" | "moderate" | "high" | "critical";

// One published advisory against one package, as npm audit names it.
export interface Advisory {
  package: string;
  // The advisory's address, such as https://github.com/advisories/GHSA-…, or its number where it has none.
  id: string;
  title: string;
  severity: Severity;
}

export interface AdvisoryReports {
  // Against the lockfile at the base, null where the base has none.
  before: Advisory[] | null;
  // Against the lockfile after the change, dev dependencies included.
  after: Advisory[];
  // Against the dependencies after the change that ship, dev dependencies left out.
  shipped: Advisory[];
}

export interface ChangeCheckOptions {
  // The trailer every commit carries in the organisations below and no other commit carries; null for no rule.
  commit_trailer: string | null;
  trailer_organisations: string[];
  // What a commit message may not say outside its trailer; null for no rule.
  ai_mention: RegExp | null;
  // Packages X-App wraps, which an app imports through X-App; a name ending in "/" covers a whole scope.
  wrapped_libraries: string[];
  // Repositories, as owner/name, that wrap those packages and so may import them.
  wrapping_repositories: string[];
  // SPDX licences a new dependency may have, or a package's licence text exactly as it writes it.
  allowed_licences: string[];
}

// ── Defaults ─────────────────────────────────────────────────────────────────

// X-Tech Laboratories' rules: the Assisted-by trailer, X-App's wrapped libraries, and licences GPL-3.0-or-later can take in.
export const x_tech_options: ChangeCheckOptions = {
  commit_trailer: "Assisted-by",
  trailer_organisations: ["x-tech-laboratories"],
  ai_mention: /\b(claude(?!\.md\b)|anthropic|co-authored-by|generated with|ai[- ]generated|chatgpt|copilot)\b/i,
  wrapped_libraries: ["drizzle-orm", "@tanstack/react-table", "lucide-react", "marked", "dompurify", "@tiptap/", "fflate", "rrule", "frimousse", "squarify", "react-error-boundary", "es-module-lexer", "hookable", "parse-duration", "pretty-bytes", "emojibase", "emojibase-data", "@sqlite.org/sqlite-wasm", "@modelcontextprotocol/server", "@fastify/session", "nodemailer", "sshpk", "diff", "parse-diff", "@lingui/"],
  wrapping_repositories: ["x-tech-laboratories/X-App"],
  allowed_licences: ["0BSD", "MIT", "MIT-0", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "Zlib", "Unlicense", "CC0-1.0", "CC-BY-3.0", "CC-BY-4.0", "BlueOak-1.0.0", "Python-2.0", "Artistic-2.0", "MPL-2.0", "LGPL-2.1-or-later", "LGPL-3.0-or-later", "GPL-3.0-only", "GPL-3.0-or-later"],
};

function options_with_defaults(options: Partial<ChangeCheckOptions>): ChangeCheckOptions {
  return { ...x_tech_options, ...options };
}

// ── Results ──────────────────────────────────────────────────────────────────

export function passed(gate: string): GateResult {
  return { gate, outcome: "passed", findings: [] };
}

export function skipped(gate: string, why: string): GateResult {
  return { gate, outcome: "skipped", findings: [why] };
}

function verdict(gate: string, findings: string[], outcome: "failed" | "warning" = "failed"): GateResult {
  return findings.length ? { gate, outcome, findings } : passed(gate);
}

// ── Code only ────────────────────────────────────────────────────────────────

const string_literal = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;
// A [ always opens a class, never a plain character, so a line of many [] has one reading and no backtracking blow-up.
const regex_literal = /(^|[(,=:[!&|?{};])(\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n[])+\/[dgimsuvy]*/g;

// A line of code with its strings and regular expressions blanked, so a check reads only the code around them.
export function code_only(line: string): string {
  return line.replace(string_literal, '""').replace(regex_literal, "$1$2/./");
}

export const code_file = /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|nix|sh)$/;

// ── Commits ──────────────────────────────────────────────────────────────────

const conventional = /^(feat|fix|build|chore|ci|docs|style|refactor|perf|test|revert)(\([^)]+\))?!?: \S/;

function escape_pattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Whether the repository's commits carry the trailer, by the organisation that owns it.
export function needs_trailer(repository: string, options: Partial<ChangeCheckOptions> = {}): boolean {
  const { commit_trailer, trailer_organisations } = options_with_defaults(options);
  const owner = repository.split("/")[0]!.toLowerCase();
  return commit_trailer !== null && trailer_organisations.some((organisation) => organisation.toLowerCase() === owner);
}

// Conventional Commits; the trailer where it is needed, but on a bot's commits, and nowhere else; no AI mention outside it.
export function check_commits(commits: readonly Commit[], trailer_needed: boolean, options: Partial<ChangeCheckOptions> = {}): GateResult {
  const { commit_trailer, trailer_organisations, ai_mention } = options_with_defaults(options);
  const trailer = commit_trailer === null ? null : new RegExp(`^${escape_pattern(commit_trailer)}: .+$`, "m");
  const findings: string[] = [];
  for (const commit of commits) {
    const [subject = ""] = commit.message.split("\n");
    const short = commit.sha.slice(0, 7);
    // A subject that holds a secret is left out of the finding, so the log never repeats it.
    if (!conventional.test(subject)) findings.push(secret_kind(subject) ? `${short}'s subject is not a Conventional Commit` : `${short} "${subject}" is not a Conventional Commit`);
    if (trailer && trailer_needed && !is_bot_commit(commit) && !trailer.test(commit.message)) findings.push(`${short} has no ${commit_trailer} trailer`);
    if (trailer && !trailer_needed && trailer.test(commit.message)) findings.push(`${short} has an ${commit_trailer} trailer, which only ${trailer_organisations.join(" and ")} repositories carry`);
    const without_trailer = trailer ? commit.message.replace(new RegExp(trailer.source, "gm"), "") : commit.message;
    if (ai_mention?.test(without_trailer)) findings.push(`${short} mentions AI outside the trailer`);
  }
  return verdict("commits", findings);
}

// The title a squash merge gives the commit on main: a Conventional Commit with no AI mention and no secret.
export function check_title(title: string | undefined, options: Partial<ChangeCheckOptions> = {}): GateResult {
  if (title === undefined) return skipped("title", "the change has no pull request title");
  const { ai_mention } = options_with_defaults(options);
  const findings: string[] = [];
  const kind = secret_kind(title);
  if (kind) findings.push(`the title holds ${kind}`);
  if (!conventional.test(title)) findings.push(kind ? "the title is not a Conventional Commit" : `"${title}" is not a Conventional Commit`);
  if (ai_mention?.test(title)) findings.push("the title mentions AI");
  return verdict("title", findings);
}

// ── Secrets ──────────────────────────────────────────────────────────────────

// The private key header is put together so no whole one sits in this file.
const secret_patterns: [RegExp, string][] = [
  [new RegExp(`-----BEGIN [A-Z ]*${"PRIVATE"} KEY-----`), "a private key"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/, "a GitHub token"],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/, "an Anthropic key"],
  [/\bsk-[A-Za-z0-9]{32,}\b/, "an API key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS key"],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}/, "a Slack token"],
  [/\b(?:password|passwd|secret|api_key|apikey|token)\s*[:=]\s*["'](?![^"']*\$\{)[^"'\s]{8,}["']/i, "a password or token in the code"],
];

// What kind of secret a text holds, never the secret itself, or null.
export function secret_kind(text: string): string | null {
  return secret_patterns.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

// Keys, tokens and private keys in added lines, commit messages and other texts, and added .env files; never the value.
export function check_secrets(files: readonly ChangedFile[], texts: readonly { name: string; text: string }[] = [], commits: readonly Commit[] = []): GateResult {
  const findings: string[] = [];
  for (const file of files) {
    if (/(^|\/)\.env(\.|$)/.test(file.path) && file.status !== "deleted" && !file.path.endsWith(".example")) findings.push(`${file.path} is an environment file, which keeps secrets`);
    for (const added of file.added) {
      const kind = secret_kind(added.text);
      if (kind) findings.push(`${file.path}:${added.line} holds ${kind}`);
    }
  }
  for (const commit of commits) {
    const kind = secret_kind(commit.message);
    if (kind) findings.push(`${commit.sha.slice(0, 7)}'s message holds ${kind}`);
  }
  for (const text of texts) {
    const kind = secret_kind(text.text);
    if (kind) findings.push(`the ${text.name} holds ${kind}`);
  }
  return verdict("secrets", findings);
}

// ── Leftovers ────────────────────────────────────────────────────────────────

const leftover_patterns: [RegExp, string][] = [
  [/\bconsole\.(?:log|debug)\(/, "logs to the console"],
  [/\bdebugger\b/, "stops in the debugger"],
  [/\b(?:TODO|FIXME|XXX)\b(?!.*#\d+)/, "leaves a TODO without an issue"],
  [/^\s*\/\/\s*(?:const|let|var|if|for|return|import|function)\b.*[;{)]\s*$/, "leaves code commented out"],
];

// Debug output, commented-out code and TODOs without an issue in the code lines a change added.
export function check_leftovers(files: readonly ChangedFile[]): GateResult {
  const findings: string[] = [];
  for (const file of files.filter((each) => code_file.test(each.path) && !each.path.startsWith("tests/fixtures/"))) {
    for (const added of file.added) {
      const code = code_only(added.text);
      for (const [pattern, what] of leftover_patterns) if (pattern.test(code)) findings.push(`${file.path}:${added.line} ${what}`);
    }
  }
  return verdict("leftovers", findings);
}

// ── Comments ─────────────────────────────────────────────────────────────────

const line_comment = /^\s*(?:\/\/|#)(?!\s*[─=#-]{2,})(?!!)/;

// The first and last line of a file's opening overview comment, after any #! line; last is before first when there is none.
export function overview_lines(file: ChangedFile): { first: number; last: number } {
  const added = new Map(file.added.map((each) => [each.line, each.text]));
  const lines = file.text?.split("\n");
  const line_at = (number: number) => added.get(number) ?? lines?.[number - 1] ?? "";
  const first = line_at(1).startsWith("#!") ? 2 : 1;
  let last = first - 1;
  while (line_comment.test(line_at(last + 1))) last += 1;
  return { first, last };
}

// Comments of more than one line in what a change added; each is one plain line, but for a file's opening overview.
export function check_comments(files: readonly ChangedFile[]): GateResult {
  const findings: string[] = [];
  for (const file of files.filter((each) => code_file.test(each.path))) {
    const overview = overview_lines(file);
    let run_start: number | null = null;
    let run_length = 0;
    let last_line = -1;
    const close = () => {
      if (run_start !== null && run_length > 1) findings.push(`${file.path}:${run_start} has a comment ${run_length} lines long`);
      run_start = null;
      run_length = 0;
    };
    for (const added of file.added) {
      const in_overview = added.line >= overview.first && added.line <= overview.last;
      const is_comment = !in_overview && line_comment.test(added.text);
      if (is_comment && run_start !== null && added.line === last_line + 1) run_length += 1;
      else {
        close();
        if (is_comment) {
          run_start = added.line;
          run_length = 1;
        }
      }
      last_line = added.line;
    }
    close();
    for (const added of file.added) if (/^\s*\/\*(?!.*\*\/)/.test(added.text)) findings.push(`${file.path}:${added.line} opens a block comment`);
  }
  return verdict("comments", findings);
}

// ── Descriptions ─────────────────────────────────────────────────────────────

// The longest description a setting or a form field may have: about two lines beside a control at the usual window width.
export const description_max_length = 150;

// A string literal with no interpolation, its text in the group.
const plain_string = String.raw`"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|\`((?:\\.|[^\`\\$])*)\``;
// Where a description is written: a `hint` property or attribute, or the third argument of `shown(label, control, hint)`.
const description_sites = [
  new RegExp(String.raw`\bhint\s*[:=]\s*\{?\s*(?:${plain_string})`, "g"),
  new RegExp(String.raw`\bshown\(\s*(?:${plain_string})\s*,\s*\{[^{}]*\}\s*,\s*(?:${plain_string})`, "g"),
];

// The descriptions a file's text writes as string literals at the places above, each with its line and length.
export function descriptions_in(text: string): { line: number; length: number }[] {
  const found: { line: number; length: number }[] = [];
  for (const site of description_sites) {
    for (const match of text.matchAll(site)) {
      const groups = match.slice(1);
      const literal = groups.slice(-3).find((group) => group !== undefined);
      if (literal === undefined) continue;
      const offset = match.index + match[0].lastIndexOf(literal);
      found.push({ line: text.slice(0, offset).split("\n").length, length: literal.replace(/\\(.)/g, "$1").length });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

// Descriptions a change writes longer than the stated length, as a warning; off by default, on when named: `x-app-check descriptions`.
export function check_descriptions(files: readonly ChangedFile[], max_length = description_max_length): GateResult {
  const findings: string[] = [];
  for (const file of files.filter((each) => code_file.test(each.path) && each.text !== undefined)) {
    const added = new Set(file.added.map((each) => each.line));
    for (const description of descriptions_in(file.text!)) {
      if (added.has(description.line) && description.length > max_length) findings.push(`${file.path}:${description.line} has a description ${description.length} characters long, over ${max_length}`);
    }
  }
  return verdict("descriptions", findings, "warning");
}

// ── X-App ────────────────────────────────────────────────────────────────────

const import_from = /^\s*(?:import|export)\b[^"'`]*?\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\b(?:import|require)\s*\(\s*["']([^"']+)["']/;

// Whether the repository is one that wraps the libraries, so its own imports of them are allowed.
export function is_wrapping_repository(repository: string, options: Partial<ChangeCheckOptions> = {}): boolean {
  return options_with_defaults(options).wrapping_repositories.some((each) => each.toLowerCase() === repository.toLowerCase());
}

// Imports of a library X-App wraps, which an app reaches through X-App instead.
export function check_x_app(files: readonly ChangedFile[], is_wrapping: boolean, options: Partial<ChangeCheckOptions> = {}): GateResult {
  if (is_wrapping) return passed("x-app");
  const { wrapped_libraries } = options_with_defaults(options);
  const findings: string[] = [];
  for (const file of files) {
    for (const added of file.added) {
      const match = import_from.exec(added.text);
      const source = match?.[1] ?? match?.[2] ?? match?.[3];
      const wrapped = source && wrapped_libraries.find((library) => (library.endsWith("/") ? source.startsWith(library) : source === library || source.startsWith(`${library}/`)));
      if (wrapped) findings.push(`${file.path}:${added.line} imports ${source}, which X-App wraps; import it from X-App`);
    }
  }
  return verdict("x-app", findings);
}

// ── Coverage ─────────────────────────────────────────────────────────────────

export const coverage_measures = ["lines", "statements", "functions", "branches"];

// The floor package.json holds as coverage_floor under "x-app-check", one number for every measure or one for each; null where it holds none.
export function read_coverage_floor(package_json: string | null): Record<string, number> | null {
  const floor = package_json === null ? undefined : (JSON.parse(package_json) as { "x-app-check"?: { coverage_floor?: unknown } | null })["x-app-check"]?.coverage_floor;
  if (floor === undefined) return null;
  const is_percent = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 100;
  if (is_percent(floor)) return Object.fromEntries(coverage_measures.map((measure) => [measure, floor]));
  if (typeof floor === "object" && floor !== null && Object.entries(floor).every(([measure, value]) => coverage_measures.includes(measure) && is_percent(value))) return floor as Record<string, number>;
  throw new Error(`coverage_floor in package.json must be a percentage, or one for each of ${coverage_measures.join(", ")}`);
}

// The coverage floor's numbers in a vitest config's text.
export function read_thresholds(config: string): Record<string, number> {
  const found: Record<string, number> = {};
  for (const key of coverage_measures) {
    const value = new RegExp(`\\b${key}\\s*:\\s*(\\d+(?:\\.\\d+)?)`).exec(config)?.[1];
    if (value !== undefined) found[key] = Number(value);
  }
  return found;
}

function coverage_excludes(config: string): string[] {
  const list = /coverage\s*:\s*\{[\s\S]*?\bexclude\s*:\s*\[([\s\S]*?)\]/.exec(config)?.[1] ?? "";
  return list
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

// A coverage floor lowered, or code newly left out of coverage, the floor being the vitest config's or, without one, package.json's coverage_floor.
export function check_coverage(before: string | null, after: string | null, package_json: BeforeAndAfter = { before: null, after: null }, is_one_object = false): GateResult {
  const old_floor = before === null ? read_coverage_floor(package_json.before) : read_thresholds(before);
  const new_floor = after === null ? read_coverage_floor(package_json.after) : read_thresholds(after);
  if (new_floor === null) {
    if (before !== null) return { gate: "coverage", outcome: "failed", findings: [`the vitest config was deleted${is_one_object ? '; move its floor to coverage_floor under "x-app-check" in package.json' : ""}`] };
    if (old_floor === null) return skipped("coverage", is_one_object ? 'package.json has no coverage_floor under "x-app-check"; npm run coverage writes one' : "the repository has no config/vitest.config.ts or vitest.config.ts");
    return { gate: "coverage", outcome: "failed", findings: ["coverage_floor was taken out of package.json"] };
  }
  if (old_floor === null) return passed("coverage");
  const findings = coverage_measures.filter((key) => old_floor[key] !== undefined && (new_floor[key] ?? 0) < old_floor[key]!).map((key) => `the ${key} floor went from ${old_floor[key]} to ${new_floor[key] ?? "nothing"}`);
  const old_excludes = coverage_excludes(before ?? "");
  for (const entry of coverage_excludes(after ?? "").filter((each) => !old_excludes.includes(each))) findings.push(`${entry} was newly left out of coverage`);
  return verdict("coverage", findings);
}

// ── Migrations ───────────────────────────────────────────────────────────────

// A migration drizzle-kit wrote, one folder each under a migrations folder.
export const migration_file = /(?:^|\/)migrations\/[^/]+\/migration\.sql$/;

const migration_name = (path: string): string => path.split("/").at(-2) ?? "";

// Fails on a change to a migration a release shipped, save moving it as it is, since a database knows it by its folder.
export function check_migrations(files: readonly ChangedFile[], released: { tag: string; paths: string[] } | null | undefined): GateResult {
  if (!released) return skipped("migrations", "no release tag comes before the base");
  const shipped = new Set(released.paths);
  const findings: string[] = [];
  for (const file of files) {
    const old_path = file.status === "renamed" ? file.from : file.path;
    if (!old_path || !shipped.has(old_path) || file.status === "added") continue;
    if (file.is_same && migration_file.test(file.path) && migration_name(file.path) === migration_name(old_path)) continue;
    const what = { modified: "edits", deleted: "deletes", renamed: "moves", added: "" }[file.status];
    findings.push(`${what} ${old_path}, which ${released.tag} released; add a new migration instead`);
  }
  return verdict("migrations", findings);
}

// ── Tests ────────────────────────────────────────────────────────────────────

const behaviour_type = /^(feat|fix|perf)(\([^)]+\))?!?: /;
const test_file = /(?:^|\/)tests?\/|\.test\.[cm]?[jt]sx?$/;

// A warning for a change whose commits or title say it changes behaviour, which touches code under src/ and no test.
export function check_tests(files: readonly ChangedFile[], commits: readonly Commit[], title?: string): GateResult {
  const subjects = [...commits.map((commit) => commit.message.split("\n")[0] ?? ""), ...(title === undefined ? [] : [title])];
  if (!subjects.some((subject) => behaviour_type.test(subject))) return passed("tests");
  if (files.some((file) => test_file.test(file.path))) return passed("tests");
  const code = files.filter((file) => file.status !== "deleted" && code_file.test(file.path) && /(?:^|\/)src\//.test(file.path)).map((file) => file.path);
  if (!code.length) return passed("tests");
  const named = code.length > 5 ? `${code.slice(0, 5).join(", ")} and ${code.length - 5} more` : code.join(", ");
  return { gate: "tests", outcome: "warning", findings: [`changes behaviour in ${named} with no test changed`] };
}

// ── Dependencies ─────────────────────────────────────────────────────────────

export type Manifest = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

// Dependencies in the manifest after that were not in it before, of either kind.
export function new_dependencies(before: Manifest | null, after: Manifest | null): string[] {
  const old_names = new Set([...Object.keys(before?.dependencies ?? {}), ...Object.keys(before?.devDependencies ?? {})]);
  return [...Object.keys(after?.dependencies ?? {}), ...Object.keys(after?.devDependencies ?? {})].filter((name) => !old_names.has(name));
}

// Whether a licence is allowed: written exactly as allowed, or an SPDX expression the allowed licences satisfy.
export function licence_allowed(licence: string, allowed: readonly string[]): boolean {
  if (allowed.includes(licence)) return true;
  const identifiers = allowed.filter((each) => /^[\w.+-]+(?: WITH [\w.+-]+)?$/.test(each));
  try {
    return satisfies(licence, identifiers);
  } catch {
    return false;
  }
}

// New dependencies named for review with their licences; one whose licence is not allowed fails.
export function check_dependencies(before: Manifest | null, after: Manifest | null, licence_of: (name: string) => string | null, options: Partial<ChangeCheckOptions> = {}): GateResult {
  const added = new_dependencies(before, after);
  if (!added.length) return passed("dependencies");
  const { allowed_licences } = options_with_defaults(options);
  const found = added.map((name) => {
    const licence = licence_of(name);
    return { licence, line: `${name} is new, licensed ${licence ?? "as it does not say"}` };
  });
  const refused = found.filter((each) => each.licence !== null && !licence_allowed(each.licence, allowed_licences));
  if (refused.length) return { gate: "dependencies", outcome: "failed", findings: refused.map((each) => `${each.line}, which is not among the allowed licences`) };
  return { gate: "dependencies", outcome: "warning", findings: found.map((each) => each.line) };
}

// ── Advisories ───────────────────────────────────────────────────────────────

const severities: readonly Severity[] = ["info", "low", "moderate", "high", "critical"];

// The advisories in an `npm audit --json` report, one per package and advisory.
export function advisories_of(report: unknown): Advisory[] {
  const vulnerabilities = (report as { vulnerabilities?: Record<string, { via?: unknown[] }> } | null)?.vulnerabilities ?? {};
  const found = new Map<string, Advisory>();
  for (const entry of Object.values(vulnerabilities)) {
    for (const via of entry.via ?? []) {
      if (!via || typeof via !== "object") continue;
      const { name, url, source, title, severity } = via as Record<string, unknown>;
      if (typeof name !== "string" || !severities.includes(severity as Severity)) continue;
      const id = typeof url === "string" && url ? url : String(source);
      found.set(`${name} ${id}`, { package: name, id, title: typeof title === "string" ? title : "", severity: severity as Severity });
    }
  }
  return [...found.values()].sort((a, b) => a.package.localeCompare(b.package) || a.id.localeCompare(b.id));
}

function describe_advisory(advisory: Advisory): string {
  return `${advisory.package}: ${advisory.title || "an advisory"} (${advisory.severity}, ${advisory.id})`;
}

// Fails on an advisory the change brings in that its base lacked, and on a high or critical one in what ships; names the rest as a warning.
export function check_advisories(reports: AdvisoryReports): GateResult {
  const key = (advisory: Advisory) => `${advisory.package} ${advisory.id}`;
  const old_keys = new Set((reports.before ?? []).map(key));
  const added = reports.after.filter((advisory) => !old_keys.has(key(advisory)));
  const added_keys = new Set(added.map(key));
  const serious = reports.shipped.filter((advisory) => (advisory.severity === "high" || advisory.severity === "critical") && !added_keys.has(key(advisory)));
  const failing = [...added.map((advisory) => `adds ${describe_advisory(advisory)}`), ...serious.map((advisory) => `ships ${describe_advisory(advisory)}`)];
  if (failing.length) return { gate: "advisories", outcome: "failed", findings: failing };
  const failing_keys = new Set(serious.map(key));
  const rest = reports.after.filter((advisory) => !failing_keys.has(key(advisory)));
  return verdict("advisories", rest.map((advisory) => `still has ${describe_advisory(advisory)}`), "warning");
}

// ── Lint ─────────────────────────────────────────────────────────────────────

export const lint_baseline_path = "config/conformance-baseline.json";

// The warnings counted by rule and file, in a stable order; errors are never counted, since none may stay.
export function count_lint(findings: readonly LintFinding[]): LintBaseline {
  const counts: LintBaseline = {};
  for (const finding of [...findings].filter((each) => each.severity === "warning").sort((a, b) => a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file))) {
    const by_file = (counts[finding.rule] ??= {});
    by_file[finding.file] = (by_file[finding.file] ?? 0) + 1;
  }
  return counts;
}

// The sections a baseline file holds: lint warnings and tree findings, each counted by rule and file.
export type BaselineSection = "lint" | "tree";

export function parse_lint_baseline(text: string | null, section: BaselineSection = "lint"): LintBaseline | null {
  if (text === null) return null;
  const parsed = JSON.parse(text) as Partial<Record<BaselineSection, LintBaseline>>;
  return parsed[section] ?? {};
}

export function format_lint_baseline(lint: LintBaseline, tree?: LintBaseline): string {
  return `${JSON.stringify({ lint, ...(tree ? { tree } : {}) }, null, 2)}\n`;
}

// Fails on any error, on warnings beyond the baseline, on a baseline above what is left, and on a baseline that grew from the base.
// A change that brings rules in may baseline rules the base's baseline did not hold; any other growth fails.
export function check_lint(findings: readonly LintFinding[], before: LintBaseline | null, after: LintBaseline | null, gate: BaselineSection = "lint", brings_rules = false): GateResult {
  const failing = findings.filter((each) => each.severity === "error").map((each) => `${each.file}:${each.line} breaks ${each.rule}, which no baseline excuses`);
  if (after === null) {
    if (failing.length) return { gate, outcome: "failed", findings: failing };
    return skipped(gate, `there is no ${lint_baseline_path}; write one with x-app-check --write-baseline`);
  }
  const counts = count_lint(findings);
  const lines_of = (rule: string, file: string) => findings.filter((each) => each.rule === rule && each.file === file && each.severity === "warning").map((each) => each.line);
  for (const [rule, by_file] of Object.entries(counts)) {
    for (const [file, count] of Object.entries(by_file)) {
      const allowed = after[rule]?.[file] ?? 0;
      if (count > allowed) failing.push(`${file} has ${count} ${rule} finding${count === 1 ? "" : "s"} where the baseline allows ${allowed}: line${count === 1 ? "" : "s"} ${lines_of(rule, file).join(", ")}`);
    }
  }
  for (const [rule, by_file] of Object.entries(after)) {
    for (const [file, allowed] of Object.entries(by_file)) {
      const count = counts[rule]?.[file] ?? 0;
      if (count < allowed) failing.push(`${file} is down to ${count} ${rule} finding${count === 1 ? "" : "s"} from ${allowed}; lower ${lint_baseline_path} with x-app-check --write-baseline`);
      const old_allowed = before?.[rule]?.[file];
      const new_rule = brings_rules && before !== null && !(rule in before);
      if (before !== null && !new_rule && allowed > (old_allowed ?? 0)) failing.push(`${lint_baseline_path} lets ${file} grow from ${old_allowed ?? 0} to ${allowed} ${rule} findings; the baseline only falls`);
    }
  }
  return verdict(gate, failing);
}

// ── X-App's files ────────────────────────────────────────────────────────────

// Fails on a file X-App writes that the change itself altered, and names one that is only behind, as after an X-App update.
export function check_app_files(report: AppFilesReport): GateResult {
  const altered = report.by_hand.map((path) => `${path} is not as X-App writes it for this app; run npx x-app files, and keep the app's own lines outside X-App's part`);
  const behind = report.behind.map((path) => `${path} is not as the X-App installed writes it; npx x-app files writes it, or says why not`);
  return verdict("files", [...altered, ...behind], altered.length > 0 ? "failed" : "warning");
}

// ── Registry ─────────────────────────────────────────────────────────────────

export type ChangeCheck = (change: Change, options: ChangeCheckOptions) => GateResult | Promise<GateResult>;

function parse_manifest(text: string | null): Manifest | null {
  return text === null ? null : (JSON.parse(text) as Manifest);
}

// Whether the change brings rules in: it changes the lint config or the preset, or the X-App it builds on.
export function brings_rules(change: Change): boolean {
  if (change.files.some((file) => [".oxlintrc.json", "config/oxlint.json", "src/oxlint_plugin.ts", "src/tree_checks.ts"].includes(file.path))) return true;
  const version = (text: string | null) => parse_manifest(text)?.dependencies?.["@x-tech-laboratories/x-app"];
  return version(change.package_json.before) !== version(change.package_json.after);
}

// A finding check held to a section of the baseline, which a one-object app without the file has empty.
function held_to_baseline(change: Change, findings: readonly LintFinding[], section: BaselineSection): GateResult {
  const baseline = (side: "before" | "after") => parse_lint_baseline(change.lint_baseline?.[side] ?? null, section) ?? (change.one_object?.[side] ? {} : null);
  return check_lint(findings, baseline("before"), baseline("after"), section, brings_rules(change));
}

// The checks X-App carries, by name.
export const builtin_checks: Record<string, ChangeCheck> = {
  commits: (change, options) => check_commits(change.commits, needs_trailer(change.repository, options), options),
  secrets: (change) => check_secrets(change.files, change.texts, change.commits),
  leftovers: (change) => check_leftovers(change.files),
  comments: (change) => check_comments(change.files),
  coverage: (change) => check_coverage(change.vitest_config.before, change.vitest_config.after, change.package_json, change.one_object?.after),
  "x-app": (change, options) => check_x_app(change.files, is_wrapping_repository(change.repository, options), options),
  dependencies: (change, options) => check_dependencies(parse_manifest(change.package_json.before), parse_manifest(change.package_json.after), (name) => change.licences[name] ?? null, options),
  advisories: async (change) => (change.advisories ? check_advisories(await change.advisories()) : skipped("advisories", "the change carries no way to read advisories")),
  lint: async (change) => (change.lint ? held_to_baseline(change, await change.lint(), "lint") : skipped("lint", "the repository has no oxlint installed")),
  migrations: (change) => check_migrations(change.files, change.released_migrations),
  tests: (change) => check_tests(change.files, change.commits, change.title),
  title: (change, options) => check_title(change.title, options),
  descriptions: (change) => check_descriptions(change.files),
  tree: async (change) => (change.tree ? held_to_baseline(change, await change.tree(), "tree") : skipped("tree", "the change carries no checkout to read")),
  files: async (change) => (change.app_files ? check_app_files(await change.app_files()) : { gate: "files", outcome: "skipped", findings: [] }),
};

export interface CheckRegistry {
  // Adds a check, or replaces the one of the same name.
  add(name: string, check: ChangeCheck): void;
  has(name: string): boolean;
  names(): string[];
  // Runs the checks named, in order; an unknown name is skipped and a check that throws fails with why.
  run(names: readonly string[], change: Change, options?: Partial<ChangeCheckOptions>): Promise<GateResult[]>;
}

export function create_check_registry(checks: Record<string, ChangeCheck> = builtin_checks): CheckRegistry {
  const known = new Map(Object.entries(checks));
  return {
    add: (name, check) => void known.set(name, check),
    has: (name) => known.has(name),
    names: () => [...known.keys()],
    async run(names, change, options = {}) {
      const merged = options_with_defaults(options);
      const results: GateResult[] = [];
      for (const name of names) {
        const check = known.get(name);
        if (!check) {
          results.push(skipped(name, `there is no check called ${name}`));
          continue;
        }
        try {
          results.push({ ...(await check(change, merged)), gate: name });
        } catch (error) {
          results.push({ gate: name, outcome: "failed", findings: [`the check could not run: ${error instanceof Error ? error.message : String(error)}`] });
        }
      }
      return results;
    },
  };
}
