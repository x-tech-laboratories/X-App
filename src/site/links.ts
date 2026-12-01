// Links a page writes relative to its own file, as on GitHub: a link to a Markdown file or to a folder becomes that
// page's address, and a picture or other file inside the content folder is served at its own path.

import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { index_files, page_path, type SourcePage } from "./model.ts";

export interface SiteLinks {
  content_folder: string;
  // Each page's address without the base, by its content file, such as "guides/a.md".
  pages: Map<string, string>;
  // The address of each folder that has a page of its own, by its path, "" for the top.
  folders: Map<string, string>;
  // The files inside the content folder that pages show or link to, by their path there, served at that path.
  files: Set<string>;
  // Each link to a Markdown file that is not there, as a line naming the page and the link.
  missing: Set<string>;
}

export function site_links(content_folder: string, pages: readonly SourcePage[]): SiteLinks {
  const indexes = index_files(pages.map((page) => page.id));
  const links: SiteLinks = { content_folder, pages: new Map(), folders: new Map(), files: new Set(), missing: new Set() };
  for (const page of pages) {
    const path = page_path(page.locale, page.slug);
    links.pages.set(page.id, path);
    if (indexes.has(page.id)) links.folders.set(page.id.slice(0, Math.max(page.id.lastIndexOf("/"), 0)), path);
  }
  return links;
}

// Folders that never hold pages or the files they show.
const skipped_folders = new Set(["node_modules", "dist", "public"]);

// A name the content scan skips: a package, build or public folder, or one that is hidden or starts with an underscore.
export function is_skipped(name: string): boolean {
  return skipped_folders.has(name) || name.startsWith(".") || name.startsWith("_");
}

// An address with a scheme, one from the site's root, or an anchor on the same page.
const not_relative = /^([a-z][a-z0-9+.-]*:|\/|#|\?)/i;

// Where a relative link from a file goes on the site, without the base: a page's address with the link's query and
// anchor kept, or a file's own path; anything else, such as a file outside the content folder, is left as written,
// and a link to a Markdown file that is not there is noted in `missing`.
export function site_link(links: SiteLinks, source_file: string, href: string): string {
  if (href === "" || not_relative.test(href)) return href;
  const [, path, rest] = /^([^?#]*)(.*)$/s.exec(href)!;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return href;
  }
  const target = resolve(dirname(source_file), decoded);
  const id = relative(links.content_folder, target).split(sep).join("/");
  if (id === ".." || id.startsWith("../") || isAbsolute(id)) return href;

  const page = links.pages.get(id) ?? links.folders.get(id);
  if (page !== undefined) return `${page}${rest}`;
  if (/\.mdx?$/i.test(id)) {
    if (!existsSync(target)) links.missing.add(`${relative(links.content_folder, source_file).split(sep).join("/")} links to ${href}, which is not a page of the site.`);
    return href;
  }
  if (id === "" || id.split("/").some(is_skipped) || !existsSync(target) || !statSync(target).isFile()) return href;
  links.files.add(id);
  return `/${encodeURI(id)}${rest}`;
}
