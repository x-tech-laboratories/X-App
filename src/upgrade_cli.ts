#!/usr/bin/env node
// The `x-app-upgrade` command: tells an app what changed in X-App between the version it has installed and the latest,
// from X-App's GitHub releases, grouped Breaking, Deprecated, Added, Fixed and Changed with the version of each line,
// so whoever updates the app knows what to fix, what to stop using and what to adopt.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { files_behind } from "./app_files.ts";
import { compare_versions, note_sections, parse_notes, section_titles, type NoteSection } from "./release_notes.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface Release {
  version: string;
  notes: Record<NoteSection, string[]>;
}

export type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; headers: { get(name: string): string | null } }>;

export const releases_url = "https://api.github.com/repos/x-tech-laboratories/X-App/releases?per_page=100";

// ── Reading ──────────────────────────────────────────────────────────────────

// The X-App version installed in an app's folder, or null where it is not installed.
export function installed_version(folder: string): string | null {
  const manifest = join(folder, "node_modules", "@x-tech-laboratories", "x-app", "package.json");
  if (!existsSync(manifest)) return null;
  return (JSON.parse(readFileSync(manifest, "utf8")) as { version?: string }).version ?? null;
}

// Every X-App release named v<version>, following GitHub's pages; a token, where given, lifts the hourly limit.
export async function read_releases(fetch: Fetch, token?: string): Promise<Release[]> {
  const releases: Release[] = [];
  let url: string | null = releases_url;
  while (url) {
    const response = await fetch(url, { headers: { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for X-App's releases`);
    for (const release of (await response.json()) as { tag_name?: string; body?: string | null; draft?: boolean }[]) {
      if (release.draft || !/^v\d+\.\d+\.\d+$/.test(release.tag_name ?? "")) continue;
      releases.push({ version: release.tag_name!.slice(1), notes: parse_notes(release.body ?? "") });
    }
    url = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1] ?? null;
  }
  return releases.sort((a, b) => compare_versions(a.version, b.version));
}

// The releases after one version up to another, oldest first.
export function releases_between(releases: readonly Release[], from: string, to: string | null): Release[] {
  return releases.filter((release) => compare_versions(release.version, from) > 0 && (to === null || compare_versions(release.version, to) <= 0));
}

// ── Output ───────────────────────────────────────────────────────────────────

// What to do about the files X-App writes for a one-object app, given those that are behind the X-App installed.
function files_section(behind: readonly string[]): string[] {
  return behind.length ? ["", "## Files", "", "Run `npx x-app files` and commit what it writes. These are behind the X-App installed:", "", ...behind.map((path) => `- ${path}`)] : [];
}

// The notes of the releases, then the files behind; `behind` is null for an app that is not one object.
export function format_upgrade(from: string, releases: readonly Release[], behind: readonly string[] | null = null): string {
  if (!releases.length) return [`X-App ${from} is the latest; ${behind?.length ? "only files it writes are behind." : "nothing to update."}`, ...files_section(behind ?? []), ""].join("\n");
  const to = releases.at(-1)!.version;
  const lines = [`X-App ${from} → ${to}: ${releases.length} release${releases.length === 1 ? "" : "s"}.`, ""];
  lines.push("Update to the latest X-App, then work through these: fix what is Breaking, stop using what is Deprecated, adopt what is Added where the app could use it, and drop the app's own workarounds for what is Fixed.");
  if (behind) lines.push("", "After the update, run `npx x-app files` in the same pull request: it writes the files X-App keeps for the app, such as its workflows.");
  for (const section of note_sections) {
    const items = releases.flatMap((release) => release.notes[section].map((line) => `- ${line} (${release.version})`));
    if (items.length) lines.push("", `## ${section_titles[section]}`, "", ...items);
  }
  return `${[...lines, ...files_section(behind ?? [])].join("\n")}\n`;
}

// ── Command ──────────────────────────────────────────────────────────────────

export interface UpgradeContext {
  cwd: string;
  env: Record<string, string | undefined>;
  fetch: Fetch;
  out: { write(text: string): void };
  err: { write(text: string): void };
}

const usage = `Usage: x-app-upgrade [--from <version>] [--to <version>] [--json]

Prints what changed in X-App from the version installed here (or --from) to the latest (or --to), from X-App's GitHub
releases: Breaking, Deprecated, Added, Fixed and Changed, each line with its version. For an app that is one object it
also names the files x-app files would write. GITHUB_TOKEN, where set, is sent.`;

// Runs the command, answering the exit code: 0 when it printed, 2 when misused or when the releases could not be read.
export async function run_upgrade_command(args: string[], context: UpgradeContext): Promise<number> {
  let values;
  try {
    values = parseArgs({ args, options: { from: { type: "string" }, to: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } } }).values;
  } catch (error) {
    context.err.write(`x-app-upgrade: ${error instanceof Error ? error.message : String(error)}\n\n${usage}\n`);
    return 2;
  }
  if (values.help) {
    context.out.write(`${usage}\n`);
    return 0;
  }
  const from = values.from ?? installed_version(context.cwd);
  if (!from) {
    context.err.write("x-app-upgrade: X-App is not installed here; run npm ci or pass --from\n");
    return 2;
  }
  try {
    const releases = releases_between(await read_releases(context.fetch, context.env.GITHUB_TOKEN), from, values.to ?? null);
    const behind = files_behind(context.cwd);
    context.out.write(values.json ? `${JSON.stringify({ from, to: releases.at(-1)?.version ?? from, releases, files: behind ?? [] })}\n` : format_upgrade(from, releases, behind));
    return 0;
  } catch (error) {
    context.err.write(`x-app-upgrade: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}

if (import.meta.main) {
  process.exit(await run_upgrade_command(process.argv.slice(2), { cwd: process.cwd(), env: process.env, fetch: globalThis.fetch as unknown as Fetch, out: process.stdout, err: process.stderr }));
}
