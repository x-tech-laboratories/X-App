import { compile } from "@mdx-js/mdx";
import rehype_raw from "rehype-raw";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { read_content } from "../src/site/content.ts";
import { site_link, site_links, type SiteLinks } from "../src/site/links.ts";
import { rehype_base_links } from "../src/site/markdown.ts";

let root = "";
let content = "";
let links: SiteLinks;

function write(path: string, text: string): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "x-site-"));
  content = join(root, "docs");
  write("docs/README.md", "# Home\n");
  write("docs/user/assistant.md", "# Assistant\n");
  write("docs/decisions/README.md", "# Decisions\n");
  write("docs/decisions/merge.md", "# Merge\n");
  write("docs/es/index.md", "# Inicio\n");
  write("docs/es/guia.md", "# Guía\n");
  write("docs/diagrams/big picture.png", "png");
  write("docs/diagrams/big picture.drawio", "<mxfile/>");
  write("docs/node_modules/pkg/logo.png", "png");
  write("src/main.ts", "code");
  links = site_links(content, read_content(content, ["root", "es"]));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const from = (page: string, href: string) => site_link(links, join(content, page), href);

describe("relative links", () => {
  it("sends a link to a Markdown file to its page, keeping the query and anchor", () => {
    expect(from("user/assistant.md", "../decisions/merge.md#why")).toBe("/decisions/merge/#why");
    expect(from("decisions/merge.md", "../user/assistant.md?plain")).toBe("/user/assistant/?plain");
    expect(from("decisions/merge.md", "./README.md")).toBe("/decisions/");
  });

  it("sends a link to a folder to the folder's own page", () => {
    expect(from("user/assistant.md", "../decisions/")).toBe("/decisions/");
    expect(from("user/assistant.md", "../decisions")).toBe("/decisions/");
    expect(from("user/assistant.md", "..")).toBe("/");
    expect(from("user/assistant.md", "../user/")).toBe("../user/");
  });

  it("sends a link inside a language to that language's page", () => {
    expect(from("es/index.md", "guia.md")).toBe("/es/guia/");
    expect(from("es/guia.md", "./")).toBe("/es/");
  });

  it("serves a picture or other file inside the content folder at its own path", () => {
    expect(from("user/assistant.md", "../diagrams/big%20picture.png")).toBe("/diagrams/big%20picture.png");
    expect(from("index.md", "diagrams/big picture.drawio")).toBe("/diagrams/big%20picture.drawio");
    expect([...links.files].sort()).toEqual(["diagrams/big picture.drawio", "diagrams/big picture.png"]);
  });

  it("leaves root, outside, anchor and missing-file links as written", () => {
    for (const href of ["/user/", "https://example.org/a.md", "mailto:a@example.org", "#top", "?q", "", "../src/main.ts", "node_modules/pkg/logo.png", "diagrams/gone.png"]) {
      expect(from("README.md", href)).toBe(href);
    }
    expect(links.files.size).toBe(0);
    expect(links.missing.size).toBe(0);
  });

  it("notes a link to a Markdown file that is not there", () => {
    expect(from("user/assistant.md", "gone.md#part")).toBe("gone.md#part");
    expect([...links.missing]).toEqual(["user/assistant.md links to gone.md#part, which is not a page of the site."]);
  });

  it("moves relative links and pictures in Markdown and raw HTML, under the base", async () => {
    const value = `[Merge](../decisions/merge.md#why) ![Big](../diagrams/big%20picture.png)\n\n<img src="../diagrams/big picture.png" alt="big">\n`;
    const output = await compile({ value, path: join(content, "user/assistant.md") }, {
      format: "md",
      rehypePlugins: [rehype_raw, [rehype_base_links, "/repo/", links]],
      jsx: true,
    });
    const page = String(output);

    expect(page).toContain(`href="/repo/decisions/merge/#why"`);
    expect(page).toContain(`src="/repo/diagrams/big%20picture.png" alt="Big"`);
    expect(page).toContain(`src="/repo/diagrams/big%20picture.png" alt="big"`);
  });
});
