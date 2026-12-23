#!/usr/bin/env node
// X-App's release notes: each version that reached main is a GitHub release `v<version>` whose notes group the
// Conventional Commit subjects since the version before it under Breaking, Deprecated, Added, Fixed and Changed.
// `node src/release_notes.ts publish` makes the releases that are missing, from git, so the publish workflow keeps them
// complete; `x-app-upgrade` reads them back to tell an app what changed since its X-App.

// ── Imports ──────────────────────────────────────────────────────────────────

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { run_program } from "./agent/programs.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export const note_sections = ["breaking", "deprecated", "added", "fixed", "changed"] as const;
export type NoteSection = (typeof note_sections)[number];
export type ReleaseNotes = Record<NoteSection, string[]>;

export const section_titles: Record<NoteSection, string> = { breaking: "Breaking", deprecated: "Deprecated", added: "Added", fixed: "Fixed", changed: "Changed" };

export interface CommitText {
  subject: string;
  body: string;
}

// A version as it reached main, with the commit that set it.
export interface ReleasePoint {
  version: string;
  sha: string;
}

// ── Versions ─────────────────────────────────────────────────────────────────

// Compares two x.y.z versions, a leading v allowed; anything after the patch number is ignored.
export function compare_versions(a: string, b: string): number {
  const parts = (version: string) => version.replace(/^v/, "").split(/[-+]/)[0]!.split(".").map((part) => Number(part) || 0);
  const [left, right] = [parts(a), parts(b)];
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

// ── Notes from commits ───────────────────────────────────────────────────────

const conventional = /^([a-z]+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/;

// Each footer's text under a token, its wrapped lines joined, up to a blank line or the next footer.
export function footers(body: string, token: RegExp): string[] {
  const found: string[] = [];
  let current: string[] | null = null;
  for (const line of body.split("\n")) {
    const opened = token.exec(line);
    if (opened) found.push((current = [line.slice(opened[0].length).trim()]).join(" "));
    else if (current && line.trim() && !/^(BREAKING[ -]CHANGE|[\w-]+):\s/.test(line)) {
      current.push(line.trim());
      found[found.length - 1] = current.join(" ");
    } else current = null;
  }
  return found.filter(Boolean);
}

// The notes for a run of commits: a ! or a BREAKING CHANGE footer is Breaking, a Deprecated footer is Deprecated, feat is Added, fix Fixed, perf and refactor Changed.
export function notes_of(commits: readonly CommitText[]): ReleaseNotes {
  const notes: ReleaseNotes = { breaking: [], deprecated: [], added: [], fixed: [], changed: [] };
  for (const commit of commits) {
    const match = conventional.exec(commit.subject.trim());
    if (!match) continue;
    const [, type, scope, bang, text] = match;
    const line = scope ? `**${scope}:** ${text}` : text!;
    const breaking_footer = footers(commit.body, /^BREAKING[ -]CHANGE:\s*/)[0];
    if (bang || breaking_footer) notes.breaking.push(breaking_footer ? `${line}: ${breaking_footer}` : line);
    notes.deprecated.push(...footers(commit.body, /^Deprecated:\s*/));
    if (type === "feat") notes.added.push(line);
    else if (type === "fix") notes.fixed.push(line);
    else if (type === "perf" || type === "refactor") notes.changed.push(line);
  }
  return notes;
}

export function format_notes(notes: ReleaseNotes): string {
  const parts = note_sections.filter((section) => notes[section].length).map((section) => `## ${section_titles[section]}\n\n${notes[section].map((line) => `- ${line}`).join("\n")}\n`);
  return parts.length ? parts.join("\n") : "No user-facing changes.\n";
}

// The notes in a release's Markdown, as format_notes writes them.
export function parse_notes(markdown: string): ReleaseNotes {
  const notes: ReleaseNotes = { breaking: [], deprecated: [], added: [], fixed: [], changed: [] };
  let section: NoteSection | null = null;
  for (const line of markdown.split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)?.[1];
    if (heading !== undefined) {
      section = note_sections.find((each) => section_titles[each].toLowerCase() === heading.toLowerCase()) ?? null;
      continue;
    }
    const item = /^[-*]\s+(.+)$/.exec(line)?.[1];
    if (section && item) notes[section].push(item.trim());
  }
  return notes;
}

// ── Release points from git ──────────────────────────────────────────────────

// Each version package.json held on the way to HEAD, with the first commit that held it, oldest first.
export function release_points_of(history: readonly { sha: string; version: string | null }[]): ReleasePoint[] {
  const points: ReleasePoint[] = [];
  for (const { sha, version } of history) {
    if (!version || points.some((point) => point.version === version)) continue;
    if (points.length && compare_versions(version, points.at(-1)!.version) <= 0) continue;
    points.push({ version, sha });
  }
  return points;
}

// The points not yet released, from the lowest version kept on, oldest first.
export function missing_releases(points: readonly ReleasePoint[], released_tags: readonly string[], from_version: string): ReleasePoint[] {
  const released = new Set(released_tags);
  return points.filter((point) => compare_versions(point.version, from_version) >= 0 && !released.has(`v${point.version}`));
}

async function run(argv: string[], cwd: string): Promise<string> {
  const result = await run_program(argv, { cwd, stdout: "keep", stderr: "keep" });
  if (result.exit_code !== 0) throw new Error(`${argv.slice(0, 2).join(" ")} failed: ${result.stderr.trim() || `exit ${result.exit_code}`}`);
  return result.stdout;
}

// The release points in a checkout's history of package.json.
export async function read_release_points(folder: string): Promise<ReleasePoint[]> {
  const shas = (await run(["git", "log", "--first-parent", "--reverse", "--format=%H", "--", "package.json"], folder)).split("\n").filter(Boolean);
  const history = [];
  for (const sha of shas) {
    const text = await run(["git", "show", `${sha}:package.json`], folder).catch(() => "");
    let version: string | null = null;
    try {
      version = (JSON.parse(text) as { version?: string }).version ?? null;
    } catch {
      version = null;
    }
    history.push({ sha, version });
  }
  return release_points_of(history);
}

// The notes for the commits after one point up to the next.
export async function read_notes(folder: string, from: string | null, to: string): Promise<ReleaseNotes> {
  const log = await run(["git", "log", "--no-merges", "--format=%s%x00%b%x1e", from ? `${from}..${to}` : to], folder);
  const commits = log
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [subject = "", body = ""] = entry.split("\x00");
      return { subject, body };
    });
  return notes_of(commits);
}

// Makes each missing GitHub release, oldest first, marking the newest as latest; answers the versions it released.
export async function publish_missing_releases(folder: string, repository: string, from_version: string): Promise<string[]> {
  const points = await read_release_points(folder);
  const tags = JSON.parse(await run(["gh", "release", "list", "--repo", repository, "--limit", "1000", "--json", "tagName"], folder)) as { tagName: string }[];
  const missing = missing_releases(points, tags.map((each) => each.tagName), from_version);
  const folder_for_notes = mkdtempSync(join(tmpdir(), "x-app-release-notes-"));
  try {
    for (const point of missing) {
      const previous = points[points.indexOf(point) - 1];
      const notes_file = join(folder_for_notes, `${point.version}.md`);
      writeFileSync(notes_file, format_notes(await read_notes(folder, previous?.sha ?? null, point.sha)));
      const latest = point === points.at(-1) ? "--latest" : "--latest=false";
      await run(["gh", "release", "create", `v${point.version}`, "--repo", repository, "--target", point.sha, "--title", `X-App ${point.version}`, "--notes-file", notes_file, latest], folder);
    }
  } finally {
    rmSync(folder_for_notes, { recursive: true, force: true });
  }
  return missing.map((point) => point.version);
}

if (import.meta.main) {
  const [command, from_version = "0.100.0"] = process.argv.slice(2);
  const repository = process.env.GITHUB_REPOSITORY ?? "x-tech-laboratories/X-App";
  if (command !== "publish") {
    process.stderr.write("Usage: node src/release_notes.ts publish [lowest version]\n");
    process.exit(2);
  }
  const released = await publish_missing_releases(process.cwd(), repository, from_version);
  process.stdout.write(released.length ? `Released ${released.map((version) => `v${version}`).join(", ")}\n` : "Every version has its release\n");
}
