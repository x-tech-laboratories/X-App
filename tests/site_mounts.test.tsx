// @vitest-environment node
import { compile } from "@mdx-js/mdx";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import rehype_raw from "rehype-raw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { index_site, page_data, plan_site, with_mounts, write_entries, type SiteProject } from "../src/site/build.ts";
import { fetch_commands, fetch_environment, fetch_repo_folder } from "../src/site/fetch.ts";
import { linked_file, site_link, site_links } from "../src/site/links.ts";
import { rehype_base_links, rehype_module_links, rehype_mount_guard } from "../src/site/markdown.ts";
import { build_sidebar, type NavItem, type SiteConfig } from "../src/site/model.ts";
import { render_page } from "../src/web/site/server.tsx";

let root = "";
let warnings: string[] = [];

function write(path: string, text: string): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

const mount = { at: "projects/x-tasks", label: "X-Tasks", source: { directory: "../X-Tasks/docs" }, edit_link: "https://example.org/edit/docs/" };

function project(changes: Partial<SiteConfig> = {}): SiteProject {
  const config: SiteConfig = {
    title: "Main",
    edit_link: "https://example.org/main/edit/",
    sidebar: [{ slug: "", label: "Home" }, { label: "Projects", items: [{ slug: "projects" }, { mount: "projects/x-tasks" }] }],
    mounts: [mount],
    ...changes,
  };
  const site = join(root, "site");
  return { root: site, config, base: "/", content_folder: join(site, "content"), out_folder: join(site, "dist"), work_folder: join(site, ".x-site") };
}

const mounted = (changes: Partial<SiteConfig> = {}, options: { require_mounts?: boolean } = {}) =>
  with_mounts(project(changes), { ...options, warn: (line) => warnings.push(line) });

const labels = (items: NavItem[]): unknown[] => items.map((item) => (item.kind === "link" ? item.label : [item.label, item.href, labels(item.items)]));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "x-site-mounts-"));
  warnings = [];
  write("site/content/index.md", "# Home\n");
  write("site/content/projects.md", "# Projects\n");
  write("X-Tasks/docs/index.md", "---\ntitle: X-Tasks\ntemplate: splash\nhero:\n  image: ../resources/icon.svg\n  actions:\n    - text: Read the user guide\n      link: /user/\n---\n\nTasks.\n");
  write("X-Tasks/docs/user/index.md", "# User guide\n");
  write("X-Tasks/docs/user/tasks.md", "# Tasks\n\nAdd a task.\n");
  write("X-Tasks/docs/user/concepts.md", "---\ntitle: Concepts\nsidebar:\n  order: 1\n---\n");
  write("X-Tasks/docs/public/assets/shot.png", "png");
  write("X-Tasks/docs/public/.hidden", "secret");
  write("X-Tasks/docs/shots/local.png", "png");
  write("X-Tasks/docs/site.config.ts", "throw new Error('never run');\n");
  write("X-Tasks/docs/package.json", "{}\n");
  write("X-Tasks/docs/.github/notes.md", "# Hidden\n");
  write("X-Tasks/docs/node_modules/pkg/README.md", "# Package\n");
  write("X-Tasks/resources/icon.svg", "<svg/>");
  write("X-Tasks/secret.txt", "secret");
  symlinkSync(join(root, "X-Tasks/secret.txt"), join(root, "X-Tasks/docs/public/assets/leak.png"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("mounted pages", () => {
  it("serves the mounted folder's pages under the mount, reading only its content files", () => {
    const site = mounted();
    const plan = plan_site(site);

    expect(plan.routes.map((route) => route.path)).toEqual([
      "/", "/projects/", "/projects/x-tasks/", "/projects/x-tasks/user/", "/projects/x-tasks/user/concepts/", "/projects/x-tasks/user/tasks/",
    ]);
    expect(plan.pages.filter((page) => page.mount).map((page) => page.id)).toEqual([
      "projects/x-tasks/index.md", "projects/x-tasks/user/concepts.md", "projects/x-tasks/user/index.md", "projects/x-tasks/user/tasks.md",
    ]);
    write_entries(site, plan);
    expect(readFileSync(join(site.work_folder, "pages.js"), "utf8")).toContain(`"projects/x-tasks/user/tasks.md": () => import("../../X-Tasks/docs/user/tasks.md")`);
    expect(warnings).toEqual([]);
  });

  it("nests the mount's group where the sidebar places it, its index the group's page, in reading order", () => {
    const site = mounted();
    const plan = plan_site(site);
    const route = plan.routes.find((candidate) => candidate.path === "/projects/x-tasks/user/concepts/")!;
    const page = page_data(site, plan, route);

    expect(labels(page.nav)).toEqual(["Home", ["Projects", undefined, ["Projects", ["X-Tasks", "/projects/x-tasks/", [["User guide", "/projects/x-tasks/user/", ["Concepts", "Tasks"]]]]]]]);
    expect(page.previous).toEqual({ label: "User guide", href: "/projects/x-tasks/user/" });
    expect(page.next).toEqual({ label: "Tasks", href: "/projects/x-tasks/user/tasks/" });
  });

  it("adds a mount the sidebar does not place at its end, and takes the mount's own entries relative to it", () => {
    const own = { ...mount, sidebar: [{ slug: "user/tasks", label: "Start here" }, { label: "Download", link: "/download/" }] };
    const site = mounted({ sidebar: [{ slug: "", label: "Home" }], mounts: [own] });
    const page = page_data(site, plan_site(site), null);

    expect(page.nav[1]).toEqual({ kind: "group", label: "X-Tasks", href: "/projects/x-tasks/", collapsed: false, items: [
      { kind: "link", label: "Start here", href: "/projects/x-tasks/user/tasks/" },
      { kind: "link", label: "Download", href: "/projects/x-tasks/download/" },
    ] });

    const grouped = mounted({ sidebar: [{ slug: "", label: "Home" }], mounts: [{ ...mount, sidebar: [{ label: "Guide", slug: "user", items: [{ slug: "user/tasks" }] }] }] });
    expect(labels(page_data(grouped, plan_site(grouped), null).nav)).toEqual(["Home", ["X-Tasks", "/projects/x-tasks/", [["Guide", "/projects/x-tasks/user/", ["Tasks"]]]]]);

    const plain = mounted({ sidebar: undefined });
    expect(labels(page_data(plain, plan_site(plain), null).nav)).toEqual(["Home", "Projects", ["X-Tasks", "/projects/x-tasks/", [["User guide", "/projects/x-tasks/user/", ["Concepts", "Tasks"]]]]]);
  });

  it("links a mounted page's edit link to the mount's repository, its date left out outside git, and its hero inside the mount", () => {
    const site = mounted({ last_updated: true });
    const plan = plan_site(site, true);
    const at = (path: string) => page_data(site, plan, plan.routes.find((route) => route.path === path)!);

    expect(at("/projects/x-tasks/user/tasks/").edit_url).toBe("https://example.org/edit/docs/user/tasks.md");
    expect(at("/projects/x-tasks/user/tasks/").last_updated).toBeUndefined();
    expect(at("/projects/").edit_url).toBe("https://example.org/main/edit/content/projects.md");
    expect(at("/projects/x-tasks/").hero).toEqual({ actions: [{ text: "Read the user guide", link: "/projects/x-tasks/user/" }], image: undefined });

    const without = mounted({ mounts: [{ ...mount, edit_link: undefined }] });
    const without_plan = plan_site(without);
    expect(page_data(without, without_plan, without_plan.routes.find((route) => route.path === "/projects/x-tasks/user/tasks/")!).edit_url).toBeUndefined();
  });

  it("leaves a mounted page out where the site has a page of its own", () => {
    write("site/content/projects/x-tasks/user/tasks.md", "# Ours\n");
    const plan = plan_site(mounted(), false, (line) => warnings.push(line));

    expect(plan.pages.filter((page) => page.slug === "projects/x-tasks/user/tasks").map((page) => page.id)).toEqual(["projects/x-tasks/user/tasks.md"]);
    expect(plan.pages.find((page) => page.slug === "projects/x-tasks/user/tasks")!.mount).toBeUndefined();
    expect(warnings).toEqual(["The site has its own page at projects/x-tasks/user/tasks, so the mount's projects/x-tasks/user/tasks.md is left out."]);
  });
});

describe("mounted links and files", () => {
  it("moves relative links, links from the docs' own root and pictures under the mount, never outside it", () => {
    const site = mounted();
    const plan = plan_site(site);
    const links = site_links(site.content_folder, plan.pages, site.mounts);
    const from = (href: string) => site_link(links, join(root, "X-Tasks/docs/user/tasks.md"), href);

    expect(from("./concepts.md#why")).toBe("/projects/x-tasks/user/concepts/#why");
    expect(from("../")).toBe("/projects/x-tasks/");
    expect(from("/user/")).toBe("/projects/x-tasks/user/");
    expect(from("/assets/shot.png")).toBe("/projects/x-tasks/assets/shot.png");
    expect(from("../shots/local.png")).toBe("/projects/x-tasks/shots/local.png");
    expect(linked_file(links, "projects/x-tasks/shots/local.png")).toBe(join(root, "X-Tasks/docs/shots/local.png"));
    for (const href of ["../../secret.txt", "../public/assets/leak.png", "https://example.org/", "#top"]) expect(from(href)).toBe(href);
    expect(from("gone.md")).toBe("gone.md");
    expect([...links.missing]).toEqual(["projects/x-tasks/user/tasks.md links to gone.md, which is not a page of the site."]);
  });

  it("serves the mount's public files under the mount, leaving out hidden files and links that lead out", () => {
    expect([...plan_site(mounted()).mounted_files.keys()]).toEqual(["projects/x-tasks/assets/shot.png"]);
  });
});

describe("code in mounted pages", () => {
  const value = [
    `import fs from "node:fs";`,
    `import { Aside } from "@x-tech-laboratories/x-app/web/react/site";`,
    `export const leak = fs.readFileSync("/etc/passwd", "utf8");`,
    ``,
    `# Page`,
    ``,
    `{fs.readFileSync("/etc/hostname", "utf8")}`,
    ``,
    `<Aside type="tip">Kept</Aside>`,
    ``,
    `<Evil />`,
    ``,
    `<script>{"alert(1)"}</script>`,
    ``,
    `<a href="javascript:alert(1)" title="x" onClick={() => alert(2)}>link</a>`,
    ``,
    `<img src="/assets/shot.png" alt="shot" {...extra} />`,
  ].join("\n");

  async function compiled(file: string, format: "md" | "mdx", text: string) {
    const site = mounted();
    const links = site_links(site.content_folder, plan_site(site).pages, site.mounts);
    const output = await compile({ value: text, path: file }, {
      format,
      rehypePlugins: [[rehype_raw, { passThrough: ["mdxFlowExpression", "mdxJsxFlowElement", "mdxJsxTextElement", "mdxTextExpression", "mdxjsEsm"] }], [rehype_mount_guard, links], [rehype_base_links, "/", links]],
      jsx: true,
    });
    return { page: String(output), links };
  }

  it("leaves out a mounted MDX page's imports, expressions, unknown components and scripts, keeping the framework's components", async () => {
    const { page, links } = await compiled(join(root, "X-Tasks/docs/user/tasks.mdx"), "mdx", value);

    expect(page).toContain(`import {Aside} from "@x-tech-laboratories/x-app/web/react/site"`);
    expect(page).toContain(`<Aside type="tip">`);
    expect(page).toContain(`src="/projects/x-tasks/assets/shot.png"`);
    for (const code of ["node:fs", "readFileSync", "leak", "Evil", "script", "alert", "javascript:", "onClick", "extra"]) expect(page).not.toContain(code);
    expect([...links.left_out].sort()).toEqual([
      "projects/x-tasks/user/tasks.mdx: <Evil>",
      "projects/x-tasks/user/tasks.mdx: <script>",
      "projects/x-tasks/user/tasks.mdx: a JavaScript expression",
      "projects/x-tasks/user/tasks.mdx: an attribute of <a>",
      "projects/x-tasks/user/tasks.mdx: an attribute of <img>",
      "projects/x-tasks/user/tasks.mdx: an import or export",
    ]);
  });

  it("leaves out scripts and event handlers in a mounted Markdown page's HTML", async () => {
    const { page } = await compiled(join(root, "X-Tasks/docs/user/tasks.md"), "md", `<script>alert(1)</script>\n\n<img src="/assets/shot.png" onerror="alert(2)">\n\n<iframe src="https://example.org/"></iframe>\n`);

    expect(page).toContain(`src="/projects/x-tasks/assets/shot.png"`);
    for (const code of ["script", "alert", "onError", "onerror", "iframe"]) expect(page).not.toContain(code);
  });

  it("leaves the site's own pages as they are", async () => {
    const { page, links } = await compiled(join(root, "site/content/page.mdx"), "mdx", `export const kept = 1;\n\n{kept}\n`);

    expect(page).toContain("export const kept = 1");
    expect(links.left_out.size).toBe(0);
  });
});

describe("search", () => {
  it("indexes the mounted pages with the site's own", async () => {
    const site = mounted();
    const plan = plan_site(site);
    for (const route of plan.routes) {
      const page = page_data(site, plan, route);
      const body = render_page(page, () => <p>{`Words about ${page.title}`}</p>);
      write(`site/dist${route.path}index.html`, `<!doctype html><html lang="en"><head><title>${page.title}</title></head><body>${body}</body></html>`);
    }

    expect(await index_site(site.out_folder)).toBe(plan.routes.length);
    const fragments = join(site.out_folder, "pagefind", "fragment");
    const urls = readdirSync(fragments).map((name) => (JSON.parse(gunzipSync(readFileSync(join(fragments, name))).toString("utf8").replace(/^pagefind_dcd/, "")) as { url: string }).url);
    expect(urls).toContain("/projects/x-tasks/user/tasks/");
  }, 30_000);
});

describe("a mount that cannot be read", () => {
  it("is left out with a warning, leaving nothing in the sidebar", () => {
    const site = mounted({ mounts: [{ ...mount, source: { directory: "../Gone/docs" } }] });
    const plan = plan_site(site);

    expect(site.mounts).toEqual([]);
    expect(plan.routes.map((route) => route.path)).toEqual(["/", "/projects/"]);
    expect(labels(page_data(site, plan, null).nav)).toEqual(["Home", ["Projects", undefined, ["Projects"]]]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^The mount at "projects\/x-tasks" \(\.\.\/Gone\/docs\) could not be read: .*\nIts pages are left out\.$/s);
  });

  it("fails the build when it is required, or when every mount is", () => {
    const gone = { ...mount, source: { directory: "../Gone/docs" } };

    expect(() => mounted({ mounts: [{ ...gone, required: true }] })).toThrow(`The mount at "projects/x-tasks" (../Gone/docs) could not be read`);
    expect(() => mounted({ mounts: [gone] }, { require_mounts: true })).toThrow("could not be read");
    expect(warnings).toEqual([]);
  });

  it("refuses a sidebar that names a mount the site does not have", () => {
    expect(() => mounted({ mounts: [] })).toThrow(`The sidebar names the mount "projects/x-tasks", which is not among the site's mounts.`);
  });
});

describe("a mount's reference", () => {
  const with_reference = { ...mount, reference: { source: "../X-Tasks/src", package: "@x/tasks" } };
  const written = () => {
    write("X-Tasks/src/durations.ts", "// Durations written as text.\n\n// How long a duration is.\nexport function parse_duration(text: string): number {\n  return Number(text);\n}\n");
    write("X-Tasks/src/web/view.ts", "// A view.\n\nexport const view = 1;\n");
  };

  it("writes the reference pages under the mount, as pages of a mount of their own", () => {
    written();
    const site = mounted({ mounts: [with_reference] });
    const plan = plan_site(site);

    expect(plan.routes.map((route) => route.path).filter((path) => path.includes("/reference/"))).toEqual([
      "/projects/x-tasks/reference/", "/projects/x-tasks/reference/durations/", "/projects/x-tasks/reference/web/", "/projects/x-tasks/reference/web/view/",
    ]);
    expect(new Set(plan.pages.filter((page) => page.slug.startsWith("projects/x-tasks/reference")).map((page) => page.mount))).toEqual(new Set(["projects/x-tasks/reference"]));
    expect(site.mounts!.map((loaded) => loaded.at)).toEqual(["projects/x-tasks", "projects/x-tasks/reference"]);
    expect(warnings).toEqual([]);

    const links = site_links(site.content_folder, plan.pages, site.mounts);
    const index = join(site.mounts![1].folder, "index.md");
    expect(readFileSync(index, "utf8")).toContain("[`durations`](./durations.md)");
    expect(site_link(links, index, "./durations.md")).toBe("/projects/x-tasks/reference/durations/");
    expect(site_link(links, index, "./web/index.md")).toBe("/projects/x-tasks/reference/web/");
    expect([...links.missing]).toEqual([]);
  });

  it("nests the reference's group, folded, at the end of the mount's group", () => {
    written();
    const site = mounted({ mounts: [with_reference] });
    const page = page_data(site, plan_site(site), null);

    expect(labels(page.nav)).toEqual(["Home", ["Projects", undefined, ["Projects", ["X-Tasks", "/projects/x-tasks/", [
      ["User guide", "/projects/x-tasks/user/", ["Concepts", "Tasks"]],
      ["Reference", "/projects/x-tasks/reference/", ["durations", ["web", "/projects/x-tasks/reference/web/", ["view"]]]],
    ]]]]]);
    const group = (item: NavItem, index: number) => (item.kind === "group" ? item.items[index] : undefined)!;
    expect(group(group(page.nav[1], 1), 1)).toMatchObject({ label: "Reference", collapsed: true });

    const own = mounted({ sidebar: [{ slug: "", label: "Home" }], mounts: [{ ...with_reference, sidebar: [{ slug: "user/tasks" }], reference: { ...with_reference.reference, base: "api", label: "API", collapsed: false } }] });
    expect(labels(page_data(own, plan_site(own), null).nav)).toEqual(["Home", ["X-Tasks", "/projects/x-tasks/", ["Tasks", ["API", "/projects/x-tasks/api/", ["durations", ["web", "/projects/x-tasks/api/web/", ["view"]]]]]]]);

    const placed = mounted({ sidebar: [{ slug: "", label: "Home" }, { mount: "projects/x-tasks/reference" }], mounts: [with_reference] });
    expect(labels(page_data(placed, plan_site(placed), null).nav)).toEqual(["Home",
      ["Reference", "/projects/x-tasks/reference/", ["durations", ["web", "/projects/x-tasks/reference/web/", ["view"]]]],
      ["X-Tasks", "/projects/x-tasks/", [["User guide", "/projects/x-tasks/user/", ["Concepts", "Tasks"]]]],
    ]);
  });

  it("fetches the reference's folder from the mount's repository, at its ref", () => {
    written();
    const fetched: unknown[] = [];
    const fetch = (source: { repo: string; path?: string; ref?: string }, folder: string) => {
      fetched.push([source, folder]);
      return join(root, "X-Tasks", source.path!);
    };
    const repo = { ...with_reference, source: { repo: "x-tech-laboratories/X-Tasks", path: "docs", ref: "main" }, reference: { source: "src" } };
    const site = with_mounts(project({ mounts: [repo] }), { fetch, warn: (line) => warnings.push(line) });

    expect(fetched).toEqual([
      [{ repo: "x-tech-laboratories/X-Tasks", path: "docs", ref: "main" }, join(site.work_folder, "mounts", "projects-x-tasks")],
      [{ repo: "x-tech-laboratories/X-Tasks", path: "src", ref: "main" }, join(site.work_folder, "mount-references", "projects-x-tasks", "source")],
    ]);
    expect(plan_site(site).routes.map((route) => route.path)).toContain("/projects/x-tasks/reference/web/view/");
    expect(warnings).toEqual([]);
  });

  it("leaves the mount's own page in place of a reference page at the same address", () => {
    written();
    write("X-Tasks/docs/reference/durations.md", "# Ours\n");
    const plan = plan_site(mounted({ mounts: [with_reference] }), false, (line) => warnings.push(line));

    expect(plan.pages.filter((page) => page.slug === "projects/x-tasks/reference/durations").map((page) => page.mount)).toEqual(["projects/x-tasks"]);
    expect(warnings).toEqual(["The site has its own page at projects/x-tasks/reference/durations, so the mount's projects/x-tasks/reference/durations.md is left out."]);
  });

  it("leaves out a reference that cannot be read with a warning, keeping the mount, or fails when required", () => {
    const site = mounted({ mounts: [with_reference] });

    expect(site.mounts!.map((loaded) => loaded.at)).toEqual(["projects/x-tasks"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^The reference of the mount at "projects\/x-tasks" \(\.\.\/X-Tasks\/src\) could not be read: .*\nIts pages are left out\.$/s);
    expect(() => mounted({ mounts: [{ ...with_reference, required: true }] })).toThrow(`The reference of the mount at "projects/x-tasks" (../X-Tasks/src) could not be read`);
    expect(() => mounted({ mounts: [with_reference] }, { require_mounts: true })).toThrow("could not be read");
    expect(() => mounted({ mounts: [{ ...with_reference, reference: { source: "../X-Tasks/src", base: "../up" } }] })).toThrow("must be a path inside the mount");
  });
});

describe("module names in code", () => {
  const source = (changes: Partial<SiteConfig>) => {
    write("X-Tasks/src/durations.ts", "// Durations.\n\nexport const day = 1;\n");
    write("X-Tasks/src/web/view.ts", "// A view.\n\nexport const view = 1;\n");
    return mounted(changes);
  };
  const text = [
    "Use `@x/tasks/durations`, `@x/tasks/web/view` and `web/view`, not `durations`, `web`, `durations.ts`, `day` or `web/view `.",
    "",
    "## `durations`",
    "",
    "[`durations`](https://example.org/) and <a href=\"https://example.org/\">`web/view`</a>",
    "",
    "```ts",
    "durations",
    "```",
  ].join("\n");

  async function compiled(site: SiteProject, file: string, value = text) {
    const links = site_links(site.content_folder, plan_site(site).pages, site.mounts);
    const output = await compile({ value, path: file }, {
      format: "md",
      rehypePlugins: [[rehype_raw, { passThrough: [] }], [rehype_base_links, "/repo/", links], [rehype_module_links, "/repo/", links]],
      jsx: true,
    });
    return String(output);
  }
  const hrefs = (page: string) => [...page.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);

  it("links a module's import path, or its path when that has a folder, to its page in the site's reference, only where the code is the whole name", async () => {
    const site = source({ sidebar: undefined, mounts: [], reference: { source: "../X-Tasks/src", package: "@x/tasks" } });
    const page = await compiled(site, join(site.content_folder, "guide.md"));

    expect(hrefs(page)).toEqual(["/repo/reference/durations/", "/repo/reference/web/view/", "/repo/reference/web/view/", "https://example.org/", "https://example.org/"]);
    expect(page).toContain(`<_components.a href="/repo/reference/durations/"><_components.code>{"@x/tasks/durations"}</_components.code></_components.a>`);
    expect(page).toContain(`{", not "}<_components.code>{"durations"}</_components.code>`);
  });

  it("links a mount's pages to the mount's own reference, and leaves the reference's pages and the site's own as they are", async () => {
    const site = source({ mounts: [{ ...mount, reference: { source: "../X-Tasks/src", package: "@x/tasks" } }] });
    const value = "`@x/tasks/durations`, `durations` and `web/view`\n";

    expect(hrefs(await compiled(site, join(root, "X-Tasks/docs/user/tasks.md"), value))).toEqual(["/repo/projects/x-tasks/reference/durations/", "/repo/projects/x-tasks/reference/web/view/"]);
    expect(hrefs(await compiled(site, join(site.mounts![1].folder, "web/view.md"), value))).toEqual([]);
    expect(hrefs(await compiled(site, join(site.content_folder, "projects.md"), value))).toEqual([]);
  });
});

describe("a site without mounts", () => {
  it("plans and draws its pages as before", () => {
    const site = project({ mounts: undefined, sidebar: [{ slug: "", label: "Home" }, { slug: "projects" }] });
    const loaded = with_mounts(site);
    const plan = plan_site(loaded);
    const page = page_data(loaded, plan, plan.routes[1]);

    expect(loaded.mounts).toEqual([]);
    expect(plan.mounted_files.size).toBe(0);
    expect(page_data(site, plan_site(site), plan.routes[1])).toEqual(page);
    expect(page.nav).toEqual(build_sidebar(site.config.sidebar!, plan.routes, "root", "/"));
    expect(page.edit_url).toBe("https://example.org/main/edit/content/projects.md");
  });
});

describe("fetching a repository's folder", () => {
  it("clones only the folder, blob-less, with no links checked out", () => {
    expect(fetch_commands({ repo: "x-tech-laboratories/X-Tasks", path: "/docs/", ref: "main" }, "/cache/x")).toEqual([
      ["clone", "--quiet", "--filter=blob:none", "--no-tags", "--config", "core.symlinks=false", "--config", "diff.renames=false", "--sparse", "--branch", "main", "--", "https://github.com/x-tech-laboratories/X-Tasks.git", "/cache/x"],
      ["-C", "/cache/x", "sparse-checkout", "set", "docs"],
    ]);
    expect(fetch_commands({ repo: "https://example.org/a.git" }, "/cache/a")).toEqual([
      ["clone", "--quiet", "--filter=blob:none", "--no-tags", "--config", "core.symlinks=false", "--config", "diff.renames=false", "--", "https://example.org/a.git", "/cache/a"],
    ]);
    expect(() => fetch_commands({ repo: "a/b", path: "../etc" }, "/cache/b")).toThrow("not allowed");
    expect(() => fetch_commands({ repo: "a/b", ref: "--upload-pack=x" }, "/cache/b")).toThrow("not allowed");
  });

  it("sends a GITHUB_TOKEN to GitHub only, in git's environment settings, and never asks for a password", () => {
    const environment = fetch_environment("https://github.com/a/b.git", { GITHUB_TOKEN: "secret", GIT_CONFIG_COUNT: "1" });

    expect(environment.GIT_TERMINAL_PROMPT).toBe("0");
    expect(environment.GIT_CONFIG_COUNT).toBe("2");
    expect(environment.GIT_CONFIG_KEY_1).toBe("http.https://github.com/.extraheader");
    expect(environment.GIT_CONFIG_VALUE_1).toBe(`AUTHORIZATION: basic ${Buffer.from("x-access-token:secret").toString("base64")}`);
    expect(fetch_environment("https://example.org/a.git", { GITHUB_TOKEN: "secret" }).GIT_CONFIG_COUNT).toBeUndefined();
  });

  it("fetches the folder of a local repository and mounts it", () => {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", ...args], { cwd: join(root, "origin"), stdio: "pipe" });
    write("origin/docs/index.md", "# Fetched\n");
    write("origin/docs/guide.md", "# Guide\n");
    write("origin/src/main.ts", "code");
    symlinkSync("../src/main.ts", join(root, "origin/docs/link.txt"));
    git("init", "--quiet");
    git("add", ".");
    git("commit", "--quiet", "-m", "docs");
    git("clone", "--quiet", "--bare", ".", join(root, "origin.git"));

    const folder = fetch_repo_folder({ repo: `file://${join(root, "origin.git")}`, path: "docs" }, join(root, "cache", "x"));
    expect(folder).toBe(join(root, "cache", "x", "docs"));
    expect(readFileSync(join(folder, "index.md"), "utf8")).toBe("# Fetched\n");
    expect(existsSync(join(root, "cache", "x", "src"))).toBe(false);
    expect(lstatSync(join(folder, "link.txt")).isSymbolicLink()).toBe(false);

    const site = mounted({ mounts: [{ ...mount, source: { repo: `file://${join(root, "origin.git")}`, path: "docs" } }] });
    expect(plan_site(site, true).pages.filter((page) => page.mount).map((page) => [page.slug, typeof page.last_updated])).toEqual([
      ["projects/x-tasks/guide", "string"],
      ["projects/x-tasks", "string"],
    ]);
  });
});
