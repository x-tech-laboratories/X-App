import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { list_content_files, read_content, read_frontmatter, title_heading } from "../src/site/content.ts";

let folder = "";

function write(path: string, text: string): void {
  mkdirSync(join(folder, path, ".."), { recursive: true });
  writeFileSync(join(folder, path), text);
}

afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("site content", () => {
  it("reads the YAML frontmatter, or nothing when a file has none", () => {
    expect(read_frontmatter("---\ntitle: Join\nsidebar:\n  order: 2\n---\n\nText")).toEqual({ title: "Join", sidebar: { order: 2 } });
    expect(read_frontmatter("# Just text")).toEqual({});
  });

  it("lists the Markdown and MDX files in order, skipping packages, public and hidden folders, and places each in its locale", () => {
    folder = mkdtempSync(join(tmpdir(), "x-site-"));
    write("index.mdx", "---\ntitle: Home\n---\n");
    write("guides/b.md", "---\ntitle: B\n---\n");
    write("es/index.mdx", "---\ntitle: Inicio\n---\n");
    write("guides/notes.txt", "not a page");
    write("node_modules/pkg/README.md", "---\ntitle: Package\n---\n");
    write("public/assets/notes.md", "---\ntitle: Asset\n---\n");
    write(".github/pull.md", "---\ntitle: Hidden\n---\n");
    write("_drafts/next.md", "---\ntitle: Draft\n---\n");

    expect(list_content_files(folder)).toEqual(["es/index.mdx", "guides/b.md", "index.mdx"]);
    expect(read_content(folder, ["root", "es"]).map((page) => [page.id, page.locale, page.slug, page.frontmatter.title])).toEqual([
      ["es/index.mdx", "es", "", "Inicio"],
      ["guides/b.md", "root", "guides/b", "B"],
      ["index.mdx", "root", "", "Home"],
    ]);
  });

  it("serves a folder's README as its page, unless the folder has an index file", () => {
    folder = mkdtempSync(join(tmpdir(), "x-site-"));
    write("README.md", "# Home\n");
    write("architecture/README.md", "# Architecture\n");
    write("architecture/layers.md", "# Layers\n");
    write("guides/index.md", "# Guides\n");
    write("guides/README.md", "# About the guides\n");

    expect(read_content(folder, ["root"]).map((page) => [page.id, page.slug])).toEqual([
      ["README.md", ""],
      ["architecture/README.md", "architecture"],
      ["architecture/layers.md", "architecture/layers"],
      ["guides/README.md", "guides/README"],
      ["guides/index.md", "guides"],
    ]);
  });

  it("takes a page's title from its opening # heading when its frontmatter has none", () => {
    expect(title_heading("# RoboBuddy for the `web`\n\nText")).toBe("RoboBuddy for the web");
    expect(title_heading("---\nsidebar:\n  order: 1\n---\n\nimport A from './a.md';\n\n# Usage #\n")).toBe("Usage");
    expect(title_heading("Text first\n\n# Too late")).toBeUndefined();
  });

  it("refuses a page with no title", () => {
    folder = mkdtempSync(join(tmpdir(), "x-site-"));
    write("untitled.md", "Text");

    expect(() => read_content(folder, ["root"])).toThrow("untitled.md has no title in its frontmatter or a # heading");
  });
});
