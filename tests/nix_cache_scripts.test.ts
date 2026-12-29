import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
const repository = fileURLToPath(new URL("../", import.meta.url));
const app_cache = "https://github.com/example/x-app/releases/download/nix-cache";

// What the two release caches hold: a description and an archive for each path. The build's closure has webkit, small and new.
const releases = {
  "WPE-Node/wpe-node": { "webkit.narinfo": "URL: webkit-archive.nar.zst\n", "webkit-archive.nar.zst": "WebKit", "other.narinfo": "URL: other-archive.nar.zst\n", "other-archive.nar.zst": "for another system" },
  "example/x-app": { "small.narinfo": "URL: small-archive.nar.zst\n", "small-archive.nar.zst": "a small tool", "nix-cache-info": "StoreDir: /nix/store\n" },
};
const copied = ["small-archive.nar.zst", "small.narinfo", "webkit-archive.nar.zst", "webkit.narinfo"];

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
[ -d "$RUNNER_TEMP/nix-cache" ] || echo "$1" >> "$STATE/without_folder"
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
    printf 'these paths will be fetched (1 MiB download):\\n  /nix/store/abc-small-tool\\n' >&2
    if [ -z "\${UNKNOWN:-}" ]; then echo '  /nix/store/abc-wpewebkit-2.54.3' >&2; fi
    unknown ;;
  "build -L"*)
    fail_first BUILD_DOWNLOAD_FAILS "$missing"
    fail_first BUILD_BREAKS "$missing\\nerror: Cannot build '/nix/store/abc-x-pad.drv'.\\n       Reason: builder failed with exit code 1."
    fail_first BUILD_TEST_BREAKS "x-pad> $timeout\\nerror: Cannot build '/nix/store/abc-x-pad.drv'." ;;
  "derivation show"*)
    fail_first CLOSURE_FAILS "$timeout"
    printf '%s\\n' /nix/store/webkit-wpewebkit-2.54.3 small-small-tool /nix/store/new-x-pad ;;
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

  // Writes a release's file, or answers 404 for a path no cache has.
  curl: `
if [[ "$*" == *" -o "*.part* ]]; then
  address="\${@: -1}"
  name=$(basename "$address")
  release=\${address#https://github.com/}
  target=$(sed 's/.* -o \\([^ ]*\\) .*/\\1/' <<< "$*")
  echo "$name" >> "$STATE/copies"
  if [ "$name" = "\${BROKEN_FILE:-}" ]; then fail_first FILE_FAILS "curl: (28) Operation timed out" 28; fi
  if [ "$name" = "\${CUT_SHORT:-}" ]; then printf 'x' > "$target"; fail_first FILE_CUTS "" 0; fi
  cp "$STATE/releases/\${release%/releases/download/*}/$name" "$target"
  exit
fi
fail_first CURL_FAILS ""
if [[ "$*" == */silent.narinfo ]]; then echo 000; exit 28; fi
if [[ "$*" == *known* && "$*" == *${app_cache}* ]]; then echo 200; else echo 404; fi`,

  jq: `
case "$*" in
  *to_entries*|*derivations*) cat ;;
  *narHash*) echo abc ;;
  *Sig:*) echo "Sig: test-key:abc" ;;
  *) echo "NarSize: 1" ;;
esac`,

  zstd: "cat",

  gh: `
timeout='Get "https://api.github.com/repos/example/x-app/releases/tags/nix-cache": dial tcp 192.0.2.1:443: i/o timeout'
case "$*" in
  "api repos/"*)
    fail_first TOKEN_REFUSED_BY_LISTING "gh: Bad credentials (HTTP 401)"
    fail_first LISTING_FAILS "$timeout"
    release=\${2#repos/}
    release=\${release%/releases/tags/nix-cache}
    if [ ! -d "$STATE/releases/$release" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
    [[ "$*" == *'"\\(.name) \\(.size) \\(.browser_download_url)"'* ]] || exit 1
    for file in "$STATE/releases/$release"/*; do
      if [ "$(basename "$file")" = "\${HALF_UPLOADED:-}" ] && [[ "$*" == *'select(.state == "uploaded")'* ]]; then continue; fi
      echo "$(basename "$file") $(stat -c %s "$file") https://github.com/$release/releases/download/nix-cache/$(basename "$file")"
    done ;;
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

// Runs a script with the stand-ins in its own folder. `store` names the paths the build left, `held` each release's files.
function run(script: string, script_arguments: string[], settings: Record<string, string> = {}, store: string[] = [], held: Record<string, Record<string, string>> = releases) {
  const folder = mkdtempSync(join(tmpdir(), "x-app-nix-cache-"));
  const programs = join(folder, "bin");
  mkdirSync(programs);
  mkdirSync(join(folder, "store"));
  for (const [name, body] of Object.entries(stand_ins)) {
    writeFileSync(join(programs, name), `${shared}${body}\n`);
    chmodSync(join(programs, name), 0o755);
  }
  for (const [name, files] of Object.entries(held)) {
    mkdirSync(join(folder, "releases", name), { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, "releases", name, file), text);
  }
  const paths = store.map((name) => join(folder, "store", name));
  for (const path of paths) writeFileSync(path, "");
  writeFileSync(join(folder, "closure"), `${paths.join("\n")}\n`);
  writeFileSync(join(folder, "cache.key"), "test-key:secret\n");

  const environment = {
    ...process.env,
    PATH: `${programs}:${process.env.PATH}`,
    STATE: folder,
    RETRY_TRIES: "3",
    RETRY_PAUSE: "30",
    FLAKE: "nix",
    SYSTEM: "x86_64-linux",
    RUNNER_TEMP: folder,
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
    copies: lines("copies"),
    without_folder: lines("without_folder"),
    folder: existsSync(join(folder, "nix-cache")) ? readdirSync(join(folder, "nix-cache")).sort() : [],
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

  it("makes the folder of the copied caches before Nix runs, whose daemon would make it as root", () => {
    const result = build();
    expect(result.calls.find((call) => call.startsWith("nix "))).toMatch(/^nix eval/);
    expect(result.without_folder).toEqual([]);
  });

  it("builds nothing when a cache has everything", () => {
    const result = build({ CACHED: "1" });
    expect(result.output).toEqual([targets, "skip=true"]);
    expect(result.builds).toBe(0);
  });

  it.each(["EVAL_FAILS", "CLOSURE_FAILS", "LISTING_FAILS", "PLAN_FAILS", "PLAN_HANGS", "BUILD_DOWNLOAD_FAILS"])("tries again after growing pauses: %s", (failure) => {
    const result = build({ [failure]: "2" });
    expect(result.status).toBe(0);
    expect(result.output).toEqual([targets, "status=0"]);
    expect(result.pauses).toEqual(["30", "60"]);
  });

  it("fails, with what did get built still published, when the build's own downloads keep failing", () => {
    const result = build({ BUILD_DOWNLOAD_FAILS: "3" });
    expect(result.status).toBe(0);
    expect(result.output).toEqual([targets, "status=1"]);
    expect(result.builds).toBe(3);
  });

  it.each(["small-archive.nar.zst", "webkit-archive.nar.zst", "webkit.narinfo"])("plans and builds nothing when a file of the release caches never arrives: %s", (file) => {
    const result = build({ BROKEN_FILE: file, FILE_FAILS: "9", WEBKIT_FAILS: "9" });
    expect(result.status).toBe(1);
    expect(result.output).toEqual([targets, "skip=true"]);
    expect(result.calls.join("\n")).not.toContain("nix build");
    expect(result.pauses).toEqual(["30", "60"]);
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

  it.each<Record<string, string>>([{}, { SMALL_FAILS: "9" }])("builds when Nix does not know the npm tarballs: %o", (settings) => {
    const result = build({ ...settings, UNKNOWN: unknown(tarballs) });
    expect(result.status).toBe(0);
    expect(result.output).toEqual([targets, "status=0"]);
    expect(result.pauses).toEqual([]);
    expect(result.downloads).not.toMatch(/tgz|tar|zip/);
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

// ── Copying the release caches ──

describe("copying the release caches", () => {
  const copy = (settings: Record<string, string> = {}, held?: Record<string, Record<string, string>>) => run("copy_release_caches.sh", ["./nix#default"], settings, [], held);

  it("copies what the build can use from both releases, asking the API only for the two lists and for each file once", () => {
    const result = copy();
    expect(result.status).toBe(0);
    expect(result.folder).toEqual(copied);
    expect(result.copies.sort()).toEqual(copied);
    expect(result.calls.filter((call) => call.startsWith("gh "))).toHaveLength(2);
  });

  it("gives every file a minute at most", () => {
    const downloads = copy().calls.filter((call) => call.startsWith("curl "));
    expect(downloads).toHaveLength(copied.length);
    for (const download of downloads) expect(download).toContain("--connect-timeout 15 --max-time 60 ");
  });

  it("leaves out a path whose archive is not fully uploaded", () => {
    const result = copy({ HALF_UPLOADED: "small-archive.nar.zst" });
    expect(result.status).toBe(0);
    expect(result.folder).toEqual(["webkit-archive.nar.zst", "webkit.narinfo"]);
  });

  it("asks again only for the file that did not arrive", () => {
    const result = copy({ BROKEN_FILE: "webkit-archive.nar.zst", FILE_FAILS: "2" });
    expect(result.status).toBe(0);
    expect(result.folder).toEqual(copied);
    expect(result.pauses).toEqual(["30", "60"]);
    expect(result.copies.sort()).toEqual([...copied, "webkit-archive.nar.zst", "webkit-archive.nar.zst"].sort());
  });

  it("does not take a file that was cut short for a whole one", () => {
    const result = copy({ CUT_SHORT: "small.narinfo", FILE_CUTS: "9" });
    expect(result.status).toBe(1);
    expect(result.folder).not.toContain("small.narinfo");
    expect(result.text).toContain("small.narinfo did not arrive whole.");
    expect(result.text).toContain("so nothing is built");
  });

  it("copies WPE-Node's when the app has no release yet", () => {
    const result = copy({}, { "WPE-Node/wpe-node": releases["WPE-Node/wpe-node"] });
    expect(result.status).toBe(0);
    expect(result.folder).toEqual(["webkit-archive.nar.zst", "webkit.narinfo"]);
    expect(result.pauses).toEqual([]);
  });

  it("tries again, and fails, when GitHub says that WPE-Node's release does not exist", () => {
    const result = copy({}, { "example/x-app": releases["example/x-app"] });
    expect(result.status).toBe(1);
    expect(result.pauses).toEqual(["30", "60"]);
    expect(result.folder).toEqual([]);
  });

  it("leaves out a path whose archive the release lacks", () => {
    const result = copy({}, { ...releases, "example/x-app": { "small.narinfo": "URL: small-archive.nar.zst\n" } });
    expect(result.status).toBe(0);
    expect(result.folder).toEqual(["webkit-archive.nar.zst", "webkit.narinfo"]);
  });

  it("fails after all the tries when the releases are not listed, and at once when GitHub does not accept the token", () => {
    const silent = copy({ LISTING_FAILS: "9" });
    expect(silent.status).toBe(1);
    expect(silent.pauses).toEqual(["30", "60"]);

    const refused = copy({ TOKEN_REFUSED_BY_LISTING: "9" });
    expect(refused.status).toBe(1);
    expect(refused.pauses).toEqual([]);
  });

  it.each([".github/workflows/nix-cache.yml", ".github/actions/app-nix/action.yml"])("is the only cache besides cache.nixos.org that Nix is given in %s", (path) => {
    const text = readFileSync(join(repository, path), "utf8");
    expect(text.match(/substituters = .*/g)).toEqual(["substituters = file://${{ runner.temp }}/nix-cache"]);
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
