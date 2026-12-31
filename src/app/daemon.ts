// The base app's desktop daemon: everything the app does without a window, being the database, sync and backups. The
// window reaches it over a Unix socket with the same calls a browser makes to the web server, and closing the window
// leaves it running. run_daemon starts it as the window does, from the environment.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import fastify from "fastify";

import { Notifier } from "../agent/desktop_notify.ts";
import { keep_notices_ahead, type NoticesAhead } from "../agent/scheduled_notices.ts";
import { AccountStore, holds_accounts, move_accounts } from "../server/account_store.ts";
import { create_certificate_trust } from "../certificates.ts";
import { create_local_mcp, type LocalMcp } from "../electron/mcp.ts";
import { DaemonRunningError, daemon_log_path, daemon_socket_path, listen_on_socket, start_daemon as start_daemon_process } from "../local_daemon.ts";
import { register_call_table } from "../server/call_table.ts";
import { EventStream } from "../server/events.ts";
import { register_error_replies, register_lenient_json_body } from "../server/replies.ts";
import { read_build_stamp } from "../build_stamp.ts";
import { file_sync_storage } from "../sync_file_storage.ts";
import { create_sync_peer, sync_device_methods } from "../sync_peer.ts";
import { is_stream_call, type DeviceKind } from "../sync_protocol.ts";
import { find_servers } from "../sync_peer_discovery.ts";
import { keep_listening_for_peers } from "../sync_peer_listening.ts";
import type { App } from "./define.ts";
import { mcp_tools, register_host_tables, type HostReach } from "./host_tables.ts";
import { add_folder_transfer_plugins, with_plugin_installs } from "./plugin_installs.ts";
import { folder_file_store } from "../node_file_store.ts";
import { notice_horizon_ms, soonest_notices } from "../phone_notices.ts";
import { register_synced_files } from "../server/synced_file_route.ts";
import { notice_event, notice_withdrawn_event, notice_is_on, read_desktop_settings, type AppNotice, type DaemonMethods, type DesktopSettings } from "./protocol.ts";
import { create_remote_access, type RemoteAccess } from "./remote_access.ts";
import { is_phone_node, run_phone_daemon } from "./phone_daemon_run.ts";
import { declared_file_of, no_services, services_ask_device, side_databases, type AppRoutes, type HostServices, type StartServices } from "./services.ts";
import { build_server, call_body_limit, data_change_text, open_app_database, register_app_calls, watch_outside_changes } from "./server.ts";

// ── Options ──────────────────────────────────────────────────────────────────

export interface DaemonOptions {
  database_path: string;
  socket_path: string;
  // What other devices list this one as; "computer" unless set, "phone" on a phone.
  device_kind?: DeviceKind;
  // Runs once the daemon has stopped, such as to end the process.
  on_stopped: () => void;
  // How long it waits after its last window closed before it stops, when it is not to keep running in the background.
  unused_exit_ms?: number;
  unused_check_ms?: number;
  // Set where something else decides when it stops, such as the phone's daemon service: it then never stops for want of windows.
  keep_running?: boolean;
  // The port other devices reach this computer's sync on once it lets them connect; the app's own unless set.
  default_peer_port?: number;
  // A port the system set, such as a NixOS option through <PREFIX>_PEER_PORT, which wins over one saved in Settings.
  fixed_peer_port?: number;
  // Starts a fresh daemon once this one stopped, to free a WebRTC-Direct socket after a listening change.
  restart?: () => Promise<void>;
  // How long the sync node waits at the start for its port, which the daemon this one replaces may hold a moment longer.
  wait_for_peer_port_ms?: number;
  // The app's own work beside its calls, started once the daemon answers and stopped before sync and the database.
  services?: StartServices;
  // Where the declarations this computer's configuration makes are read from; /etc/<id>/declared.json unless set.
  declared_file?: string;
  // The app's icon, which the desktop app hands in for notifications.
  icon_path?: string | null;
  // The app's own routes beside its calls, on the address other devices connect to.
  routes?: AppRoutes;
  // The built page other devices load from that address; out/renderer beside the daemon's own out/main unless set.
  web_folder?: string;
  // Shows a notice on this computer's screen, and takes one back by its key; notify-send unless a test hands in its own.
  show_notice?: (notice: AppNotice) => void;
  withdraw_notice?: (key: string) => void;
  // Replaces the notices the system shows by itself at their moment, on a host that sleeps, such as a phone; none are handed over unless set.
  schedule_notices?: (notices: AheadNotice[]) => Promise<unknown>;
  // Listens for servers of the app on the local network; a test hands in its own.
  find_servers?: typeof find_servers;
  // Takes or lets go of what the host needs to hear the local network, such as Android's multicast lock; nothing unless set.
  hold_multicast?: (held: boolean) => Promise<void>;
}

// A notice the system shows by itself at its moment.
export type AheadNotice = Omit<AppNotice, "kind"> & { at: number };

export interface Daemon {
  // Stops the app's services, sync, the socket and the database, then runs on_stopped; a second call does nothing.
  shut_down: () => Promise<void>;
}

// ── Daemon ───────────────────────────────────────────────────────────────────

// Answers on the socket and starts sync; null when another daemon on the same database already answers.
export async function start_daemon(app: App, options: DaemonOptions): Promise<Daemon | null> {
  const { database_path, socket_path } = options;
  const profile = dirname(database_path);
  const unused_exit_ms = options.unused_exit_ms ?? 30_000;
  const unused_check_ms = options.unused_check_ms ?? 5000;

  // Backed up before an upgrade, before another copy replaces it, and daily, beside the database.
  const opened = open_app_database(app, database_path, join(profile, "backups"));
  // Which build this daemon is, from the build.json beside it, for the About section.
  app.know_build(read_build_stamp());

  // The app's services once started, which answer its host tables and hear of every change.
  let services: HostServices = no_services;

  // Hands the notices still to come to the system, where the host asks for them.
  let notices_ahead: NoticesAhead | null = null;

  // Every window's event stream, told when the data changed or sync's status moved.
  const changes = new EventStream({
    change_data: data_change_text(app, opened.database, (change) => {
      notices_ahead?.changed();
      services.after_change?.(change);
    }),
  });

  // Server certificates the user trusted, such as a home server's self-signed one, handed to Node's own fetch.
  const certificates = create_certificate_trust({ file: join(profile, "trusted-certificates.json"), use_in_node: true });

  // This computer's libp2p node, which carries sync with other devices; it listens on the port unless the user turned
  // "Let other devices connect" off.
  const listening = keep_listening_for_peers({
    peer: () => sync, app: app.id, file: join(profile, "sync-listening.json"),
    default_port: options.fixed_peer_port ?? options.default_peer_port ?? app.ports.peer,
    ...(options.fixed_peer_port !== undefined ? { fixed_port: options.fixed_peer_port } : {}),
    wait_for_port_ms: options.wait_for_peer_port_ms ?? 5000,
    ...(options.restart ? { restart: () => void restart() } : {}),
  });

  // The app's synced files, such as covers, kept beside the database.
  const files = app.synced_files ? folder_file_store(join(profile, app.synced_files.folder)) : null;

  // The app's servers on this network, listened for from the sign-in's first ask until the daemon stops or goes quiet.
  let servers: ReturnType<typeof find_servers> | null = null;

  // The user's last choice, which wins over an earlier one still waiting for the multicast lock or the node.
  let last_choice: boolean | null = null;

  async function set_announce_on_network(on: boolean): Promise<void> {
    last_choice = on;
    if (on) {
      await options.hold_multicast?.(true);
      if (last_choice === on) await listening.set_announce_on_network(on);
      return;
    }
    try {
      await listening.set_announce_on_network(on);
    } finally {
      // Let go of even when the node did not start again, unless it was turned on meanwhile.
      if (last_choice === on) {
        servers?.stop();
        servers = null;
        await options.hold_multicast?.(false);
      }
    }
  }

  // This computer is one sync peer among the devices, reaching out to the ones it is paired with.
  const sync = create_sync_peer({
    quiet: () => !listening.announces_on_network(),
    set_announce_on_network,
    found_servers: () => (listening.announces_on_network() ? (servers ??= (options.find_servers ?? find_servers)({ app: app.id })).list() : []),
    app: app.id,
    require_peer_schema: app.require_peer_schema === true,
    engine: app.sync_engine,
    database: opened.database,
    storage: file_sync_storage({ file: join(profile, "sync-peers.json"), back_up_before_replace: opened.back_up }),
    ...(files ? { files: { store: files, referenced: app.synced_files!.referenced } } : {}),
    device_name: `${app.name} on ${hostname()}`,
    device_kind: options.device_kind ?? "computer",
    dials_tcp: true,
    sync_port: app.ports.peer,
    // Requests other devices make of this computer run here, with its database and services.
    commands: app.sync_commands({ database: opened.database, services: () => services }),
    addresses: () => listening.addresses(),
    peer_fetch: (address, path, init) => listening.fetch(address, path, init),
    peer_stream: (address, signal) => listening.open_wire(address, signal),
    on_remote_change: () => {
      changes.announce_change();
      services.after_remote_change?.();
    },
    on_status: (status) => changes.send(JSON.stringify(status), { event: "sync_status" }),
  });

  // ── Desktop settings ───────────────────────────────────────────────

  const desktop_file = join(profile, "desktop.json");

  function read_desktop(): DesktopSettings {
    return read_desktop_settings(existsSync(desktop_file) ? JSON.parse(readFileSync(desktop_file, "utf8")) : null, app.desktop_settings);
  }

  // Told by the window as it comes and goes.
  let window_in_front = false;

  const daemon_methods: DaemonMethods = {
    get_desktop_settings: read_desktop,
    set_desktop_setting: (key, value) => writeFileSync(desktop_file, JSON.stringify(read_desktop_settings({ ...read_desktop(), [key]: value }, app.desktop_settings), null, 2)),
    // Stops once the answer has gone back.
    stop_daemon: () => void setTimeout(() => void shut_down(), 0),
    set_window_in_front: (in_front) => void (window_in_front = in_front === true),
  };

  const services_now = (): HostServices => services;

  // This computer's own AI clients reach the host tables too, as callers from elsewhere do, so what only this
  // computer's user may change stays refused.
  const local_tools = mcp_tools(app, { kind: "desktop", from_network: true, is_admin: () => true }, services_now, opened.database, () => changes.announce_change());

  // Off until turned on in Settings; a change made through it reaches the open windows and syncs like any other.
  const local_mcp: LocalMcp | null = app.local_mcp
    ? create_local_mcp({
        name: app.id,
        version: app.version,
        instructions: app.instructions,
        api: local_tools.api,
        is_read_only: app.is_read_only,
        page_only: app.mcp.page_only,
        listing: app.mcp.listing,
        settings_file: join(profile, "mcp.json"),
        default_port: app.local_mcp.default_port,
        call: (method, args) => local_tools.call(method, args),
      })
    : null;

  // ── Notices ────────────────────────────────────────────────────────

  const notifier = new Notifier({ app_name: app.name, icons: options.icon_path ? { app: options.icon_path } : {}, on_error: (message) => console.error(`${app.id} notifications: ${message}`) });
  const show_notice = options.show_notice ?? ((notice: AppNotice) => void notifier.show({ title: notice.title, body: notice.body, key: notice.key, urgency: notice.urgency ?? "normal", ...(notice.url ? { url: notice.url } : {}), icon: "app" }));
  const withdraw_notice = options.withdraw_notice ?? ((key: string) => void notifier.dismiss({ key }));

  // Shown here where this computer's switch for its kind is on, and sent to every window, for those working on this
  // daemon from another computer to show there.
  function notify(notice: AppNotice): void {
    if (notice_is_on(notice.kind, read_desktop())) show_notice(notice);
    changes.send(JSON.stringify(notice), { event: notice_event });
  }

  // Taken back here and in every window that showed it.
  function withdraw(key: string): void {
    withdraw_notice(key);
    changes.send(JSON.stringify(key), { event: notice_withdrawn_event });
  }

  // ── Other devices ──────────────────────────────────────────────────

  // Accounts that sign other devices in are a file of their own beside the data, as on the server.
  const accounts_database = app.remote_access ? new DatabaseSync(join(profile, "accounts.db")) : null;
  // An older version kept them in the data's own file; they move out once, after a backup of the file as it was.
  if (accounts_database && holds_accounts(opened.database()) && !holds_accounts(accounts_database)) {
    await opened.back_up();
    move_accounts(opened.database(), accounts_database);
  }
  // The daemon runs as out/main/daemon.js, beside the desktop app's built page.
  const web_folder = options.web_folder ?? join(dirname(process.argv[1] ?? "."), "../renderer");

  // Off until turned on; then other devices sign in with the owner's password this computer set and reach the same calls
  // and the host tables but those kept to this computer.
  const remote: RemoteAccess | null = accounts_database
    ? create_remote_access({
        profile,
        default_port: app.ports.server,
        certificate_name: `${app.name} on ${hostname()}`,
        build: (password, https) =>
          build_server(app, {
            database: opened.database,
            accounts: new AccountStore({ database: accounts_database, app_name: app.name, owner_password: password, ...(app.token_prefix ? { token_prefix: app.token_prefix } : {}), ...(app.token_scopes ? { token_scopes: app.token_scopes } : {}) }),
            web_folder,
            changes,
            backup_methods: opened.backup_methods,
            kind: "desktop",
            services: services_now,
            files,
            plugins_folder: join(profile, "plugins"),
            ...(options.routes ? { routes: options.routes } : {}),
            https,
          }),
      })
    : null;

  // ── Calls ──────────────────────────────────────────────────────────

  const daemon = fastify({ bodyLimit: call_body_limit, forceCloseConnections: true });
  register_lenient_json_body(daemon);
  register_error_replies(daemon);
  // A change from one window reaches the others; the one that made it already shows it.
  const tell_others = (client_id: string): void => changes.announce_change(client_id);
  const is_read_only = app.is_read_only;
  await daemon.register(
    async (api) => {
      changes.register(api, "/events");
      register_app_calls(api, app, opened.database, changes);
      register_call_table(api, "/backups", opened.backup_methods, { is_read_only, on_change: tell_others });
      register_call_table(api, "/device", sync_device_methods(sync), { is_read_only: (method) => is_stream_call(method) || is_read_only(method), on_change: tell_others });
      register_call_table(api, "/peer_listening", listening.methods, { is_read_only });
      register_call_table(api, "/certificates", certificates.methods, { is_read_only });
      if (local_mcp) register_call_table(api, "/local_mcp", local_mcp.methods, { is_read_only });
      register_call_table(api, "/daemon", daemon_methods, { is_read_only, on_change: tell_others });
      if (remote) register_call_table(api, "/remote", remote.methods, { is_read_only });
      // This computer's own window reaches every host table, those kept to it included.
      const reach: HostReach = { kind: "desktop", from_network: false, is_admin: () => true };
      register_host_tables(api, app, reach, services_now, changes);
      if (files) register_synced_files(api, files);
    },
    { prefix: "/api" },
  );

  // ── Lifecycle ──────────────────────────────────────────────────────

  let stopping: Promise<void> | null = null;
  let unused_timer: ReturnType<typeof setInterval> | undefined;
  // Set once the daemon watches the database, so a stop that comes while it is still starting has nothing to undo yet.
  let stop_watching = (): void => undefined;
  const sides = side_databases(database_path);

  // Set when the daemon stops to start a fresh one.
  let restart_after_stop = false;
  function restart(): Promise<void> {
    restart_after_stop = true;
    return shut_down();
  }

  function shut_down(): Promise<void> {
    stopping ??= (async () => {
      clearInterval(unused_timer);
      stop_watching();
      // Before the services stop, so the last change reaches the system and what it holds still shows.
      await notices_ahead?.stop();
      await remote?.stop();
      await services.stop();
      sync.stop();
      servers?.stop();
      await local_mcp?.stop();
      await daemon.close();
      await listening.stop();
      sides.close_all();
      opened.close();
      accounts_database?.close();
      if (restart_after_stop) await options.restart?.().catch((error: unknown) => console.error(`${app.id} daemon did not start again: ${error instanceof Error ? error.message : String(error)}`));
      options.on_stopped();
    })();
    return stopping;
  }

  try {
    await listen_on_socket(socket_path, (path) => daemon.listen({ path }));
  } catch (error) {
    await daemon.close();
    opened.close();
    accounts_database?.close();
    // Another daemon on this database got there first, which is all that was asked for.
    if (error instanceof DaemonRunningError) return null;
    throw error;
  }

  if (listening.announces_on_network()) await options.hold_multicast?.(true);
  await listening.start();
  sync.start();
  await local_mcp?.start();
  stop_watching = watch_outside_changes(opened.database, () => changes.announce_change());

  const { schedule_notices } = options;
  if (schedule_notices) {
    notices_ahead = keep_notices_ahead({
      horizon_ms: notice_horizon_ms,
      choose: (notices): AheadNotice[] => {
        const switches = read_desktop();
        return soonest_notices(notices.filter(({ kind }) => kind === undefined || notice_is_on(kind, switches)), 0).map(({ key, title, body, url = "", urgency = "normal", at }) => ({ key, title, body, url, urgency, at }));
      },
      hand_over: schedule_notices,
      on_error: (error) => console.error(`${app.id} notifications: ${error instanceof Error ? error.message : String(error)}`),
    });
  }

  if (options.services) {
    services = await options.services({
      kind: "desktop",
      database: opened.database,
      profile,
      device_name: `${app.name} on ${hostname()}`,
      device_id: () => sync.device,
      config: {},
      config_file: null,
      declared_tokens: () => [],
      reread_declared_tokens: () => undefined,
      plugins_folder: join(profile, "plugins"),
      files,
      declared_file: options.declared_file ?? `/etc/${app.id}/declared.json`,
      announce: (client_id) => changes.announce_change(client_id),
      wrote: () => {
        app.record_writes(opened.database());
        changes.announce_change();
      },
      emit: (event, data) => changes.send(JSON.stringify(data), { event }),
      side_database: sides.open,
      back_up: opened.back_up,
      window_in_front: () => window_in_front,
      icon_path: options.icon_path ?? null,
      notify,
      withdraw,
      ask_device: services_ask_device(sync),
      open_stream: sync.open_stream,
    });
  }
  if (app.plugin_kinds && files) {
    services = await with_plugin_installs(services, {
      database: opened.database, files, folder: join(profile, "plugins"),
      wrote: () => {
        app.record_writes(opened.database());
        changes.announce_change();
      },
      emit: (event, data) => changes.send(JSON.stringify(data), { event }),
      load: (reload) => add_folder_transfer_plugins(app, join(profile, "plugins"), { reload }),
    });
  } else {
    await add_folder_transfer_plugins(app, join(profile, "plugins"));
  }
  // Devices signed in from elsewhere follow the restored data too.
  opened.on_restore({ before: () => services.before_restore?.(), after: async () => {
    await services.after_restore?.();
    void remote?.restart();
  } });
  await remote?.restart();

  // Without "Keep running in the background", the daemon stops a while after its last window has gone.
  let unused_since = Date.now();
  unused_timer = setInterval(() => {
    if (options.keep_running || changes.client_count > 0 || read_desktop().keep_running_in_background) unused_since = Date.now();
    else if (Date.now() - unused_since >= unused_exit_ms) void shut_down();
  }, unused_check_ms);

  return { shut_down };
}

// ── Running ──────────────────────────────────────────────────────────────────

// Starts the daemon on the database and socket the window names in <PREFIX>_DB and <PREFIX>_SOCKET, and ends the
// process once it stops.
export async function run_daemon(app: App, env: NodeJS.ProcessEnv = process.env, extra: { services?: StartServices; routes?: AppRoutes; web_folder?: URL } = {}): Promise<void> {
  // On a phone, X-App's daemon service started this Node from the X-Tech Node runtime and named its start file.
  if (is_phone_node()) return run_phone_daemon({ app, argv: process.argv, env, start: start_daemon, ...(extra.services ? { services: extra.services } : {}), ...(extra.routes ? { routes: extra.routes } : {}) });
  const database_path = env[`${app.env_prefix}_DB`];
  if (!database_path) {
    console.error(`${app.id} daemon: ${app.env_prefix}_DB must name the database`);
    process.exit(2);
  }
  // A run on another database has a socket of its own.
  const socket_path = env[`${app.env_prefix}_SOCKET`] || daemon_socket_path({ app: app.id, data_file: database_path });
  // The sync port the system set, such as the one a NixOS module opened in the firewall; Settings cannot change it.
  const peer_port_text = env[`${app.env_prefix}_PEER_PORT`];
  const peer_port = peer_port_text ? Number(peer_port_text) : undefined;
  if (peer_port !== undefined && !(Number.isInteger(peer_port) && peer_port > 0 && peer_port < 65536)) {
    console.error(`${app.id} daemon: ${app.env_prefix}_PEER_PORT must be a port number`);
    process.exit(2);
  }

  try {
    // A fresh copy of this process, started as the window starts one, with the app's own variables and logging where this one does.
    const own_env = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[0].startsWith(`${app.env_prefix}_`) && entry[1] !== undefined));
    const log_file = env[`${app.env_prefix}_LOG`] || daemon_log_path(app.id);
    const restart = async (): Promise<void> => void (await start_daemon_process({ socket_path, script: process.argv[1]!, args: process.argv.slice(2), env: own_env, log_file }));
    const daemon = await start_daemon(app, { database_path, socket_path, on_stopped: () => process.exit(0), restart, declared_file: declared_file_of(app, env), icon_path: env[`${app.env_prefix}_ICON`] ?? null, ...(peer_port !== undefined ? { fixed_peer_port: peer_port } : {}), ...(extra.services ? { services: extra.services } : {}), ...(extra.routes ? { routes: extra.routes } : {}), ...(extra.web_folder ? { web_folder: fileURLToPath(extra.web_folder) } : {}) });
    // Another daemon on this database got there first, which is all that was asked for.
    if (!daemon) process.exit(0);
    console.log(`${app.id} daemon on ${socket_path}, using ${database_path}`);
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void daemon.shut_down());
  } catch (error) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exit(1);
  }
}
