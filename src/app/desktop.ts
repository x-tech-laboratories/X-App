// The base app's desktop window: Electron's main process, which shows the app, keeps its login entry, and leaves the
// work to this computer's daemon or to a server chosen under Settings → Connections. The app hands in Electron, so this
// module builds without it.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, readFileSync, unwatchFile, watchFile } from "node:fs";
import { homedir, hostname } from "node:os";
import { writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { parentPort } from "node:worker_threads";

import { Notifier } from "../agent/desktop_notify.ts";
import { launch_command, set_autostart, type AutostartOptions } from "../autostart.ts";
import { backup_method_names } from "../backups.ts";
import { certificate_method_names } from "../certificate_protocol.ts";
import { local_mcp_method_names } from "../local_mcp_protocol.ts";
import { create_certificate_trust } from "../certificates.ts";
import { built_icon } from "../config/built_icon.ts";
import { connection_file_storage } from "../connection_file_storage.ts";
import { create_connections } from "../connections.ts";
import { create_daemon_link } from "../daemon_link.ts";
import { create_daemon_router, default_local_tables } from "../daemon_router.ts";
import { bring_to_front, first_argument, hold_single_instance, type AppLike, type FocusableWindowLike } from "../electron/app.ts";
import type { Implementation, IpcMainEventLike, IpcMainLike } from "../electron/bridge.ts";
import type { WindowLike } from "../electron/events.ts";
import { app_rows, create_app_tray, tray_groups, type AppTray, type TrayElectronLike, type TrayLike, type TrayRow } from "../electron/tray.ts";
import { create_window, is_app_page, type BrowserWindowOptionsLike, type NativeThemeLike, type ScreenLike, type ShellLike } from "../electron/window.ts";
import { call_daemon, daemon_log_path, daemon_socket_path, is_answering, start_daemon } from "../local_daemon.ts";
import { peer_listening_method_names, sync_device_method_names } from "../sync_protocol.ts";
import { is_theme } from "../web/theme.ts";
import type { App } from "./define.ts";
import { route_of_link } from "./links.ts";
import { remote_access_method_names } from "../remote_access_protocol.ts";
import { file_response, register_file_scheme, type ProtocolLike } from "../electron/file_protocol.ts";
import { create_main_fetch, create_main_stream_fetch, type FetchAnswer, type FetchRequest } from "../electron/fetch.ts";
import { with_site_headers } from "./outside_fetch.ts";
import { no_server_text, server_headers, server_url } from "./server_fetch.ts";
import { folder_file_store } from "../node_file_store.ts";
import { put_file } from "../sync_files.ts";
import { read_plugin_file } from "../plugin_folder.ts";
import { icon_count_setting, keep_icon_count } from "./icon_count.ts";
import { create_widget_windows, widgets_argument, type WidgetPortLike, type WidgetsWanted, type WidgetWindowLike } from "./widget_windows.ts";
import { file_scheme_of, host_ability_method_names, notice_event, read_desktop_settings, notice_is_on, notice_withdrawn_event, type AppNotice, type DaemonStatus, type DesktopMethods, type DesktopSettings } from "./protocol.ts";

// ── Electron's shapes ────────────────────────────────────────────────────────

type DesktopWindow = WidgetWindowLike &
  FocusableWindowLike &
  WindowLike & { webContents: { reload(): void; once(event: "did-finish-load", listener: () => void): unknown }; isFocused(): boolean; isVisible(): boolean };

// Only the parts of Electron the window uses.
export interface ElectronLike {
  app: AppLike & {
    isPackaged: boolean;
    getAppPath(): string;
    getPath(name: "userData" | "downloads" | "documents" | "music" | "videos" | "pictures" | "home"): string;
    setPath(name: "userData", path: string): void;
    whenReady(): Promise<unknown>;
    on(event: "will-quit" | "window-all-closed", listener: () => void): unknown;
    exit(code?: number): void;
    // Puts a count on the app's icon in docks and taskbars that draw one.
    setBadgeCount?(count: number): boolean;
    // Names the desktop file the app is installed with, which docks find its icon by.
    setDesktopName?(name: string): void;
  };
  BrowserWindow: (new (options: BrowserWindowOptionsLike) => DesktopWindow) & { getAllWindows(): DesktopWindow[] };
  dialog: {
    showErrorBox(title: string, content: string): void;
    // For Save as; without it a save is refused.
    showSaveDialog?(options: SaveDialogOptionsLike): Promise<{ canceled: boolean; filePath?: string }>;
    // For picking a folder or a file; without it a pick is refused.
    showOpenDialog?(options: { properties: ("openDirectory" | "openFile")[]; defaultPath?: string; title?: string; filters?: { name: string; extensions: string[] }[] }): Promise<{ canceled: boolean; filePaths: string[] }>;
  };
  // For how long this computer has gone without input; 0 without it.
  powerMonitor?: { getSystemIdleTime(): number };
  ipcMain: IpcMainLike;
  // themeSource follows the page's theme, so the window's own parts, such as menus and scrollbars, match it.
  nativeTheme: NativeThemeLike & { themeSource?: "system" | "light" | "dark" };
  screen: ScreenLike & { getPrimaryDisplay(): { workAreaSize: { width: number; height: number } } };
  // showItemInFolder and openPath reveal the data and backups folders from Settings.
  shell: ShellLike & { showItemInFolder?(path: string): void; openPath?(path: string): Promise<string> };
  // Electron's Tray, Menu and nativeImage, for the tray icon; without them the app has none. Electron's Tray takes
  // only its own images, so the image is any the app's nativeImage makes.
  Tray?: new (image: never) => TrayLike;
  Menu?: TrayElectronLike<unknown>["Menu"];
  nativeImage?: { createFromPath(path: string): { resize(size: { width: number; height: number }): unknown } };
  // Electron's protocol, for showing the app's synced files from <app>-file://<name>; an app with synced files needs it.
  protocol?: ProtocolLike;
}

export interface SaveDialogOptionsLike {
  defaultPath: string;
  filters: { name: string; extensions: string[] }[];
  title?: string;
}

// The Save dialog's options for a file name: Downloads with that name, offering files of its kind.
export function save_dialog_options(file_name: string, downloads: string): SaveDialogOptionsLike {
  const extension = extname(file_name).slice(1);
  return { defaultPath: join(downloads, file_name), filters: extension ? [{ name: extension.toUpperCase(), extensions: [extension] }] : [] };
}

// What the app adds to its tray menu, above Show, Quit and Quit completely, worked out from its calls.
export interface TrayTools {
  // One of the app's calls on the daemon the window works on, or one of its host tables' as "<table>/<call>", such as
  // "devices/list_devices".
  call: (method: string, args?: unknown[]) => Promise<unknown>;
  // Brings the window forward on a page, such as "#/inbox".
  open: (route: string) => void;
}

export type AppTrayRows = (tools: TrayTools) => Promise<{ tooltip?: string; rows: TrayRow[] }>;

// ── Options ──────────────────────────────────────────────────────────────────

export interface DesktopOptions {
  // The built main process's folder, import.meta.dirname in the app's src/main/index.ts, which electron-vite builds
  // into out/main beside out/preload and out/renderer, with resources/ beside out/.
  main_dir: string;
  // The first window's size, or how to work it out from the screen's free area; the window keeps its size after.
  default_size?: { width: number; height: number } | ((work_area: { width: number; height: number }) => { width: number; height: number });
  min_size?: { width: number; height: number };
  // Link schemes the window hands to the apps installed for them, with their colon, such as "stremio:" or "steam:",
  // beside http and mailto.
  external_schemes?: string[];
  // The command line, environment and folder dev runs are relative to, which a test hands in.
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  // A test hands in its own; the real ones unless set.
  start_daemon?: typeof start_daemon;
  call_daemon?: typeof call_daemon;
  set_autostart?: (options: AutostartOptions, on: boolean) => void;
  // The app's own tray rows, such as a count waiting or pages to open.
  tray?: AppTrayRows;
  // The page a link opens, where the app maps its links its own way; the app's link_scheme as "#/<path>" unless set.
  route_of_link?: (link: string) => string | null;
  // More of the daemon's environment, such as a folder of its own for a dev run's profile, which is_own_profile says.
  daemon_env?: (profile: { path: string; is_own_profile: boolean }) => Record<string, string>;
  // Shows a notice on this computer's screen, and takes one back by its key; notify-send unless a test hands in its own.
  show_notice?: (notice: AppNotice) => void;
  withdraw_notice?: (key: string) => void;
  // The port to a desktop that runs this process in a worker of its own, such as X-DE; the worker's own unless a test hands in its own.
  widget_port?: WidgetPortLike | null;
}

// ── Desktop ──────────────────────────────────────────────────────────────────

export function run_desktop(app: App, electron: ElectronLike, options: DesktopOptions): void {
  const { BrowserWindow, dialog, ipcMain } = electron;
  const env = options.env ?? process.env;
  const argv = options.argv ?? process.argv;
  const prefix = app.env_prefix;
  const start = options.start_daemon ?? start_daemon;
  const call_socket = options.call_daemon ?? call_daemon;
  const write_autostart = options.set_autostart ?? set_autostart;
  // A portal runs no daemon and keeps no data: it works on a server chosen under Connections.
  const portal = app.desktop === "portal";

  // ── Profile ──────────────────────────────────────────────────────────

  // Dev runs set this so they never touch the installed app's data.
  const own_profile = env[`${prefix}_USER_DATA`];
  const is_own_profile = own_profile === undefined;
  if (!is_own_profile) electron.app.setPath("userData", resolve(options.cwd ?? process.cwd(), own_profile));
  // Flatpak moves the config folder into its sandbox; the Flatpak may write ~/.config/<id>, so it keeps the profile the other builds use.
  else if (env.FLATPAK_ID) electron.app.setPath("userData", join(homedir(), ".config", app.id));

  // A Flatpak's desktop file is named by the Flatpak's id, not by the app's name.
  if (env.FLATPAK_ID) electron.app.setDesktopName?.(`${env.FLATPAK_ID}.desktop`);

  const profile = electron.app.getPath("userData");
  const database_path = join(profile, app.database_file);

  // Any other profile gets a daemon, socket and log of its own, so a dev or test run never reaches the user's daemon.
  const socket_path = daemon_socket_path({ app: app.id, data_file: is_own_profile ? null : database_path });
  const log_file = is_own_profile ? daemon_log_path(app.id) : join(profile, "daemon.log");
  const drawn_icon = join(options.main_dir, built_icon);
  const icon_path = existsSync(drawn_icon) ? drawn_icon : join(options.main_dir, "../../resources/icon.png");

  // The command that starts this app again, which the login entry runs.
  const own_command = (args: string[]): string[] =>
    launch_command({ launcher: env[`${prefix}_LAUNCHER`] ?? null, is_packaged: electron.app.isPackaged, app_path: electron.app.getAppPath(), args });

  // Opening the app replaces a daemon another build left running, such as one from before an upgrade. Only opening does:
  // two windows of different builds that both replaced on reconnecting would stop each other's daemon in turn.
  // Settles once the daemon opening the app started answers; set by start_app, which opens the window without waiting for it.
  let daemon_ready: Promise<unknown> = Promise.resolve();
  // Why this computer's daemon could not start, shown on the screen a window draws without one.
  let daemon_failure = "";
  // The router follows the daemon's events once it first answered.
  let router_started = false;
  const start_router = (): void => {
    if (router_started) return;
    router_started = true;
    router.start();
  };

  function ensure_daemon(replace_other_build = false): Promise<unknown> {
    if (portal) return Promise.resolve("portal");
    // Only the user's own daemon reads what this computer's configuration declares, unless a run names a file itself.
    const declared = is_own_profile ? {} : { [`${prefix}_DECLARED_FILE`]: env[`${prefix}_DECLARED_FILE`] ?? "" };
    const own_env = options.daemon_env?.({ path: profile, is_own_profile }) ?? {};
    return start({ socket_path, script: join(options.main_dir, "daemon.js"), env: { [`${prefix}_DB`]: database_path, [`${prefix}_SOCKET`]: socket_path, [`${prefix}_ICON`]: icon_path, [`${prefix}_LOG`]: log_file, ...declared, ...own_env }, log_file, replace_other_build });
  }

  // Saves the text where the user picks, starting in Downloads; false when the dialog was cancelled.
  async function save_text_file(file_name: string, text: string): Promise<boolean> {
    if (!dialog.showSaveDialog) throw new Error("This desktop app cannot show a Save dialog.");
    const { canceled, filePath } = await dialog.showSaveDialog(save_dialog_options(file_name, electron.app.getPath("downloads")));
    if (canceled || !filePath) return false;
    await writeFile(filePath, text);
    return true;
  }

  // ── Connections ──────────────────────────────────────────────────────

  // Certificates the user trusted, read again whenever the daemon saves the list, so calls to a server honour them.
  const certificates_file = join(profile, "trusted-certificates.json");
  const trust_certificates = (): void => void create_certificate_trust({ file: certificates_file, use_in_node: true });
  trust_certificates();
  watchFile(certificates_file, { interval: 2000 }, trust_certificates);

  // This computer's daemon, and servers each signed in once with a token of this device's own.
  const connections = create_connections({ storage: connection_file_storage(join(profile, "connections.json")), offers_local: !portal, device_name: `${app.name} on ${hostname()}` });
  const link = create_daemon_link({ connections, socket_path, local_ready: () => daemon_ready });
  const windows = (): DesktopWindow[] => BrowserWindow.getAllWindows();
  // The app's own windows, without its widgets'.
  const main_windows = (): DesktopWindow[] => windows().filter((window) => !widget_windows.has(window));

  // A daemon elsewhere tells of its notices as events; this computer shows them by its own switches, as its own
  // daemon shows its own.
  const notifier = new Notifier({ app_name: app.name, icons: { app: icon_path }, on_error: (message) => console.error(`${app.id} notifications: ${message}`) });
  const show_notice = options.show_notice ?? ((notice: AppNotice) => void notifier.show({ title: notice.title, body: notice.body, key: notice.key, urgency: notice.urgency ?? "normal", ...(notice.url ? { url: notice.url } : {}), icon: "app" }));
  const withdraw_notice = options.withdraw_notice ?? ((key: string) => void notifier.dismiss({ key }));
  async function notice_from_elsewhere(data: string): Promise<void> {
    if (router.is_here()) return;
    const notice = JSON.parse(data) as AppNotice;
    if (notice_is_on(notice.kind, await get_desktop_settings())) show_notice(notice);
  }

  // Host tables kept to this computer stay with its own daemon, as does who may connect to it.
  const own_tables = Object.entries(app.host_tables).filter(([, table]) => table.network === "none").map(([name]) => name);

  // Calls and change events go to the chosen daemon; another daemon chosen reloads every window.
  const router = create_daemon_router({
    connections,
    link,
    ...(portal ? {} : {
      // The window opens while the daemon starts, so a call to it waits until it answers.
      call_local: async (path: string, args: unknown[], headers: Record<string, string>) => {
        await daemon_ready;
        return call_socket(socket_path, path, args, headers);
      },
      restart_local: () => ensure_daemon(),
    }),
    local_tables: portal ? [] : [...default_local_tables, "peer_listening", "remote", ...own_tables],
    is_read_only: app.is_read_only,
    on_change: (change) => {
      app.bridges.events.emit(windows(), "changed", change);
      void apply_window_settings().catch(() => undefined);
      refresh_counts();
    },
    on_sync_status: (status) => app.bridges.events.emit(windows(), "sync_status", status),
    // The app's own events, such as a reply as it is written, go to every window by name.
    on_event: (event, data) => {
      if (event === notice_event) void notice_from_elsewhere(data).catch(() => undefined);
      if (event === notice_withdrawn_event && !router.is_here()) withdraw_notice(JSON.parse(data) as string);
      app.bridges.events.emit(windows(), "app_event", { event, data: data === "" ? null : JSON.parse(data) });
    },
    on_switch: () => {
      // The other daemon's count is not this one's, even while this one does not answer.
      void icon_count?.start_over();
      for (const window of windows()) window.webContents.reload();
    },
  });
  const { call, forwarded, is_here } = router;

  // A file a server serves by GET under its /api/, such as a synced file or a plugin's web side, fetched with this
  // device's token; 404 while the window works on this computer.
  async function fetch_from_server(path: string): Promise<Response> {
    const daemon = connections.current();
    if (daemon?.kind !== "remote") return new Response(null, { status: 404 });
    const escaped = path.split("/").map((part) => encodeURIComponent(part)).join("/");
    return fetch(`${daemon.address.replace(/\/+$/, "")}/api/${escaped}`, { headers: { authorization: `Bearer ${daemon.token}` } }).catch(() => new Response(null, { status: 502 }));
  }

  // The app's synced files come from this computer's folder, or from the server the window works on.
  const synced_files = app.synced_files ? folder_file_store(join(profile, app.synced_files.folder)) : null;
  function file_answer(request: Request): Promise<Response> {
    return is_here() ? file_response(synced_files!, request.url) : fetch_from_server(`files/${new URL(request.url).hostname}`);
  }
  async function put_synced_file(base64: string): Promise<string> {
    if (!synced_files) throw new Error("This app has no synced files.");
    if (is_here()) return put_file(synced_files, Buffer.from(base64, "base64"));
    const daemon = connections.current();
    if (daemon?.kind !== "remote") throw new Error(no_server_text);
    const reply = await fetch(`${daemon.address.replace(/\/+$/, "")}/api/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: JSON.stringify({ base64 }),
    });
    if (!reply.ok) throw new Error((await reply.text()) || `Could not store file (${reply.status}).`);
    return ((await reply.json()) as { name: string }).name;
  }

  // The plugins' web files of the daemon the window works on: this computer's plugins folder, or the server's.
  async function read_plugin_web_file(path: string): Promise<string> {
    if (is_here()) return read_plugin_file(join(profile, "plugins"), path);
    const response = await fetch_from_server(`plugins/${path}`);
    return response.ok ? response.text() : "";
  }

  // Named before the app is ready, as Electron asks, so the page may load the files from it.
  if (synced_files && electron.protocol) register_file_scheme(electron.protocol, file_scheme_of(app.id));

  // This computer's own settings, always from its own daemon.
  // A portal keeps them in the profile itself, as it runs no daemon to keep them.
  const portal_settings_file = join(profile, "desktop.json");
  async function get_desktop_settings(): Promise<DesktopSettings> {
    if (!portal) return call("daemon/get_desktop_settings") as Promise<DesktopSettings>;
    return read_desktop_settings(existsSync(portal_settings_file) ? JSON.parse(readFileSync(portal_settings_file, "utf8")) : null, app.desktop_settings);
  }
  async function set_desktop_setting(key: string, value: unknown): Promise<void> {
    if (!portal) return void (await call("daemon/set_desktop_setting", [key, value]));
    await writeFile(portal_settings_file, JSON.stringify(read_desktop_settings({ ...(await get_desktop_settings()), [key]: value }, app.desktop_settings), null, 2));
  }

  // The page's request to its server's routes, sent to the server the window works on with this device's token.
  const main_fetch = create_main_fetch({
    get hosts() {
      const daemon = connections.current();
      return daemon?.kind === "remote" ? [new URL(daemon.address).host] : [];
    },
    allow_http: true,
  });
  function http_fetch(request: FetchRequest): Promise<FetchAnswer> {
    const daemon = connections.current();
    if (daemon?.kind !== "remote") throw new Error(no_server_text);
    return main_fetch({ ...request, url: server_url(daemon.address, request.url), headers: server_headers(request.headers, daemon.token) });
  }

  // The tray as its setting says, and, for the user's own profile only, the login entry; a dev run never writes it.
  async function apply_window_settings(): Promise<void> {
    const settings = await get_desktop_settings();
    tray?.set_shown(settings.show_tray_icon);
    icon_count?.set_shown(settings[icon_count_setting] === true);
    // A portal has no daemon to start at login.
    if (!is_own_profile || portal) return;
    write_autostart(
      { id: `${app.id}-daemon`, name: `${app.name} in the background`, comment: `Sync and backups for ${app.name}`, icon: icon_path, command: own_command([settings.start_in_tray && settings.show_tray_icon ? "--hidden" : "--daemon"]) },
      settings.start_at_login && settings.keep_running_in_background,
    );
  }

  // ── Window ───────────────────────────────────────────────────────────

  const page = {
    dev_url: electron.app.isPackaged ? undefined : env.ELECTRON_RENDERER_URL,
    file: join(options.main_dir, "../renderer/index.html"),
  };

  // The daemon's services keep quiet, such as about notifications, while a window is in front.
  function tell_in_front(): void {
    if (portal) return;
    const in_front = main_windows().some((each) => each.isFocused() && each.isVisible());
    void call("daemon/set_window_in_front", [in_front]).catch(() => undefined);
  }

  const shared_window = {
    ...page,
    title: app.name,
    icon: icon_path,
    // electron-vite emits an ESM preload as .mjs; loading .js here silently yields no bridge.
    preload: join(options.main_dir, "../preload/index.mjs"),
    native_theme: electron.nativeTheme,
    shell: electron.shell,
    ...(options.external_schemes ? { external_schemes: options.external_schemes } : {}),
  };

  // The page's theme as a window last showed it, so the next opens in it while its page still loads.
  const window_theme_file = join(profile, "window_theme.json");
  function restore_window_theme(): void {
    try {
      const saved: unknown = JSON.parse(readFileSync(window_theme_file, "utf8"));
      if (is_theme(saved)) electron.nativeTheme.themeSource = saved;
    } catch {
      // Without one, or with a broken one, the window follows the computer's theme until its page says.
    }
  }
  // One write after another, so the file ends on the theme set last.
  let window_theme_written: Promise<void> = Promise.resolve();
  async function set_window_theme(theme: unknown): Promise<void> {
    if (!is_theme(theme) || electron.nativeTheme.themeSource === theme) return;
    electron.nativeTheme.themeSource = theme;
    window_theme_written = window_theme_written.then(() => writeFile(window_theme_file, JSON.stringify(theme))).catch(() => undefined);
    await window_theme_written;
  }

  function open_window(): DesktopWindow {
    const size = options.default_size ?? { width: 1100, height: 760 };
    const window = create_window(BrowserWindow, {
      ...shared_window,
      default_size: typeof size === "function" ? size(electron.screen.getPrimaryDisplay().workAreaSize) : size,
      min_size: options.min_size ?? { width: 360, height: 480 },
      screen: electron.screen,
      state_file: join(profile, "window.json"),
    });
    for (const event of ["focus", "blur", "show", "hide", "closed"]) window.on(event, tell_in_front);
    return window;
  }

  // Brings the window forward, making one if it was closed, and hands it the route once its page listens.
  function show_window(route?: string | null): void {
    const existing = main_windows()[0];
    const window = existing ?? open_window();
    bring_to_front(window);
    if (!route) return;
    const open = () => app.bridges.events.emit([window], "app_event", { event: "open", data: route });
    if (existing) open();
    else window.webContents.once("did-finish-load", open);
  }

  // ── Widgets ──────────────────────────────────────────────────────────

  const widget_port = options.widget_port === undefined ? parentPort : options.widget_port;
  const offered_widgets = app.widgets ?? [];
  const only_widgets = argv.includes(widgets_argument) && widget_port !== null && offered_widgets.length > 0;
  const widget_windows = create_widget_windows<DesktopWindow>(offered_widgets, ({ route, width, height, shell, is_shown }) =>
    create_window(BrowserWindow, { ...shared_window, route, default_size: { width, height }, desktop_surface: shell, show_when_ready: is_shown }));

  // Tells the desktop which widgets the app offers, then opens the windows it asks for.
  function offer_widgets(): void {
    if (!widget_port || offered_widgets.length === 0) return;
    widget_port.on("message", (message) => {
      const wanted = message as WidgetsWanted | null;
      if (wanted?.open_app) show_window();
      if (wanted?.widget_windows) widget_windows.arrange(wanted.widget_windows);
    });
    // Listening alone keeps no app running.
    widget_port.unref?.();
    // Without what each shows, whose functions no message carries.
    widget_port.postMessage({ app_name: app.name, widgets_offered: offered_widgets.map(({ shows: _shows, ...offered }) => offered) });
  }

  // The page an argument such as x-notes://note/<id> opens, if the app has links.
  const link_route = options.route_of_link ?? (app.link_scheme ? (link: string) => route_of_link(app.link_scheme!, link) : () => null);
  const route_in = (args: readonly string[]): string | null => first_argument(args, link_route);

  // Stops the daemon as well, so nothing runs until the app is opened again.
  async function quit_completely(): Promise<void> {
    router.quitting();
    if (!portal) await call("daemon/stop_daemon").catch(() => undefined);
    electron.app.quit();
  }

  // ── Tray ───────────────────────────────────────────────────────────

  // A write from a tray row reaches every window and the tray at once, as the daemon tells this process of no change it made.
  async function tray_call(method: string, args: unknown[] = []): Promise<unknown> {
    const result = await call(method.includes("/") ? method : `call/${method}`, args);
    if (!app.is_read_only(method.slice(method.lastIndexOf("/") + 1))) {
      app.bridges.events.emit(windows(), "changed", null);
      refresh_counts();
    }
    return result;
  }

  // The app's rows above Show, Quit and Quit completely; its calls go to the daemon the window works on.
  const { Tray, Menu, nativeImage } = electron;
  const tray: AppTray | null =
    Tray && Menu && nativeImage
      ? create_app_tray({
          electron: { Tray, Menu, nativeImage } as unknown as TrayElectronLike<unknown>,
          icon_path,
          on_click: () => show_window(),
          on_error: (error) => console.error(error),
          read: async () => {
            const own = options.tray ? await options.tray({ call: tray_call, open: (route) => show_window(route) }) : { rows: [] };
            const quit = (): void => {
              router.quitting();
              electron.app.quit();
            };
            return { tooltip: own.tooltip ?? app.name, rows: tray_groups(own.rows, app_rows({ app_name: app.name, show: () => show_window(), quit, quit_completely: () => void quit_completely() })) };
          },
        })
      : null;

  const count_call = app.icon_count;
  const icon_count = count_call === undefined ? null : keep_icon_count({ name: count_call, read: () => call(`call/${count_call}`), show: (count) => electron.app.setBadgeCount?.(count) });

  // What shows outside the windows, read again once the data changed.
  function refresh_counts(): void {
    void tray?.refresh();
    void icon_count?.refresh();
  }

  // ── Bridges ──────────────────────────────────────────────────────────

  // Only the app's own page may call in, never a site a link led to.
  function trusted(event: IpcMainEventLike): boolean {
    return is_app_page(event.senderFrame?.url ?? "", page);
  }

  // The page's calls go to the chosen daemon, but for the connections, quitting and the settings the window acts on.
  function register_bridges(): void {
    const handle_options = { trusted, envelopes: true };
    const { bridges } = app;
    // A write the page makes shows in the tray at once, as the daemon tells this window of no change it made itself.
    const calls = Object.fromEntries(
      Object.entries(forwarded(app.method_names, "call")).map(([name, forward]) => [
        name,
        async (...args: unknown[]) => {
          const result = await forward(...args);
          if (!app.is_read_only(name)) refresh_counts();
          return result;
        },
      ]),
    );
    bridges.calls.handle(ipcMain, calls as never, handle_options);
    bridges.backups.handle(ipcMain, forwarded(backup_method_names, "backups") as never, handle_options);
    bridges.device.handle(ipcMain, forwarded(sync_device_method_names, "device") as never, handle_options);
    bridges.peer_listening.handle(ipcMain, forwarded(peer_listening_method_names, "peer_listening") as never, handle_options);
    bridges.certificates.handle(ipcMain, forwarded(certificate_method_names, "certificates") as never, handle_options);
    bridges.connections.handle(ipcMain, connections.methods, handle_options);
    if (app.local_mcp) bridges.local_mcp.handle(ipcMain, forwarded(local_mcp_method_names, "local_mcp") as never, handle_options);
    if (app.remote_access) bridges.remote_access.handle(ipcMain, forwarded(remote_access_method_names, "remote") as never, handle_options);
    bridges.host.handle(ipcMain, forwarded(host_ability_method_names, "host") as never, handle_options);
    bridges.fetch.handle(ipcMain, { http_fetch }, handle_options);
    // The app's outside sites, sent from here whichever host the window works on, each answer streamed to the windows.
    const outside = app.outside;
    if (outside) {
      const stream = create_main_stream_fetch({ hosts: outside.hosts }, (chunk) => app.bridges.events.emit(windows(), "outside_chunk", chunk));
      bridges.outside.handle(ipcMain, { outside_stream: (request) => stream.start({ ...request, headers: with_site_headers(request.headers, outside) }), outside_stream_cancel: stream.cancel }, handle_options);
    }
    for (const [name, bridge] of Object.entries(bridges.host_tables)) bridge.handle(ipcMain, forwarded(Object.keys(app.host_tables[name]!.api), name) as never, handle_options);
    const desktop: Implementation<DesktopMethods> = {
      get_desktop_settings,
      set_desktop_setting: async (key, value) => {
        await set_desktop_setting(String(key), value);
        await apply_window_settings();
      },
      quit_completely,
      get_idle_seconds: () => electron.powerMonitor?.getSystemIdleTime() ?? 0,
      save_text_file,
      set_window_theme,
      get_data_paths: () => ({ database: database_path, backups: join(profile, "backups") }),
      get_daemon_status: daemon_status,
      start_own_daemon: async () => {
        daemon_failure = "";
        daemon_ready = ensure_daemon(true);
        try {
          await daemon_ready;
          start_router();
          for (const window of windows()) window.webContents.reload();
        } catch (error) {
          daemon_failure = error instanceof Error ? error.message : String(error);
        }
        return daemon_status();
      },
      pick_folder: async (current) => {
        if (!dialog.showOpenDialog) throw new Error("This desktop app cannot show a folder dialog.");
        const picked = await dialog.showOpenDialog({ properties: ["openDirectory"], ...(current ? { defaultPath: current } : {}) });
        return picked.canceled ? null : (picked.filePaths[0] ?? null);
      },
      pick_file: async (options) => {
        if (!dialog.showOpenDialog) throw new Error("This desktop app cannot show a file dialog.");
        const picked = await dialog.showOpenDialog({
          properties: ["openFile"],
          ...(options?.title ? { title: options.title } : {}),
          ...(options?.current ? { defaultPath: options.current } : {}),
          ...(options?.kinds ? { filters: options.kinds } : {}),
        });
        return picked.canceled ? null : (picked.filePaths[0] ?? null);
      },
      pick_save_path: async (file_name, options) => {
        if (!dialog.showSaveDialog) throw new Error("This desktop app cannot show a Save dialog.");
        const { canceled, filePath } = await dialog.showSaveDialog({
          ...save_dialog_options(file_name, electron.app.getPath(options?.folder ?? "downloads")),
          ...(options?.title ? { title: options.title } : {}),
          ...(options?.kinds ? { filters: options.kinds } : {}),
        });
        return canceled || !filePath ? null : filePath;
      },
      show_in_folder: (path) => {
        if (typeof path === "string" && path !== "") electron.shell.showItemInFolder?.(path);
      },
      read_plugin_file: read_plugin_web_file,
      put_file: put_synced_file,
      show_data_path: async (which) => {
        if (which === "database") electron.shell.showItemInFolder?.(database_path);
        else await electron.shell.openPath?.(join(profile, "backups"));
      },
    };
    bridges.desktop.handle(ipcMain, desktop, handle_options);
  }

  // Which daemon the windows talk to and whether it answers; this computer's own waits for its start first.
  async function daemon_status(): Promise<DaemonStatus> {
    const current = connections.current();
    if (current?.kind === "remote") {
      const named = (await connections.methods.list_connections()).connections.find((each) => each.id === current.id);
      return { kind: "remote", name: named?.name ?? current.address, where: current.address, answering: true, error: "" };
    }
    if (portal || current === null) return { kind: "none", name: "", where: "", answering: false, error: "" };
    await daemon_ready.catch(() => undefined);
    return { kind: "local", name: "This computer", where: socket_path, answering: await is_answering(socket_path), error: daemon_failure };
  }

  // ── Start ────────────────────────────────────────────────────────────

  function start_app(): void {
    void electron.app.whenReady().then(async () => {
      // The daemon starts while the window opens, which matters most on a slow computer such as a phone; the page's
      // calls wait for it.
      daemon_ready = ensure_daemon(true);
      daemon_ready.catch(() => undefined);
      if (synced_files && electron.protocol) electron.protocol.handle(file_scheme_of(app.id), file_answer);
      register_bridges();
      restore_window_theme();
      offer_widgets();
      // `--hidden`, as a login entry may pass it, starts in the tray, unless there is no tray to open the window from.
      if (!argv.includes("--hidden") && !only_widgets) show_window(route_in(argv));
      try {
        await daemon_ready;
      } catch (error) {
        // The window shows Daemon settings by itself, with Start it and Try again, rather than the app closing.
        daemon_failure = `${error instanceof Error ? error.message : String(error)} See ${log_file}.`;
        if (!argv.includes("--hidden")) return;
        dialog.showErrorBox(`${app.name} could not start`, daemon_failure);
        electron.app.exit(1);
        return;
      }
      start_router();
      await apply_window_settings().catch(() => undefined);
      // The tray is known only once the daemon gives the settings, so a hidden start without one shows the window now.
      if (argv.includes("--hidden") && !tray?.is_shown()) show_window(route_in(argv));
    });

    electron.app.on("will-quit", () => {
      router.stop();
      tray?.stop();
      icon_count?.stop();
      unwatchFile(certificates_file, trust_certificates);
    });

    // Closing the window ends only the window, or leaves the app in the tray; the daemon runs on either way.
    electron.app.on("window-all-closed", () => {
      if (!tray?.is_shown()) electron.app.quit();
    });
  }

  // `<app>-desktop --daemon`, as the login entry runs it, starts only the daemon.
  async function start_daemon_alone(): Promise<void> {
    try {
      await ensure_daemon(true);
      electron.app.exit(0);
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      electron.app.exit(1);
    }
  }

  // A second launch brings the window forward on the page its link names, but one that only starts the daemon or
  // starts hidden leaves the window be.
  function open_from_second_launch(second_argv: string[]): void {
    if (!second_argv.includes("--daemon") && !second_argv.includes("--hidden")) show_window(route_in(second_argv));
  }

  if (argv.includes("--daemon")) void start_daemon_alone();
  else if (hold_single_instance(electron.app, open_from_second_launch)) start_app();
}
