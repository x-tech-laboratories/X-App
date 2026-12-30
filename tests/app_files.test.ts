import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

import { run_x_app } from "../src/app/cli.ts";
import { write_new_app, type NewAppOptions } from "../src/app_new.ts";
import { run_check_command } from "../src/change_checks_cli.ts";
import { tree_findings } from "../src/tree_checks.ts";
import { run_upgrade_command, type Fetch } from "../src/upgrade_cli.ts";

const options: NewAppOptions = { name: "X-Notes", port: 7800, desktop: true, android: true };

let folder: string;
let said: string;

const read = (path: string): string => readFileSync(join(folder, path), "utf8");
const write = (path: string, text: string): void => writeFileSync(join(folder, path), text);
const edit = (path: string, from: string | RegExp, to: string): void => {
  const text = read(path);
  expect(text).toMatch(from);
  write(path, text.replace(from, to));
};

// The whole folder's files and links, by path.
function snapshot(): Record<string, string> {
  const paths = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((path) => !path.startsWith(".git/") && !lstatSync(join(folder, path)).isDirectory());
  return Object.fromEntries(paths.sort().map((path) => [path, read(path)]));
}

// Runs x-app files as the command line does, giving what it printed and why it failed.
async function files(...args: string[]): Promise<{ said: string; error: string }> {
  said = "";
  const error = await run_x_app(["files", ...args], folder).then(
    () => "",
    (failure: Error) => failure.message,
  );
  return { said, error };
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "x-app-files-"));
  write_new_app(folder, options);
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    said += String(text);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

// The line an app writes its own below, in each file that takes some, with what it writes there.
const additions: Record<string, [marker: string, line: string][]> = {
  ".gitignore": [["ignored paths", "/exports/"]],
  ".github/dependabot.yml": [["ignored packages", '      - dependency-name: "shaka-player"\n  - package-ecosystem: npm\n    directory: /src/agent\n    schedule:\n      interval: weekly']],
  ".github/workflows/ci.yml": [
    ["inputs of app-ci", "        with:\n          extra-checks: descriptions\n      - run: npm run check"],
    ["steps of the nix job", "      - run: nix build ./nix#agent"],
    ["jobs", "  emulator:\n    runs-on: ubuntu-latest\n    permissions: {}\n    steps: []"],
  ],
  "nix/flake.nix": [
    ["inputs", '    flake-utils.url = "github:numtide/flake-utils";'],
    ["outputs", "      nixosModules.agent = import ./agent-module.nix inputs.self;"],
  ],
  "AGENTS.md": [["instructions", "\n## Rules\n\n- Weights are in kg."]],
};

function add_own_lines(): void {
  for (const [path, own] of Object.entries(additions)) for (const [marker, line] of own) edit(path, new RegExp(`.*The app's own ${marker}.*\n`), `$&${line}\n`);
}

// ============================================================================
// The command
// ============================================================================

describe("x-app files", () => {
  it("changes nothing in an app x-app-new has just written, whatever it runs on", async () => {
    for (const each of [options, { ...options, desktop: false }, { ...options, android: false }, { ...options, desktop: false, android: false }]) {
      rmSync(folder, { recursive: true });
      write_new_app(folder, each);
      const before = snapshot();

      expect(await files()).toEqual({ said: "Every file X-App writes is up to date.\n", error: "" });
      expect(await files("--check")).toMatchObject({ error: "" });
      expect(snapshot()).toEqual(before);
    }
  });

  it("writes back what was changed by hand, naming each file and the lines it loses and gains", async () => {
    const before = snapshot();
    edit(".github/workflows/nix-lock-update.yml", "55 3 * * 1", "1 1 * * 1");
    edit(".github/workflows/ci.yml", "contents: write", "contents: write\n      packages: write");
    edit("AGENTS.md", "**A follow-up is an issue.**", "**A follow-up is a note.**");
    rmSync(join(folder, "CLAUDE.md"));
    rmSync(join(folder, "LICENSE"));

    const { said: written, error } = await files();

    expect(error).toBe("");
    expect(written).toContain('Writing .github/workflows/nix-lock-update.yml:\n    -     - cron: "1 1 * * 1"\n    +     - cron: "55 3 * * 1"\n');
    expect(written).toContain("Writing .github/workflows/ci.yml:\n    -       packages: write\n");
    expect(written).toContain("Wrote CLAUDE.md\n");
    expect(written.match(/^Wr(?:ote|iting) /gm)).toHaveLength(5);
    expect(snapshot()).toEqual(before);
    expect(lstatSync(join(folder, "CLAUDE.md")).isSymbolicLink()).toBe(true);
  });

  it("lists what differs with --check, writing nothing", async () => {
    edit("tsconfig.json", '.json"\n', '.json", "include": []\n');
    rmSync(join(folder, ".github/dependabot.yml"));
    const before = snapshot();

    expect(await files("--check")).toEqual({ said: ".github/dependabot.yml is missing\ntsconfig.json differs\n", error: "Run npx x-app files, which writes them." });
    expect(snapshot()).toEqual(before);
  });

  it("keeps the app's own lines in every file that takes some, and its own files", async () => {
    add_own_lines();
    edit(".oxlintrc.json", "]\n", '],\n  // Generated code names its own.\n  "rules": { "x-app/naming": "off" }\n');
    write(".github/workflows/pages.yml", "name: Pages\n");
    const own = snapshot();
    expect(await files()).toMatchObject({ error: "", said: "Every file X-App writes is up to date.\n" });

    edit(".gitignore", "node_modules\n", "");
    edit(".github/dependabot.yml", "interval: weekly", "interval: daily");
    edit(".github/workflows/ci.yml", "needs: ci\n", "needs: [ci]\n");
    edit("nix/flake.nix", "nixos-unstable", "nixos-26.11");
    edit("AGENTS.md", "## Keeping up with X-App", "## Updates");

    expect((await files()).said.match(/^Writing .*/gm)).toEqual(["Writing .github/workflows/ci.yml:", "Writing .github/dependabot.yml:", "Writing .gitignore:", "Writing nix/flake.nix:", "Writing AGENTS.md:"]);
    expect(snapshot()).toEqual(own);
  });

  it("follows what the app runs on, from its package.json and app.json", async () => {
    add_own_lines();
    edit("package.json", /.*"build:android".*\n/, "");
    await files();

    const { jobs } = parse(read(".github/workflows/ci.yml")) as { jobs: Record<string, { needs?: string[] }> };
    expect(Object.keys(jobs)).toEqual(["ci", "nix", "linux", "release", "emulator"]);
    expect(jobs.release!.needs).toEqual(["linux"]);
    expect(read(".gitignore")).not.toContain("android/");
  });
});

// ============================================================================
// Files without markers
// ============================================================================

// A file's text with X-App's markers taken out, as an app had it before it had any.
const bare = (text: string): string => text.replace(/^(?:# |<!-- )── .* ──(?: -->)?\n|^ +# ── .* ──\n/gm, "");

describe("files without X-App's markers, or with damaged ones", () => {
  it("keeps the app's own ignored paths, with their comments, and its own instructions", async () => {
    write(".gitignore", "# Dependencies\nnode_modules\n\n# A dev run's store\n/x-stream/\ndist/\n\npassword.hash\n");
    write("AGENTS.md", "# Instructions for AI agents\n\nX-Notes keeps notes.\n\n### Units\n\n- Weights are in kg.\n");

    expect((await files()).error).toBe("");

    expect(read(".gitignore")).toMatch(/node_modules\n[^]*go below ──\n# Dependencies\n\n# A dev run's store\n\/x-stream\/\n\npassword\.hash\n$/);
    expect(read("AGENTS.md")).toMatch(/^# Instructions for AI agents\n\nX-Notes keeps notes\.\n\n### Units\n\n- Weights are in kg\.\n\n<!-- ── X-App's part[^]*## X-Tech standards[^]*## Keeping up with X-App[^]*go below ── -->\n$/);
    expect(await files()).toMatchObject({ said: "Every file X-App writes is up to date.\n" });
  });

  it("writes one that says the same as X-App's, in any order", async () => {
    const before = snapshot();
    for (const path of Object.keys(before).filter((each) => /yml$|flake\.nix$|AGENTS\.md$/.test(each))) write(path, bare(read(path)));
    const ignore = "    ignore:\n";
    const text = read(".github/dependabot.yml");
    write(".github/dependabot.yml", text.replace(/    # Our own releases[^]*(?=    ignore:)/, "") + /    # Our own releases[^]*(?=    ignore:)/.exec(text)![0]);
    expect(read(".github/dependabot.yml").indexOf(ignore)).toBeLessThan(read(".github/dependabot.yml").indexOf("cooldown:"));

    expect((await files()).error).toBe("");
    expect(snapshot()).toEqual(before);
  });

  // Each an app's own file, or lines of its own, where X-App has a file.
  const own_texts: [what: string, path: string, change: (text: string) => string][] = [
    ["a workflow of the app's own under X-App's name", ".github/workflows/code-analysis.yml", () => "name: My analysis\non: push\njobs: {}\n"],
    ["a licence of the app's own", "LICENSE", () => "MIT License\n"],
    ["lines that X-App writes elsewhere in the file", ".github/workflows/ci.yml", (text) => bare(text).replace("needs: [android, linux]", "needs: ci").replace(/(.*app-linux@main\n)/, "$1$1")],
    ["fewer lines", ".github/workflows/ci.yml", (text) => bare(text).replace(/\n {2}linux:\n[^]*?(?=\n {2}release:)/, "")],
    ["shared sections of its own", "AGENTS.md", (text) => bare(text).replace("## Keeping up with X-App\n", "$&\n### Here\n\nAsk first.\n")],
    ["a path taken back", ".gitignore", () => "dist/\n!dist/keep\n"],
    ["an end marker gone", ".github/workflows/ci.yml", (text) => text.replace(/.*steps of the nix job.*\n/, "")],
    ["a start marker gone", ".github/workflows/ci.yml", (text) => text.replace(/^ {2}# ── X-App's part.*\n/m, "")],
    ["a start marker twice", ".github/workflows/ci.yml", (text) => text.replace(/^ {2}# ── X-App's part.*\n/m, "$&  mine: {}\n$&")],
    ["a start marker with no end below it", ".github/workflows/ci.yml", (text) => `${text}  # ── X-App's part, written by npx x-app files ──\n  mine: {}\n`],
    ["a whole part gone", ".github/workflows/ci.yml", (text) => text.replace(/^ {2}# ── X-App's part[^]*steps of the nix job.*\n/m, "")],
    ["the last end marker gone", "AGENTS.md", (text) => `${text.replace(/<!-- ── The app's own.*\n/, "")}\n### Units\n\nPlain text.\n`],
    ["the end marker of its ignored paths gone", ".gitignore", (text) => `${text.replace(/.*go below.*\n/, "")}/exports/\n`],
    ["the first line of a file of X-App's gone", ".github/workflows/nix-cache.yml", (text) => bare(text).replace("branches: [main]", "branches: [main, next]")],
  ];

  it.each(own_texts)("keeps %s, in %s, saying what would change", async (_what, path, change) => {
    write(path, change(read(path)));
    const own = snapshot();

    const { said: kept, error } = await files();

    expect(kept).toContain(`Kept ${path}: it is not marked as X-App's, or its markers are damaged. npx x-app files --replace ${path} would change it so`);
    expect(kept).toMatch(/\n {4}[-+] /);
    expect(error).toContain("1 of the files X-App writes was kept");
    expect(snapshot()).toEqual(own);

    const { said: replaced } = await files("--replace", path);
    expect(replaced).toContain(`Writing ${path}:\n`);
    expect(await files("--check")).toMatchObject({ error: "" });
  });

  it("names every line --replace takes away, though X-App writes the same one elsewhere, and keeps the app's sections", async () => {
    edit(".github/workflows/ci.yml", "needs: [android, linux]", "needs: ci");
    write(".github/workflows/ci.yml", bare(read(".github/workflows/ci.yml")));
    edit("AGENTS.md", /<!-- ── The app's own.*\n/, "\n### Units\n\nPlain text.\n\n## Rules\n\n- Ask first.\n");

    const { said: replaced } = await files("--replace", ".github/workflows/ci.yml", "--replace", "AGENTS.md");

    expect(replaced).toContain("\n    -     needs: ci\n    +     needs: [android, linux]\n");
    expect(replaced).toContain("\n    - ### Units\n");
    expect(replaced).toContain("\n    - Plain text.\n");
    expect(read("AGENTS.md")).toMatch(/go below ── -->\n\n## Rules\n\n- Ask first\.\n$/);
    expect(read("AGENTS.md").match(/── X-App's part/g)).toHaveLength(1);
  });

  it("reads files with Windows line ends like any other, and leaves them those", async () => {
    const windows = (text: string) => text.replaceAll("\n", "\r\n");
    const agents = read("AGENTS.md");
    const others = [".github/workflows/ci.yml", ".github/workflows/nix-cache.yml", "LICENSE", "nix/flake.nix"];
    for (const path of others) write(path, windows(read(path)));
    write("AGENTS.md", windows(`${bare(agents)}\n## Rules\n\n- Ask first.\n`));

    expect((await files()).error).toBe("");

    expect(read("AGENTS.md").match(/## X-Tech standards/g)).toHaveLength(1);
    expect(read("AGENTS.md")).toBe(windows(`${agents}\n## Rules\n\n- Ask first.\n`));
    expect(await files()).toMatchObject({ said: "Every file X-App writes is up to date.\n" });
    expect(read("LICENSE")).toContain("\r\n");
  });

  it("never writes through a link, over a CLAUDE.md of the app's own or over a lint config without the preset", async () => {
    write("elsewhere.md", "elsewhere\n");
    rmSync(join(folder, "CLAUDE.md"));
    rmSync(join(folder, "AGENTS.md"));
    write("CLAUDE.md", "# Mine\n");
    symlinkSync("elsewhere.md", join(folder, "AGENTS.md"));
    write(".oxlintrc.json", "{}\n");

    const { said: kept } = await files("--replace", "AGENTS.md");

    expect(kept.match(/^Kept [^:]+/gm)).toEqual(["Kept .oxlintrc.json", "Kept AGENTS.md", "Kept CLAUDE.md"]);
    expect([read("CLAUDE.md"), read("elsewhere.md"), read(".oxlintrc.json")]).toEqual(["# Mine\n", "elsewhere\n", "{}\n"]);
  });

  it("migrates an unmarked README.md, keeping status/donate badges and prose while replacing unmanaged download badges", async () => {
    write(
      "README.md",
      `# X-Notes

[![AI readiness](https://img.shields.io/endpoint?url=https://x-tech-laboratories.github.io/badges/x-tech-laboratories/X-Notes.json)](https://x-tech-laboratories.github.io/guidelines/readiness/)

<a href="https://liberapay.com/BeatLink/donate"><img alt="Donate using Liberapay" src="https://liberapay.com/assets/widgets/donate.svg"></a> <a href="https://ko-fi.com/I4V52ANK6N"><img alt="Support me on Ko-fi" src="https://ko-fi.com/img/githubbutton_sm.svg"></a>

<a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/x-tech-laboratories/X-Notes"><img alt="Get it on Obtainium" src="https://x-tech-laboratories.github.io/obtainium.png" height="48"></a>

Notes kept everywhere.
`,
    );

    expect(await files()).toMatchObject({ error: "" });
    const migrated = read("README.md");
    expect(migrated).toContain("<!-- ── X-App's part, written by npx x-app files ── -->");
    expect(migrated).toContain("releases/latest/download/x-notes-x86_64.AppImage");
    expect(migrated).toContain("releases/latest/download/x-notes-x86_64.flatpak");
    expect(migrated).toContain("releases/latest/download/x-notes.apk");
    expect(migrated).toContain("](nix/flake.nix)");
    expect(migrated.match(/obtainium:\/\/add\//g)).toHaveLength(1);
    expect(migrated.indexOf("liberapay.com")).toBeLessThan(migrated.indexOf("X-App's part"));
    expect(migrated.indexOf("End of X-App's part")).toBeLessThan(migrated.indexOf("Notes kept everywhere."));
    expect(await files("--check")).toMatchObject({ error: "" });
  });

  it("refuses an app that is not one object, and a file X-App does not write", async () => {
    expect((await files("--replace", "ROADMAP.md")).error).toBe("X-App writes no ROADMAP.md.");
    expect((await files("--bogus")).error).toContain("--bogus");
    rmSync(join(folder, "app.json"));
    const before = snapshot();
    expect((await files()).error).toContain("an app that is one object");
    expect(snapshot()).toEqual(before);
    for (const broken of ["{", "null", "{}"]) {
      write("app.json", broken);
      expect((await files()).error).toBe("app.json is not as npx x-app facts writes it; run that first");
    }
  });
});

// ============================================================================
// The files themselves
// ============================================================================

describe("the files X-App writes", () => {
  const workflow_names = ["ci.yml", "code-analysis.yml", "dependabot-auto-merge.yml", "nix-cache.yml", "nix-lock-update.yml", "x-app-upgrade.yml"];
  interface Job { needs?: string | string[]; if?: string; permissions?: Record<string, string>; uses?: string; with?: object; steps?: { uses?: string; with?: object }[] }
  const jobs_of = (name: string) => (parse(read(`.github/workflows/${name}`)) as { jobs: Record<string, Job> }).jobs;

  it("give each job the permissions its action needs, and no more", () => {
    expect(readdirSync(join(folder, ".github/workflows")).sort()).toEqual(workflow_names);
    const permissions = Object.fromEntries(workflow_names.flatMap((name) => Object.entries(jobs_of(name)).map(([job, { permissions: given }]) => [job, given])));
    expect(permissions).toEqual({
      ci: { contents: "read", "pull-requests": "read" },
      nix: { contents: "read" },
      android: { contents: "read" },
      linux: { contents: "read" },
      release: { contents: "write" },
      analysis: { contents: "read", actions: "read", issues: "write", "security-events": "write" },
      "auto-merge": { contents: "write", "pull-requests": "write" },
      "nix-cache": { contents: "write" },
      "nix-lock-update": { actions: "write", contents: "write", "pull-requests": "write" },
      "upgrade-issue": { contents: "read", issues: "write" },
    });
  });

  it("call X-App's actions and workflows with inputs those take, and check before they build", () => {
    interface Called { inputs?: Record<string, { required?: boolean }>; on?: { workflow_call?: { inputs?: Record<string, { required?: boolean }> } | null } }
    let count = 0;
    for (const { uses, with: given = {} } of workflow_names.flatMap((name) => Object.values(jobs_of(name)).flatMap((job): { uses?: string; with?: object }[] => job.steps ?? [job]))) {
      const path = /^x-tech-laboratories\/X-App\/(.*)@main$/.exec(uses ?? "")![1]!;
      const called = parse(readFileSync(new URL(`../${path}${path.endsWith(".yml") ? "" : "/action.yml"}`, import.meta.url), "utf8")) as Called;
      const inputs = called.inputs ?? called.on?.workflow_call?.inputs ?? {};
      expect(Object.keys(inputs), path).toEqual(expect.arrayContaining(Object.keys(given)));
      expect(Object.keys(given), path).toEqual(expect.arrayContaining(Object.keys(inputs).filter((name) => inputs[name]!.required && !Object.hasOwn(inputs[name]!, "default"))));
      count += 1;
    }
    expect(count).toBe(10);
    const jobs = jobs_of("ci.yml");
    expect(Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, job.needs]))).toEqual({ ci: undefined, nix: "ci", android: "ci", linux: "ci", release: ["android", "linux"] });
  });

  it("pass the tree checks", () => {
    const findings = tree_findings({ paths: Object.keys(snapshot()), read: (path) => (existsSync(join(folder, path)) ? read(path) : null) });
    expect(findings.map((each) => each.rule).filter((rule) => !/^(?:brand|docs)\//.test(rule))).toEqual([]);
  });

  it("give a desktop app's flake the system's WebKit, and a name Nix reads as it is", async () => {
    expect(read("nix/flake.nix")).toContain('    wpe-node.url = "github:WPE-Node/wpe-node";\n    # ── The app\'s own inputs go below ──\n');
    edit("app.json", '"display_name": "X-Notes"', '"display_name": "A \\"b\\" ${c} $d \\\\e"');
    edit("app.json", /\n}\n$/, ',\n  "desktop": false\n}\n');
    await files();
    expect(read("nix/flake.nix")).not.toContain("wpe-node");
    expect(read("nix/flake.nix")).toContain('  description = "A \\"b\\" \\${c} $d \\\\e";\n');
  });

  it("stay whole with an app's own lines among them", () => {
    add_own_lines();
    const ci = parse(read(".github/workflows/ci.yml")) as { jobs: Record<string, { steps: { run?: string; with?: object }[] }> };
    const dependabot = parse(read(".github/dependabot.yml")) as { updates: { directory: string; ignore?: { "dependency-name": string }[] }[] };

    expect(ci.jobs.ci!.steps).toMatchObject([{ with: { "extra-checks": "descriptions" } }, { run: "npm run check" }]);
    expect(ci.jobs.nix!.steps.at(-1)).toEqual({ run: "nix build ./nix#agent" });
    expect(Object.keys(ci.jobs)).toEqual(["ci", "nix", "android", "linux", "release", "emulator"]);
    expect(dependabot.updates.map((each) => each.directory)).toEqual(["/", "/src/agent"]);
    expect(dependabot.updates[0]!.ignore!.map((each) => each["dependency-name"])).toEqual(["@types/node", "shaka-player"]);
  });
});

// ============================================================================
// The change check
// ============================================================================

const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=Example User", "-c", "user.email=user@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8" }).trim();

function commit(): string {
  git("add", "--all");
  git("commit", "--quiet", "--message", "chore: a step");
  return git("rev-parse", "HEAD");
}

// The files check on what changed since a commit, run as CI runs x-app-check.
async function check(base: string, ...args: string[]): Promise<{ code: number; out: string }> {
  let out = "";
  const code = await run_check_command(["--base", base, ...args, "files"], { cwd: folder, env: {}, out: { write: (text) => void (out += text) }, err: { write: (text) => void (out += text) } });
  return { code, out };
}

describe("the files check", () => {
  let base: string;

  beforeEach(() => {
    git("init", "--quiet", "--initial-branch", "main");
    base = commit();
  });

  it("fails on X-App's part changed by hand, committed or not, and on a file taken away", async () => {
    edit(".github/workflows/ci.yml", "contents: read", "contents: write");
    rmSync(join(folder, "CLAUDE.md"));
    write("CLAUDE.md", "# Mine\n");
    rmSync(join(folder, "LICENSE"));
    const altered = [".github/workflows/ci.yml", "LICENSE", "CLAUDE.md"].map((path) => `    ${path} is not as X-App writes it for this app; run npx x-app files, and keep the app's own lines outside X-App's part\n`);

    expect(await check(base, "--working-tree")).toEqual({ code: 1, out: `✗ files: failed\n${altered.join("")}` });
    commit();
    expect(await check(base)).toEqual({ code: 1, out: `✗ files: failed\n${altered.join("")}` });
  });

  it("is one of the checks run when none are named", async () => {
    edit("tsconfig.json", "app.json", "base.json");
    commit();
    let out = "";
    await run_check_command(["--base", base], { cwd: folder, env: {}, out: { write: (text) => void (out += text) }, err: { write: () => {} } });
    expect(out).toContain("✗ files: failed\n    tsconfig.json is not as X-App writes it");
  });

  it("passes the app's own lines, and fails when they come in place of the markers", async () => {
    add_own_lines();
    commit();
    expect(await check(base)).toEqual({ code: 0, out: "✓ files: passed\n" });

    edit(".gitignore", /.*go below ──\n/, "");
    commit();
    expect((await check(base)).code).toBe(1);
  });

  it.each([
    [".github/workflows/ci.yml", /.*── .* ──.*\n/g],
    [".github/workflows/ci.yml", /.*steps of the nix job.*\n/],
    [".github/workflows/nix-cache.yml", /.*X-App's file.*\n/],
    ["AGENTS.md", /<!-- ── The app's own.*\n/],
  ])("fails when %s loses markers it had", async (path, markers) => {
    edit(path, markers, "");
    commit();
    expect(await check(base)).toMatchObject({ code: 1, out: expect.stringContaining(`    ${path} is not as X-App writes it for this app`) });
  });

  it("only warns of an app's edit to a file that had no markers, whatever it edits", async () => {
    for (const path of [".github/workflows/ci.yml", ".github/dependabot.yml", "nix/flake.nix", ".github/workflows/nix-cache.yml"]) write(path, bare(read(path)));
    write("LICENSE", "MIT License\n");
    const old = commit();
    edit(".github/dependabot.yml", /$/, '      - dependency-name: "shaka-player"\n');
    edit("nix/flake.nix", "github:WPE-Node/wpe-node", "github:WPE-Node/wpe-node/next");
    edit(".github/workflows/ci.yml", "contents: read", "contents: write");
    edit("package.json", /.*"build:android".*\n/, "");
    write("LICENSE", "MIT License, 2026\n");
    rmSync(join(folder, ".github/workflows/nix-cache.yml"));
    commit();
    const { code, out } = await check(old);
    // .gitignore and README.md had their markers, and follow build:android.
    expect({ code, failing: out.match(/ {4}\S+(?= is not as X-App writes it for this app)/g) }).toEqual({ code: 1, failing: ["    .gitignore", "    README.md"] });

    await files();
    git("checkout", "--quiet", "--", ".github", "nix", "LICENSE");
    commit();
    expect(await check(old)).toMatchObject({ code: 0, out: expect.stringContaining("! files: warning") });
  });

  it("reads the commit it checks, not what is on disk beside it", async () => {
    edit(".github/workflows/nix-cache.yml", "[main]", "[main, next]");
    write("app.json", "{");
    expect(await check(base)).toEqual({ code: 0, out: "✓ files: passed\n" });
    expect((await check(base, "--working-tree")).code).toBe(1);
    git("checkout", "--quiet", "--", "app.json");
    commit();
    git("checkout", "--quiet", base, "--", ".");
    expect((await check(base)).code).toBe(1);
  });

  it("says what is wrong with an app.json that is gone or broken, and passes the change that repairs it", async () => {
    const good = read("app.json");
    for (const broken of [null, "{", "{}"]) {
      if (broken === null) rmSync(join(folder, "app.json"));
      else write("app.json", broken);
      const broken_at = commit();
      const { code, out } = await check(base);
      expect(code).toBe(1);
      expect(out).toContain(broken === null ? "that takes app.json, which npx x-app facts writes" : "app.json is not as npx x-app facts writes it; run that first");
      write("app.json", good);
      commit();
      expect(await check(broken_at)).toEqual({ code: 0, out: "✓ files: passed\n" });
    }
  });

  it("only warns of files behind after an X-App update, in that change and every one after it", async () => {
    edit(".github/workflows/ci.yml", "cancel-in-progress: ${{ github.event_name == 'pull_request' }}", "cancel-in-progress: false");
    edit(".github/workflows/nix-cache.yml", /.*paths-ignore.*\n/, "");
    rmSync(join(folder, ".github/workflows/code-analysis.yml"));
    const old = commit();
    edit("package.json", /("@x-tech-laboratories\/x-app": )".*"/, '$1"^99.0.0"');
    const updated = commit();
    const behind = ["ci.yml", "nix-cache.yml", "code-analysis.yml"].map((name) => `    .github/workflows/${name} is not as the X-App installed writes it; npx x-app files writes it, or says why not\n`);
    const warning = { code: 0, out: `! files: warning\n${behind.join("")}` };

    expect(await check(old)).toEqual(warning);
    add_own_lines();
    write("ROADMAP.md", "# Roadmap\n");
    const own = commit();
    expect(await check(updated)).toEqual(warning);

    edit(".github/workflows/ci.yml", "cancel-in-progress: false", "cancel-in-progress: true");
    commit();
    expect((await check(own)).out).toContain("✗ files: failed\n    .github/workflows/ci.yml is not as X-App writes it");
  });

  it("fails when what the app runs on changed and its files did not follow", async () => {
    edit("package.json", /.*"build:android".*\n/, "");
    commit();
    expect((await check(base)).out).toContain("✗ files: failed\n    .github/workflows/ci.yml is not as X-App writes it");

    await files();
    commit();
    expect(await check(base)).toEqual({ code: 0, out: "✓ files: passed\n" });
  });

  it("says nothing of an app that is not one object", async () => {
    git("rm", "--quiet", "app.json");
    const old = commit();
    edit("tsconfig.json", "app.json", "base.json");
    commit();
    expect(await check(old)).toEqual({ code: 0, out: "- files: skipped\n" });
  });
});

// ============================================================================
// Keeping up with X-App
// ============================================================================

const releases: Fetch = async () => ({ ok: true, status: 200, json: async () => [{ tag_name: "v0.2.0", body: "## Added\n\n- a table\n" }], headers: { get: () => null } });

async function upgrade(...args: string[]): Promise<string> {
  let out = "";
  await run_upgrade_command(args, { cwd: folder, env: {}, fetch: releases, out: { write: (text) => void (out += text) }, err: { write: (text) => void (out += text) } });
  return out;
}

describe("the files in x-app-upgrade", () => {
  it("names those that are behind, on the latest X-App too, and the command to run after an update", async () => {
    expect(await upgrade("--from", "0.2.0")).toBe("X-App 0.2.0 is the latest; nothing to update.\n");
    expect(await upgrade("--from", "0.1.0")).toContain("After the update, run `npx x-app files` in the same pull request");
    expect(await upgrade("--from", "0.1.0")).not.toContain("## Files");
    edit("tsconfig.json", "app.json", "base.json");

    const section = "\n## Files\n\nRun `npx x-app files` and commit what it writes. These are behind the X-App installed:\n\n- tsconfig.json\n";
    expect(await upgrade("--from", "0.2.0")).toBe(`X-App 0.2.0 is the latest; only files it writes are behind.\n${section}`);
    expect(await upgrade("--from", "0.1.0")).toContain(section);
    expect(JSON.parse(await upgrade("--from", "0.2.0", "--json"))).toMatchObject({ from: "0.2.0", to: "0.2.0", files: ["tsconfig.json"] });

    write("app.json", "{");
    expect(await upgrade("--from", "0.1.0")).toContain("\n- app.json\n");
    rmSync(join(folder, "app.json"));
    expect(await upgrade("--from", "0.1.0")).not.toContain("x-app files");
  });
});

describe("the weekly upgrade issue", () => {
  // Runs the action's script with stand-ins for npx and gh, giving gh's calls and the issue's text.
  async function issue(from: string, open: string, change = (json: string) => json): Promise<{ calls: string; body: string }> {
    const stand_ins = mkdtempSync(join(tmpdir(), "x-app-issue-"));
    const stand_in = (name: string, script: string) => {
      writeFileSync(join(stand_ins, name), `#!/usr/bin/env bash\n${script}\n`);
      chmodSync(join(stand_ins, name), 0o755);
    };
    writeFileSync(join(stand_ins, "text"), await upgrade("--from", from));
    writeFileSync(join(stand_ins, "json"), change(await upgrade("--from", from, "--json")));
    stand_in("npx", `case "$*" in *--help) ;; *--json) cat "${stand_ins}/json" ;; *) cat "${stand_ins}/text" ;; esac`);
    stand_in("gh", `if [ "$2" = list ]; then echo "${open}"; exit; fi\necho "$1 $2" >> "${stand_ins}/calls"\nwhile [ $# -gt 0 ]; do if [ "$1" = --body-file ]; then cp "$2" "${stand_ins}/body"; fi; shift; done`);
    writeFileSync(join(stand_ins, "calls"), "");
    writeFileSync(join(stand_ins, "body"), "");
    execFileSync("bash", [fileURLToPath(new URL("../.github/actions/app-upgrade-issue/issue.sh", import.meta.url))], { env: { ...process.env, FORCE_COLOR: "1", PATH: `${stand_ins}:${process.env.PATH}`, GITHUB_REPOSITORY: "x-tech-laboratories/X-Notes" } });
    const result = { calls: readFileSync(join(stand_ins, "calls"), "utf8").replace("label create\n", ""), body: readFileSync(join(stand_ins, "body"), "utf8") };
    rmSync(stand_ins, { recursive: true });
    return result;
  }

  it("stays open on the latest X-App while a file is behind, and closes once none is", async () => {
    expect((await issue("0.1.0", "")).calls).toBe("issue create\n");
    expect((await issue("0.2.0", "7")).calls).toBe("issue close\n");
    // An X-App from before x-app files names none.
    expect((await issue("0.2.0", "7", (json) => json.replace(/,"files":\[\]/, ""))).calls).toBe("issue close\n");
    edit("tsconfig.json", "app.json", "base.json");

    const behind = await issue("0.2.0", "7");
    expect(behind.calls).toBe("issue edit\n");
    expect(behind.body).toContain("Run `npx x-app files` and commit what it writes.");
    expect(behind.body).toContain("- tsconfig.json");
    expect(await issue("0.2.0", "")).toMatchObject({ calls: "issue create\n" });
  });

  it("is what the action runs", () => {
    const action = parse(readFileSync(new URL("../.github/actions/app-upgrade-issue/action.yml", import.meta.url), "utf8")) as { runs: { steps: { run?: string }[] } };
    expect(action.runs.steps.at(-1)!.run).toBe('"$GITHUB_ACTION_PATH/issue.sh"');
  });
});
