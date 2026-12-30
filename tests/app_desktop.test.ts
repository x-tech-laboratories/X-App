import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import type * as file_writes from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { start_daemon } from "../src/app/daemon.ts";
import { run_desktop, type DesktopOptions, type ElectronLike, type TrayTools } from "../src/app/desktop.ts";
import { daemon_socket_path } from "../src/local_daemon.ts";
import { run_preload } from "../src/app/preload.ts";
import { widgets_argument, type WidgetPortLike, type WidgetsOffered, type WidgetsWanted } from "../src/app/widget_windows.ts";
import { route_of_link } from "../src/app/links.ts";
import { define_entity } from "../src/entity.ts";
import { define_app } from "../src/app/define.ts";
import { sample_app, sample_app_options, sample_app_with_count, sample_app_with_mcp, sample_app_with_tables, sample_table_services } from "./app/sample_app.ts";
import { connection_file_storage } from "../src/connection_file_storage.ts";
import { call_daemon } from "../src/local_daemon.ts";
import { free_port } from "../src/test_helpers.ts";

// The real file writes, one of which a test can hold up.
vi.mock("node:fs/promises", async (import_original) => {
  const original = await import_original<typeof file_writes>();
  return { ...original, writeFile: vi.fn(original.writeFile) };
});

// ============================================================================
// A fake Electron
// ============================================================================

let profile: string;
let main_dir: string;
let quitters: (() => void)[] = [];

beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "x-libs-app-desktop-"));
  main_dir = join(profile, "out", "main");
});

afterEach(() => {
  for (const quit of quitters.splice(0)) quit();
  rmSync(profile, { recursive: true, force: true });
});

class FakeWindow {
  static made: FakeWindow[] = [];
  static getAllWindows = (): FakeWindow[] => FakeWindow.made;

  options: unknown;
  focused = 0;
  webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), once: vi.fn(), send: vi.fn(), reload: vi.fn() };

  constructor(options: unknown) {
    this.options = options;
    FakeWindow.made.push(this);
  }

  on = vi.fn();
  once = vi.fn();
  show = vi.fn();
  hide = vi.fn();
  close = vi.fn();
  setSize = vi.fn();
  setWpeNodeShell = vi.fn();
  removeMenu = vi.fn();
  maximize = vi.fn();
  isMaximized = () => false;
  getNormalBounds = () => ({ x: 0, y: 0, width: 1100, height: 760 });
  setBackgroundColor = vi.fn();
  loadURL = vi.fn(async () => undefined);
  loadFile = vi.fn(async () => undefined);
  isMinimized = () => false;
  isFocused = () => true;
  isVisible = () => true;
  restore = vi.fn();
  focus = () => void this.focused++;
}

class FakeTray {
  static made: FakeTray[] = [];
  menu: { label?: string; click?: () => void }[] = [];
  tooltip = "";
  destroyed = false;

  constructor() {
    FakeTray.made.push(this);
  }

  on = vi.fn();
  setToolTip = (text: string) => void (this.tooltip = text);
  setContextMenu = (menu: { label?: string; click?: () => void }[]) => void (this.menu = menu);
  destroy = () => void (this.destroyed = true);
  isDestroyed = () => this.destroyed;
}

// Electron's own Tray takes only its own images and nativeImage makes them, as ElectronLike must take; checked by tsc.
class StrictImage {
  resize = (): StrictImage => this;
}
class StrictTray {
  constructor(_image: string | StrictImage) {}
  on = () => this;
  setToolTip = () => undefined;
  setContextMenu = () => undefined;
  destroy = () => undefined;
  isDestroyed = () => false;
}
const strict_tray_parts: Pick<ElectronLike, "Tray" | "nativeImage"> = { Tray: StrictTray, nativeImage: { createFromPath: () => new StrictImage() } };

interface Fake {
  electron: ElectronLike;
  handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
  listeners: Map<string, (...args: unknown[]) => void>;
  exit: ReturnType<typeof vi.fn>;
  quit: ReturnType<typeof vi.fn>;
  error_box: ReturnType<typeof vi.fn>;
}

function fake_electron(): Fake {
  FakeWindow.made = [];
  FakeTray.made = [];
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const exit = vi.fn();
  const quit = vi.fn();
  const error_box = vi.fn();
  let user_data = profile;
  const electron = {
    app: {
      isPackaged: false,
      getAppPath: () => main_dir,
      getPath: () => user_data,
      setPath: (_name: string, path: string) => void (user_data = path),
      whenReady: async () => undefined,
      on: (event: string, listener: (...args: unknown[]) => void) => void listeners.set(event, listener),
      exit,
      quit,
      requestSingleInstanceLock: () => true,
    },
    BrowserWindow: FakeWindow,
    dialog: { showErrorBox: error_box },
    ipcMain: { handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => void handlers.set(channel, listener), removeHandler: (channel: string) => void handlers.delete(channel) },
    nativeTheme: { shouldUseDarkColors: false, on: vi.fn(), removeListener: vi.fn() },
    screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }], getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
    shell: { openExternal: vi.fn(async () => undefined) },
    Tray: FakeTray,
    Menu: { buildFromTemplate: (template: unknown) => template },
    nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
  } as unknown as ElectronLike;
  quitters.push(() => listeners.get("will-quit")?.());
  return { electron, handlers, listeners, exit, quit, error_box };
}

// The desktop settings the daemon answers with, and every call the window made to it.
function fake_daemon(settings: Record<string, boolean> = { show_tray_icon: false, keep_running_in_background: true, start_at_login: true }) {
  const calls: { path: string; args: unknown[] }[] = [];
  const call_daemon = vi.fn(async (_socket: string, path: string, args: unknown[] = []) => {
    calls.push({ path, args });
    if (path.endsWith("daemon/get_desktop_settings")) return settings;
    if (path.endsWith("call/list_notes")) return [{ id: "note-1", title: "Groceries" }];
    return undefined;
  });
  return { calls, call_daemon, start_daemon: vi.fn(async () => "started" as const), set_autostart: vi.fn() };
}

function run(fake: Fake, daemon: ReturnType<typeof fake_daemon>, options: Partial<DesktopOptions> = {}): void {
  run_desktop(sample_app, fake.electron, { main_dir, argv: [], env: {}, cwd: profile, start_daemon: daemon.start_daemon, call_daemon: daemon.call_daemon, set_autostart: daemon.set_autostart, ...options });
}

// A call from the app's own page.
const from_page = () => ({ senderFrame: { url: pathToFileURL(join(main_dir, "../renderer/index.html")).href } });

// A desktop that runs the app's main process in a worker, as X-DE does: what the app told it, and a way to answer.
function fake_widget_port() {
  const offered: WidgetsOffered[] = [];
  let listener: (message: unknown) => void = () => undefined;
  const port: WidgetPortLike = { postMessage: (message) => void offered.push(message), on: (_event, heard) => void (listener = heard) };
  return { port, offered, send: (message: WidgetsWanted) => listener(message) };
}

const today_widget = { id: "today", name: "Today", sizes: ["fill"], places: ["sidebar"] } as const;
const today_entity = define_entity({ name: "task", plural: "tasks", label: "Task", table: "tasks", fields: { title: { type: "text", title: true, hint: "" } }, add_with: ["title"], order: "title" });
const widget_app = define_app({ ...sample_app_options, widgets: [{ ...today_widget, shows: { entity: today_entity } }] });
const today_window = (shell: Record<string, unknown> | null) => ({ id: "today-1", widget: "today", place: "sidebar" as const, size: "fill" as const, width: 300, height: 400, shell });

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 10));
}

// ============================================================================
// Desktop
// ============================================================================

describe("app desktop window", { timeout: 30_000 }, () => {
  it("starts the daemon on the profile's database, then opens one window and keeps its login entry", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();

    run(fake, daemon);
    await until(() => FakeWindow.made.length > 0);

    expect(daemon.start_daemon).toHaveBeenCalledWith(expect.objectContaining({ script: join(main_dir, "daemon.js"), env: expect.objectContaining({ X_SAMPLE_DB: join(profile, "sample.db") }) }));
    expect(FakeWindow.made[0]!.options).toMatchObject({ title: "X-Sample" });
    expect(daemon.set_autostart).toHaveBeenCalledWith(expect.objectContaining({ id: "x-sample-daemon", name: "X-Sample in the background" }), true);
  });

  it("opens the window while the daemon starts, and holds the page's calls until it answers", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();
    let started = (): void => undefined;
    daemon.start_daemon.mockImplementation(() => new Promise((resolve) => void (started = () => resolve("started"))));

    run(fake, daemon, { env: { X_SAMPLE_USER_DATA: "early-data" } });
    await until(() => FakeWindow.made.length > 0);
    const answer = fake.handlers.get("x_sample:add_note")!(from_page(), "Early");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(FakeWindow.made).toHaveLength(1);
    expect(daemon.calls).toEqual([]);

    const database_path = join(profile, "early-data", "sample.db");
    const real = await start_daemon(sample_app, { database_path, socket_path: daemon_socket_path({ app: "x-sample", data_file: database_path }), on_stopped: () => undefined, default_peer_port: 0 });
    quitters.push(() => void real?.shut_down());
    started();

    await expect(answer).resolves.toMatchObject({ ok: true });
  });

  it("passes the page's calls to this computer's daemon, and only from its own page", async () => {
    const database_path = join(profile, "dev-data", "sample.db");
    const daemon = await start_daemon(sample_app, { database_path, socket_path: daemon_socket_path({ app: "x-sample", data_file: database_path }), on_stopped: () => undefined, default_peer_port: 0 });
    quitters.push(() => void daemon?.shut_down());
    const fake = fake_electron();
    run(fake, fake_daemon(), { env: { X_SAMPLE_USER_DATA: "dev-data" } });
    await until(() => fake.handlers.size > 0);

    const added = await fake.handlers.get("x_sample:add_note")!(from_page(), "Groceries");
    const answer = await fake.handlers.get("x_sample:list_notes")!(from_page());
    const refused = await fake.handlers.get("x_sample:list_notes")!({ senderFrame: { url: "https://example.org/" } });

    expect(added).toMatchObject({ ok: true });
    expect(answer).toEqual({ ok: true, result: [expect.objectContaining({ title: "Groceries" })] });
    expect(refused).toMatchObject({ ok: false });
  });

  it("hands every window the events the daemon's services emit, by name", async () => {
    const database_path = join(profile, "dev-data", "sample.db");
    let emit: ((event: string, data: unknown) => void) | null = null;
    const daemon = await start_daemon(sample_app, {
      database_path,
      socket_path: daemon_socket_path({ app: "x-sample", data_file: database_path }),
      on_stopped: () => undefined,
      default_peer_port: 0,
      services: (context) => ((emit = context.emit), { stop: () => undefined }),
    });
    quitters.push(() => void daemon?.shut_down());
    const fake = fake_electron();
    run(fake, fake_daemon(), { env: { X_SAMPLE_USER_DATA: "dev-data" } });
    await until(() => FakeWindow.made.length > 0);

    const sent = () => FakeWindow.made.flatMap((window) => window.webContents.send.mock.calls).filter(([, message]) => (message as { name: string }).name === "app_event");
    for (let tries = 0; tries < 100 && sent().length === 0; tries++) {
      emit!("reply", { text: "Hello" });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    expect(sent()[0]).toEqual([sample_app.bridges.events.channel, { name: "app_event", payload: { event: "reply", data: { text: "Hello" } } }]);
  });

  it("shows the app's synced files from this computer's folder, and hands the page the plugins' web files", async () => {
    const fake = fake_electron();
    const schemes: string[] = [];
    const handled = new Map<string, (request: Request) => Promise<Response> | Response>();
    fake.electron.protocol = {
      registerSchemesAsPrivileged: (list) => void schemes.push(...list.map((each) => each.scheme)),
      handle: (scheme, handler) => void handled.set(scheme, handler),
    };
    const bytes = new TextEncoder().encode("a cover");
    const name = createHash("sha256").update(bytes).digest("hex");
    mkdirSync(join(profile, "covers"), { recursive: true });
    writeFileSync(join(profile, "covers", name), bytes);
    mkdirSync(join(profile, "plugins", "shelf", "dist"), { recursive: true });
    writeFileSync(join(profile, "plugins", "shelf", "package.json"), JSON.stringify({ type: "module", "x-plugin": { web: "dist/web.js" } }));
    writeFileSync(join(profile, "plugins", "shelf", "dist", "web.js"), "export default {};");
    const with_files = define_app({ ...sample_app_options, synced_files: { folder: "covers", referenced: () => [] } });

    run_desktop(with_files, fake.electron, { main_dir, argv: [], env: {}, cwd: profile, ...fake_daemon() });
    await until(() => handled.size > 0 && fake.handlers.size > 0);
    const served = await handled.get("x-sample-file")!(new Request(`x-sample-file://${name}`));
    const missing = await handled.get("x-sample-file")!(new Request(`x-sample-file://${"0".repeat(64)}`));
    const index = await fake.handlers.get("x_sample_desktop:read_plugin_file")!(from_page(), "index.json");
    const entry = await fake.handlers.get("x_sample_desktop:read_plugin_file")!(from_page(), "shelf/dist/web.js");

    expect(schemes).toEqual(["x-sample-file"]);
    expect(served.status).toBe(200);
    expect(await served.text()).toBe("a cover");
    expect(missing.status).toBe(404);
    expect(index).toEqual({ ok: true, result: JSON.stringify({ entries: ["shelf/dist/web.js"], problems: [] }) });
    expect(entry).toEqual({ ok: true, result: "export default {};" });
  });

  it("hands the app's own link schemes to the apps installed for them", async () => {
    const fake = fake_electron();

    run(fake, fake_daemon(), { external_schemes: ["stremio:"] });
    await until(() => FakeWindow.made.length > 0);
    const open_handler = FakeWindow.made[0]!.webContents.setWindowOpenHandler.mock.calls[0]![0] as (details: { url: string }) => unknown;
    open_handler({ url: "stremio:///detail/movie/tt0111161" });
    open_handler({ url: "steam://run/440" });

    expect(fake.electron.shell.openExternal).toHaveBeenCalledWith("stremio:///detail/movie/tt0111161");
    expect(fake.electron.shell.openExternal).not.toHaveBeenCalledWith("steam://run/440");
  });

  it("runs no daemon as a portal, keeps its own settings in the profile, and sends the page's routes nowhere until a server is chosen", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();
    const portal_app = define_app({ ...sample_app_options, desktop: "portal" });

    run_desktop(portal_app, fake.electron, { main_dir, argv: [], env: {}, cwd: profile, ...daemon });
    await until(() => FakeWindow.made.length > 0 && fake.handlers.size > 0);
    await fake.handlers.get("x_sample_desktop:set_desktop_setting")!(from_page(), "show_tray_icon", false);
    const settings = await fake.handlers.get("x_sample_desktop:get_desktop_settings")!(from_page());
    const fetched = await fake.handlers.get("x_sample_fetch:http_fetch")!(from_page(), { url: "file:///app/api/runs", method: "GET", headers: [] });

    expect(daemon.start_daemon).not.toHaveBeenCalled();
    expect(daemon.calls).toEqual([]);
    expect(settings).toMatchObject({ ok: true, result: { show_tray_icon: false } });
    expect(JSON.parse(readFileSync(join(profile, "desktop.json"), "utf8"))).toMatchObject({ show_tray_icon: false });
    expect(daemon.set_autostart).not.toHaveBeenCalled();
    expect(fetched).toMatchObject({ ok: false });
  });

  it("sends the page's requests to the app's outside sites from the main process, their own headers set, and streams the answer", async () => {
    const fake = fake_electron();
    const sent: Request[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      sent.push(new Request(url, init));
      return new Response("video bytes", { status: 206, headers: { "content-type": "video/mp4" } });
    }));
    const outside_app = define_app({ ...sample_app_options, outside: { hosts: ["*.example.org"], headers: { origin: "https://www.example.org" } } });

    try {
      run_desktop(outside_app, fake.electron, { main_dir, argv: [], env: {}, cwd: profile, ...fake_daemon() });
      await until(() => FakeWindow.made.length > 0 && fake.handlers.has("x_sample_outside:outside_stream"));
      const head = await fake.handlers.get("x_sample_outside:outside_stream")!(from_page(), { stream_id: "s1", url: "https://media.example.org/clip", method: "GET", headers: [["origin", "file://"]] });
      const refused = await fake.handlers.get("x_sample_outside:outside_stream")!(from_page(), { stream_id: "s2", url: "https://elsewhere.net/", method: "GET", headers: [] });
      await until(() => FakeWindow.made[0]!.webContents.send.mock.calls.some(([, message]) => (message as { payload?: { done?: boolean } }).payload?.done === true));

      expect(head).toMatchObject({ ok: true, result: { status: 206, headers: [["content-type", "video/mp4"]] } });
      expect(refused).toMatchObject({ ok: false });
      expect(sent.map((request) => request.headers.get("origin"))).toEqual(["https://www.example.org"]);
      const chunks = FakeWindow.made[0]!.webContents.send.mock.calls.map(([, message]) => message as { name: string; payload: { bytes?: Uint8Array } }).filter((message) => message.name === "outside_chunk");
      expect(new TextDecoder().decode(chunks.find((chunk) => chunk.payload.bytes)!.payload.bytes)).toBe("video bytes");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("registers the file scheme for every app, whose added plugins travel as synced files", async () => {
    const fake = fake_electron();
    const schemes: string[] = [];
    fake.electron.protocol = { registerSchemesAsPrivileged: (list) => void schemes.push(...list.map((each) => each.scheme)), handle: vi.fn() };

    run(fake, fake_daemon());
    await until(() => fake.handlers.size > 0);

    expect(schemes).toEqual(["x-sample-file"]);
  });

  it("saves a desktop setting on the daemon and takes the login entry away once it no longer runs in the background", async () => {
    const fake = fake_electron();
    const settings = { keep_running_in_background: true, start_at_login: true };
    const daemon = fake_daemon(settings);
    run(fake, daemon);
    await until(() => fake.handlers.size > 0);

    settings.keep_running_in_background = false;
    await fake.handlers.get("x_sample_desktop:set_desktop_setting")!(from_page(), "keep_running_in_background", false);

    expect(daemon.calls).toContainEqual({ path: expect.stringContaining("daemon/set_desktop_setting"), args: ["keep_running_in_background", false] });
    expect(daemon.set_autostart).toHaveBeenLastCalledWith(expect.anything(), false);
  });

  it("starts in the tray at login once told to, and only while it has a tray", async () => {
    const fake = fake_electron();
    const settings = { show_tray_icon: true, keep_running_in_background: true, start_at_login: true, start_in_tray: true };
    const daemon = fake_daemon(settings);
    run(fake, daemon);
    await until(() => daemon.set_autostart.mock.calls.length > 0);
    expect(daemon.set_autostart).toHaveBeenLastCalledWith(expect.objectContaining({ command: expect.arrayContaining(["--hidden"]) }), true);

    settings.show_tray_icon = false;
    await fake.handlers.get("x_sample_desktop:set_desktop_setting")!(from_page(), "show_tray_icon", false);
    expect(daemon.set_autostart).toHaveBeenLastCalledWith(expect.objectContaining({ command: expect.arrayContaining(["--daemon"]) }), true);
  });

  it("keeps a tray with the app's own rows above Show and Quit, and stays in it when the last window closes", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true });
    run(fake, daemon, { tray: async () => ({ tooltip: "X-Sample · 1 note", rows: [{ kind: "item", label: "1 note", run: () => undefined }] }) });
    await until(() => (FakeTray.made[0]?.menu.length ?? 0) > 0);

    fake.listeners.get("window-all-closed")!();

    expect(FakeTray.made[0]!.tooltip).toBe("X-Sample · 1 note");
    expect(FakeTray.made[0]!.menu.map((row) => row.label)).toEqual(["1 note", undefined, "Show X-Sample", "Quit", "Quit completely"]);
    expect(fake.quit).not.toHaveBeenCalled();
  });

  it("puts the app's count on its icon, again after a write, and takes it off with its switch", async () => {
    const database_path = join(profile, "dev-data", "sample.db");
    const daemon = await start_daemon(sample_app_with_count, { database_path, socket_path: daemon_socket_path({ app: "x-sample", data_file: database_path }), on_stopped: () => undefined, default_peer_port: 0 });
    quitters.push(() => void daemon?.shut_down());
    const fake = fake_electron();
    const shown: number[] = [];
    fake.electron.app.setBadgeCount = (count) => shown.push(count) > 0;
    const settings: Record<string, boolean> = { show_tray_icon: false, keep_running_in_background: true, start_at_login: true, show_icon_count: true };
    run_desktop(sample_app_with_count, fake.electron, { main_dir, argv: [], cwd: profile, ...fake_daemon(settings), env: { X_SAMPLE_USER_DATA: "dev-data" } });
    await until(() => shown.length > 0);
    await fake.handlers.get("x_sample:add_note")!(from_page(), "One to count");
    await until(() => shown.at(-1) === 1);
    expect(shown).toEqual([0, 1]);

    settings.show_icon_count = false;
    await fake.handlers.get("x_sample_desktop:set_desktop_setting")!(from_page(), "show_icon_count", false);
    await until(() => shown.length > 2);
    expect(shown).toEqual([0, 1, 0]);
  });

  it("takes the count off once another server is chosen, though that one does not answer", async () => {
    const own_profile = join(profile, "dev-data");
    const database_path = join(own_profile, "sample.db");
    const daemon = await start_daemon(sample_app_with_count, { database_path, socket_path: daemon_socket_path({ app: "x-sample", data_file: database_path }), on_stopped: () => undefined, default_peer_port: 0 });
    quitters.push(() => void daemon?.shut_down());
    const unanswering = { id: "away", name: "Away", address: `http://127.0.0.1:${await free_port()}`, user: "", token: "sample" };
    connection_file_storage(join(own_profile, "connections.json")).write({ current: "local", remotes: [unanswering] });
    const fake = fake_electron();
    const shown: number[] = [];
    fake.electron.app.setBadgeCount = (count) => shown.push(count) > 0;
    run_desktop(sample_app_with_count, fake.electron, { main_dir, argv: [], cwd: profile, ...fake_daemon({ show_tray_icon: false, keep_running_in_background: true, start_at_login: true, show_icon_count: true }), env: { X_SAMPLE_USER_DATA: "dev-data" } });
    await until(() => shown.length > 0);
    await fake.handlers.get("x_sample:add_note")!(from_page(), "One to count");
    await until(() => shown.at(-1) === 1);

    await fake.handlers.get("x_sample_connections:choose_connection")!(from_page(), "away");
    await until(() => shown.at(-1) === 0);
    expect(shown).toEqual([0, 1, 0]);

    await fake.handlers.get("x_sample_connections:choose_connection")!(from_page(), "local");
    await until(() => shown.at(-1) === 1);
    expect(shown).toEqual([0, 1, 0, 1]);
  });

  it("tells every window of a write a tray row makes, but not of a read", async () => {
    const database_path = join(profile, "dev-data", "sample.db");
    const daemon = await start_daemon(sample_app, { database_path, socket_path: daemon_socket_path({ app: "x-sample", data_file: database_path }), on_stopped: () => undefined, default_peer_port: 0 });
    quitters.push(() => void daemon?.shut_down());
    const fake = fake_electron();
    let tools: TrayTools | null = null;
    run(fake, fake_daemon({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true }), { env: { X_SAMPLE_USER_DATA: "dev-data" }, tray: async (given) => ((tools = given), { rows: [] }) });
    await until(() => tools !== null && FakeWindow.made.length > 0);
    const changed = () => FakeWindow.made.flatMap((window) => window.webContents.send.mock.calls).filter(([, message]) => (message as { name: string }).name === "changed");
    // Connecting to the daemon tells the windows once, since they may have missed changes.
    await until(() => changed().length > 0);
    const before = changed().length;

    await tools!.call("list_notes");
    expect(changed()).toHaveLength(before);
    await tools!.call("add_note", ["From the tray"]);

    expect(await tools!.call("list_notes")).toEqual([expect.objectContaining({ title: "From the tray" })]);
    expect(changed().length).toBeGreaterThan(before);
  });

  it("quits when the last window closes without a tray, and starts hidden only when there is one", async () => {
    const fake = fake_electron();
    run(fake, fake_daemon(), { argv: ["--hidden"] });
    await until(() => FakeWindow.made.length > 0);

    fake.listeners.get("window-all-closed")!();

    expect(FakeTray.made).toHaveLength(0);
    expect(fake.quit).toHaveBeenCalled();

    const tray_fake = fake_electron();
    run(tray_fake, fake_daemon({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true }), { argv: ["--hidden"] });
    await until(() => FakeTray.made.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(FakeWindow.made).toHaveLength(0);
  });

  it("opens the window on the page a link names, once the page has loaded", async () => {
    const fake = fake_electron();
    run(fake, fake_daemon(), { argv: ["x-sample://note/note-1"], route_of_link: (link) => route_of_link("x-sample", link) });
    await until(() => FakeWindow.made[0]?.webContents.once.mock.calls.length === 1);

    FakeWindow.made[0]!.webContents.once.mock.calls[0]![1]();

    expect(FakeWindow.made[0]!.webContents.send).toHaveBeenCalledWith(sample_app.bridges.events.channel, { name: "app_event", payload: { event: "open", data: "#/note/note-1" } });
  });

  it("takes Electron's own Tray and nativeImage, and a dev profile given as an absolute path", async () => {
    const fake = fake_electron();
    const own_profile = join(profile, "absolute-dev");
    run(fake, fake_daemon({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true }), { env: { X_SAMPLE_USER_DATA: own_profile } });
    await until(() => FakeTray.made.length > 0);

    expect(strict_tray_parts.Tray).toBe(StrictTray);
    expect(fake.electron.app.getPath("userData")).toBe(own_profile);
  });

  it("sizes the first window from the screen, tells the daemon while it is in front, and keeps a dev run off the declarations", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();
    run(fake, daemon, { env: { X_SAMPLE_USER_DATA: "dev-data" }, default_size: (area) => ({ width: area.width / 2, height: area.height / 2 }) });
    await until(() => FakeWindow.made.length > 0);

    const focus = FakeWindow.made[0]!.on.mock.calls.find(([event]) => event === "focus")![1] as () => void;
    focus();
    await until(() => daemon.calls.some((each) => each.path.endsWith("daemon/set_window_in_front")));

    expect(FakeWindow.made[0]!.options).toMatchObject({ width: 960, height: 540 });
    expect(daemon.calls).toContainEqual({ path: expect.stringContaining("daemon/set_window_in_front"), args: [true] });
    expect(daemon.start_daemon).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ X_SAMPLE_DECLARED_FILE: "", X_SAMPLE_ICON: join(main_dir, "../../resources/icon.png") }) }));
  });

  it("shows the icon its build drew beside the window's code, in the tray and to the daemon", async () => {
    const drawn = join(main_dir, "icon.png");
    mkdirSync(main_dir, { recursive: true });
    writeFileSync(drawn, "");
    const fake = fake_electron();
    const read_image = vi.spyOn(fake.electron.nativeImage!, "createFromPath");
    const daemon = fake_daemon({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true });
    run(fake, daemon, { env: { X_SAMPLE_USER_DATA: "dev-data" } });
    await until(() => FakeTray.made.length > 0);

    expect(daemon.start_daemon).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ X_SAMPLE_ICON: drawn }) }));
    expect(read_image).toHaveBeenCalledWith(drawn);
  });

  it("passes the page's MCP endpoint calls to the daemon only for an app that serves one", async () => {
    const fake = fake_electron();
    run_desktop(sample_app_with_mcp, fake.electron, { main_dir, argv: [], env: {}, cwd: profile, ...(({ calls: _calls, ...rest }) => rest)(fake_daemon()) });
    await until(() => fake.handlers.size > 0);
    const plain = fake_electron();
    run(plain, fake_daemon());
    await until(() => plain.handlers.size > 0);

    expect(fake.handlers.has("x_sample_local_mcp:get_local_mcp_settings")).toBe(true);
    expect(plain.handlers.has("x_sample_local_mcp:get_local_mcp_settings")).toBe(false);
  });

  it("quits completely, stopping the daemon too", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();
    run(fake, daemon);
    await until(() => fake.handlers.size > 0);

    await fake.handlers.get("x_sample_desktop:quit_completely")!(from_page());

    expect(daemon.calls.some((each) => each.path.endsWith("daemon/stop_daemon"))).toBe(true);
    expect(fake.quit).toHaveBeenCalled();
  });

  it("replaces another build's daemon on opening, tells the page how long the computer was idle and saves a file where asked", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-save-"));
    const show_save = vi.fn(async (_options: unknown) => ({ canceled: false, filePath: join(folder, "week.csv") }));
    fake.electron.dialog.showSaveDialog = show_save;
    fake.electron.powerMonitor = { getSystemIdleTime: () => 42 };
    run(fake, daemon);
    await until(() => fake.handlers.size > 0);

    expect(daemon.start_daemon.mock.calls[0]).toEqual([expect.objectContaining({ replace_other_build: true })]);
    expect(await fake.handlers.get("x_sample_desktop:get_idle_seconds")!(from_page())).toEqual({ ok: true, result: 42 });
    expect(await fake.handlers.get("x_sample_desktop:save_text_file")!(from_page(), "week.csv", "a,b")).toEqual({ ok: true, result: true });
    expect(show_save.mock.calls[0]![0]).toEqual({ defaultPath: join(profile, "week.csv"), filters: [{ name: "CSV", extensions: ["csv"] }] });
    expect(readFileSync(join(folder, "week.csv"), "utf8")).toBe("a,b");
    rmSync(folder, { recursive: true, force: true });
  });

  it("shows this computer's database and backups folder in the file manager, and gives their paths", async () => {
    const fake = fake_electron();
    const shell = fake.electron.shell as unknown as { showItemInFolder: ReturnType<typeof vi.fn>; openPath: ReturnType<typeof vi.fn> };
    shell.showItemInFolder = vi.fn();
    shell.openPath = vi.fn(async () => "");
    run(fake, fake_daemon());
    await until(() => fake.handlers.size > 0);

    expect(await fake.handlers.get("x_sample_desktop:get_data_paths")!(from_page())).toEqual({ ok: true, result: { database: join(profile, "sample.db"), backups: join(profile, "backups") } });
    await fake.handlers.get("x_sample_desktop:show_data_path")!(from_page(), "database");
    await fake.handlers.get("x_sample_desktop:show_data_path")!(from_page(), "backups");
    expect(shell.showItemInFolder).toHaveBeenCalledWith(join(profile, "sample.db"));
    expect(shell.openPath).toHaveBeenCalledWith(join(profile, "backups"));
  });

  it("sets the window's own theme to the page's", async () => {
    const fake = fake_electron();
    run(fake, fake_daemon());
    await until(() => fake.handlers.size > 0);

    await fake.handlers.get("x_sample_desktop:set_window_theme")!(from_page(), "dark");
    expect(fake.electron.nativeTheme.themeSource).toBe("dark");
  });

  it("keeps the theme set last when an earlier write is slow", async () => {
    const theme_file = join(profile, "window_theme.json");
    const fake = fake_electron();
    run(fake, fake_daemon());
    await until(() => fake.handlers.size > 0);
    const set_window_theme = fake.handlers.get("x_sample_desktop:set_window_theme")!;
    let let_go = (): void => undefined;
    const held = new Promise<void>((resolve) => { let_go = resolve; });
    vi.mocked(writeFile).mockImplementationOnce(async (file, data) => {
      await held;
      writeFileSync(file as string, data as string);
    });

    const dark = set_window_theme(from_page(), "dark");
    const light = set_window_theme(from_page(), "light");
    await new Promise((resolve) => setTimeout(resolve, 50));
    let_go();
    await Promise.all([dark, light]);

    expect(JSON.parse(readFileSync(theme_file, "utf8"))).toBe("light");
  });

  it("opens the next window in the theme the last one showed, and in the computer's when that cannot be read", async () => {
    const theme_file = join(profile, "window_theme.json");
    const first = fake_electron();
    run(first, fake_daemon());
    await until(() => first.handlers.size > 0);
    await first.handlers.get("x_sample_desktop:set_window_theme")!(from_page(), "dark");
    await first.handlers.get("x_sample_desktop:set_window_theme")!(from_page(), "sepia");

    const second = fake_electron();
    run(second, fake_daemon());
    await until(() => second.handlers.size > 0);
    expect(second.electron.nativeTheme.themeSource).toBe("dark");

    writeFileSync(theme_file, "{");
    const third = fake_electron();
    run(third, fake_daemon());
    await until(() => third.handlers.size > 0);
    expect(third.electron.nativeTheme.themeSource).toBeUndefined();
  });

  it("answers no save when the dialog is cancelled or missing, and no idle time without a power monitor", async () => {
    const fake = fake_electron();
    run(fake, fake_daemon());
    await until(() => fake.handlers.size > 0);

    expect(await fake.handlers.get("x_sample_desktop:get_idle_seconds")!(from_page())).toEqual({ ok: true, result: 0 });
    expect(await fake.handlers.get("x_sample_desktop:save_text_file")!(from_page(), "a.txt", "")).toMatchObject({ ok: false });
    fake.electron.dialog.showSaveDialog = async () => ({ canceled: true });
    expect(await fake.handlers.get("x_sample_desktop:save_text_file")!(from_page(), "a.txt", "")).toEqual({ ok: true, result: false });
  });

  it("keeps a Flatpak's profile in the config folder the other builds use", async () => {
    const fake = fake_electron();
    run(fake, fake_daemon(), { env: { FLATPAK_ID: "org.example.Sample" } });
    await until(() => fake.handlers.size > 0);

    expect(fake.electron.app.getPath("userData")).toBe(join(homedir(), ".config", sample_app.id));
  });

  it("names a Flatpak's desktop file before the app is ready, with the user's profile or its own, and no other build's", () => {
    const named_with = (env: Record<string, string>): string[] => {
      const fake = fake_electron();
      const calls: string[] = [];
      fake.electron.app.setDesktopName = (name) => void calls.push(name);
      fake.electron.app.whenReady = async () => void calls.push("ready");
      run(fake, fake_daemon(), { env });
      return calls;
    };

    expect(named_with({ FLATPAK_ID: "org.example.Sample" })).toEqual(["org.example.Sample.desktop", "ready"]);
    expect(named_with({ FLATPAK_ID: "org.example.Sample", X_SAMPLE_USER_DATA: "dev-data" })).toEqual(["org.example.Sample.desktop", "ready"]);
    expect(named_with({})).toEqual(["ready"]);
  });

  it("brings the window forward on a second launch, but not on one that only starts the daemon", async () => {
    const fake = fake_electron();
    run(fake, fake_daemon());
    await until(() => FakeWindow.made.length > 0);
    const window = FakeWindow.made[0]!;
    const focused = window.focused;

    fake.listeners.get("second-instance")!({}, ["x-sample", "--daemon"]);
    expect(window.focused).toBe(focused);

    fake.listeners.get("second-instance")!({}, ["x-sample"]);
    expect(window.focused).toBe(focused + 1);
  });

  it("quits with the last window, leaving the daemon running", () => {
    const fake = fake_electron();
    run(fake, fake_daemon());

    fake.listeners.get("window-all-closed")!();

    expect(fake.quit).toHaveBeenCalled();
  });

  it("keeps the window open when the daemon would not start, saying why on the screen it shows instead", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();
    daemon.start_daemon.mockRejectedValue(new Error("no socket"));

    run(fake, daemon);
    await until(() => fake.handlers.size > 0);
    const status = (await fake.handlers.get("x_sample_desktop:get_daemon_status")!(from_page())) as { result: { kind: string; answering: boolean; error: string } };

    expect(status.result).toMatchObject({ kind: "local", answering: false, error: expect.stringContaining("no socket") });
    expect(fake.exit).not.toHaveBeenCalled();
    expect(fake.error_box).not.toHaveBeenCalled();
  });

  it("says why it could not start when the daemon would not and no window opens", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();
    daemon.start_daemon.mockRejectedValue(new Error("no socket"));

    run(fake, daemon, { argv: ["--hidden"] });
    await until(() => fake.exit.mock.calls.length > 0);

    expect(fake.error_box).toHaveBeenCalledWith("X-Sample could not start", expect.stringContaining("no socket"));
    expect(fake.exit).toHaveBeenCalledWith(1);
  });

  it("starts only the daemon when the login entry runs it", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();

    run(fake, daemon, { argv: ["electron", ".", "--daemon"] });
    await until(() => fake.exit.mock.calls.length > 0);

    expect(daemon.start_daemon).toHaveBeenCalledOnce();
    expect(fake.exit).toHaveBeenCalledWith(0);
    expect(FakeWindow.made).toEqual([]);
  });

  it("ends with an error when the login entry's daemon would not start", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();
    daemon.start_daemon.mockRejectedValue(new Error("no socket"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    run(fake, daemon, { argv: ["--daemon"] });
    await until(() => fake.exit.mock.calls.length > 0);

    expect(fake.exit).toHaveBeenCalledWith(1);
  });

  it("keeps a dev run's data in its own folder and never writes the login entry", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();

    run(fake, daemon, { env: { X_SAMPLE_USER_DATA: "dev-data" } });
    await until(() => FakeWindow.made.length > 0);

    expect(daemon.start_daemon).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ X_SAMPLE_DB: join(profile, "dev-data", "sample.db") }), log_file: join(profile, "dev-data", "daemon.log") }));
    expect(daemon.set_autostart).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Preload
// ============================================================================

describe("app preload", () => {
  it("puts every bridge and the events on the page's window under the app's names", () => {
    const exposed: string[] = [];

    run_preload(sample_app, { contextBridge: { exposeInMainWorld: (name) => void exposed.push(name) }, ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() } });

    expect(exposed).toEqual(["x_sample", "x_sample_device", "x_sample_backups", "x_sample_certificates", "x_sample_peer_listening", "x_sample_desktop", "x_sample_connections", "x_sample_host", "x_sample_fetch", "x_sample_plugin_installs", "x_sample_events"]);
  });

  it("puts the outside sites' bridge on the window only for an app naming some", () => {
    const exposed: string[] = [];

    run_preload(define_app({ ...sample_app_options, outside: { hosts: ["example.org"] } }), { contextBridge: { exposeInMainWorld: (name) => void exposed.push(name) }, ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() } });

    expect(exposed).toContain("x_sample_outside");
  });
});

// ============================================================================
// Host tables, notices and other devices
// ============================================================================

describe("app desktop window with host tables", { timeout: 30_000 }, () => {
  const run_with_tables = (fake: Fake, daemon: ReturnType<typeof fake_daemon>, options: Partial<DesktopOptions> = {}) =>
    run_desktop(sample_app_with_tables, fake.electron, { main_dir, argv: [], env: {}, cwd: profile, start_daemon: daemon.start_daemon, call_daemon: daemon.call_daemon, set_autostart: daemon.set_autostart, ...options });

  it("passes each host table, who may connect and what the daemon lets it reach to this computer's daemon", async () => {
    const database_path = join(profile, "dev-data", "sample.db");
    const daemon = await start_daemon(sample_app_with_tables, { database_path, socket_path: daemon_socket_path({ app: "x-sample", data_file: database_path }), on_stopped: () => undefined, default_peer_port: 0, services: () => ({ stop: () => undefined, ...sample_table_services() }) });
    quitters.push(() => void daemon?.shut_down());
    const fake = fake_electron();
    const socket = fake_daemon();
    run_with_tables(fake, socket, { env: { X_SAMPLE_USER_DATA: "dev-data" } });
    await until(() => fake.handlers.size > 0);

    expect(await fake.handlers.get("x_sample_files:add_file")!(from_page(), "a.txt")).toMatchObject({ ok: true });
    expect(await fake.handlers.get("x_sample_files:list_files")!(from_page())).toEqual({ ok: true, result: ["a.txt"] });
    expect(await fake.handlers.get("x_sample_host:get_host_abilities")!(from_page())).toEqual({ ok: true, result: { admin: true, tables: ["files", "jobs", "status", "keys", "plugin_installs"] } });
    // The tables kept to this computer and who may connect always go to its own daemon over the socket.
    await fake.handlers.get("x_sample_keys:get_key")!(from_page());
    await fake.handlers.get("x_sample_remote:get_remote_access")!(from_page());
    expect(socket.calls.map((each) => each.path)).toEqual(expect.arrayContaining(["/api/keys/get_key", "/api/remote/get_remote_access"]));
  });

  it("lets a tray row reach a host table by its name", async () => {
    const database_path = join(profile, "dev-data", "sample.db");
    const daemon = await start_daemon(sample_app_with_tables, { database_path, socket_path: daemon_socket_path({ app: "x-sample", data_file: database_path }), on_stopped: () => undefined, default_peer_port: 0, services: () => ({ stop: () => undefined, ...sample_table_services() }) });
    quitters.push(() => void daemon?.shut_down());
    const fake = fake_electron();
    let tools: TrayTools | null = null;
    run_with_tables(fake, fake_daemon({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true }), { env: { X_SAMPLE_USER_DATA: "dev-data" }, tray: async (given) => ((tools = given), { rows: [] }) });
    await until(() => tools !== null);

    await tools!.call("files/add_file", ["From the tray"]);
    expect(await tools!.call("files/list_files")).toEqual(["From the tray"]);
  });

  it("picks a folder in the system's dialog, and hands the daemon the app's own environment", async () => {
    const fake = fake_electron();
    const show = vi.fn(async () => ({ canceled: false, filePaths: ["/home/me/code"] }));
    (fake.electron.dialog as { showOpenDialog?: unknown }).showOpenDialog = show;
    const daemon = fake_daemon();
    run_with_tables(fake, daemon, { daemon_env: ({ is_own_profile, path }): Record<string, string> => (is_own_profile ? {} : { X_SAMPLE_STAGES: join(path, "stages") }), env: { X_SAMPLE_USER_DATA: "dev-data" } });
    await until(() => fake.handlers.size > 0);

    expect(await fake.handlers.get("x_sample_desktop:pick_folder")!(from_page(), "/home/me")).toEqual({ ok: true, result: "/home/me/code" });
    expect(show).toHaveBeenCalledWith({ properties: ["openDirectory"], defaultPath: "/home/me" });
    expect(daemon.start_daemon).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ X_SAMPLE_STAGES: join(profile, "dev-data", "stages") }) }));
  });

  it("picks a file to open and a path to save to, and shows a file in its folder", async () => {
    const fake = fake_electron();
    const open = vi.fn(async () => ({ canceled: false, filePaths: ["/home/me/gmbrc"] }));
    const save = vi.fn(async () => ({ canceled: false, filePath: "/home/me/Music/Jazz.m3u8" }));
    (fake.electron.dialog as { showOpenDialog?: unknown }).showOpenDialog = open;
    (fake.electron.dialog as { showSaveDialog?: unknown }).showSaveDialog = save;
    const shell = fake.electron.shell as unknown as { showItemInFolder: ReturnType<typeof vi.fn> };
    shell.showItemInFolder = vi.fn();
    run_with_tables(fake, fake_daemon(), { env: { X_SAMPLE_USER_DATA: "dev-data" } });
    await until(() => fake.handlers.size > 0);
    const kinds = [{ name: "Playlists", extensions: ["m3u8", "pls"] }];

    expect(await fake.handlers.get("x_sample_desktop:pick_file")!(from_page(), { title: "Import a playlist", current: "/home/me", kinds })).toEqual({ ok: true, result: "/home/me/gmbrc" });
    expect(open).toHaveBeenCalledWith({ properties: ["openFile"], title: "Import a playlist", defaultPath: "/home/me", filters: kinds });
    expect(await fake.handlers.get("x_sample_desktop:pick_save_path")!(from_page(), "Jazz.m3u8", { folder: "music", kinds })).toEqual({ ok: true, result: "/home/me/Music/Jazz.m3u8" });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ filters: kinds }));
    save.mockResolvedValueOnce({ canceled: true } as never);
    expect(await fake.handlers.get("x_sample_desktop:pick_save_path")!(from_page(), "Jazz.m3u8")).toEqual({ ok: true, result: null });
    await fake.handlers.get("x_sample_desktop:show_in_folder")!(from_page(), "/home/me/Music/a.flac");
    expect(shell.showItemInFolder).toHaveBeenCalledWith("/home/me/Music/a.flac");
  });

  it("shows the notices of a daemon on another computer by this computer's own switches, but leaves its own daemon's to it", async () => {
    // The other computer's daemon, letting this one connect as its admin.
    const other = mkdtempSync(join(tmpdir(), "x-libs-app-other-"));
    let notify: ((notice: { kind: string; title: string; body: string; key: string; url: string }) => void) | null = null;
    let withdraw: ((key: string) => void) | null = null;
    const remote_daemon = await start_daemon(sample_app_with_tables, { database_path: join(other, "sample.db"), socket_path: join(other, "daemon.sock"), on_stopped: () => undefined, default_peer_port: 0, web_folder: "/nonexistent", show_notice: () => undefined, withdraw_notice: () => undefined, services: (context) => ((notify = context.notify), (withdraw = context.withdraw), { stop: () => undefined }) });
    quitters.push(() => void remote_daemon?.shut_down().then(() => rmSync(other, { recursive: true, force: true })));
    const port = await free_port();
    await call_daemon(join(other, "daemon.sock"), "/api/remote/set_remote_password", ["a long enough password"]);
    await call_daemon(join(other, "daemon.sock"), "/api/remote/set_remote_access", [{ enabled: true, host: "127.0.0.1", port, certificate_file: "", key_file: "" }]);

    const fake = fake_electron();
    const shown: string[] = [];
    const withdrawn: string[] = [];
    run_with_tables(fake, fake_daemon({ show_tray_icon: false, keep_running_in_background: true, start_at_login: true, notify_done: true }), { show_notice: (notice) => void shown.push(notice.title), withdraw_notice: (key) => void withdrawn.push(key) });
    await until(() => fake.handlers.size > 0);
    // The other daemon serves its web UI with a certificate it made itself, which this test trusts by not checking it.
    const checking = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    quitters.push(() => void (checking === undefined ? delete process.env.NODE_TLS_REJECT_UNAUTHORIZED : (process.env.NODE_TLS_REJECT_UNAUTHORIZED = checking)));
    const added = (await fake.handlers.get("x_sample_connections:add_connection")!(from_page(), `https://127.0.0.1:${port}`, { name: "", password: "a long enough password" })) as { result: { connections: { id: string; kind: string }[] } };
    const id = added.result.connections.find((each) => each.kind === "remote")!.id;
    await fake.handlers.get("x_sample_connections:choose_connection")!(from_page(), id);

    for (let tries = 0; tries < 100 && shown.length === 0; tries++) {
      notify!({ kind: "done", title: "Job done", body: "", key: "job-1", url: "" });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(shown[0]).toBe("Job done");

    // Taken back there, it goes from this computer's screen too.
    for (let tries = 0; tries < 100 && withdrawn.length === 0; tries++) {
      withdraw!("job-1");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(withdrawn[0]).toBe("job-1");
  });
});

// ============================================================================
// Widgets
// ============================================================================

describe("app widgets on a desktop", () => {
  function run_widgets(argv: string[]) {
    const fake = fake_electron();
    const daemon = fake_daemon();
    const desktop = fake_widget_port();
    run_desktop(widget_app, fake.electron, { main_dir, argv, env: {}, cwd: profile, start_daemon: daemon.start_daemon, call_daemon: daemon.call_daemon, set_autostart: daemon.set_autostart, widget_port: desktop.port });
    return { fake, daemon, desktop };
  }

  it("offers its widgets, and started for them alone opens only the windows the desktop asks for", async () => {
    const { daemon, desktop } = run_widgets([widgets_argument]);
    await until(() => daemon.set_autostart.mock.calls.length > 0);

    expect(desktop.offered).toEqual([{ app_name: "X-Sample", widgets_offered: [today_widget] }]);
    expect(FakeWindow.made).toHaveLength(0);

    desktop.send({ widget_windows: [today_window({ role: "layer" })] });

    expect(FakeWindow.made[0]!.options).toMatchObject({ width: 300, height: 400, resizable: false, wpeNode: { shell: { role: "layer" } } });
    expect(FakeWindow.made[0]!.loadFile).toHaveBeenCalledWith(expect.any(String), { hash: "/widget/today?place=sidebar&size=fill" });
  });

  it("moves, hides, shows and closes a widget's window as the desktop says", async () => {
    const { desktop } = run_widgets([widgets_argument]);
    await until(() => desktop.offered.length > 0);

    desktop.send({ widget_windows: [today_window(null)] });
    expect(FakeWindow.made).toHaveLength(0);

    desktop.send({ widget_windows: [today_window({ place: 1 })] });
    const window = FakeWindow.made[0]!;
    const page_ready = window.once.mock.calls.find(([event]) => event === "ready-to-show")![1] as () => void;
    desktop.send({ widget_windows: [today_window(null)] });
    page_ready();
    expect(window.hide).toHaveBeenCalledOnce();
    expect(window.show).not.toHaveBeenCalled();

    desktop.send({ widget_windows: [{ ...today_window({ place: 2 }), height: 500 }] });
    expect(window.setSize).toHaveBeenCalledWith(300, 500);
    expect(window.setWpeNodeShell).toHaveBeenLastCalledWith({ place: 2 });
    expect(window.show).toHaveBeenCalledOnce();

    desktop.send({ widget_windows: [] });
    expect(window.close).toHaveBeenCalledOnce();
    expect(FakeWindow.made).toHaveLength(1);
  });

  it("opens its main window beside a widget's when the desktop asks for the app", async () => {
    const { desktop } = run_widgets([widgets_argument]);
    await until(() => desktop.offered.length > 0);
    desktop.send({ widget_windows: [today_window({ role: "layer" })] });

    desktop.send({ open_app: true });

    expect(FakeWindow.made).toHaveLength(2);
    expect(FakeWindow.made[1]!.options).toMatchObject({ width: 1100, height: 760 });
  });

  it("opens its main window as ever where no desktop asks for widgets", async () => {
    const fake = fake_electron();
    const daemon = fake_daemon();
    run_desktop(widget_app, fake.electron, { main_dir, argv: [widgets_argument], env: {}, cwd: profile, start_daemon: daemon.start_daemon, call_daemon: daemon.call_daemon, set_autostart: daemon.set_autostart, widget_port: null });
    await until(() => FakeWindow.made.length > 0);

    expect(FakeWindow.made).toHaveLength(1);
  });
});
