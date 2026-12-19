// Fetches one folder of a git repository for a site's mount: a fresh, blob-less, sparse clone of the branch's newest
// commit, so only that folder's files are downloaded and its history still gives each page's last commit date. Kept
// apart so another way of fetching can replace it.

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

export interface RepoSource {
  // "owner/name" on GitHub, or any address or path git can clone.
  repo: string;
  // The folder inside the repository, such as "docs"; the whole repository when left out.
  path?: string;
  // A branch or tag; the repository's default branch when left out.
  ref?: string;
}

// The address git clones: GitHub's for "owner/name", anything else as written.
export function repo_url(repo: string): string {
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}.git` : repo;
}

function checked(name: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.replace(/^\/+|\/+$/g, "");
  if (trimmed.startsWith("-") || trimmed.split("/").includes("..")) throw new Error(`The mount's ${name} "${value}" is not allowed.`);
  return trimmed === "" ? undefined : trimmed;
}

// The git commands that fetch the source into the folder, each as git's arguments. Symbolic links are checked out as
// plain files, so nothing in the clone points outside it, and rename detection is off, so reading the dates never
// downloads file contents.
export function fetch_commands(source: RepoSource, folder: string): string[][] {
  const path = checked("path", source.path);
  const ref = checked("ref", source.ref);
  const url = repo_url(source.repo);
  if (url.startsWith("-")) throw new Error(`The mount's repo "${source.repo}" is not allowed.`);
  const clone = [
    "clone", "--quiet", "--filter=blob:none", "--no-tags", "--config", "core.symlinks=false", "--config", "diff.renames=false",
    ...(path ? ["--sparse"] : []), ...(ref ? ["--branch", ref] : []), "--", url, folder,
  ];
  return path ? [clone, ["-C", folder, "sparse-checkout", "set", path]] : [clone];
}

// Git's environment: never asking for a password, and with a GITHUB_TOKEN, when there is one, sent to GitHub through
// git's own settings in the environment, so it shows in no command line or message.
export function fetch_environment(url: string, environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...environment, GIT_TERMINAL_PROMPT: "0" };
  const token = environment.GITHUB_TOKEN;
  if (token && url.startsWith("https://github.com/")) {
    const count = Number(environment.GIT_CONFIG_COUNT ?? 0) || 0;
    result.GIT_CONFIG_COUNT = String(count + 1);
    result[`GIT_CONFIG_KEY_${count}`] = "http.https://github.com/.extraheader";
    result[`GIT_CONFIG_VALUE_${count}`] = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  }
  return result;
}

// Fetches the source into the folder, replacing what was there, and returns the fetched folder.
export function fetch_repo_folder(source: RepoSource, folder: string): string {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(dirname(folder), { recursive: true });
  const environment = fetch_environment(repo_url(source.repo));
  for (const args of fetch_commands(source, folder)) {
    try {
      execFileSync("git", args, { env: environment, stdio: ["ignore", "ignore", "pipe"], timeout: 5 * 60 * 1000, encoding: "utf8" });
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr?.trim();
      throw new Error(`git ${args[0] === "-C" ? args[2] : args[0]} failed${stderr ? `: ${stderr}` : ""}`, { cause: error });
    }
  }
  return join(folder, checked("path", source.path) ?? "");
}
