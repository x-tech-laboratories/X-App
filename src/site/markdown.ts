// How a site's Markdown and MDX become pages, on MDX's own compiler: GitHub's tables, task lists, autolinks, alerts
// and raw HTML, frontmatter and a leading title heading kept out of the page, an id and an anchor link on every heading, code coloured by Shiki through Halon's
// tokens, relative links and pictures moved to where they are on the site, and links within the site moved under its base.

import { relative, resolve, sep } from "node:path";
import mdx from "@mdx-js/rollup";
import rehype_shiki from "@shikijs/rehype";
import type { Element, Parent, Root } from "hast";
import type { Blockquote, Heading, Root as MarkdownRoot } from "mdast";
import rehype_autolink_headings from "rehype-autolink-headings";
import rehype_raw from "rehype-raw";
import rehype_slug from "rehype-slug";
import remark_frontmatter from "remark-frontmatter";
import remark_gfm from "remark-gfm";
import { createCssVariablesTheme } from "shiki";
import { SKIP, visit } from "unist-util-visit";
import type { Plugin } from "vite";
import { mount_of, site_link, type SiteLinks } from "./links.ts";
import { with_base } from "./model.ts";

// Colours each kind of code token with a --shiki-* variable that Halon's site sheet sets for the light and dark schemes.
const halon_code_theme = createCssVariablesTheme({ name: "halon", variablePrefix: "--shiki-", fontStyle: true });

interface JsxAttribute {
  type: string;
  name?: string;
  value?: unknown;
}

// Moves each link and picture a page writes relative to its own file to where it is on the site, when `links` knows the
// site's pages, and puts the base in front of every link and picture that starts at the site's root, written in
// Markdown or as a component's href or src.
export function rehype_base_links(base: string, links?: SiteLinks) {
  return (tree: Root, file: { path?: string }): void => {
    const source = links && file.path ? resolve(file.path) : undefined;
    const rewrite = (value: string) => with_base(base, links && source ? site_link(links, source, value) : value);
    visit(tree, (node) => {
      if (node.type === "element") {
        const element = node as Element;
        for (const attribute of ["href", "src"]) {
          const value = element.properties[attribute];
          if (typeof value === "string") element.properties[attribute] = rewrite(value);
        }
      } else if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
        for (const attribute of (node as unknown as { attributes: JsxAttribute[] }).attributes) {
          if (attribute.type === "mdxJsxAttribute" && (attribute.name === "href" || attribute.name === "src") && typeof attribute.value === "string") {
            attribute.value = rewrite(attribute.value);
          }
        }
      }
    });
  };
}

// Elements whose code is not made a link: one already, a code block, or a heading.
const unlinked_tags = new Set(["a", "pre", "h1", "h2", "h3", "h4", "h5", "h6"]);

// Makes inline code that names a module of the reference, whole and exactly, a link to its page, on the site's own pages to the site's reference and on a mount's pages to the mount's.
export function rehype_module_links(base: string, links?: SiteLinks) {
  return (tree: Root, file: { path?: string }): void => {
    if (!links || !file.path) return;
    const mount = mount_of(links, resolve(file.path));
    // A reference's own pages link their modules already.
    if (mount?.modules) return;
    const reference = links.mounts.find((other) => other.modules?.of === (mount?.at ?? ""));
    if (!reference?.modules) return;
    const { at, modules } = reference;
    const walk = (parent: Parent) => {
      parent.children.forEach((node, index) => {
        if (node.type === "element") {
          const element = node as Element;
          const [text] = element.children;
          const page = element.tagName === "code" && element.children.length === 1 && text.type === "text" ? modules.files.get(text.value) : undefined;
          const address = page === undefined ? undefined : links.pages.get(`${at}/${page}`);
          if (address !== undefined) {
            parent.children[index] = { type: "element", tagName: "a", properties: { href: with_base(base, address) }, children: [element] };
            return;
          }
          if (unlinked_tags.has(element.tagName)) return;
        } else if ((node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") && (node as unknown as { name: string | null }).name === "a") return;
        if ("children" in node) walk(node as Parent);
      });
    };
    walk(tree);
  };
}

// The module and components a mounted MDX page may import: the framework's own, as on any page of the site.
const mount_module = "@x-tech-laboratories/x-app/web/react/site";
const mount_components = new Set(["Card", "CardGrid", "LinkCard", "Aside"]);
// Elements that run or load code, or change where the page's links go.
const unsafe_tags = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "base", "meta", "link"]);
const unsafe_url = /^\s*(javascript|vbscript):/i;

type EsmStatement = { type: string; source?: { value?: unknown }; specifiers?: { type: string; imported?: { name?: string }; local: { name: string } }[] };

interface EsmNode {
  type: "mdxjsEsm";
  value: string;
  data?: { estree?: { body: EsmStatement[] } };
}

// Whether a statement only imports the framework's components by name.
function is_allowed_import(statement: EsmStatement): boolean {
  return statement.type === "ImportDeclaration" && statement.source?.value === mount_module
    && (statement.specifiers ?? []).every((specifier) => specifier.type === "ImportSpecifier" && mount_components.has(specifier.imported?.name ?? ""));
}

// Leaves code out of mounted pages, naming each removal in `links.left_out`: see the README's "Mounts".
export function rehype_mount_guard(links?: SiteLinks) {
  return (tree: Root, file: { path?: string }): void => {
    const mount = links && file.path ? mount_of(links, resolve(file.path)) : undefined;
    if (!links || !mount) return;
    const page = `${mount.at}/${relative(mount.folder, resolve(file.path!)).split(sep).join("/")}`;
    const left_out = (what: string) => links.left_out.add(`${page}: ${what}`);
    const components = new Set<string>();
    const remove = (parent: Parent, index: number, what: string): [typeof SKIP, number] => {
      left_out(what);
      parent.children.splice(index, 1);
      return [SKIP, index];
    };

    // An ESM block keeps only its imports of the framework's components, written again from what is kept.
    visit(tree, (node, index, parent) => {
      if (node.type !== "mdxjsEsm" || !parent || index === undefined) return;
      const esm = node as unknown as EsmNode;
      const body = esm.data?.estree?.body ?? [];
      const kept = body.filter(is_allowed_import);
      if (kept.length < body.length || !esm.data?.estree) left_out("an import or export");
      if (kept.length === 0 || !esm.data?.estree) return remove(parent, index, "an import or export");
      esm.data.estree.body = kept;
      const specifiers = kept.flatMap((statement) => statement.specifiers ?? []);
      for (const specifier of specifiers) components.add(specifier.local.name);
      esm.value = `import { ${specifiers.map((specifier) => `${specifier.imported!.name} as ${specifier.local.name}`).join(", ")} } from "${mount_module}";`;
    });
    visit(tree, (node, index, parent) => {
      if (!parent || index === undefined) return;
      if (node.type === "mdxFlowExpression" || node.type === "mdxTextExpression") return remove(parent, index, "a JavaScript expression");
      if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
        const element = node as unknown as { name: string | null; attributes: (JsxAttribute & { value?: unknown })[] };
        const name = element.name ?? "";
        if (/^[A-Z]|\./.test(name) ? !components.has(name) : unsafe_tags.has(name.toLowerCase())) return remove(parent, index, `<${name}>`);
        element.attributes = element.attributes.filter((attribute) => {
          const safe = attribute.type === "mdxJsxAttribute" && !/^on/i.test(attribute.name ?? "") && (attribute.value === null || attribute.value === undefined || (typeof attribute.value === "string" && !unsafe_url.test(attribute.value)));
          if (!safe) left_out(`an attribute of <${name}>`);
          return safe;
        });
      } else if (node.type === "element") {
        const element = node as Element;
        if (unsafe_tags.has(element.tagName)) return remove(parent, index, `<${element.tagName}>`);
        for (const [key, value] of Object.entries(element.properties)) {
          if (/^on/i.test(key) || (typeof value === "string" && unsafe_url.test(value))) {
            left_out(`the ${key} of <${element.tagName}>`);
            delete element.properties[key];
          }
        }
      }
    });
  };
}

const alert_kinds: Record<string, { type: string; label: string }> = {
  NOTE: { type: "note", label: "Note" },
  TIP: { type: "tip", label: "Tip" },
  IMPORTANT: { type: "note", label: "Important" },
  WARNING: { type: "caution", label: "Warning" },
  CAUTION: { type: "danger", label: "Caution" },
};

// GitHub's alerts, a quote opening with a marker such as [!TIP], drawn as the site's asides so they read the same on
// GitHub and on the site.
export function remark_github_alerts() {
  return (tree: MarkdownRoot): void => {
    visit(tree, "blockquote", (quote: Blockquote) => {
      const first = quote.children[0];
      const text = first?.type === "paragraph" ? first.children[0] : undefined;
      const marker = text?.type === "text" ? /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n?/.exec(text.value) : null;
      if (!marker || !text || text.type !== "text" || first.type !== "paragraph") return;
      const kind = alert_kinds[marker[1]];
      text.value = text.value.slice(marker[0].length);
      if (text.value === "") first.children.shift();
      if (first.children.length === 0) quote.children.shift();
      quote.children.unshift({ type: "paragraph", children: [{ type: "text", value: kind.label }], data: { hProperties: { className: ["site-aside-title"] } } });
      quote.data = { hName: "aside", hProperties: { className: ["site-aside"], dataType: kind.type } };
    });
  };
}

// A page's opening "# heading" is its title, which the site draws above the page, so it is not drawn twice; this lets
// a README with no frontmatter be a page as it is.
export function remark_drop_title_heading() {
  return (tree: MarkdownRoot): void => {
    const index = tree.children.findIndex((node) => !["yaml", "toml", "mdxjsEsm"].includes(node.type));
    const first = tree.children[index];
    if (first?.type === "heading" && (first as Heading).depth === 1) tree.children.splice(index, 1);
  };
}

// MDX's own nodes, which raw HTML parsing must pass through untouched.
const mdx_node_types = ["mdxFlowExpression", "mdxJsxFlowElement", "mdxJsxTextElement", "mdxTextExpression", "mdxjsEsm"];

export function mdx_plugin(base: string, links?: SiteLinks): Plugin {
  return mdx({
    jsxImportSource: "react",
    remarkPlugins: [remark_frontmatter, remark_drop_title_heading, remark_gfm, remark_github_alerts],
    rehypePlugins: [
      [rehype_raw, { passThrough: mdx_node_types }],
      [rehype_mount_guard, links],
      rehype_slug,
      [rehype_autolink_headings, { behavior: "append", properties: { className: ["heading-anchor"], ariaHidden: "true", tabIndex: -1, dataPagefindIgnore: "" }, content: { type: "text", value: "#" } }],
      [rehype_shiki, { theme: halon_code_theme, defaultLanguage: "text", fallbackLanguage: "text" }],
      [rehype_base_links, base, links],
      [rehype_module_links, base, links],
    ],
  }) as Plugin;
}
