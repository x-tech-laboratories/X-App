// A static site's shape, shared by the build and the page: the site's settings, its pages in each language, the
// address of each, the sidebar each language shows and the data a built page carries to the browser.

import type { SiteMessages } from "./ui_strings.ts";

// ── Settings ─────────────────────────────────────────────────────────────────

export interface LocaleConfig {
  // The language's own name, such as "Español", shown in the language picker.
  label: string;
  // The BCP 47 tag, such as "es" or "pt-BR".
  lang: string;
  dir?: "ltr" | "rtl";
}

export type SocialIcon = "github" | "matrix" | "mastodon" | "discord" | "rss" | "link";

export interface SocialLink {
  icon: SocialIcon;
  label: string;
  href: string;
}

// A label in the default language with its translations by locale key, such as { es: "Guías" }.
interface Labelled {
  label?: string;
  translations?: Record<string, string>;
}

// A link to any address, such as another site.
export interface SidebarLink extends Labelled {
  label: string;
  link: string;
}

// A page of the site by its slug, labelled with its own title unless given one.
export interface SidebarPage extends Labelled {
  slug: string;
}

// Entries folded under one label, whose title opens the page `slug` names when given one.
export interface SidebarGroup extends Labelled {
  label: string;
  slug?: string;
  items: SidebarEntry[];
  collapsed?: boolean;
}

// Every page in a content folder, ordered by their `sidebar.order` and then by title.
export interface SidebarFolder extends Labelled {
  label: string;
  autogenerate: { directory: string };
  collapsed?: boolean;
}

// Where a mount's group goes in the sidebar, by its `at`; an unplaced mount goes at the end, an unread one nowhere.
export interface SidebarMount {
  mount: string;
}

export type SidebarEntry = SidebarLink | SidebarPage | SidebarGroup | SidebarFolder | SidebarMount;

// A folder relative to the site, or a repository's folder fetched at the newest commit of `ref` on each build.
export type MountSource = { directory: string } | { repo: string; path?: string; ref?: string };

// Another repository's docs shown under `at`, in their own sidebar group and the search; no code from them runs.
export interface SiteMount extends Labelled {
  // Where the pages go in this site, such as "projects/x-tasks".
  at: string;
  label: string;
  source: MountSource;
  // The group's entries, their slugs and folders relative to the mount; every page of the folder when left out.
  sidebar?: SidebarEntry[];
  collapsed?: boolean;
  // The address a page's path inside the mounted folder is added to for its "Edit this page" link.
  edit_link?: string;
  // Fails the build when the folder cannot be read, rather than leaving the pages out with a warning.
  required?: boolean;
  // API reference pages under the mount, `source` a folder in the mounted repository, or relative to the site's folder.
  reference?: SiteReference;
}

// API reference pages made from a folder of TypeScript source: a page per module, an index per folder, under `base`.
export interface SiteReference extends Labelled {
  // The source folder, relative to the site's folder, such as "../src".
  source: string;
  // Where the pages go in this site; "reference" when left out.
  base?: string;
  // The package each module's import path starts with, such as "@x-tech-laboratories/x-app".
  package?: string;
  // The sidebar group's label; "Reference" when left out.
  label?: string;
  // Starts the group folded; true when left out.
  collapsed?: boolean;
}

export interface ExtraFile {
  // Where the file goes in the built site, such as "badges/owner/repo.json".
  path: string;
  content: string | Uint8Array;
}

export interface SiteConfig {
  title: string;
  description?: string;
  // The address the site is served at, such as "https://example.github.io", for canonical links and the sitemap.
  site?: string;
  // The path the site lives under, "/" for a user or organisation site and "/<repo>/" for a project site.
  base?: string;
  // The folder of Markdown and MDX pages, relative to the site's folder.
  content?: string;
  // Files copied into the site as they are, such as the favicon.
  public?: string;
  // The site's icon, drawn before its title, as a file relative to the site's folder.
  logo?: string;
  // The logo already holds the site's name, so it is drawn alone in place of the icon and title.
  logo_replaces_title?: boolean;
  // The favicon's path inside the public folder, or an address.
  favicon?: string;
  social?: SocialLink[];
  // The address a page's source path is added to for its "Edit this page" link.
  edit_link?: string;
  // Shows each page's last commit date, read from git.
  last_updated?: boolean;
  // Languages by key; "root" is served at the top and every other key under "/<key>/".
  locales?: Record<string, LocaleConfig>;
  sidebar?: SidebarEntry[];
  // Stylesheets the page imports, such as Halon's, in order.
  css?: string[];
  // The frame's words by language tag, over the built-in ones.
  ui?: Record<string, SiteMessages>;
  // Where the reader's theme choice is kept in their browser.
  theme_key?: string;
  // Turns the search off.
  search?: boolean;
  // Old addresses that move to new ones, both inside the site, such as { "/guide.html": "/guide/" }.
  redirects?: Record<string, string>;
  // More files for the built site, such as JSON made from the site's data.
  files?: () => ExtraFile[] | Promise<ExtraFile[]>;
  // Other repositories' docs shown as parts of this site.
  mounts?: SiteMount[];
  // API reference pages made from TypeScript source, shown as a mount at its `base`.
  reference?: SiteReference;
}

export function define_site(config: SiteConfig): SiteConfig {
  return config;
}

export const root_locale = "root";

const english_root: Record<string, LocaleConfig> = { [root_locale]: { label: "English", lang: "en" } };

export function site_locales(config: SiteConfig): Record<string, LocaleConfig> {
  return config.locales ?? english_root;
}

// ── Pages ────────────────────────────────────────────────────────────────────

export interface HeroAction {
  text: string;
  link: string;
  variant?: "primary" | "secondary" | "minimal";
}

export interface Frontmatter {
  title?: string;
  description?: string;
  // "splash" is a landing page: a hero across the top and no outline.
  template?: "doc" | "splash";
  hero?: { title?: string; tagline?: string; image?: string; actions?: HeroAction[] };
  sidebar?: { order?: number; label?: string; hidden?: boolean };
  // false hides the outline.
  toc?: boolean;
}

// One content file: its locale and slug, read from where it sits, and its frontmatter.
export interface SourcePage {
  // The file's path under the content folder, such as "es/guidelines/index.mdx".
  id: string;
  locale: string;
  // The page's path inside its locale, "" for the home page and "guidelines" for guidelines/index.
  slug: string;
  frontmatter: Frontmatter;
  // The last commit that touched the file, as an ISO date.
  last_updated?: string;
  // The `at` of the mount the page comes from; the page's id then starts with it.
  mount?: string;
}

const index_name = /(^|\/)index\.mdx?$/;
const readme_name = /(^|\/)readme\.mdx?$/i;

// The content files that are their folder's own page: each index file, and a README in a folder with no index file.
export function index_files(ids: readonly string[]): Set<string> {
  const folder_of = (id: string) => id.slice(0, id.lastIndexOf("/") + 1);
  const with_index = new Set(ids.filter((id) => index_name.test(id)).map(folder_of));
  return new Set(ids.filter((id) => index_name.test(id) || (readme_name.test(id) && !with_index.has(folder_of(id)))));
}

// The locale and slug a content file serves, from its path under the content folder; an index file, or a README that
// stands for one, serves its folder.
export function place_of_file(id: string, locale_keys: readonly string[], is_index = index_name.test(id)): { locale: string; slug: string } {
  const parts = id.replace(/\.mdx?$/, "").split("/");
  const locale = parts.length > 1 && parts[0] !== root_locale && locale_keys.includes(parts[0]) ? parts.shift()! : root_locale;
  if (is_index) parts.pop();
  return { locale, slug: parts.join("/") };
}

// The address of a slug in a locale, without the base: "/", "/join/" or "/es/join/".
export function page_path(locale: string, slug: string): string {
  const parts = [locale === root_locale ? "" : locale, slug].filter(Boolean);
  return parts.length === 0 ? "/" : `/${parts.join("/")}/`;
}

// A path inside the site with the base in front, such as "/repo/join/" for "/join/"; addresses and anchors pass as they are.
export function with_base(base: string, path: string): string {
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  return `${base.replace(/\/$/, "")}${path}`;
}

export interface Route {
  path: string;
  locale: string;
  slug: string;
  page: SourcePage;
  // Shown from the default language because the locale has no page of its own here.
  is_fallback: boolean;
}

// Every page each locale serves: its own pages, and the default language's where it has none.
export function plan_routes(pages: readonly SourcePage[], locale_keys: readonly string[]): Route[] {
  const default_locale = locale_keys.includes(root_locale) ? root_locale : locale_keys[0];
  const by_place = new Map(pages.map((page) => [`${page.locale}:${page.slug}`, page]));
  const routes: Route[] = [];
  for (const locale of locale_keys) {
    const slugs = new Set(pages.filter((page) => page.locale === locale || page.locale === default_locale).map((page) => page.slug));
    for (const slug of [...slugs].sort()) {
      const own = by_place.get(`${locale}:${slug}`);
      const page = own ?? by_place.get(`${default_locale}:${slug}`)!;
      routes.push({ path: page_path(locale, slug), locale, slug, page, is_fallback: own === undefined });
    }
  }
  return routes;
}

// ── Sidebar ──────────────────────────────────────────────────────────────────

// A group with an `href` is a page of its own whose row also folds its children, as a folder is in a notes tree.
export type NavItem =
  | { kind: "link"; label: string; href: string }
  | { kind: "group"; label: string; href?: string; items: NavItem[]; collapsed: boolean };

function label_in(entry: Labelled, locale: string, fallback: string): string {
  return entry.translations?.[locale] ?? entry.label ?? fallback;
}

function title_of(route: Route): string {
  return route.page.frontmatter.sidebar?.label ?? route.page.frontmatter.title ?? route.slug;
}

// A mount's `at` without its slashes, as its pages' slugs start with it.
export function mount_at(at: string): string {
  return at.replace(/^\/+|\/+$/g, "");
}

// The mounts each entry names, however deep.
export function mounts_named(entries: readonly SidebarEntry[]): string[] {
  return entries.flatMap((entry) => ("mount" in entry ? [mount_at(entry.mount)] : "items" in entry ? mounts_named(entry.items) : []));
}

// Whether a path is the folder or inside it.
function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

// The nearest other mount whose `at` holds this one's, inside whose group this one goes.
export function parent_mount(at: string, mounts: readonly SiteMount[]): SiteMount | undefined {
  const own = mount_at(at);
  const holders = mounts.filter((mount) => mount_at(mount.at) !== own && within(own, mount_at(mount.at)));
  return holders.sort((left, right) => mount_at(right.at).length - mount_at(left.at).length)[0];
}

// The sidebar with each mount the entries do not place added at its end, or at its parent mount's group's end.
export function place_mounts(entries: readonly SidebarEntry[], mounts: readonly SiteMount[]): SidebarEntry[] {
  const named = new Set(mounts_named(entries));
  const unplaced = mounts.filter((mount) => !named.has(mount_at(mount.at)) && !parent_mount(mount.at, mounts));
  return [...entries, ...unplaced.map((mount) => ({ mount: mount.at }))];
}

// A mount's own sidebar entries as this site's: slugs, folders and root links moved under `at`.
function within_mount(at: string, entries: readonly SidebarEntry[]): SidebarEntry[] {
  const under = (path: string) => [at, path.replace(/^\/|\/$/g, "")].filter(Boolean).join("/");
  return entries.flatMap((entry): SidebarEntry[] => {
    if ("mount" in entry) return [];
    if ("link" in entry) return [entry.link.startsWith("/") && !entry.link.startsWith("//") ? { ...entry, link: `/${at}${entry.link}` } : entry];
    if ("items" in entry) return [{ ...entry, ...(entry.slug !== undefined && { slug: under(entry.slug) }), items: within_mount(at, entry.items) }];
    if ("slug" in entry) return [{ ...entry, slug: under(entry.slug) }];
    return [{ ...entry, autogenerate: { directory: under(entry.autogenerate.directory) } }];
  });
}

// The sidebar one locale shows, its page links pointing into that locale and labelled with each page's own title.
export function build_sidebar(entries: readonly SidebarEntry[], routes: readonly Route[], locale: string, base: string, mounts: readonly SiteMount[] = []): NavItem[] {
  const own_routes = routes.filter((route) => route.locale === locale);
  const by_slug = new Map(own_routes.map((route) => [route.slug, route]));
  const named = new Set(mounts_named(entries));
  const nested = mounts.filter((mount) => parent_mount(mount.at, mounts)).map((mount) => mount_at(mount.at));
  // A page of a mount inside another is listed in its own group, not in the folders around it.
  const elsewhere = (slug: string, directory: string) => nested.some((at) => within(slug, at) && !within(directory, at));
  const shown = (slug: string): Route | undefined => {
    const route = by_slug.get(slug);
    return route && !route.page.frontmatter.sidebar?.hidden ? route : undefined;
  };

  const link_to = (route: Route, label?: string): NavItem => ({ kind: "link", label: label ?? title_of(route), href: with_base(base, route.path) });

  // A folder's row, linking to its own page when it has one, or that page alone when nothing is under it.
  const folder = (directory: string, label: string, collapsed: boolean): NavItem => {
    const own = shown(directory);
    const items = folder_items(directory, collapsed);
    if (own && items.length === 0) return link_to(own, label);
    return { kind: "group", label, ...(own && { href: with_base(base, own.path) }), items, collapsed };
  };

  const page = (slug: string): Route => {
    const route = by_slug.get(slug.replace(/^\/|\/$/g, ""));
    if (!route) throw new Error(`The sidebar names the page "${slug}", which does not exist.`);
    return route;
  };

  const resolve = (entry: SidebarEntry): NavItem[] => {
    if ("link" in entry) return [{ kind: "link", label: label_in(entry, locale, entry.link), href: with_base(base, entry.link) }];
    if ("items" in entry) {
      const own = entry.slug === undefined ? undefined : page(entry.slug);
      return [{ kind: "group", label: label_in(entry, locale, ""), ...(own && { href: with_base(base, own.path) }), items: entry.items.flatMap(resolve), collapsed: entry.collapsed ?? false }];
    }
    if ("slug" in entry) {
      const route = page(entry.slug);
      return [link_to(route, entry.label === undefined && entry.translations === undefined ? undefined : label_in(entry, locale, title_of(route)))];
    }
    if ("mount" in entry) {
      const mount = mounts.find((candidate) => mount_at(candidate.at) === mount_at(entry.mount));
      if (!mount) return [];
      const at = mount_at(mount.at);
      const label = label_in(mount, locale, at);
      const children = mounts.filter((other) => parent_mount(other.at, mounts) === mount && !named.has(mount_at(other.at))).flatMap((other) => resolve({ mount: other.at }));
      const own = shown(at);
      if (!mount.sidebar) {
        const item = folder(at, label, mount.collapsed ?? false);
        if (children.length === 0) return [item];
        if (item.kind === "link") return [{ kind: "group", label, href: item.href, items: children, collapsed: mount.collapsed ?? false }];
        return [{ ...item, items: [...item.items, ...children] }];
      }
      return [{ kind: "group", label, ...(own && { href: with_base(base, own.path) }), items: [...within_mount(at, mount.sidebar).flatMap(resolve), ...children], collapsed: mount.collapsed ?? false }];
    }
    const directory = entry.autogenerate.directory.replace(/^\/|\/$/g, "");
    return [folder(directory, label_in(entry, locale, directory), entry.collapsed ?? false)];
  };

  // A folder's pages and subfolders sorted together, a subfolder placed and labelled by its own page, however deep.
  const folder_items = (directory: string, collapsed: boolean): NavItem[] => {
    const prefix = directory === "" ? "" : `${directory}/`;
    const subfolders = new Set<string>();
    for (const route of own_routes) {
      const rest = route.slug.startsWith(prefix) && !elsewhere(route.slug, directory) ? route.slug.slice(prefix.length) : "";
      if (rest.includes("/") && !route.page.frontmatter.sidebar?.hidden) subfolders.add(rest.split("/")[0]);
    }
    const places: { order: number; title: string; item: NavItem }[] = [];
    for (const route of own_routes) {
      if (route.page.frontmatter.sidebar?.hidden || route.slug === directory || !route.slug.startsWith(prefix) || elsewhere(route.slug, directory)) continue;
      const rest = route.slug.slice(prefix.length);
      if (!rest.includes("/") && !subfolders.has(rest)) places.push({ order: order_of(route), title: title_of(route), item: link_to(route) });
    }
    for (const name of subfolders) {
      const own = shown(`${prefix}${name}`);
      const label = own ? title_of(own) : name;
      places.push({ order: own ? order_of(own) : Number.MAX_SAFE_INTEGER, title: label, item: folder(`${prefix}${name}`, label, collapsed) });
    }
    places.sort((left, right) => left.order - right.order || left.title.localeCompare(right.title));
    return places.map((place) => place.item);
  };

  return entries.flatMap(resolve);
}

function order_of(route: Route): number {
  return route.page.frontmatter.sidebar?.order ?? Number.MAX_SAFE_INTEGER;
}

// The sidebar's links in reading order.
export function nav_links(items: readonly NavItem[]): { label: string; href: string }[] {
  return items.flatMap((item) => {
    if (item.kind === "link") return [{ label: item.label, href: item.href }];
    return [...(item.href ? [{ label: item.label, href: item.href }] : []), ...nav_links(item.items)];
  });
}

// The pages before and after one in the sidebar's reading order, skipping links that leave the site.
export function neighbours(items: readonly NavItem[], href: string): { previous?: { label: string; href: string }; next?: { label: string; href: string } } {
  const links = nav_links(items).filter((link) => link.href.startsWith("/") && !link.href.startsWith("//") && !link.href.includes("#"));
  const index = links.findIndex((link) => link.href === href);
  if (index === -1) return {};
  return { previous: links[index - 1], next: links[index + 1] };
}

// ── A built page's data ──────────────────────────────────────────────────────

export interface Heading {
  id: string;
  text: string;
  level: number;
}

export interface Language {
  key: string;
  label: string;
  lang: string;
  href: string;
}

// Everything a page needs to draw itself, written into the page for the browser to pick up again.
export interface PageData {
  // The content file the page is drawn from, empty for the page that says a page is missing.
  source: string;
  path: string;
  href: string;
  base: string;
  locale: string;
  lang: string;
  dir: "ltr" | "rtl";
  title: string;
  description?: string;
  template: "doc" | "splash";
  hero?: Frontmatter["hero"];
  headings: Heading[];
  toc: boolean;
  site: {
    title: string;
    logo?: string;
    logo_replaces_title?: boolean;
    social: SocialLink[];
    search: boolean;
    home: string;
    theme_key: string;
  };
  nav: NavItem[];
  previous?: { label: string; href: string };
  next?: { label: string; href: string };
  edit_url?: string;
  last_updated?: string;
  // Names the default language when this page is shown in it for want of a translation.
  fallback_language?: string;
  languages: Language[];
  ui: Record<string, string>;
}

// ── Headings ─────────────────────────────────────────────────────────────────

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

function decode_entities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X")) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    return entities[name.toLowerCase()] ?? whole;
  });
}

// The second- and third-level headings of a page's HTML that carry an id, as its outline, their anchor links left out.
export function extract_headings(html: string, levels: readonly number[] = [2, 3]): Heading[] {
  const headings: Heading[] = [];
  for (const match of html.matchAll(/<h([1-6])\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g)) {
    const level = Number(match[1]);
    if (!levels.includes(level)) continue;
    const inner = match[3].replace(/<a\b[^>]*class="heading-anchor"[^>]*>[\s\S]*?<\/a>/g, "");
    const text = decode_entities(inner.replace(/<[^>]+>/g, "")).trim();
    if (text !== "") headings.push({ id: decode_entities(match[2]), text, level });
  }
  return headings;
}
