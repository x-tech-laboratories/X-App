import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
const app_cache = "https://github.com/example/x-app/releases/download/nix-cache";

// ── The commands' stand-ins ──

// `fail_first KEY TEXT` prints TEXT and fails the first $KEY times it is reached.
const shared = `#!/usr/bin/env bash
echo "$(basename "$0") $*" >> "$STATE/calls"
fail_first() {
  local count=$(cat "$STATE/$1" 2>/dev/null || echo 0)
  if [ "$count" -ge "\${!1:-0}" ]; then return; fi
  echo $((count + 1)) > "$STATE/$1"
  printf '%b\\n' "$2" >&2
  exit "\${3:-1}"
}
`;

const stand_ins = {
  sleep: `echo "$1" >> "$STATE/pauses"`,

  nix: `
timeout="error: unable to download '${app_cache}/abc.narinfo': Timeout was reached (28) Connection timed out after 60000 milliseconds"
missing="$timeout\\nerror: path '/nix/store/abc-small-tool' is required, but there is no substituter that can build it"
case "$*" in
  eval*) fail_first EVAL_FAILS "$timeout"; echo "default desktop" ;;
  "build --dry-run"*)
    fail_first PLAN_BREAKS "error: attribute 'x' missing"
    fail_first PLAN_FAILS "error:\\n       $timeout"
    fail_first PLAN_HANGS "" 124
    unknown() { if [ -n "\${UNKNOWN:-}" ]; then printf "don't know how to build these paths (may be caused by read-only store access):\\n%s\\n" "$UNKNOWN" >&2; fi; }
    if [ -n "\${CACHED:-}" ]; then unknown; exit 0; fi
    printf 'this derivation will be built:\\n  /nix/store/abc-x-pad.drv\\n' >&2
    if [ -n "\${NIX_CONFIG:-}" ] && [ -n "\${NEEDS_WEBKIT:-}" ]; then echo '  /nix/store/abc-wpewebkit-2.54.3.drv' >&2; fi
    printf 'these paths will be fetched (1 MiB download):\\n  /nix/store/abc-small-tool\\n' >&2
    if [ -z "\${UNKNOWN:-}" ]; then echo '  /nix/store/abc-wpewebkit-2.54.3' >&2; fi
    unknown ;;
  "build -L"*)
    echo "NIX_CONFIG=\${NIX_CONFIG:-}" >> "$STATE/builds"
    if [ -z "\${NIX_CONFIG:-}" ]; then fail_first BUILD_DOWNLOAD_FAILS "$missing"; fi
    fail_first BUILD_BREAKS "$missing\\nerror: Cannot build '/nix/store/abc-x-pad.drv'.\\n       Reason: builder failed with exit code 1."
    fail_first BUILD_TEST_BREAKS "x-pad> $timeout\\nerror: Cannot build '/nix/store/abc-x-pad.drv'." ;;
  "config show substituters") echo "https://cache.nixos.org/ https://example.com/wpe-node ${app_cache}" ;;
  "path-info --derivation"*) echo /nix/store/abc-x-pad.drv ;;
  "path-info --json --json-format 1 --sigs"*) echo "{}" ;;
  "path-info --json"*) shift 4; printf '%s\\n' "$@" ;;
  "store dump-path"*) echo "$3" ;;
  "hash file"*) echo "archive-of-$(basename "$(cat "\${@: -1}")")" ;;
  "hash convert"*) echo abc ;;
esac`,

  "nix-store": `
case "$*" in
  --query*) cat "$STATE/closure" ;;
  *)
    echo "$*" >> "$STATE/downloads"
    if [[ "$*" == *wpewebkit* ]]; then fail_first WEBKIT_FAILS "error: some references of path '/nix/store/abc-wpewebkit-2.54.3' could not be realised"; fi
    fail_first SMALL_FAILS "error: path '/nix/store/abc-small-tool' is required, but there is no substituter that can build it" ;;
esac`,

  // Answers 404 for a path no cache has.
  curl: `
fail_first CURL_FAILS ""
if [[ "$*" == */silent.narinfo ]]; then echo 000; exit 28; fi
if [[ "$*" == *known* && "$*" == *${app_cache}* ]]; then echo 200; else echo 404; fi`,

  jq: `
case "$*" in
  *to_entries*) cat ;;
  *narHash*) echo abc ;;
  *Sig:*) echo "Sig: test-key:abc" ;;
  *) echo "NarSize: 1" ;;
esac`,

  zstd: "cat",

  gh: `
timeout='Get "https://api.github.com/repos/example/x-app/releases/tags/nix-cache": dial tcp 192.0.2.1:443: i/o timeout'
case "$*" in
  "release view"*--json*)
    fail_first LIST_FAILS "$timeout"
    cat "$STATE/assets" 2>/dev/null || true
    printf '%s\\n' \${UPLOADED:-}
    if [[ "$*" != *'select(.state == "uploaded")'* ]]; then echo "\${HALF_UPLOADED:-}"; fi ;;
  "release view"*)
    fail_first TOKEN_REFUSED_BY_VIEW "non-200 OK status code: 401 Unauthorized body: \\"Bad credentials\\""
    fail_first VIEW_FAILS "$timeout"
    if [ -n "\${NO_RELEASE:-}" ] && [ ! -e "$STATE/created" ]; then echo "release not found" >&2; exit 1; fi ;;
  "release create"*) fail_first CREATE_FAILS "$timeout"; touch "$STATE/created" ;;
  "release upload"*)
    fail_first TOKEN_REFUSED_BY_UPLOAD "HTTP 401: Bad credentials (https://api.github.com/)"
    fail_first UPLOAD_BREAKS "$timeout"
    shift 6
    basename -a "$1" >> "$STATE/assets"
    echo "$1" >> "$STATE/uploads"
    fail_first UPLOAD_FAILS "$timeout"
    shift
    for file in "$@"; do basename "$file" >> "$STATE/assets"; echo "$file" >> "$STATE/uploads"; done ;;
esac`,
};

// Runs one of the scripts with the stand-ins, in a folder of its own. `store` names the paths the build left.
function run(script: string, script_arguments: string[], settings: Record<string, string> = {}, store: string[] = []) {
  const folder = mkdtempSync(join(tmpdir(), "x-app-nix-cache-"));
  const programs = join(folder, "bin");
  mkdirSync(programs);
  mkdirSync(join(folder, "store"));
  for (const [name, body] of Object.entries(stand_ins)) {
    writeFileSync(join(programs, name), `${shared}${body}\n`);
    chmodSync(join(programs, name), 0o755);
  }
  const paths = store.map((name) => join(folder, "store", name));
  for (const path of paths) writeFileSync(path, "");
  writeFileSync(join(folder, "closure"), `${paths.join("\n")}\n`);
  writeFileSync(join(folder, "cache.key"), "test-key:secret\n");

  const environment = {
    ...process.env,
    NIX_CONFIG: "",
    PATH: `${programs}:${process.env.PATH}`,
    STATE: folder,
    RETRY_TRIES: "3",
    RETRY_PAUSE: "30",
    FLAKE: "nix",
    SYSTEM: "x86_64-linux",
    APP_CACHE: app_cache,
    GITHUB_OUTPUT: join(folder, "output"),
    GH_REPO: "example/x-app",
    NIX_CACHE_KEY_FILE: join(folder, "cache.key"),
    ...settings,
  };
  const result = spawnSync("bash", [join(scripts, script), ...script_arguments, ...(script === "publish_nix_cache.sh" ? paths : [])], { cwd: folder, encoding: "utf8", env: environment });
  const lines = (name: string) => (existsSync(join(folder, name)) ? readFileSync(join(folder, name), "utf8").trim().split("\n") : []);
  return {
    status: result.status,
    text: result.stdout + result.stderr,
    output: lines("output"),
    pauses: lines("pauses"),
    builds: readFileSync(join(folder, "calls"), "utf8").split("\n").filter((call) => call.startsWith("nix build -L")).length,
    build_settings: lines("builds").join("\n"),
    calls: lines("calls"),
    downloads: lines("downloads").join("\n"),
    uploads: lines("uploads").map((path) => path.split("/").at(-1)),
  };
}

// ── Building ──

describe("building an app's packages for its cache", () => {
  const build = (settings: Record<string, string> = {}) => run("build_nix_packages.sh", [], settings);
  const targets = "targets=./nix#packages.x86_64-linux.default ./nix#packages.x86_64-linux.desktop";

  it("builds every package of the flake", () => {
    const result = build();
    expect(result.status).toBe(0);
    expect(result.output).toEqual([targets, "status=0"]);
    expect(result.pauses).toEqual([]);
  });

  it("builds nothing when a cache has everything", () => {
    const result = build({ CACHED: "1" });
    expect(result.output).toEqual([targets, "skip=true"]);
    expect(result.builds).toBe(0);
  });

  it.each(["EVAL_FAILS", "PLAN_FAILS", "PLAN_HANGS", "BUILD_DOWNLOAD_FAILS"])("tries again after growing pauses: %s", (failure) => {
    const result = build({ [failure]: "2" });
    expect(result.status).toBe(0);
    expect(result.output).toEqual([targets, "status=0"]);
    expect(result.pauses).toEqual(["30", "60"]);
    expect(result.build_settings).not.toContain("substituters");
  });

  it("builds what only the app's own cache holds when its downloads keep failing", () => {
    const result = build({ BUILD_DOWNLOAD_FAILS: "3" });
    expect(result.output).toEqual([targets, "status=0"]);
    expect(result.builds).toBe(4);
    expect(result.build_settings).toContain("NIX_CONFIG=substituters = https://cache.nixos.org/ https://example.com/wpe-node\naccept-flake-config = false");
  });

  it("does not compile WebKit in place of a package whose download failed, and still has the rest published", () => {
    const result = build({ BUILD_DOWNLOAD_FAILS: "3", NEEDS_WEBKIT: "1" });
    expect(result.status).toBe(0);
    expect(result.output).toEqual([targets, "status=1"]);
    expect(result.builds).toBe(3);
    expect(result.text).toContain("so nothing is built: wpewebkit-2.54.3.drv");
  });

  it("does not compile WebKit when its own download keeps failing", () => {
    const result = build({ WEBKIT_FAILS: "9" });
    expect(result.status).toBe(1);
    expect(result.output).toEqual([targets, "skip=true"]);
    expect(result.builds).toBe(0);
  });

  // What Nix does not know how to build in an app's real plan: the npm tarballs no cache holds.
  const tarballs = [...Array.from({ length: 670 }, (_, index) => `package-${index}-1.0.${index}.tgz`), "electron-45.8.2.tgz", "wpewebkit-2.54.3.tar.xz", "gstreamer-1.28.9.zip"];
  const unknown = (names: string[]) => names.map((name) => `  /nix/store/abc-${name}`).join("\n");

  it("builds nothing when a cache has everything but the npm tarballs", () => {
    const result = build({ CACHED: "1", UNKNOWN: unknown(tarballs) });
    expect(result.status).toBe(0);
    expect(result.output).toEqual([targets, "skip=true"]);
  });

  it.each<Record<string, string>>([{}, { SMALL_FAILS: "9" }])("builds with the app's own cache when Nix does not know the npm tarballs: %o", (settings) => {
    const result = build({ ...settings, UNKNOWN: unknown(tarballs) });
    expect(result.status).toBe(0);
    expect(result.output).toEqual([targets, "status=0"]);
    expect(result.pauses).toEqual([]);
    expect(result.downloads).not.toMatch(/tgz|tar|zip/);
    expect(result.build_settings).not.toContain("substituters");
  });

  it.each(["wpewebkit-2.54.3", "wpewebkit-2.54.3-dev", "gst-plugins-base-1.28.9"])("does not build when a cache gives no answer about %s", (name) => {
    const result = build({ UNKNOWN: unknown([...tarballs, name]), SMALL_FAILS: "9" });
    expect(result.status).toBe(1);
    expect(result.output).toEqual([targets, "skip=true"]);
    expect(result.builds).toBe(0);
    expect(result.pauses).toEqual(["30", "60"]);
    expect(result.text).toContain(`so nothing is built: ${name}\n`);
  });

  it("downloads WebKit once its cache answers again", () => {
    const result = build({ UNKNOWN: unknown([...tarballs, "wpewebkit-2.54.3"]), WEBKIT_FAILS: "2" });
    expect(result.output).toEqual([targets, "status=0"]);
    expect(result.pauses).toEqual(["30", "60"]);
  });

  it.each(["BUILD_BREAKS", "BUILD_TEST_BREAKS"])("fails a broken build at once, whatever else it says: %s", (failure) => {
    const result = build({ [failure]: "9" });
    expect(result.status).toBe(0);
    expect(result.output).toEqual([targets, "status=1"]);
    expect(result.builds).toBe(1);
    expect(result.pauses).toEqual([]);
  });

  it("fails a flake that does not evaluate at once", () => {
    const result = build({ PLAN_BREAKS: "9" });
    expect(result.status).toBe(1);
    expect(result.text).toContain("attribute 'x' missing");
    expect(result.pauses).toEqual([]);
  });

  it("downloads again when the caches do not answer the plan", () => {
    const result = run("fetch_nix_paths.sh", ["./nix#default"], { PLAN_FAILS: "2" });
    expect(result.status).toBe(0);
    expect(result.pauses).toEqual(["30", "60"]);
    expect(run("fetch_nix_paths.sh", ["./nix#default"], { PLAN_FAILS: "3" }).status).toBe(1);
  });
});

// ── Publishing ──

describe("publishing to an app's cache", () => {
  const publish = (settings: Record<string, string> = {}) => run("publish_nix_cache.sh", ["nix-cache"], settings, ["one-x-pad", "two-tool"]);
  const archives = ["archive-of-one-x-pad.nar.zst", "archive-of-two-tool.nar.zst"];
  const descriptions = ["one.narinfo", "two.narinfo", "nix-cache-info"];

  it("puts archives up before the files that name them", () => {
    expect(publish().uploads).toEqual([...archives, ...descriptions]);
  });

  it("waits for GitHub to answer instead of creating a release that is there", () => {
    const result = publish({ VIEW_FAILS: "2" });
    expect(result.status).toBe(0);
    expect(result.pauses).toEqual(["60", "120"]);
    expect(result.calls.join("\n")).not.toContain("gh release create");
  });

  it("creates the release when there is none, and tries that again too", () => {
    const result = publish({ NO_RELEASE: "1", CREATE_FAILS: "1" });
    expect(result.status).toBe(0);
    expect(result.uploads).toEqual([...archives, ...descriptions]);
  });

  it("uploads only the archives that are not up yet when an upload stops half-way", () => {
    const result = publish({ UPLOAD_FAILS: "1", LIST_FAILS: "1" });
    expect(result.status).toBe(0);
    expect(result.uploads).toEqual([...archives, ...descriptions]);
  });

  it("fails, with no file naming an archive, when the uploads keep failing", () => {
    const result = publish({ UPLOAD_BREAKS: "99" });
    expect(result.status).toBe(1);
    expect(result.uploads).toEqual([]);
    expect(result.pauses).toHaveLength(8);
  });

  it.each(["TOKEN_REFUSED_BY_VIEW", "TOKEN_REFUSED_BY_UPLOAD"])("fails at once when GitHub does not accept the token: %s", (failure) => {
    const result = publish({ [failure]: "99" });
    expect(result.status).toBe(1);
    expect(result.pauses).toEqual([]);
  });

  it("leaves an archive that is up alone, also when GitHub first does not list the files", () => {
    const result = publish({ UPLOADED: `${archives[0]} nix-cache-info`, LIST_FAILS: "1" });
    expect(result.uploads).toEqual([archives[1], "one.narinfo", "two.narinfo"]);
  });

  it("uploads an archive again whose upload never finished", () => {
    expect(publish({ HALF_UPLOADED: archives[0]! }).uploads).toContain(archives[0]);
  });

  it("replaces the files that name the archives", () => {
    expect(publish({ UPLOADED: "one.narinfo two.narinfo" }).uploads).toEqual([...archives, ...descriptions]);
  });

  it("publishes what no cache has", () => {
    const result = run("publish_new_paths.sh", ["nix-cache", "./nix#default"], {}, ["known-x-pad", "new-tool"]);
    expect(result.status).toBe(0);
    expect(result.uploads).toEqual(["archive-of-new-tool.nar.zst", "new.narinfo", "nix-cache-info"]);
  });

  it("asks a cache that did not answer again, and does not take its path for a new one", () => {
    const result = run("publish_new_paths.sh", ["nix-cache", "./nix#default"], { CURL_FAILS: "6" }, ["known-x-pad"]);
    expect(result.status).toBe(0);
    expect(result.pauses).toEqual(["30", "60"]);
    expect(result.uploads).toEqual([]);
  });

  it("publishes a path no cache ever answers about with the new ones, and names it in a warning", () => {
    const result = run("publish_new_paths.sh", ["nix-cache", "./nix#default"], {}, ["known-x-pad", "new-tool", "silent-host"]);
    expect(result.status).toBe(0);
    expect(result.pauses).toEqual(["30", "60"]);
    expect(result.uploads).toEqual(["archive-of-new-tool.nar.zst", "archive-of-silent-host.nar.zst", "new.narinfo", "silent.narinfo", "nix-cache-info"]);
    expect(result.text).toMatch(/::warning::.*so they count as new: \S*\/silent-host\n/);
  });
});
