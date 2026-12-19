// A site's mounts: other repositories' docs folders, found on this machine or fetched with git, whose pages become a
// part of the site under each mount's `at`. Only their content files are read; nothing in them is run.

import { readdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { read_content } from "./content.ts";
import { fetch_repo_folder, type RepoSource } from "./fetch.ts";
import { mounted_file, type MountedFolder } from "./links.ts";
import { mount_at, mounts_named, type SiteConfig, type SiteMount, type SourcePage } from "./model.ts";

export interface LoadedMount extends MountedFolder {
  config: SiteMount;
}

export interface MountOptions {
  // Fails the build on any mount that cannot be read, as if each were `required`.
  require_mounts?: boolean;
  warn?: (line: string) => void;
  // How a repository's folder is fetched, into the folder given.
  fetch?: (source: RepoSource, folder: string) => string;
}

function source_name(mount: SiteMount): string {
  const source = mount.source;
  if ("directory" in source) return source.directory;
  return `${source.repo}${source.path ? `/${source.path}` : ""}${source.ref ? `@${source.ref}` : ""}`;
}

// Finds or fetches each mount's folder and reads its pages once, leaving out, with a warning, each one that cannot be
// read, or failing when it is required.
export function load_mounts(config: SiteConfig, root: string, work_folder: string, options: MountOptions = {}): LoadedMount[] {
  const mounts = config.mounts ?? [];
  const known = new Set(mounts.map((mount) => mount_at(mount.at)));
  for (const named of mounts_named(config.sidebar ?? [])) {
    if (!known.has(named)) throw new Error(`The sidebar names the mount "${named}", which is not among the site's mounts.`);
  }
  const loaded: LoadedMount[] = [];
  for (const mount of mounts) {
    const at = mount_at(mount.at);
    if (at === "" || at.split("/").some((part) => part === ".." || part === ".")) throw new Error(`A mount's at, "${mount.at}", must be a path inside the site.`);
    try {
      const source = mount.source;
      const found = "directory" in source
        ? resolve(root, source.directory)
        : (options.fetch ?? fetch_repo_folder)(source, join(work_folder, "mounts", at.replace(/\//g, "-")));
      if (!statSync(found).isDirectory()) throw new Error(`${found} is not a folder.`);
      const ready: LoadedMount = { at, folder: realpathSync(found), config: mount };
      read_content(ready.folder, []);
      loaded.push(ready);
    } catch (error) {
      const message = `The mount at "${at}" (${source_name(mount)}) could not be read: ${error instanceof Error ? error.message : String(error)}`;
      if (mount.required || options.require_mounts) throw new Error(message, { cause: error });
      (options.warn ?? console.warn)(`${message}\nIts pages are left out.`);
    }
  }
  return loaded;
}

// Each mount's pages as pages of the site, their ids and slugs under its `at`; a page at an address the site's own
// content already has is left out.
export function mounted_pages(mounts: readonly LoadedMount[], own: readonly SourcePage[], locale_keys: readonly string[], with_dates: boolean, warn: (line: string) => void): SourcePage[] {
  const taken = new Set(own.map((page) => `${page.locale}:${page.slug}`));
  const pages: SourcePage[] = [];
  for (const mount of mounts) {
    for (const page of read_content(mount.folder, locale_keys, with_dates)) {
      const placed: SourcePage = { ...page, id: `${mount.at}/${page.id}`, slug: page.slug === "" ? mount.at : `${mount.at}/${page.slug}`, mount: mount.at };
      if (taken.has(`${placed.locale}:${placed.slug}`)) warn(`The site has its own page at ${placed.slug}, so the mount's ${placed.id} is left out.`);
      else pages.push(placed);
      taken.add(`${placed.locale}:${placed.slug}`);
    }
  }
  return pages;
}

// The plain files of a mount's public folder, by the path each is served at under the mount; hidden files, and
// symbolic links, are left out.
export function mounted_public_files(mount: LoadedMount): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (prefix: string) => {
    let entries;
    try {
      entries = readdirSync(join(mount.folder, "public", prefix), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const file = mounted_file(mount, `public/${path}`);
        if (file) files.set(`${mount.at}/${path}`, file);
      }
    }
  };
  walk("");
  return files;
}
