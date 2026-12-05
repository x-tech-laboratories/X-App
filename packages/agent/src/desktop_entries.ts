// The computer's installed apps, read the freedesktop way, so a desktop's launcher lists every app the user has,
// native ones included, shows their own icons, and starts them.
//
// Apps come from desktop entries: the .desktop files in $XDG_DATA_HOME/applications and in each of $XDG_DATA_DIRS'
// applications folders, a file in an earlier folder hiding one of the same id in a later one, as the Desktop Entry
// Specification says. Icons come from icon themes as the Icon Theme Specification says: the user's theme, the themes
// it inherits from, then hicolor, then the plain pixmaps folders. Starting an app runs its Exec line on its own,
// detached from the program that asked, with the files or links it was given and in a terminal when it asks for one.
//
// Every place and setting read from the environment can be handed in instead, so tests use folders of their own.

// ── Imports ──────────────────────────────────────────────────────────────────

import { spawn as node_spawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { accessSync, constants as fs_constants, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// ── Types ────────────────────────────────────────────────────────────────────

export interface DesktopEntry {
  // The entry's desktop file id, such as "org.keepassxc.KeePassXC": its file name without .desktop, the folders under
  // applications joined to it with "-".
  id: string;
  // Name, or the Name for the user's language when the file has one.
  name: string;
  comment: string | null;
  // Exec with its field codes (%f, %F, %u, %U, %i, %c, %k and the old ones) taken out, as the program's arguments.
  exec: string[];
  // Exec as the file has it, field codes and all, which launch_entry fills in; without it, the files go after exec.
  exec_line?: string;
  // A theme icon name or an absolute path.
  icon: string | null;
  categories: string[];
  keywords: string[];
  startup_wm_class: string | null;
  terminal: boolean;
  // Where the file is.
  path: string;
}

// The places the environment names, each read from it when not given.
export interface DesktopPlaces {
  // The user's home folder.
  home?: string;
  // $XDG_DATA_HOME, ~/.local/share unless set.
  data_home?: string;
  // $XDG_DATA_DIRS, /usr/local/share and /usr/share unless set.
  data_dirs?: string[];
}

export interface DesktopEntriesOptions extends DesktopPlaces {
  // The user's language as $LANG gives it, such as "de_DE.UTF-8", for localized names; $LC_ALL, $LC_MESSAGES, then
  // $LANG unless set.
  lang?: string;
  // The desktops OnlyShowIn and NotShowIn are checked against; $XDG_CURRENT_DESKTOP split on ":" unless set.
  desktops?: string[];
  // The folders a TryExec program is looked for in, as $PATH has them; $PATH unless set.
  path?: string;
}

export interface IconOptions extends DesktopPlaces {
  // The user's icon theme, looked in before hicolor with the themes it inherits from.
  theme?: string | null;
  // The size wanted in pixels, 48 unless set.
  size?: number;
}

// The part of a started program launch_entry needs: whether it started, and letting it go.
export interface SpawnedProgram {
  once(event: "spawn", listener: () => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  unref(): void;
}

// Starts a program as node:child_process's spawn does; tests hand in their own.
export type Spawner = (command: string, args: string[], options: SpawnOptions) => SpawnedProgram;

export interface LaunchOptions {
  // The environment the program runs with; this process's own unless set.
  env?: NodeJS.ProcessEnv;
  // The folder it starts in; the user's home unless set.
  cwd?: string;
  // The folders programs are looked for in, as $PATH has them; the environment's PATH unless set.
  path?: string;
  // The terminal for an entry with Terminal=true; $TERMINAL unless set, then the first known one installed.
  terminal?: string | null;
  spawn?: Spawner;
}

// ── Places ───────────────────────────────────────────────────────────────────

function places_of(options: DesktopPlaces): { home: string; data_home: string; data_dirs: string[] } {
  const home = options.home ?? process.env.HOME ?? homedir();
  const data_home = options.data_home ?? (process.env.XDG_DATA_HOME || join(home, ".local/share"));
  const data_dirs = options.data_dirs ?? (process.env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":");
  return { home, data_home, data_dirs: data_dirs.filter(Boolean) };
}

// Each folder once, in the order first named; NixOS names many twice.
function unique(folders: string[]): string[] {
  return [...new Set(folders)];
}

function is_file(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function is_folder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function list_folder(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

// Where a program is, by its name on the given PATH or by its own path; null when it is not there or cannot run.
// It answers at once, unlike agent/programs' on_path, since entries are read without waiting.
export function find_program(name: string, path: string = process.env.PATH ?? ""): string | null {
  const candidates = name.includes("/") ? [name] : path.split(":").filter(Boolean).map((folder) => join(folder, name));
  for (const candidate of candidates) {
    try {
      accessSync(candidate, fs_constants.X_OK);
      if (is_file(candidate)) return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

// ── Reading a desktop file ───────────────────────────────────────────────────

// A value with the spec's escapes turned back into what they stand for: \s, \n, \t, \r and \\.
export function unescape_value(value: string): string {
  return value.replace(/\\([sntr\\])/g, (_, code: string) => ({ s: " ", n: "\n", t: "\t", r: "\r", "\\": "\\" })[code] ?? code);
}

// A list value's items, split on the semicolons not escaped as \;, each unescaped, an empty last one left out.
export function list_value(value: string): string[] {
  const items: string[] = [];
  let item = "";
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (character === "\\" && index + 1 < value.length) {
      const next = value[index + 1];
      item += next === ";" ? ";" : `\\${next}`;
      index++;
    } else if (character === ";") {
      items.push(item);
      item = "";
    } else {
      item += character;
    }
  }
  if (item !== "") items.push(item);
  return items.map(unescape_value);
}

// The groups of an ini-style file, such as a desktop file's [Desktop Entry] or an index.theme's [Icon Theme], each
// with its keys as written: localized keys such as Name[de] are kept apart from Name.
export function read_groups(text: string): Map<string, Map<string, string>> {
  const groups = new Map<string, Map<string, string>>();
  let current: Map<string, string> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      const name = line.slice(1, -1);
      // A group written twice keeps its first.
      current = groups.has(name) ? null : new Map();
      if (current) groups.set(name, current);
      continue;
    }
    const equals = line.indexOf("=");
    if (!current || equals <= 0) continue;
    const key = line.slice(0, equals).trim();
    // The first of a key written twice wins.
    if (!current.has(key)) current.set(key, line.slice(equals + 1).trim());
  }
  return groups;
}

// One group's keys, or null when the file has no such group.
export function read_group(text: string, group: string): Map<string, string> | null {
  return read_groups(text).get(group) ?? null;
}

// The locale keys to try for a language such as "sr_RS.UTF-8@latin", most particular first, as the spec orders them:
// sr_RS@latin, sr_RS, sr@latin, sr.
export function locale_keys(lang: string): string[] {
  const match = /^([^_.@]+)(?:_([^.@]+))?(?:\.[^@]*)?(?:@(.+))?$/.exec(lang);
  if (!match || lang === "C" || lang === "POSIX") return [];
  const [, language, country, modifier] = match;
  const keys: string[] = [];
  if (country && modifier) keys.push(`${language}_${country}@${modifier}`);
  if (country) keys.push(`${language}_${country}`);
  if (modifier) keys.push(`${language}@${modifier}`);
  keys.push(language);
  return keys;
}

function localized(group: Map<string, string>, key: string, locales: string[]): string | undefined {
  for (const locale of locales) {
    const value = group.get(`${key}[${locale}]`);
    if (value !== undefined) return value;
  }
  return group.get(key);
}

// ── Exec lines ───────────────────────────────────────────────────────────────

// One argument of an Exec line, remembering whether it was quoted. The spec keeps field codes out of quotes, but
// files in the wild quote them, such as "%f", so they are filled in either way.
interface ExecWord {
  text: string;
  quoted: boolean;
}

// An Exec value, already unescaped, split into arguments by the spec's quoting rules: spaces part them, double quotes
// keep one together, and inside quotes a backslash keeps the next ", `, $ or \ as written. Null when a quote is left open.
export function split_exec(line: string): ExecWord[] | null {
  const words: ExecWord[] = [];
  let word: ExecWord | null = null;
  let quoting = false;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (quoting) {
      if (character === "\\" && index + 1 < line.length && '"`$\\'.includes(line[index + 1])) {
        word!.text += line[++index];
      } else if (character === '"') {
        quoting = false;
      } else {
        word!.text += character;
      }
    } else if (character === " " || character === "\t" || character === "\n") {
      if (word) words.push(word);
      word = null;
    } else if (character === '"') {
      word ??= { text: "", quoted: true };
      word.quoted = true;
      quoting = true;
    } else {
      word ??= { text: "", quoted: false };
      word.text += character;
    }
  }
  if (quoting) return null;
  if (word) words.push(word);
  return words;
}

// What field codes stand for when an entry starts; codes with nothing to stand for are left out.
interface FieldValues {
  // The files or links in place of %F or %U.
  files: string[];
  // The one file or link in place of %f or %u.
  file: string | null;
  icon: string | null;
  name: string | null;
  path: string | null;
}

const no_fields: FieldValues = { files: [], file: null, icon: null, name: null, path: null };

// A file:// link as the plain path %f and %F stand for; anything else as given.
function as_file(file: string): string {
  if (!file.startsWith("file://")) return file;
  try {
    return fileURLToPath(file);
  } catch {
    return file;
  }
}

// The Exec line's arguments with its field codes filled in from the values, %% kept as one %, a %F, %U or %i
// standing alone taking as many arguments as it needs.
export function fill_exec(words: ExecWord[], values: FieldValues): string[] {
  const argv: string[] = [];
  for (const word of words) {
    if (word.text === "%F") {
      argv.push(...values.files.map(as_file));
      continue;
    }
    if (word.text === "%U") {
      argv.push(...values.files);
      continue;
    }
    if (word.text === "%i") {
      if (values.icon) argv.push("--icon", values.icon);
      continue;
    }
    let text = "";
    let had_code = false;
    for (let index = 0; index < word.text.length; index++) {
      const character = word.text[index];
      if (character !== "%" || index + 1 >= word.text.length) {
        text += character;
        continue;
      }
      const code = word.text[++index];
      if (code === "%") {
        text += "%";
        continue;
      }
      had_code = true;
      if (code === "f" && values.file !== null) text += as_file(values.file);
      else if (code === "u" && values.file !== null) text += values.file;
      else if (code === "c" && values.name !== null) text += values.name;
      else if (code === "k" && values.path !== null) text += values.path;
    }
    // An argument that was nothing but a code with nothing to stand for goes; a quoted empty one stays.
    if (text === "" && had_code) continue;
    argv.push(text);
  }
  return argv;
}

// ── Desktop entries ──────────────────────────────────────────────────────────

interface FoundFile {
  id: string;
  path: string;
}

// Every .desktop file under one applications folder with its id, subfolders joined into the id with "-".
function desktop_files(folder: string): FoundFile[] {
  const found: FoundFile[] = [];
  const walk = (current: string, depth: number): void => {
    for (const name of list_folder(current).sort()) {
      const path = join(current, name);
      if (name.endsWith(".desktop") && is_file(path)) {
        found.push({ id: relative(folder, path).slice(0, -".desktop".length).split("/").join("-"), path });
      } else if (depth < 4 && is_folder(path)) {
        walk(path, depth + 1);
      }
    }
  };
  walk(folder, 0);
  return found;
}

// One desktop file as an entry, whatever its type and visibility; null when it has no [Desktop Entry] group or no name.
export function read_desktop_entry(text: string, id: string, path: string, lang = ""): (DesktopEntry & { type: string; hidden: boolean; only_show_in: string[] | null; not_show_in: string[]; try_exec: string | null }) | null {
  const group = read_group(text, "Desktop Entry");
  if (!group) return null;
  const locales = locale_keys(lang);
  const name = localized(group, "Name", locales);
  if (!name) return null;
  const comment = localized(group, "Comment", locales);
  const exec_line = unescape_value(group.get("Exec") ?? "");
  const words = split_exec(exec_line);
  const keywords = localized(group, "Keywords", locales);
  const only = group.get("OnlyShowIn");
  return {
    id,
    name: unescape_value(name),
    comment: comment ? unescape_value(comment) : null,
    exec: words ? fill_exec(words, no_fields) : [],
    exec_line,
    icon: group.get("Icon") ? unescape_value(group.get("Icon")!) : null,
    categories: list_value(group.get("Categories") ?? ""),
    keywords: keywords ? list_value(keywords) : [],
    startup_wm_class: group.get("StartupWMClass") ? unescape_value(group.get("StartupWMClass")!) : null,
    terminal: group.get("Terminal") === "true",
    path,
    type: group.get("Type") ?? "",
    hidden: group.get("Hidden") === "true" || group.get("NoDisplay") === "true",
    only_show_in: only === undefined ? null : list_value(only),
    not_show_in: list_value(group.get("NotShowIn") ?? ""),
    try_exec: group.get("TryExec") ? unescape_value(group.get("TryExec")!) : null,
  };
}

// Every app entry the user should see, from $XDG_DATA_HOME/applications then each $XDG_DATA_DIRS/applications, an
// earlier folder's file winning for the same id even when it hides the app: applications only, none marked NoDisplay or
// Hidden, OnlyShowIn and NotShowIn kept to for the desktops named, a TryExec program installed, and an Exec to run.
// Sorted by name.
export function desktop_entries(options: DesktopEntriesOptions = {}): DesktopEntry[] {
  const { data_home, data_dirs } = places_of(options);
  const lang = options.lang ?? (process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "");
  const desktops = options.desktops ?? (process.env.XDG_CURRENT_DESKTOP ?? "").split(":").filter(Boolean);
  const path = options.path ?? process.env.PATH ?? "";
  const seen = new Set<string>();
  const entries: DesktopEntry[] = [];
  for (const folder of unique([data_home, ...data_dirs].map((dir) => join(dir, "applications")))) {
    for (const file of desktop_files(folder)) {
      if (seen.has(file.id)) continue;
      seen.add(file.id);
      let text: string;
      try {
        text = readFileSync(file.path, "utf8");
      } catch {
        continue;
      }
      const entry = read_desktop_entry(text, file.id, file.path, lang);
      if (!entry || entry.type !== "Application" || entry.hidden || entry.exec.length === 0) continue;
      if (entry.only_show_in && !entry.only_show_in.some((desktop) => desktops.includes(desktop))) continue;
      if (entry.not_show_in.some((desktop) => desktops.includes(desktop))) continue;
      if (entry.try_exec && !find_program(entry.try_exec, path)) continue;
      const { type: _type, hidden: _hidden, only_show_in: _only, not_show_in: _not, try_exec: _try, ...shown } = entry;
      entries.push(shown);
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id));
}

// The entry a window's app id belongs to: one whose id is that app id, ignoring case, then one whose StartupWMClass
// is, then one whose id ends in it after a dot (org.foo.Bar for "bar"); null when none.
export function entry_for_app_id(entries: DesktopEntry[], app_id: string): DesktopEntry | null {
  const wanted = app_id.toLowerCase().replace(/\.desktop$/, "");
  if (!wanted) return null;
  return (
    entries.find((entry) => entry.id.toLowerCase() === wanted) ??
    entries.find((entry) => entry.startup_wm_class?.toLowerCase() === wanted) ??
    entries.find((entry) => entry.id.toLowerCase().split(".").pop() === wanted) ??
    null
  );
}

// ── Icons ────────────────────────────────────────────────────────────────────

const icon_extensions = [".svg", ".png", ".xpm"];

// One size folder of a theme as its index.theme describes it.
interface IconFolder {
  folder: string;
  size: number;
  scale: number;
  scalable: boolean;
}

// One theme's icons, by name, from all of its folders in every icons folder.
interface ThemeIcons {
  inherits: string[];
  icons: Map<string, { file: string; size: number; scalable: boolean }[]>;
}

const theme_cache = new Map<string, ThemeIcons | null>();

// Forgets the icon themes read so far, so the next look reads them again, such as after apps were installed.
export function forget_icon_cache(): void {
  theme_cache.clear();
}

// A size folder's size, scale and kind from its own name, such as "48x48", "48x48@2", "scalable" or "apps/32", for a
// theme without an index.theme.
function folder_from_name(folder: string): IconFolder | null {
  let size: number | null = null;
  let scale = 1;
  let scalable = false;
  for (const part of folder.split("/")) {
    const sized = /^(\d+)(?:x\d+)?(?:@(\d+)x?)?$/.exec(part);
    if (sized) {
      size = Number(sized[1]);
      if (sized[2]) scale = Number(sized[2]);
    } else if (part === "scalable") {
      scalable = true;
    }
  }
  if (size === null && !scalable) return null;
  return { folder, size: size ?? 128, scale, scalable };
}

// The size folders of a theme without an index.theme, found by looking two levels down.
function scan_theme_folders(theme_dirs: string[]): IconFolder[] {
  const folders = new Set<string>();
  for (const dir of theme_dirs) {
    for (const first of list_folder(dir)) {
      if (!is_folder(join(dir, first))) continue;
      folders.add(first);
      for (const second of list_folder(join(dir, first))) {
        if (is_folder(join(dir, first, second))) folders.add(`${first}/${second}`);
      }
    }
  }
  return [...folders].map(folder_from_name).filter((folder): folder is IconFolder => folder !== null);
}

function read_theme(name: string, icon_dirs: string[]): ThemeIcons | null {
  const key = `${name}\n${icon_dirs.join("\n")}`;
  if (theme_cache.has(key)) return theme_cache.get(key)!;
  const theme_dirs = icon_dirs.map((dir) => join(dir, name)).filter(is_folder);
  let theme: ThemeIcons | null = null;
  if (theme_dirs.length > 0) {
    const index_file = theme_dirs.map((dir) => join(dir, "index.theme")).find(is_file);
    let folders: IconFolder[];
    let inherits: string[] = [];
    if (index_file) {
      const groups = read_groups(readFileSync(index_file, "utf8"));
      const header = groups.get("Icon Theme") ?? new Map<string, string>();
      inherits = (header.get("Inherits") ?? "").split(",").map((theme_name) => theme_name.trim()).filter(Boolean);
      const listed = [...(header.get("Directories") ?? "").split(","), ...(header.get("ScaledDirectories") ?? "").split(",")];
      folders = unique(listed.map((folder) => folder.trim()).filter(Boolean)).map((folder) => {
        const group = groups.get(folder) ?? new Map<string, string>();
        const guessed = folder_from_name(folder);
        const size = Number(group.get("Size")) || guessed?.size || 48;
        const scale = Number(group.get("Scale")) || guessed?.scale || 1;
        return { folder, size, scale, scalable: group.get("Type") === "Scalable" };
      });
    } else {
      folders = scan_theme_folders(theme_dirs);
    }
    const icons: ThemeIcons["icons"] = new Map();
    for (const folder of folders) {
      for (const dir of theme_dirs) {
        for (const file_name of list_folder(join(dir, folder.folder))) {
          const extension = icon_extensions.find((ending) => file_name.endsWith(ending));
          if (!extension) continue;
          const icon_name = file_name.slice(0, -extension.length);
          const list = icons.get(icon_name) ?? [];
          list.push({ file: join(dir, folder.folder, file_name), size: folder.size * folder.scale, scalable: folder.scalable || extension === ".svg" });
          icons.set(icon_name, list);
        }
      }
    }
    theme = { inherits, icons };
  }
  theme_cache.set(key, theme);
  return theme;
}

// The best of an icon's files for a size: a scalable SVG, else the smallest at or above the size, else the largest.
function best_icon(files: { file: string; size: number; scalable: boolean }[], size: number): string {
  const svg = files.find((file) => file.scalable && file.file.endsWith(".svg"));
  if (svg) return svg.file;
  const above = files.filter((file) => file.size >= size).sort((a, b) => a.size - b.size);
  if (above.length > 0) return above[0].file;
  return [...files].sort((a, b) => b.size - a.size)[0].file;
}

// The file of an icon, named as a theme names it or by its absolute path: from the user's theme and the themes it
// inherits, then hicolor, then the pixmaps folders, a scalable SVG first, else the PNG nearest the size at or above
// it. Looks in $XDG_DATA_HOME/icons, ~/.icons and each $XDG_DATA_DIRS/icons. Null when there is none.
export function icon_file(name: string, options: IconOptions = {}): string | null {
  if (!name) return null;
  if (isAbsolute(name)) return is_file(name) ? name : null;
  const { home, data_home, data_dirs } = places_of(options);
  const size = options.size ?? 48;
  const icon_name = icon_extensions.reduce((current, ending) => (current.endsWith(ending) ? current.slice(0, -ending.length) : current), name);
  const icon_dirs = unique([join(data_home, "icons"), join(home, ".icons"), ...data_dirs.map((dir) => join(dir, "icons"))]);
  const tried = new Set<string>();
  const look = (theme_name: string): string | null => {
    if (tried.has(theme_name)) return null;
    tried.add(theme_name);
    const theme = read_theme(theme_name, icon_dirs);
    if (!theme) return null;
    const files = theme.icons.get(icon_name);
    if (files) return best_icon(files, size);
    for (const parent of theme.inherits) {
      if (parent === "hicolor") continue;
      const found = look(parent);
      if (found) return found;
    }
    return null;
  };
  const found = (options.theme ? look(options.theme) : null) ?? look("hicolor");
  if (found) return found;
  for (const dir of unique(data_dirs.map((data_dir) => join(data_dir, "pixmaps")))) {
    for (const extension of icon_extensions) {
      const file = join(dir, icon_name + extension);
      if (is_file(file)) return file;
    }
  }
  return null;
}

// ── Launching ────────────────────────────────────────────────────────────────

// Terminals tried in turn when $TERMINAL names none, with the arguments that come before the program each one runs.
export const known_terminals: [string, string[]][] = [
  ["foot", []],
  ["kitty", []],
  ["alacritty", ["-e"]],
  ["wezterm", ["start", "--"]],
  ["gnome-terminal", ["--"]],
  ["konsole", ["-e"]],
  ["xterm", ["-e"]],
];

// The terminal to run a Terminal=true entry in, as the argument list that comes before the program; null when none
// is installed.
export function terminal_command(terminal: string | null | undefined, path: string): string[] | null {
  if (terminal) {
    const found = find_program(terminal, path);
    if (found) return [found, ...(known_terminals.find(([name]) => name === basename(terminal))?.[1] ?? ["-e"])];
  }
  for (const [name, before] of known_terminals) {
    const found = find_program(name, path);
    if (found) return [found, ...before];
  }
  return null;
}

// The argument lists an entry starts with for the given files: one, unless its Exec takes a single file (%f or %u)
// and more were given, when each file gets one of its own, as the spec asks.
export function launch_commands(entry: DesktopEntry, files: string[] = []): string[][] {
  const words = entry.exec_line === undefined ? null : split_exec(entry.exec_line);
  if (!words) return [[...entry.exec, ...files]];
  const values = { icon: entry.icon, name: entry.name, path: entry.path };
  const takes_many = words.some((word) => (word.text === "%F" || word.text === "%U"));
  const takes_one = words.some((word) => /%[fu]/.test(word.text.replace(/%%/g, "")));
  if (!takes_many && takes_one && files.length > 1) {
    return files.map((file) => fill_exec(words, { ...values, files: [file], file }));
  }
  return [fill_exec(words, { ...values, files, file: files[0] ?? null })];
}

function start_one(spawner: Spawner, argv: string[], options: SpawnOptions, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawner(argv[0], argv.slice(1), options);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
    child.once("error", (error) => reject(new Error(`${name} could not start: ${error.message}`)));
  });
}

// Starts an entry's program on its own, detached from this one, with the files or links given in place of its %f,
// %F, %u or %U, and in a terminal when the entry asks for one. Settles once the program has started; refuses, in
// plain words, when the program or a terminal for it is not installed.
export async function launch_entry(entry: DesktopEntry, options: LaunchOptions & { files?: string[] } = {}): Promise<void> {
  const env = options.env ?? process.env;
  const path = options.path ?? env.PATH ?? "";
  const spawner = options.spawn ?? (node_spawn as Spawner);
  const commands = launch_commands(entry, options.files ?? []);
  const program = commands[0]?.[0];
  if (!program) throw new Error(`${entry.name} has no program to run.`);
  if (!find_program(program, path)) throw new Error(`${entry.name} could not start: ${program} is not installed.`);
  let before: string[] = [];
  if (entry.terminal) {
    const terminal = terminal_command(options.terminal === undefined ? env.TERMINAL : options.terminal, path);
    if (!terminal) throw new Error(`${entry.name} runs in a terminal, and no terminal is installed.`);
    before = terminal;
  }
  const spawn_options: SpawnOptions = { cwd: options.cwd ?? env.HOME ?? homedir(), env, detached: true, stdio: "ignore" };
  for (const argv of commands) await start_one(spawner, [...before, ...argv], spawn_options, entry.name);
}
