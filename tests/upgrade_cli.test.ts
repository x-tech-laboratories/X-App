import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { format_upgrade, installed_version, read_releases, releases_between, releases_url, run_upgrade_command, type Fetch } from "../src/upgrade_cli.ts";

const empty = { breaking: [], deprecated: [], added: [], fixed: [], changed: [] };

// A stand-in for GitHub's releases API: two pages, a draft and a tag that is not a version.
function github(pages: Record<string, unknown[]>, seen: { url: string; headers?: Record<string, string> }[] = []): Fetch {
  return async (url, init) => {
    seen.push({ url, ...(init?.headers ? { headers: init.headers } : {}) });
    const page = pages[url];
    const next = url === releases_url ? '<https://api.github.com/page2>; rel="next"' : null;
    return { ok: page !== undefined, status: page ? 200 : 403, json: async () => page, headers: { get: (name: string) => (name === "link" ? next : null) } };
  };
}

const pages = {
  [releases_url]: [
    { tag_name: "v0.3.0", body: "## Breaking\n\n- **table:** rows are objects\n\n## Added\n\n- **table:** sorting\n" },
    { tag_name: "v0.4.0", draft: true, body: "## Added\n\n- not out yet\n" },
    { tag_name: "v0.2.0", body: "## Deprecated\n\n- FoldTriangle, use FoldIcon\n\n## Fixed\n\n- tags keep their order\n" },
  ],
  "https://api.github.com/page2": [
    { tag_name: "v0.1.0", body: null },
    { tag_name: "x-app-agent-0.1.0", body: "" },
  ],
};

describe("reading X-App's releases", () => {
  it("follows the pages, sends a token where given and keeps released versions in order", async () => {
    const seen: { url: string; headers?: Record<string, string> }[] = [];
    const releases = await read_releases(github(pages, seen), "secret");
    expect(releases.map((release) => release.version)).toEqual(["0.1.0", "0.2.0", "0.3.0"]);
    expect(releases[0]!.notes).toEqual(empty);
    expect(seen.map((each) => each.url)).toEqual([releases_url, "https://api.github.com/page2"]);
    expect(seen[0]!.headers!.authorization).toBe("Bearer secret");
    await expect(read_releases(github({}))).rejects.toThrow("GitHub answered 403");
  });

  it("keeps the releases after the installed version, up to a version if given", async () => {
    const releases = await read_releases(github(pages));
    expect(releases_between(releases, "0.1.0", null).map((release) => release.version)).toEqual(["0.2.0", "0.3.0"]);
    expect(releases_between(releases, "0.1.0", "0.2.0").map((release) => release.version)).toEqual(["0.2.0"]);
  });

  it("reads the installed X-App from node_modules", () => {
    const folder = mkdtempSync(join(tmpdir(), "x-app-upgrade-"));
    expect(installed_version(folder)).toBeNull();
    mkdirSync(join(folder, "node_modules", "@x-tech-laboratories", "x-app"), { recursive: true });
    writeFileSync(join(folder, "node_modules", "@x-tech-laboratories", "x-app", "package.json"), JSON.stringify({ version: "0.1.0" }));
    expect(installed_version(folder)).toBe("0.1.0");
  });
});

describe("x-app-upgrade", () => {
  function capture() {
    let text = "";
    return { write: (more: string) => void (text += more), text: () => text };
  }

  async function run(args: string[], cwd = "/nowhere") {
    const out = capture();
    const err = capture();
    const code = await run_upgrade_command(args, { cwd, env: {}, fetch: github(pages), out, err });
    return { code, out: out.text(), err: err.text() };
  }

  it("lists what changed by section, each line with its version", async () => {
    const result = await run(["--from", "0.1.0"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("X-App 0.1.0 → 0.3.0: 2 releases.");
    expect(result.out).toContain("## Breaking\n\n- **table:** rows are objects (0.3.0)\n\n## Deprecated\n\n- FoldTriangle, use FoldIcon (0.2.0)\n\n## Added\n\n- **table:** sorting (0.3.0)\n\n## Fixed\n\n- tags keep their order (0.2.0)\n");
    expect(result.out).not.toContain("## Changed");
  });

  it("answers in JSON, and says when the app is on the latest", async () => {
    const json = JSON.parse((await run(["--from", "0.1.0", "--to", "0.2.0", "--json"])).out);
    expect(json).toEqual({ from: "0.1.0", to: "0.2.0", releases: [{ version: "0.2.0", notes: { ...empty, deprecated: ["FoldTriangle, use FoldIcon"], fixed: ["tags keep their order"] } }], files: [] });
    expect((await run(["--from", "0.3.0"])).out).toBe("X-App 0.3.0 is the latest; nothing to update.\n");
    expect(format_upgrade("0.2.0", [{ version: "0.3.0", notes: empty }])).toContain("1 release.");
  });

  it("explains itself, and refuses without a version or a reachable GitHub", async () => {
    expect((await run(["--help"])).out).toContain("Usage: x-app-upgrade");
    expect((await run(["--bogus"])).code).toBe(2);
    expect((await run([])).err).toContain("X-App is not installed here");
    const out = capture();
    const err = capture();
    expect(await run_upgrade_command(["--from", "0.1.0"], { cwd: "/", env: { GITHUB_TOKEN: "t" }, fetch: github({}), out, err })).toBe(2);
    expect(err.text()).toContain("GitHub answered 403");
  });
});
