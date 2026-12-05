import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DesktopEntry, Spawner } from "../src/desktop_entries.ts";
import {
  desktop_entries,
  entry_for_app_id,
  fill_exec,
  find_program,
  forget_icon_cache,
  icon_file,
  launch_commands,
  launch_entry,
  list_value,
  locale_keys,
  read_desktop_entry,
  read_group,
  split_exec,
  terminal_command,
  unescape_value,
} from "../src/desktop_entries.ts";

let root = "";

// A file under the test's folder, its folders made first.
function put(path: string, text = ""): string {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

// A program that can run, in the test's bin folder.
function program(name: string): string {
  const full = put(`bin/${name}`, "#!/bin/sh\n");
  chmodSync(full, 0o755);
  return full;
}

function app(name: string, more = ""): string {
  return `[Desktop Entry]\nType=Application\nName=${name}\nExec=${name.toLowerCase()}\n${more}`;
}

const places = () => ({ home: join(root, "home"), data_home: join(root, "home/.local/share"), data_dirs: [join(root, "system"), join(root, "store")] });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "desktop-entries-"));
  forget_icon_cache();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("reading desktop files", () => {
  it("unescapes values and splits lists on unescaped semicolons", () => {
    expect(unescape_value("a\\sb\\nc\\td\\re\\\\f")).toBe("a b\nc\td\re\\f");
    expect(list_value("Utility;Text\\;Editor;;Office;")).toEqual(["Utility", "Text;Editor", "", "Office"]);
    expect(list_value("")).toEqual([]);
  });

  it("reads only the group asked for, the first of a repeated key winning", () => {
    const text = "# note\n[Desktop Entry]\nName = Notes\nName=Other\n\n[Desktop Action new]\nName=New note\n";
    expect(read_group(text, "Desktop Entry")).toEqual(new Map([["Name", "Notes"]]));
    expect(read_group(text, "Desktop Action new")?.get("Name")).toBe("New note");
    expect(read_group(text, "Icon Theme")).toBeNull();
  });

  it("orders a language's locale keys from most particular to least", () => {
    expect(locale_keys("sr_RS.UTF-8@latin")).toEqual(["sr_RS@latin", "sr_RS", "sr@latin", "sr"]);
    expect(locale_keys("de_DE.UTF-8")).toEqual(["de_DE", "de"]);
    expect(locale_keys("fr")).toEqual(["fr"]);
    expect(locale_keys("C")).toEqual([]);
    expect(locale_keys("")).toEqual([]);
  });

  it("takes the user's language's name, comment and keywords", () => {
    const text = "[Desktop Entry]\nType=Application\nName=Files\nName[de]=Dateien\nComment=Browse\nComment[de_DE]=Durchsuchen\nKeywords=folder;\nKeywords[de]=Ordner;\nExec=files\n";
    const entry = read_desktop_entry(text, "files", "/x/files.desktop", "de_DE.UTF-8");
    expect(entry).toMatchObject({ name: "Dateien", comment: "Durchsuchen", keywords: ["Ordner"] });
    expect(read_desktop_entry(text, "files", "/x/files.desktop", "en_US.UTF-8")).toMatchObject({ name: "Files", comment: "Browse", keywords: ["folder"] });
  });

  it("refuses a file without a [Desktop Entry] group or a name", () => {
    expect(read_desktop_entry("[Other]\nName=X\n", "x", "/x.desktop")).toBeNull();
    expect(read_desktop_entry("[Desktop Entry]\nType=Application\n", "x", "/x.desktop")).toBeNull();
  });
});

describe("Exec lines", () => {
  it("splits on spaces and keeps quoted arguments whole, with their escapes", () => {
    expect(split_exec('run "two words" "say \\"hi\\"" "\\$HOME" plain')?.map((word) => word.text)).toEqual(["run", "two words", 'say "hi"', "$HOME", "plain"]);
    expect(split_exec('a""b ""')).toEqual([
      { text: "ab", quoted: true },
      { text: "", quoted: true },
    ]);
    expect(split_exec('run "open')).toBeNull();
  });

  it("takes field codes out of an entry's exec", () => {
    const text = '[Desktop Entry]\nType=Application\nName=Editor\nExec=editor --new-window %F --uri=%u %i %c %k "100%%" 50%% %d\n';
    expect(read_desktop_entry(text, "editor", "/a/editor.desktop")?.exec).toEqual(["editor", "--new-window", "--uri=", "100%", "50%"]);
  });

  it("reads the spec's general escapes before the quoting", () => {
    const text = '[Desktop Entry]\nType=Application\nName=Shell\nExec=sh -c "echo \\\\"a b\\\\""\n';
    expect(read_desktop_entry(text, "shell", "/a/shell.desktop")?.exec).toEqual(["sh", "-c", 'echo "a b"']);
  });

  it("fills field codes with the files, icon, name and file", () => {
    const words = split_exec("viewer %i --title=%c --from %k %F")!;
    expect(fill_exec(words, { files: ["file:///tmp/a%20b.png", "/tmp/c.png"], file: null, icon: "viewer", name: "Viewer", path: "/a/viewer.desktop" })).toEqual([
      "viewer",
      "--icon",
      "viewer",
      "--title=Viewer",
      "--from",
      "/a/viewer.desktop",
      "/tmp/a b.png",
      "/tmp/c.png",
    ]);
    expect(fill_exec(split_exec("browser %U")!, { files: ["https://example.org/"], file: null, icon: null, name: null, path: null })).toEqual(["browser", "https://example.org/"]);
  });
});

describe("desktop_entries", () => {
  it("lists apps from the user's folder and each data folder, earlier folders winning, sorted by name", () => {
    put("home/.local/share/applications/org.example.Notes.desktop", app("Notes", "Icon=notes\nCategories=Office;\nStartupWMClass=notes-app\n"));
    put("system/applications/org.example.Notes.desktop", app("System Notes"));
    put("system/applications/kde/clock.desktop", app("clock"));
    put("store/applications/Archive.desktop", app("Archive", "Terminal=true\n"));
    const entries = desktop_entries({ ...places(), lang: "", desktops: [], path: "" });
    expect(entries.map((entry) => [entry.id, entry.name])).toEqual([
      ["Archive", "Archive"],
      ["kde-clock", "clock"],
      ["org.example.Notes", "Notes"],
    ]);
    expect(entries[2]).toMatchObject({
      comment: null,
      exec: ["notes"],
      icon: "notes",
      categories: ["Office"],
      keywords: [],
      startup_wm_class: "notes-app",
      terminal: false,
      path: join(root, "home/.local/share/applications/org.example.Notes.desktop"),
    });
    expect(entries[0].terminal).toBe(true);
  });

  it("leaves out what the user should not see", () => {
    program("present");
    put("home/.local/share/applications/gone.desktop", app("Gone", "Hidden=true\n"));
    put("system/applications/gone.desktop", app("Gone"));
    put("system/applications/quiet.desktop", app("Quiet", "NoDisplay=true\n"));
    put("system/applications/link.desktop", "[Desktop Entry]\nType=Link\nName=Link\nURL=https://example.org/\n");
    put("system/applications/only-gnome.desktop", app("Gnome only", "OnlyShowIn=GNOME;\n"));
    put("system/applications/only-xde.desktop", app("X-DE only", "OnlyShowIn=GNOME;X-DE;\n"));
    put("system/applications/not-xde.desktop", app("Not X-DE", "NotShowIn=X-DE;\n"));
    put("system/applications/try-missing.desktop", app("Try missing", "TryExec=absent\n"));
    put("system/applications/try-present.desktop", app("Try present", "TryExec=present\n"));
    put("system/applications/no-exec.desktop", "[Desktop Entry]\nType=Application\nName=No exec\n");
    put("system/applications/not-desktop.txt", app("Text"));
    const names = desktop_entries({ ...places(), lang: "", desktops: ["X-DE"], path: join(root, "bin") }).map((entry) => entry.name);
    expect(names).toEqual(["Try present", "X-DE only"]);
  });

  it("is empty when no folder exists", () => {
    expect(desktop_entries({ ...places(), lang: "", desktops: [], path: "" })).toEqual([]);
  });
});

describe("entry_for_app_id", () => {
  const entry = (id: string, startup_wm_class: string | null = null): DesktopEntry => ({
    id,
    name: id,
    comment: null,
    exec: [id],
    icon: null,
    categories: [],
    keywords: [],
    startup_wm_class,
    terminal: false,
    path: `/a/${id}.desktop`,
  });
  const entries = [entry("org.keepassxc.KeePassXC"), entry("firefox", "Navigator"), entry("org.example.Bar"), entry("bar-tool", "Bar")];

  it("matches the id, then StartupWMClass, then the id's last part, ignoring case", () => {
    expect(entry_for_app_id(entries, "Firefox")?.id).toBe("firefox");
    expect(entry_for_app_id(entries, "org.keepassxc.keepassxc.desktop")?.id).toBe("org.keepassxc.KeePassXC");
    expect(entry_for_app_id(entries, "navigator")?.id).toBe("firefox");
    expect(entry_for_app_id(entries, "keepassxc")?.id).toBe("org.keepassxc.KeePassXC");
    expect(entry_for_app_id(entries, "bar")?.id).toBe("bar-tool");
    expect(entry_for_app_id(entries, "nothing")).toBeNull();
    expect(entry_for_app_id(entries, "")).toBeNull();
  });
});

describe("icon_file", () => {
  const hicolor_index = [
    "[Icon Theme]",
    "Name=Hicolor",
    "Directories=16x16/apps,48x48/apps,48x48@2/apps,128x128/apps,scalable/apps",
    "[16x16/apps]",
    "Size=16",
    "Type=Threshold",
    "[48x48/apps]",
    "Size=48",
    "Type=Threshold",
    "[48x48@2/apps]",
    "Size=48",
    "Scale=2",
    "Type=Threshold",
    "[128x128/apps]",
    "Size=128",
    "Type=Threshold",
    "[scalable/apps]",
    "Size=128",
    "Type=Scalable",
    "",
  ].join("\n");

  beforeEach(() => {
    put("system/icons/hicolor/index.theme", hicolor_index);
  });

  it("prefers a scalable SVG, else the PNG nearest the size at or above it, else the largest", () => {
    put("system/icons/hicolor/16x16/apps/notes.png");
    put("system/icons/hicolor/128x128/apps/notes.png");
    put("store/icons/hicolor/48x48/apps/notes.png");
    expect(icon_file("notes", { ...places(), size: 48 })).toBe(join(root, "store/icons/hicolor/48x48/apps/notes.png"));
    expect(icon_file("notes", { ...places(), size: 64 })).toBe(join(root, "system/icons/hicolor/128x128/apps/notes.png"));
    expect(icon_file("notes", { ...places(), size: 256 })).toBe(join(root, "system/icons/hicolor/128x128/apps/notes.png"));
    forget_icon_cache();
    put("system/icons/hicolor/scalable/apps/notes.svg");
    expect(icon_file("notes", places())).toBe(join(root, "system/icons/hicolor/scalable/apps/notes.svg"));
  });

  it("counts a scaled folder at its pixel size", () => {
    put("system/icons/hicolor/48x48@2/apps/clock.png");
    put("system/icons/hicolor/128x128/apps/clock.png");
    expect(icon_file("clock", { ...places(), size: 96 })).toBe(join(root, "system/icons/hicolor/48x48@2/apps/clock.png"));
  });

  it("looks in the user's theme and the themes it inherits before hicolor", () => {
    put("system/icons/Plain/index.theme", "[Icon Theme]\nName=Plain\nInherits=Base,hicolor\nDirectories=48/apps\n[48/apps]\nSize=48\n");
    put("system/icons/Base/index.theme", "[Icon Theme]\nName=Base\nInherits=Plain\nDirectories=apps/scalable\n[apps/scalable]\nSize=64\nType=Scalable\n");
    put("system/icons/Plain/48/apps/mail.png");
    put("system/icons/Base/apps/scalable/files.svg");
    put("system/icons/hicolor/48x48/apps/files.png");
    put("system/icons/hicolor/48x48/apps/music.png");
    expect(icon_file("mail", { ...places(), theme: "Plain" })).toBe(join(root, "system/icons/Plain/48/apps/mail.png"));
    expect(icon_file("files", { ...places(), theme: "Plain" })).toBe(join(root, "system/icons/Base/apps/scalable/files.svg"));
    expect(icon_file("music", { ...places(), theme: "Plain" })).toBe(join(root, "system/icons/hicolor/48x48/apps/music.png"));
    expect(icon_file("files", places())).toBe(join(root, "system/icons/hicolor/48x48/apps/files.png"));
  });

  it("finds a theme's size folders by their names when it has no index.theme", () => {
    put("home/.icons/Loose/32x32/apps/term.png");
    put("home/.icons/Loose/apps/64/term.png");
    put("home/.icons/Loose/scalable/apps/edit.svg");
    put("home/.icons/Loose/other/readme.txt");
    expect(icon_file("term", { ...places(), theme: "Loose", size: 48 })).toBe(join(root, "home/.icons/Loose/apps/64/term.png"));
    expect(icon_file("edit", { ...places(), theme: "Loose" })).toBe(join(root, "home/.icons/Loose/scalable/apps/edit.svg"));
  });

  it("falls back to the pixmaps folders, takes absolute paths and names with an extension, and is null otherwise", () => {
    put("store/pixmaps/legacy.xpm");
    const absolute = put("elsewhere/own.svg");
    put("system/icons/hicolor/48x48/apps/named.png");
    expect(icon_file("legacy", places())).toBe(join(root, "store/pixmaps/legacy.xpm"));
    expect(icon_file("legacy.png", places())).toBe(join(root, "store/pixmaps/legacy.xpm"));
    expect(icon_file("named.png", places())).toBe(join(root, "system/icons/hicolor/48x48/apps/named.png"));
    expect(icon_file(absolute, places())).toBe(absolute);
    expect(icon_file(join(root, "elsewhere/missing.svg"), places())).toBeNull();
    expect(icon_file("missing", { ...places(), theme: "Absent" })).toBeNull();
    expect(icon_file("", places())).toBeNull();
  });
});

describe("launching", () => {
  // A spawner that records what it was asked to start, and starts or fails as told.
  function recorder(fail: Error | null = null): { spawn: Spawner; started: { argv: string[]; options: object }[] } {
    const started: { argv: string[]; options: object }[] = [];
    const spawn: Spawner = (command, args, options) => {
      const child = Object.assign(new EventEmitter(), { unref: () => undefined });
      started.push({ argv: [command, ...args], options });
      queueMicrotask(() => (fail ? child.emit("error", fail) : child.emit("spawn")));
      return child;
    };
    return { spawn, started };
  }

  const entry_from = (exec: string, more = ""): DesktopEntry => read_desktop_entry(`[Desktop Entry]\nType=Application\nName=Viewer\nIcon=viewer\n${more}Exec=${exec}\n`, "viewer", "/a/viewer.desktop")!;

  it("finds programs on the given path only when they can run", () => {
    const viewer = program("viewer");
    put("bin/plain");
    expect(find_program("viewer", join(root, "bin"))).toBe(viewer);
    expect(find_program(viewer, "")).toBe(viewer);
    expect(find_program("plain", join(root, "bin"))).toBeNull();
    expect(find_program("bin", root)).toBeNull();
  });

  it("starts one program per file when the entry takes one file, and one for all when it takes many", () => {
    expect(launch_commands(entry_from("viewer %f"), ["/a.png", "/b.png"])).toEqual([
      ["viewer", "/a.png"],
      ["viewer", "/b.png"],
    ]);
    expect(launch_commands(entry_from("viewer %F"), ["/a.png", "/b.png"])).toEqual([["viewer", "/a.png", "/b.png"]]);
    expect(launch_commands(entry_from("viewer %u"), [])).toEqual([["viewer"]]);
    expect(launch_commands(entry_from('viewer "%f" 100%%'), ["/a.png", "/b.png"])).toEqual([
      ["viewer", "/a.png", "100%"],
      ["viewer", "/b.png", "100%"],
    ]);
    const { exec_line: _line, ...bare } = entry_from("viewer --new");
    expect(launch_commands(bare, ["/a.png"])).toEqual([["viewer", "--new", "/a.png"]]);
  });

  it("starts the program detached, with the environment, folder and files given", async () => {
    program("viewer");
    const { spawn, started } = recorder();
    const env = { PATH: join(root, "bin"), HOME: "/home/someone" };
    await launch_entry(entry_from("viewer %U"), { env, spawn, files: ["https://example.org/a"] });
    expect(started).toEqual([{ argv: ["viewer", "https://example.org/a"], options: { cwd: "/home/someone", env, detached: true, stdio: "ignore" } }]);
  });

  it("runs a Terminal=true entry in $TERMINAL, else the first terminal installed", async () => {
    program("top");
    const kitty = program("kitty");
    const xterm = program("xterm");
    const own = program("my-term");
    const path = join(root, "bin");
    const { spawn, started } = recorder();
    await launch_entry(entry_from("top", "Terminal=true\n"), { path, spawn, terminal: null, cwd: "/" });
    await launch_entry(entry_from("top", "Terminal=true\n"), { path, spawn, terminal: "xterm", cwd: "/" });
    await launch_entry(entry_from("top", "Terminal=true\n"), { path, spawn, env: { TERMINAL: "my-term" }, cwd: "/" });
    expect(started.map((start) => start.argv)).toEqual([
      [kitty, "top"],
      [xterm, "-e", "top"],
      [own, "-e", "top"],
    ]);
    expect(terminal_command("absent", path)).toEqual([kitty]);
    expect(terminal_command(null, "")).toBeNull();
  });

  it("refuses in plain words when the program, or a terminal for it, is missing, or it fails to start", async () => {
    program("viewer");
    const path = join(root, "bin");
    const { spawn, started } = recorder();
    await expect(launch_entry(entry_from("absent %f"), { path, spawn })).rejects.toThrow("Viewer could not start: absent is not installed.");
    await expect(launch_entry(entry_from("viewer", "Terminal=true\n"), { path, spawn, terminal: null })).rejects.toThrow("Viewer runs in a terminal, and no terminal is installed.");
    await expect(launch_entry({ ...entry_from("viewer"), exec: [], exec_line: "" }, { path, spawn })).rejects.toThrow("Viewer has no program to run.");
    expect(started).toEqual([]);
    const failing = recorder(new Error("spawn viewer EACCES"));
    await expect(launch_entry(entry_from("viewer"), { path, spawn: failing.spawn, cwd: "/" })).rejects.toThrow("Viewer could not start: spawn viewer EACCES");
  });
});
