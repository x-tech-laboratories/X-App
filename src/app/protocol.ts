// What the base app's hosts and processes say to each other: the page's api on every host, and the desktop app's own
// settings, which its daemon keeps beside the database rather than syncing, since they belong to the computer.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { BackupClient } from "../backups.ts";
import type { CertificateClient } from "../certificate_protocol.ts";
import type { ConnectionClient } from "../connection_protocol.ts";
import type { LocalMcpClient } from "../local_mcp_protocol.ts";
import type { Client } from "../electron/bridge.ts";
import type { RemoteAccessClient } from "../remote_access_protocol.ts";
import type { PeerListeningClient, SyncDeviceClient } from "../sync_protocol.ts";
import type { DataChange } from "../sync_protocol.ts";
import type { ServerTheme } from "../web/theme.ts";
import type { PhoneDaemonCheck } from "../phone_daemon_protocol.ts";

export { data_change_of, type DataChange } from "../sync_protocol.ts";

// ── Desktop settings ─────────────────────────────────────────────────────────

// The base's own, beside any switches the app adds of its own, such as which notifications this computer shows.
export interface DesktopSettings {
  show_tray_icon: boolean;
  keep_running_in_background: boolean;
  start_at_login: boolean;
  [key: string]: boolean;
}

export const desktop_setting_defaults: DesktopSettings = {
  show_tray_icon: true,
  keep_running_in_background: true,
  start_at_login: true,
  // At login, starts the app in the tray rather than its daemon alone.
  start_in_tray: false,
};

// One of the app's own desktop switches, as Settings → Desktop app shows it.
export interface DesktopSettingSpec {
  default: boolean;
  label: string;
  hint?: string;
}

// Settings saved on the device, the base's and the app's own, each default where it is missing or damaged.
export function read_desktop_settings(saved: unknown, specs: Readonly<Record<string, DesktopSettingSpec>> = {}): DesktopSettings {
  const settings = (saved ?? {}) as Record<string, unknown>;
  const defaults: Record<string, boolean> = { ...desktop_setting_defaults, ...Object.fromEntries(Object.entries(specs).map(([key, spec]) => [key, spec.default])) };
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [key, typeof settings[key] === "boolean" ? settings[key] : fallback])) as DesktopSettings;
}

// What the page asks of the desktop app; quitting completely also stops the daemon.
export interface DesktopMethods {
  get_desktop_settings: () => DesktopSettings;
  set_desktop_setting: <Key extends keyof DesktopSettings>(key: Key, value: DesktopSettings[Key]) => void;
  quit_completely: () => void;
  // Seconds since the last key or mouse input on this computer, such as for a timer that asks about time away.
  get_idle_seconds: () => number;
  // Asks where to save a file through the Save dialog, starting in Downloads with the name given; false if cancelled.
  save_text_file: (file_name: string, text: string) => boolean;
  // The page's theme, which the window's own parts follow.
  set_window_theme: (theme: "system" | "light" | "dark") => void;
  // This computer's database file and backups folder, and showing either in the file manager.
  get_data_paths: () => DataPaths;
  show_data_path: (which: keyof DataPaths) => void;
  // A folder the user picks in the system's dialog, starting from the one given, or null when they cancel.
  pick_folder: (current: string) => string | null;
  // A file the user picks to open, such as another program's data to import, or null when they cancel.
  pick_file: (options: PickFileOptions) => string | null;
  // Where the user picks to save a file the daemon then writes, such as an exported playlist, starting in the folder
  // given (Downloads unless set) with the name given; null when they cancel.
  pick_save_path: (file_name: string, options?: PickSaveOptions) => string | null;
  // Opens the file manager on a file of this computer's, picked out in its folder.
  show_in_folder: (path: string) => void;
  // One of the plugins' web files of the daemon the window works on, "index.json" listing their entries, as the
  // server's /api/plugins/ serves them; "" when there is none.
  read_plugin_file: (path: string) => string;
  // Stores base64 bytes in the app's synced files and returns its hash name.
  put_file: (base64: string) => string;
  // Which daemon this window talks to and whether it answers, for Daemon settings and the screen shown without one.
  get_daemon_status: () => DaemonStatus;
  // Starts this computer's daemon again, such as after it stopped, and reloads the windows once it answers.
  start_own_daemon: () => DaemonStatus;
}

// The daemon a window talks to: this computer's own at its socket, or another one at its https address. This is how a
// web UI reaches its daemon, apart from sync between daemons.
export interface DaemonStatus {
  kind: "local" | "remote" | "none";
  // What the window calls it, such as "This computer" or "Home server".
  name: string;
  // The local daemon's socket, or the other daemon's address; "" for none.
  where: string;
  answering: boolean;
  // Why this computer's daemon could not start, as it said; "" otherwise.
  error: string;
}

// The kinds of file a dialog offers, such as { name: "Playlists", extensions: ["m3u", "pls"] }.
export interface FileKind {
  name: string;
  extensions: string[];
}

export interface PickFileOptions {
  title?: string;
  // The file or folder the dialog starts at.
  current?: string;
  kinds?: FileKind[];
}

export interface PickSaveOptions {
  title?: string;
  // The computer's folder the dialog starts in; Downloads unless set.
  folder?: "downloads" | "documents" | "music" | "videos" | "pictures" | "home";
  kinds?: FileKind[];
}

export interface DataPaths {
  database: string;
  backups: string;
}

export const desktop_method_names = ["get_desktop_settings", "set_desktop_setting", "quit_completely", "get_idle_seconds", "save_text_file", "set_window_theme", "get_data_paths", "show_data_path", "pick_folder", "pick_file", "pick_save_path", "show_in_folder", "read_plugin_file", "put_file", "get_daemon_status", "start_own_daemon"] as const satisfies readonly (keyof DesktopMethods)[];

// The desktop page's scheme for the app's synced files, as <scheme>://<name>, such as x-notes-file://<name>.
export function file_scheme_of(app_id: string): string {
  return `${app_id}-file`;
}

// Where the desktop page pretends the plugins' web files are, so their addresses resolve against each other.
export const desktop_plugin_base = "x-app-plugins://local/";

// What the daemon answers about itself: its settings, stopping, and whether a window is in front, which the window tells.
export interface DaemonMethods {
  get_desktop_settings: () => DesktopSettings;
  set_desktop_setting: (key: keyof DesktopSettings, value: boolean) => void;
  stop_daemon: () => void;
  set_window_in_front: (in_front: boolean) => void;
}

// ── Host abilities ───────────────────────────────────────────────────────────

// What the host a page works on lets the one asking reach.
export interface HostAbilities {
  // Whether they hold the top role there, which reaches its backups and the tables only an admin may; always on this
  // computer's own daemon and phone.
  admin: boolean;
  // The host tables it answers and they may reach, by name.
  tables: string[];
}

export interface HostAbilityMethods {
  get_host_abilities: () => HostAbilities;
}

export const host_ability_method_names = ["get_host_abilities"] as const satisfies readonly (keyof HostAbilityMethods)[];

// ── Notices ──────────────────────────────────────────────────────────────────

// Something the app's services tell the user of, such as a long job that finished: the desktop daemon shows it on its
// computer, and every window and phone working on that host from elsewhere shows it too, each where its own switch
// `notify_<kind>` is on.
export interface AppNotice {
  kind: string;
  title: string;
  body: string;
  // A newer notice with the same key replaces the older, such as one per item.
  key: string;
  // A link of the app's own, opened on a click, such as x-dev://items/<id>; "" for none.
  url: string;
  // How much it asks for attention; "normal" unless set.
  urgency?: "low" | "normal" | "critical";
  // The moment it fell due, in milliseconds since 1970, for one that was set ahead of time: a phone shows the same key and moment only once.
  at?: number;
}

// The named event a host sends its pages with each notice.
export const notice_event = "notice";

// The named event a host sends its pages when a notice is taken back, its data the notice's key.
export const notice_withdrawn_event = "notice_withdrawn";

// Whether this device shows a notice of the kind given: its switch, where the app has one, or always.
export function notice_is_on(kind: string, switches: Readonly<Record<string, boolean>>): boolean {
  return switches[`notify_${kind}`] ?? true;
}

// ── The page's api ───────────────────────────────────────────────────────────

export type Host = "web" | "desktop" | "android";

// The folder a phone keeps its backups in; its name is "" until one is picked.
export interface BackupFolder {
  name: () => Promise<string>;
  choose: () => Promise<string>;
}

export interface PageApi<Methods extends Record<keyof Methods, (...args: never[]) => unknown> = Record<string, (...args: never[]) => unknown>> {
  host: Host;
  calls: Client<Methods>;
  // The sync of the copy the page works on; null in a desktop window working on a server's daemon.
  device: SyncDeviceClient | null;
  // Null where backups cannot be kept yet.
  backups: BackupClient | null;
  // Set on a phone, whose backups go in a folder the user picks.
  backup_folder?: BackupFolder;
  // Set where the app makes its own connections and can trust a certificate the system refuses.
  certificates?: CertificateClient;
  // Set in the desktop app: the daemons it can work on, and its own settings.
  connections?: ConnectionClient;
  // Set on the desktop while it works on this computer's daemon, which other devices may be let reach.
  peer_listening?: PeerListeningClient;
  desktop?: Client<DesktopMethods>;
  // Set on the desktop while it works on this computer's daemon, when the app serves its own MCP endpoint there.
  local_mcp?: LocalMcpClient;
  // The host tables the host the page works on answers, each by name, the ones its viewer may reach alone.
  tables?: Readonly<Record<string, Client<Record<string, (...args: never[]) => unknown>>>>;
  // Whether the viewer is an admin on that host, which a browser and a phone working elsewhere are only sometimes.
  admin?: boolean;
  // Set on the desktop while it works on this computer's daemon, when the app lets other devices connect to it.
  remote_access?: RemoteAccessClient;
  // Set when the host runs on the computer showing the page, so a folder can be picked in its own dialog.
  daemon_is_here?: boolean;
  // Which kinds of notice a phone working on a host elsewhere shows, kept on the phone.
  notice_switches?: { get: () => Promise<Record<string, boolean>>; set: (key: string, on: boolean) => Promise<void> };
  // Reads again what the host lets the page reach, such as once a browser signed in.
  reread_abilities?: () => Promise<Pick<PageApi, "admin" | "tables">>;
  // The look a browser's server pins, read before the page draws; none elsewhere.
  server_theme?: ServerTheme;
  // On a phone running the app's own daemon (phone: "daemon"), whether it answered at the start.
  phone_daemon?: PhoneDaemonCheck;
  // A fetch of the app's own server routes, such as fetch("api/runs"), for a page built on its REST routes: the
  // browser's own, and on a portal the server chosen under Connections, with this device's token.
  fetch?: typeof fetch;
  // A fetch of the app's outside sites, which the browser's cross-origin rules would block, sent by whichever host the
  // page runs on; unset for an app naming none.
  outside_fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  // Where the page shows one of the app's synced files from, by its name, or "" while this device does not have it yet;
  // unset for an app without synced files.
  file_src?: (name: string) => Promise<string>;
  // Stores bytes in the app's synced files and returns the SHA-256 file name to keep in a row; unset without synced files.
  put_file?: (bytes: Uint8Array) => Promise<string>;
  // Where an <audio> or <video> element plays one of the server's media paths from, such as "/api/stream/<id>": the
  // path itself in a browser, whose sign-in it carries, and on a portal a link to the server carrying its own (the
  // server's media_prefixes); unset where no server streams, as on a desktop app keeping its own copy.
  media_src?: (path: string) => Promise<string>;
  // Where the page loads the plugins' web sides from, as "<base>index.json" and the files it names: the server's or the
  // daemon's plugins folder; unset where there are none to load, as on a phone.
  plugin_base?: string;
  // Reads one of the plugins' web files under plugin_base, for a base the page's fetch cannot reach on its own.
  read_plugin_file?: (path: string) => Promise<string>;
  // Runs whenever the data changed somewhere else, naming the synced tables written when it can; returns the function that stops listening.
  on_change: (listener: (change: DataChange | null) => void) => () => void;
  // Runs whenever the app's services emit the named event, with its data; unset where no services run, as on a phone.
  on_event?: (event: string, listener: (data: unknown) => void) => () => void;
}
