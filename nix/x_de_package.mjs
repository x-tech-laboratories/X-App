// Finishes, checks and starts the package X-DE runs, which x_de_package in lib.nix makes.
//
//   node x_de_package.mjs finish PACKAGE TITLE    writes the launcher and takes the store paths out
//   node x_de_package.mjs check BUILT PACKAGE     fails unless PACKAGE runs on every processor and has all BUILT's app needs
//   node x_de_package.mjs start PACKAGE NODE...   starts the app's daemon with the command NODE... until it is on

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

/** Writes a line of the command's result. */
const say = (line) => process.stdout.write(`${line}\n`);

// ── The package's files ─────────────────────────────────────────────────────

/** The app's name in the package, which its launcher and its folder in lib share. */
function name_in(place) {
  const names = readdirSync(join(place, "lib"));
  if (names.length !== 1) throw new Error(`${join(place, "lib")} holds ${names.length} apps, not one`);
  return names[0];
}

const app_folder_of = (place) => join(place, "lib", name_in(place));

const native_name = /\.(node|exe|dll|dylib|so(\.\d+)*)$/i;
// The first bytes of Linux and macOS programs and of a static library.
const native_starts = ["7f454c46", "feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "213c617263683e0a"];
const store_path = /nix\/store\/[0-9a-z]{32}-/;

function files_under(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => ({ path: join(entry.parentPath, entry.name), is_link: entry.isSymbolicLink() }));
}

function is_native(path, content) {
  if (native_name.test(path)) return true;
  const start = content.subarray(0, 8).toString("hex");
  if (native_starts.some((native_start) => start.startsWith(native_start))) return true;
  return content.subarray(0, 2).toString("latin1") === "MZ" && content.subarray(0, 64).includes(0);
}

function file_problems(folder) {
  const problems = [];
  for (const { path, is_link } of files_under(folder)) {
    const name = relative(folder, path);
    const content = is_link ? Buffer.from(readlinkSync(path)) : readFileSync(path);
    if (!is_link && is_native(path, content)) problems.push(`${name} is a native file, which runs on one processor only`);
    if (store_path.test(content.toString("latin1"))) problems.push(`${name} names a store path`);
  }
  return problems;
}

// ── What the app imports ────────────────────────────────────────────────────

const script_name = /\.(js|mjs|cjs)$/;

/** The app's scripts in one of its folders, without what is in folders below it. */
function scripts_in(folder, place) {
  if (!existsSync(join(folder, place))) return [];
  return readdirSync(join(folder, place)).filter((name) => script_name.test(name)).map((name) => `${place}/${name}`);
}

/** The scripts X-DE and WPE-Node start: the main code, the daemon and the preloads. */
const entries_of = (folder) => [...scripts_in(folder, "out/main"), ...scripts_in(folder, "out/preload")];

/** Follows the imports of the folder's app; `not_installed` are the packages that are not looked for. */
function follow_imports(folder, not_installed) {
  const work = mkdtempSync(join(tmpdir(), "x-de-package-"));
  try {
    const metafile = join(work, "imports.json");
    const options = [
      ...entries_of(folder), "--bundle", "--platform=node", "--format=esm", "--conditions=", "--loader:.node=empty",
      ...["electron", ...not_installed].map((name) => `--external:${name}`),
      ...["unsupported-dynamic-import", "unsupported-require-call", "indirect-require"].map((kind) => `--log-override:${kind}=warning`),
      `--outdir=${join(work, "out")}`, `--metafile=${metafile}`, "--log-limit=0", "--color=false",
    ];
    const run = spawnSync("esbuild", options, { cwd: folder, encoding: "utf8", maxBuffer: 1024 ** 3 });
    if (run.error) throw run.error;
    const files = run.status === 0 ? Object.keys(JSON.parse(readFileSync(metafile, "utf8")).inputs).map((file) => file.replace(/^\(disabled\):/, "")) : null;
    return { files, log: run.stderr, unresolved: [...run.stderr.matchAll(/Could not resolve "([^"]+)"/g)].map((match) => match[1]) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The folder of the package a file belongs to, or null for the app's own files. */
function package_of(file) {
  return /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1] ?? null;
}

function has_native_file(folder) {
  return files_under(folder).some(({ path, is_link }) => !is_link && is_native(path, readFileSync(path)));
}

function resolves(folder, file, name) {
  try {
    createRequire(join(folder, file)).resolve(name);
    return true;
  } catch {
    return false;
  }
}

/** The packages the files look up by name with a resolve call, which an import follower passes over. */
function lost_lookups(built, folder, files) {
  return files.filter((file) => script_name.test(file) && existsSync(join(folder, file))).flatMap((file) =>
    [...readFileSync(join(folder, file), "utf8").matchAll(/\.resolve\(\s*["']([@a-z][^"']*)["']\s*\)/g)]
      .map((match) => match[1])
      .filter((name) => resolves(built, file, name) && !resolves(folder, file, name))
      .map((name) => `${file} looks up ${name}, which is left out`));
}

function import_problems(built, folder) {
  if (!entries_of(built).length) return ["The built app has no scripts in out/main"];

  // What is missing in the built app too, such as a mail library the app does not use, is no fault of the package's.
  let before = follow_imports(built, []);
  const not_installed = [...new Set(before.unresolved)];
  if (not_installed.length) before = follow_imports(built, not_installed);
  if (!before.files) throw new Error(`The built app's imports could not be followed:\n${before.log}`);
  if (not_installed.length) say(`Not installed in the built app either: ${not_installed.join(", ")}`);

  const after = follow_imports(folder, not_installed);
  if (!after.files) return [`An import finds nothing:\n${after.log}`];
  say(`The app imports ${after.files.length} files. Imports whose names are worked out as it runs:\n${after.log}`);

  // A package that brings a native file is left out on purpose; whoever imports it does without.
  const kept = new Set(after.files);
  const left_out = before.files.filter((file) => !kept.has(file));
  const homes = [...new Set(left_out.map(package_of))].filter((home) => home !== null);
  const excused = homes.filter((home) => has_native_file(join(built, home)));
  say(`Imported and left out for their native files: ${excused.join(", ") || "none"}`);
  const lost = left_out.filter((file) => !excused.includes(package_of(file)));
  return [...lost.map((file) => `${file} is imported and left out`), ...lost_lookups(built, folder, after.files)];
}

// ── The preloads and the launcher ───────────────────────────────────────────

/** The bundles WPE-Node looks for, each named by the preload it is made of. */
function preload_problems(place) {
  const folder = app_folder_of(place);
  return scripts_in(folder, "out/preload").flatMap((preload) => {
    const bundle = `share/wpe-node/preloads/${createHash("sha256").update(readFileSync(join(folder, preload), "utf8")).digest("hex")}.js`;
    return existsSync(join(place, bundle)) ? [] : [`${preload} has no bundle, which would be ${bundle}`];
  });
}

function launcher_problems(place) {
  const launcher = `bin/${name_in(place)}`;
  if (!existsSync(join(place, launcher))) return [`${launcher} is missing, by which X-DE finds the app`];
  return statSync(join(place, launcher)).mode & 0o111 ? [] : [`${launcher} cannot be run`];
}

/** The launcher, which X-App runs as Node to start the daemon by itself, and which says what the package is otherwise. */
function launcher_text(title) {
  const message = `This package of ${title} runs inside X-DE. To run ${title} on its own, install its desktop or wpe-node package.`;
  return `#!/bin/sh
if [ -n "\${ELECTRON_RUN_AS_NODE:-}" ] && [ -n "\${WPE_NODE_NODE:-}" ]; then
  exec "$WPE_NODE_NODE" "$@"
fi
echo '${message.replaceAll("'", `'\\''`)}' >&2
exit 1
`;
}

// ── Taking the store paths out ──────────────────────────────────────────────

/** The first line of the packages' commands names the build's Node, and gets the plain name of the program instead. */
function clean_commands(folder) {
  for (const { path, is_link } of files_under(join(folder, "node_modules"))) {
    if (is_link) continue;
    const content = readFileSync(path);
    if (content.subarray(0, 2).toString("latin1") !== "#!") continue;
    const text = content.toString("latin1");
    const cleaned = text.replace(/^#! *\/nix\/store\/[^/\s]+\/(?:\S*\/)?bin\/(?:env +)?/, "#!/usr/bin/env ");
    if (cleaned !== text) writeFileSync(path, cleaned, "latin1");
  }
}

/** esbuild names each module of a bundle by its path from the build's folder, which gets shorter by the store path. */
function clean_bundles(folder) {
  for (const { path } of files_under(folder)) {
    const text = readFileSync(path, "utf8");
    const module_path = /(?<![\w/.])(?:\.\.\/)*nix\/store\/[0-9a-z]{32}-[^/\s"']+\/([^\s"']*)/g;
    const names = new Map([...text.matchAll(module_path)].map((match) => [match[0], match[1]]));
    const others = text.replaceAll(module_path, "");
    const taken = new Set();
    for (const [long_name, short_name] of names) {
      if (taken.has(short_name) || others.includes(`"${short_name}"`)) throw new Error(`${path} would name two modules ${short_name}, one of them ${long_name}`);
      taken.add(short_name);
    }
    writeFileSync(path, text.replaceAll(module_path, "$1"));
  }
}

function finish(place, title) {
  const launcher = join(place, "bin", name_in(place));
  mkdirSync(join(place, "bin"), { recursive: true });
  writeFileSync(launcher, launcher_text(title));
  chmodSync(launcher, 0o755);
  clean_commands(app_folder_of(place));
  clean_bundles(join(place, "share/wpe-node/preloads"));
}

// ── The daemon ──────────────────────────────────────────────────────────────

/** Runs the daemon until it says it is on, for at most as long as START_SECONDS says. */
function start_daemon(folder, command) {
  const [program, ...options] = command;
  const daemon = spawn(program, [...options, join(folder, "out/main/daemon.js")], { stdio: ["ignore", "pipe", "pipe"] });
  const seconds = Number(process.env.START_SECONDS ?? 60);
  return new Promise((done) => {
    let output = "";
    let is_on = false;
    const limit = setTimeout(() => daemon.kill("SIGKILL"), seconds * 1000);
    const read = (text) => {
      output += text;
      if (is_on || !/ daemon on /.test(output)) return;
      is_on = true;
      daemon.kill("SIGKILL");
    };
    daemon.stdout.on("data", read);
    daemon.stderr.on("data", read);
    daemon.on("error", (error) => read(`${error.message}\n`));
    daemon.on("close", () => {
      clearTimeout(limit);
      say(output);
      done(is_on ? [] : [`The daemon ended, or was stopped after ${seconds} seconds, before it said it is on`]);
    });
  });
}

// ── The command ─────────────────────────────────────────────────────────────

const [action, ...given] = process.argv.slice(2);
let problems = [];
if (action === "finish" && given.length === 2) {
  finish(resolve(given[0]), given[1]);
} else if (action === "check" && given.length === 2) {
  const [built, place] = given.map((path) => resolve(path));
  problems = [...file_problems(place), ...launcher_problems(place), ...preload_problems(place), ...import_problems(app_folder_of(built), app_folder_of(place))];
} else if (action === "start" && given.length >= 2) {
  problems = await start_daemon(app_folder_of(resolve(given[0])), given.slice(1));
} else {
  console.error("usage: x_de_package.mjs finish PACKAGE TITLE | check BUILT PACKAGE | start PACKAGE NODE...");
  process.exit(2);
}
for (const problem of problems) console.error(`error: ${problem}`);
process.exit(problems.length ? 1 : 0);
