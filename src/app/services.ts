// An app's own work beside its calls, which the web server and the desktop daemon both run: background jobs, an
// index kept in a file of its own, collectors reading other apps, an assistant. The host hands the services what it
// has, starts them once the database is open, tells them around a restore, and stops them before sync and the
// database close.

// ── Imports ──────────────────────────────────────────────────────────────────

import { DatabaseSync } from "node:sqlite";

import type { FastifyInstance } from "fastify";

import type { Need } from "../server/account_sign_in.ts";
import type { DeclaredToken } from "../server/declared_tokens.ts";
import type { DeviceStream } from "../device_streams.ts";
import type { SyncFileStore } from "../sync_files.ts";
import type { DataChange, RequestState, RequestView } from "../sync_protocol.ts";
import { ask_and_follow, type RequestClient } from "../web/requests.ts";
import type { App } from "./define.ts";
import type { AppNotice } from "./protocol.ts";

export { DeviceStreamError, type DeviceStream } from "../device_streams.ts";

// ── Context ──────────────────────────────────────────────────────────────────

export interface HostContext {
  // Which host runs them: the web server, or the desktop app's daemon.
  kind: "server" | "desktop";
  // The open connection, which a restore replaces, so it is asked for each time.
  database: () => DatabaseSync;
  // The folder the host keeps its own files in, beside the database.
  profile: string;
  // This host in words, such as "X-Notes server on hearth".
  device_name: string;
  // This device's sync id, as other devices and the permission lists name it; empty until sync has given it one.
  device_id?: () => string;
  // The server's config file as it was read, for the app's own keys; empty on the desktop.
  config: Readonly<Record<string, unknown>>;
  // The server's config file, for an app that reads its own keys again when the file changes; null on the desktop.
  config_file: string | null;
  // The tokens the config declares under the app's declared_tokens key, those that only the app's own routes check
  // included; and reading them again from a changed config. None on the desktop.
  declared_tokens: () => readonly DeclaredToken[];
  reread_declared_tokens: (config: Readonly<Record<string, unknown>>) => void;
  // The app's synced_files, kept beside the database; null for an app without any.
  files: SyncFileStore | null;
  // Each subfolder a plugin: the config's plugins_folder on the server, the profile's plugins folder on the desktop.
  plugins_folder: string | null;
  // The file this computer's configuration declares the app's settings in, such as /etc/x-notes/declared.json.
  declared_file: string;
  // Tells every page the data changed, but the one whose client id is given.
  announce: (client_id?: string) => void;
  // After the services wrote to the database themselves rather than through a call: the features catch up, the
  // versions are recorded and every page hears of it.
  wrote: () => void;
  // Sends every page a named event with its data, such as a reply as it is written.
  emit: (event: string, data: unknown) => void;
  // A database file of the app's own beside the main one, such as an index: never backed up, closed on stop.
  side_database: (name: string) => DatabaseSync;
  // A backup of the main database made now, such as before the services change much of it.
  back_up: () => Promise<void>;
  // Whether one of the desktop app's windows is in front, so a notification can stay quiet; never on the server.
  window_in_front: () => boolean;
  // The app's icon for a notification, which the desktop app hands its daemon; null on the server.
  icon_path: string | null;
  // Tells the user: the desktop daemon shows it where this computer's switch for its kind is on, and every page
  // working on this host from elsewhere hears of it to show it there; the server only passes it on.
  notify: (notice: AppNotice) => void;
  // Takes back the notice with the key given, such as a call that stopped ringing, wherever it shows.
  withdraw: (key: string) => void;
  // Asks another device to run a command as the page's ask_device does; resolves with the result, absent without sync.
  ask_device?: AskDevice;
  // Opens a live two-way stream to a command another device offers as one; rejects with a DeviceStreamError when it is
  // refused or cannot be reached now, as nothing waits for it. Absent without sync.
  open_stream?: OpenStream;
}

export type OpenStream = (device: string, command: string, args?: unknown, options?: OpenStreamOptions) => Promise<DeviceStream>;

export interface OpenStreamOptions {
  // Stops the opening, and cancels the stream once open.
  signal?: AbortSignal;
}

export type AskDevice = (device: string, command: string, args?: unknown, options?: AskDeviceOptions) => Promise<unknown>;

export interface AskDeviceOptions {
  // A shorter wait than the command's scope gives, such as "10s".
  wait?: string;
  // Stops waiting for the answer; the request itself stays until it runs out.
  signal?: AbortSignal;
}

// A request that ended without a result: refused, failed or ran out, with the asked device's reason.
export class DeviceRequestError extends Error {
  readonly state: Exclude<RequestState, "done" | "waiting">;
  readonly request: RequestView;
  constructor(request: RequestView & { state: Exclude<RequestState, "done" | "waiting"> }) {
    super(request.reason || (request.state === "ran_out" ? "No answer came before the request ran out." : `The request ended ${request.state}.`));
    this.name = "DeviceRequestError";
    this.state = request.state;
    this.request = request;
  }
}

// The services' ask_device on a host's sync peer: the same request the page writes, followed here until it ends.
export function services_ask_device(peer: RequestClient): AskDevice {
  return async (device, command, args, options = {}) => {
    const { view } = await ask_and_follow(peer, device, command, args, options);
    if (!view) throw new Error(options.signal?.aborted ? "Stopped waiting for the answer." : "The request is no longer kept on this device.");
    if (view.state === "done") return view.result;
    if (view.state === "waiting") throw new Error("The request is still waiting.");
    throw new DeviceRequestError({ ...view, state: view.state });
  };
}

// What answers one of the app's host tables: its calls, and the same calls as a caller elsewhere reaches them, such as
// refusing what only this computer's own user may change.
export interface ServedTable {
  methods: object;
  elsewhere?: object;
}

export interface HostServices {
  // Just before a restore replaces the database, and just after it reopens on the restored copy.
  before_restore?: () => void | Promise<void>;
  after_restore?: () => void | Promise<void>;
  stop: () => void | Promise<void>;
  // What answers each of the app's host tables this host serves, by name.
  tables?: Readonly<Record<string, ServedTable>>;
  // Anything else the app's own routes need from its services, such as a webhook's receiver.
  own?: unknown;
  // After changes from another device arrived by sync, such as to act on what a paired server took in.
  after_remote_change?: () => void;
  // After every change the pages hear of, whoever made it: a call, a program, another device or the services
  // themselves, naming the synced tables written when that is known, such as to follow a setting.
  after_change?: (change: DataChange | null) => void;
  // After the plugins folder changed, an added plugin unpacked or a removed one gone, so the services load theirs again.
  plugins_changed?: () => void;
}

export type StartServices = (context: HostContext) => HostServices | Promise<HostServices>;

// ── Routes ───────────────────────────────────────────────────────────────────

// Routes of the app's own beside its calls on the web server and a daemon other devices connect to, such as one that
// takes a forge's webhooks; each open path is reached without signing in, so the route checks its caller itself.
export interface AppRoutes {
  open_paths?: readonly string[];
  // Paths under these starts are reached without signing in too, such as /api/push/ for a push route's own tokens.
  open_prefixes?: readonly string[];
  // Paths outside the API that still need signing in, such as /metrics.
  guarded_paths?: readonly string[];
  // What the one asking needs for a route of the app's own: "open" for none, "any" for signing in, which it is unless
  // it says, or null to leave it to the base.
  needed?: (method: string, path: string, route: string | null) => Need | null;
  // Path starts of media the app streams, such as /api/stream/, which a page plays in an <audio> or <video> element that
  // cannot send a token: page().media_src(path) gives a link carrying its own sign-in (server/media_links).
  media_prefixes?: readonly string[];
  register: (server: FastifyInstance, services: () => HostServices) => void | Promise<void>;
}

// ── Files ────────────────────────────────────────────────────────────────────

// The declarations file a host reads: <PREFIX>_DECLARED_FILE when it is set, even empty for none, else the NixOS
// module's /etc/<id>/declared.json.
export function declared_file_of(app: Pick<App, "id" | "env_prefix">, env: NodeJS.ProcessEnv): string {
  return env[`${app.env_prefix}_DECLARED_FILE`] ?? `/etc/${app.id}/declared.json`;
}

export interface SideDatabases {
  open: (name: string) => DatabaseSync;
  close_all: () => void;
}

// The side databases beside the main file, named after it, such as notes-index.db beside notes.db; each opens once.
export function side_databases(database_path: string): SideDatabases {
  const opened = new Map<string, DatabaseSync>();
  const base = database_path.replace(/\.db$/, "");
  return {
    open: (name) => {
      if (!/^[a-z0-9_-]+$/.test(name)) throw new Error(`A side database's name is letters, digits, - and _, not '${name}'.`);
      let database = opened.get(name);
      if (!database) {
        database = new DatabaseSync(`${base}-${name}.db`);
        database.exec("PRAGMA journal_mode = WAL");
        opened.set(name, database);
      }
      return database;
    },
    close_all: () => {
      for (const database of opened.values()) database.close();
      opened.clear();
    },
  };
}

// The services when the app has none.
export const no_services: HostServices = { stop: () => undefined };
