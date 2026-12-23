// A site's mounts: other repositories' docs folders, found on this machine or fetched with git, whose pages become a
// part of the site under each mount's `at`. Only their content files are read; nothing in them is run.

import { readdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { read_content } from "./content.ts";
import { fetch_repo_folder, type RepoSource } from "./fetch.ts";
import { mounted_file, type MountedFolder } from "./links.ts";
import { mount_at, mounts_named, type SiteConfig, type SiteMount, type SourcePage } from "./model.ts";
import { module_page_files, reference_at, write_reference } from "./reference.ts";

export interface LoadedMount extends MountedFolder {
  config: SiteMount;
}

// Where a mount's reference pages go in the site: its `base` under the mount's `at`.
export function mount_reference_at(mount: SiteMount): string | undefined {
  return mount.reference && `${mount_at(mount.at)}/${reference_at(mount.reference)}`;
}

export interface MountOptions {
  // Fails the build on any mount that cannot be read, as if each were `required`.
  require_mounts?: boolean;
  warn?: (line: string) => void;
  // How a repository's folder is fetched, into the folder given.
  fetch?: (source: RepoSource, folder: string) => string;
}

function inside_site(at: string): boolean {
  return !at.split("/").some((part) => part === "" || part === ".." || part === ".");
}

function source_name(mount: SiteMount): string {
  const source = mount.source;
  if ("directory" in source) return source.directory;
  return `${source.repo}${source.path ? `/${source.path}` : ""}${source.ref ? `@${source.ref}` : ""}`;
}

// Finds or fetches each mount's folder; one that cannot be read is left out with a warning, or fails if required.
export function load_mounts(config: SiteConfig, root: string, work_folder: string, options: MountOptions = {}): LoadedMount[] {
  const mounts = config.mounts ?? [];
  const known = new Set(mounts.flatMap((mount) => [mount_at(mount.at), ...(mount.reference ? [mount_reference_at(mount)!] : [])]));
  for (const named of mounts_named(config.sidebar ?? [])) {
    if (!known.has(named)) throw new Error(`The sidebar names the mount "${named}", which is not among the site's mounts.`);
  }
  const loaded: LoadedMount[] = [];
  const fail = (mount: SiteMount, message: string, error: unknown) => {
    if (mount.required || options.require_mounts) throw new Error(message, { cause: error });
    (options.warn ?? console.warn)(`${message}\nIts pages are left out.`);
  };
  for (const mount of mounts) {
    const at = mount_at(mount.at);
    if (!inside_site(at)) throw new Error(`A mount's at, "${mount.at}", must be a path inside the site.`);
    if (mount.reference && !inside_site(mount_reference_at(mount)!)) throw new Error(`The reference base of the mount at "${at}", "${mount.reference.base}", must be a path inside the mount.`);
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
      fail(mount, `The mount at "${at}" (${source_name(mount)}) could not be read: ${error instanceof Error ? error.message : String(error)}`, error);
      continue;
    }
    if (!mount.reference) continue;
    try {
      loaded.push(load_mount_reference(mount, root, work_folder, options));
    } catch (error) {
      fail(mount, `The reference of the mount at "${at}" (${reference_source_name(mount)}) could not be read: ${error instanceof Error ? error.message : String(error)}`, error);
    }
  }
  return loaded;
}

function reference_source_name(mount: SiteMount): string {
  const source = mount.source;
  const path = mount.reference!.source;
  return "directory" in source ? path : `${source.repo}/${path.replace(/^\/+/, "")}${source.ref ? `@${source.ref}` : ""}`;
}

// Reads a mount's reference source, beside the site or fetched from the mount's repository, and writes its pages as one more mount.
function load_mount_reference(mount: SiteMount, root: string, work_folder: string, options: MountOptions): LoadedMount {
  const reference = mount.reference!;
  const at = mount_reference_at(mount)!;
  const work = join(work_folder, "mount-references", mount_at(mount.at).replace(/\//g, "-"));
  const source = mount.source;
  const found = "directory" in source
    ? resolve(root, reference.source)
    : (options.fetch ?? fetch_repo_folder)({ repo: source.repo, path: reference.source, ...(source.ref && { ref: source.ref }) }, join(work, "source"));
  if (!statSync(found).isDirectory()) throw new Error(`${found} is not a folder.`);
  const written = write_reference({ ...reference, source: realpathSync(found) }, root, join(work, "pages"));
  return { at, folder: realpathSync(join(work, "pages")), config: { ...written.mount, at }, modules: { of: mount_at(mount.at), files: module_page_files(reference, written.modules) } };
}

// Each mount's pages under its `at`, except where the site already has a page of its own.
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

// A mount's public files by their address under the mount, hidden files and symbolic links left out.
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
