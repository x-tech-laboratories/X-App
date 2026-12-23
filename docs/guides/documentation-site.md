---
title: Documentation site
description: A static site from a folder of Markdown and MDX with x-app-site, its config, frontmatter and MDX components, and other repositories' docs mounted into it.
sidebar:
  order: 27
---

# Documentation site

`x-app-site` builds a documentation or project site from a folder of Markdown and MDX. It draws the pages in the same
`Shell`, widgets and Halon look as the apps, and writes plain files that GitHub Pages serves. Each page is drawn to
HTML at build time and picked up again in the browser, so it reads without JavaScript.

## What the site has

A site is a folder with a `site.config.ts` and a content folder, `content/` unless the config names another. The
config is one call:

```ts
// site.config.ts
import { define_site } from "@x-tech-laboratories/x-app/site/model";

export default define_site({
  title: "X-Example",
  site: "https://x-tech-laboratories.github.io",
  base: "/X-Example/",
  logo: "./resources/icon.svg",
  locales: { root: { label: "English", lang: "en" }, es: { label: "Español", lang: "es" } },
  css: ["@x-tech-laboratories/halon/halon-tokens.css", "@x-tech-laboratories/halon/halon.css", "@x-tech-laboratories/halon/site.css"],
  sidebar: [{ slug: "" }, { label: "Guides", translations: { es: "Guías" }, autogenerate: { directory: "guides" } }],
});
```

The commands take the site's folder, or the current one:

```sh
npx x-app-site dev [folder] [--port <number>]   # serves it with live reloading, on 4321 unless told otherwise
npx x-app-site build [folder]                   # writes dist/
npx x-app-site preview [folder]                 # serves dist/, on 4322
```

Search needs a build. A GitHub Actions job runs `npm ci` and `npm run build` with `fetch-depth: 0`, so the pages get
their dates, and uploads `dist/` with `actions/upload-pages-artifact`. The build writes its entries to `.x-site/`,
which the site's repository ignores.

## Pages

Every `.md` and `.mdx` file under the content folder is a page. An `index` file is its folder's page, and so is a
`README` in a folder with no `index`. The scan skips `node_modules`, `dist`, `public`, hidden folders and folders that
start with an underscore, so a site can live in an app's `docs/` folder with a `package.json` of its own.

The frontmatter a page can carry:

```md
---
title: Sync
description: How devices keep one another up to date.
sidebar:
  order: 6
  label: Syncing
  hidden: false
toc: false
---
```

- `title` names the page. Without one, the page's opening `# heading` is its title and is not drawn twice, so a
  README with no frontmatter is a page as it is.
- `sidebar.order` places the page among its folder's pages, which are then sorted by title; `sidebar.label` replaces
  its title there, and `sidebar.hidden` leaves it out.
- `toc: false` hides the outline of the page's second- and third-level headings.
- `template: splash` makes a landing page, with a `hero` of `title`, `tagline`, `image` and `actions` across the top.

Markdown reads as it does on GitHub: tables and task lists, alerts such as `> [!TIP]` drawn as asides, raw HTML kept,
and links and pictures written relative to the page going where they go on the site. A picture or other file inside
the content folder is served at its own path, and only files a page uses are copied into `dist/`. A link to a Markdown
file that is not there is left as written and named in a list at the end of the build. Code is coloured by Shiki
through Halon's tokens.

## Components for MDX

An MDX page imports pieces from `web/react/site`:

```mdx
import { Aside, Card, CardGrid, LinkCard } from "@x-tech-laboratories/x-app/web/react/site";

<CardGrid>
  <Card title="Entities">What an app stores, declared as data.</Card>
  <LinkCard title="Testing" description="Tests on a store in memory." href="/guides/testing/" />
</CardGrid>

<Aside type="caution" title="Before 1.0">Every minor version may break an app.</Aside>
```

`Aside` takes `type` `note`, `tip`, `caution` or `danger`. `LinkCard` moves its `href` under the site's base. A page
may also import the site's own React components. `use_site_page()` gives a component the page being drawn, for the
base or the language.

## What the config sets

The choices that matter, all in `SiteConfig` in `site/model`:

- `base`: the path a project site lives under, `/<repo>/`; every link that starts at the root moves under it.
- `site`: the address the site is served at, for canonical links and `sitemap.xml`.
- `sidebar`: entries of four kinds, `{ label, link }`, `{ slug }`, a group `{ label, items }` and a whole folder
  `{ label, autogenerate: { directory } }`, each label with `translations`. A folder is a page too: its row links to
  its `index` page and folds the pages under it. A group's `slug` makes its row link to that page in the same way,
  and a `slug` that names no page fails the build. Previous and next links follow the sidebar's order.
- `locales`: languages by key, `root` at the top and the others under `/<key>/`. A page missing in a language is shown
  in the default one with a notice and left out of that language's search. The frame's words come in English,
  Spanish, French, German, Portuguese and Italian, and `ui` adds or overrides them.
- `logo`, `logo_replaces_title`, `favicon` and `social` links in the top bar.
- `edit_link` for an "Edit this page" link, and `last_updated` for each page's last commit date.
- `redirects`, old addresses to new ones, written as small pages that send the reader on.
- `files`, a function giving more files for the built site, such as JSON made from the site's data.
- `search: false` turns off the Pagefind search, which opens on Ctrl+K or "/".

The build also writes `404.html`, `.nojekyll`, `hreflang` links between languages and Open Graph tags.

## Other repositories' docs

`mounts` shows a docs folder from another repository as part of the site, in one sidebar, reading order and search:

```ts
export default define_site({
  title: "X-Tech Laboratories",
  sidebar: [{ slug: "" }, { label: "Projects", items: [{ slug: "projects" }, { mount: "projects/x-tasks" }] }],
  mounts: [{
    at: "projects/x-tasks",
    label: "X-Tasks",
    source: { repo: "x-tech-laboratories/X-Tasks", path: "docs", ref: "main" },
    edit_link: "https://github.com/x-tech-laboratories/X-Tasks/edit/main/docs/",
  }],
});
```

A `source` is a `directory` relative to the site's folder, or a `repo` with the `path` of its folder and a branch or
tag as `ref`. A repository is fetched at its newest commit on each build, as a blob-less sparse clone into
`.x-site/mounts/`, through the git credentials already set up or a `GITHUB_TOKEN`. The mount's `index` page is its group's page. Its group
goes where a sidebar entry `{ mount: "<at>" }` puts it, or at the end, and lists every page of the folder unless the
mount has a `sidebar` of its own, whose slugs and folders are relative to the mount. Where the site has a page of its
own at the same place, the site's page wins.

A site's `reference: { source, base, package, label, collapsed }` makes API reference pages from a folder of
TypeScript source. A mount's `reference`, with the same options, does it for the mounted repository, under the mount:

```ts
mounts: [{
  at: "projects/x-app",
  label: "X-App",
  source: { repo: "x-tech-laboratories/X-App", path: "docs", ref: "main" },
  reference: { source: "src", package: "@x-tech-laboratories/x-app" },
}],
```

For a `repo` mount, `source` is a folder in that repository, fetched with the same `ref` as a second sparse clone; for
a `directory` mount, it is relative to the site's folder. The pages go under `<at>/<base>` (`base` is `reference` when
left out), and their group, folded unless `collapsed: false`, goes at the end of the mount's group. A mount whose `at`
lies inside another's goes in that mount's group in the same way, unless the sidebar places it. Where the mount has a
page at the same place, the mount's page wins. The source files are only parsed, never run, and a reference that
cannot be read is left out with a warning like a mount, or fails the build when the mount is required.

Inline code on a page that names a module of the reference, whole and exactly, such as `` `server/poller` `` or
`` `@x-tech-laboratories/x-app/server/poller` ``, links to that module's reference page and still shows as code. A
module of one word, such as `settings`, links only with the package name in front
(`` `@x-tech-laboratories/x-app/settings` ``), as a bare `` `settings` `` is as often an option's name. The site's own
pages link to its reference, and a mount's pages to the mount's. Code in code blocks, headings and links stays as it is.

Nothing in a mounted folder runs. Its config, `package.json` and scripts are never read, its MDX keeps only imports of
`Card`, `CardGrid`, `LinkCard` and `Aside`, HTML that runs code is left out, and symbolic links are not followed; the
build names what it left out. A mount that cannot be read is left out with a warning, unless it has `required: true`
or the build runs with `--require-mounts`, which fail it.

## Modules

- `site/model`
- `site/build`
- `site/mounts`
- `site/content`
- `web/react/site`
