// @vitest-environment node
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { PageData } from "../src/site/model.ts";
import { messages_for } from "../src/site/ui_strings.ts";
import { SitePage } from "../src/web/react/site.tsx";

const page: PageData = {
  source: "guides/a.mdx",
  path: "/guides/a/",
  href: "/repo/guides/a/",
  base: "/repo/",
  locale: "root",
  lang: "en",
  dir: "ltr",
  title: "Alpha",
  template: "doc",
  headings: [{ id: "setup", text: "Set up", level: 2 }],
  toc: true,
  site: { title: "X-Test", social: [], search: true, home: "/repo/", theme_key: "x-test-theme" },
  nav: [{ kind: "link", label: "Home", href: "/repo/" }],
  languages: [{ key: "root", label: "English", lang: "en", href: "/repo/guides/a/" }],
  ui: messages_for("en"),
};

describe("site page drawn at build time", () => {
  it("draws to HTML where there is no window", () => {
    expect(typeof window).toBe("undefined");
    const html = renderToString(<SitePage page={page} Content={() => <h2 id="setup">Set up</h2>} />);
    expect(html).toContain("Set up");
    expect(html).toContain("X-Test");
  });
});
