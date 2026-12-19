import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { page_data, plan_site, type SiteProject } from "../src/site/build.ts";
import type { SiteConfig } from "../src/site/model.ts";

function project(config: SiteConfig): SiteProject {
  const root = mkdtempSync(join(tmpdir(), "x-site-"));
  const content = join(root, "content");
  mkdirSync(content);
  writeFileSync(join(content, "index.md"), "---\ntitle: Home\n---\n");
  return { root, config, base: "/repo/", content_folder: content, out_folder: join(root, "dist"), work_folder: join(root, ".x-site") };
}

describe("a page's data", () => {
  it("carries no parent site when the site names none", () => {
    const site = project({ title: "X-Test" });
    const plan = plan_site(site);

    expect("parent" in page_data(site, plan, plan.routes[0]).site).toBe(false);
  });

  it("carries the parent site with its addresses as written, not under the base", () => {
    const site = project({
      title: "X-Test",
      parent: { label: "X-Tech Laboratories", href: "https://x-tech-laboratories.github.io/", links: [{ label: "Home", href: "/" }, { label: "Standards", href: "/standards/" }] },
    });
    const plan = plan_site(site);

    expect(page_data(site, plan, plan.routes[0]).site.parent).toEqual({
      label: "X-Tech Laboratories",
      href: "https://x-tech-laboratories.github.io/",
      links: [{ label: "Home", href: "/" }, { label: "Standards", href: "/standards/" }],
    });
  });
});
