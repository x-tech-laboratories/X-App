// The phone's page: it keeps its own database, answers its calls on it, and syncs with the devices it is paired with.
// Only the phone build loads it, so a browser never fetches SQLite.

// ── Imports ──────────────────────────────────────────────────────────────────

import { App as CapacitorApp } from "@capacitor/app";
import { strFromU8 } from "fflate";

import { keep_backing_up } from "../../backups.ts";
import type { Client } from "../../electron/bridge.ts";
import { args_in_order, type NamedParams } from "../../api_spec.ts";
import { phone_backups, type BackupFolderPlugin } from "../../phone_backups.ts";
import { phone_certificates } from "../../phone_certificates.ts";
import { phone_mesh, type LanDiscoveryPlugin } from "../../phone_mesh.ts";
import { folder_name_of, is_added_plugins, read_plugin_package, web_entry_of, type AddedPlugin, type AddedPlugins, type PluginPackage } from "../../plugin_package.ts";
import { read_setting, write_setting } from "../../settings.ts";
import { create_sync_peer, sync_device_methods } from "../../sync_peer.ts";
import { put_file, type SyncFileStore } from "../../sync_files.ts";
import { indexed_db_files, open_wasm_database, type FileStore } from "../../web/sqlite_wasm.ts";
import { local_sync_storage } from "../../web/sync_storage.ts";
import { tidy_database, tidy_every_ms, type SqlDatabase } from "../../sql.ts";
import { describe_call_error } from "../../web/errors.ts";
import { plain_words } from "../../sync_protocol.ts";
import { toast } from "../../web/react/toasts.tsx";
import { follow_device_link } from "../links.ts";
import type { App } from "../define.ts";
import { bytes_of_base64 } from "../outside_fetch.ts";
import { added_plugins_key, plugin_installs_table_name, plugins_changed_event, type PluginInstallMethods } from "../plugin_installs_table.ts";
import { desktop_plugin_base, type DataChange, type PageApi } from "../protocol.ts";
import { announce_on_network_key } from "./phone_storage_keys.ts";

// ── Api ──────────────────────────────────────────────────────────────────────

// The phone's comings and goings.
export interface PhoneLifecycle {
  addListener(event: "pause", listener: () => void): unknown;
  addListener(event: "resume", listener: () => void): unknown;
  // A link in the app's scheme opened the app, such as a computer's code for a phone scanned with the camera.
  addListener(event: "appUrlOpen", listener: (event: { url: string }) => void): unknown;
  // The link that started the app, when one did.
  getLaunchUrl?: () => Promise<{ url: string } | undefined>;
}

// What the app's own work on the phone is given, such as reminders it hands Android ahead of time.
export interface PhoneContext {
  // The open connection, which a restore replaces, so it is asked for each time.
  database: () => SqlDatabase;
  // The app's synced files kept on the phone; null for an app without any.
  files: SyncFileStore | null;
  // After the services wrote to the database themselves, such as a cover they fetched: every page hears of it.
  wrote: () => void;
}

export interface PhoneServices {
  // After every write here, every change from another device and each return to the app; a restore reloads the page.
  changed?: () => void;
}

export type StartPhoneServices = (context: PhoneContext) => PhoneServices | Promise<PhoneServices>;

// The phone's own unless a test hands in its own.
export interface PhoneOptions {
  lifecycle?: PhoneLifecycle;
  files?: FileStore;
  // Where the app's synced files are kept; their own IndexedDB database unless a test hands in its own.
  synced_files?: SyncFileStore;
  folder?: BackupFolderPlugin;
  // The app's own work beside its calls, started once the database is open.
  services?: StartPhoneServices;
  // Where the page keeps whether it looks for devices on the network, and an older version kept the backup schedule; the page's own localStorage unless a test hands in its own.
  storage?: Pick<Storage, "getItem" | "removeItem"> & Partial<Pick<Storage, "setItem">>;
  // Answers other devices and finds them on the network; X-App's XLibsPeerListener unless a test hands in its own.
  peer_listener?: LanDiscoveryPlugin;
  // Fetches a plugin zip from a web address; the global fetch unless a test hands in its own.
  fetch_plugin_bytes?: (url: string) => Promise<Uint8Array>;
}

// An older version kept the phone's backup schedule in the page's storage; it moves into the setting once.
function adopt_stored_schedule(app: App, database: SqlDatabase, storage: Pick<Storage, "getItem" | "removeItem"> | undefined): void {
  const key = `${app.id}-backup-schedule`;
  try {
    const saved = storage?.getItem(key);
    if (saved === null || saved === undefined) return;
    app.adopt_backup_schedule(database, JSON.parse(saved));
    storage!.removeItem(key);
  } catch {
    // No storage here, or a damaged schedule, which holds nothing worth keeping.
  }
}

function page_storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

// Each call runs straight on the database in this page; answers are promises, as they are on the other hosts.
function as_client<Methods extends { [Name in keyof Methods]: (...args: never[]) => unknown }>(methods: Methods, api: Partial<Record<string, NamedParams>> = {}): Client<Methods> {
  const entries = Object.entries(methods as Record<string, (...args: never[]) => unknown>).map(([name, method]) => [name, async (...args: never[]) => method(...(args_in_order(api[name], args) as never[]))]);
  return Object.fromEntries(entries) as Client<Methods>;
}

export async function android_api(app: App, options: PhoneOptions = {}): Promise<PageApi> {
  const lifecycle = options.lifecycle ?? CapacitorApp;
  const files = options.files ?? indexed_db_files(app.id);
  const database = await open_wasm_database({ files, file_name: app.database_file });

  // Backups go in a folder the user picks; a restored copy is brought up to date and sync asks again which copy wins.
  const kept = phone_backups({
    naming: app.backup_naming,
    database,
    ...(options.folder ? { folder: options.folder } : {}),
    after_restore: (restored) => {
      app.open_store(restored);
      app.sync_engine.forget_history(restored);
    },
  });
  const has_folder = async () => (await kept.folder_name()) !== "";

  // An upgrade is backed up first when there is a folder, since it cannot be undone any other way.
  if (app.needs_upgrade(database.connection) && (await has_folder())) await kept.create();
  app.open_store(database.connection);
  adopt_stored_schedule(app, database.connection, options.storage ?? page_storage());
  // Tidied on opening and on coming back after a day or more, so freed space leaves the phone's storage too.
  let tidied_at = Date.now();
  tidy_database(database.connection);
  await database.save_now();
  const keeper = keep_backing_up(kept, () => app.read_backup_schedule(database.connection));

  // The app's synced files, such as covers, apart from the database, which is saved whole after every change.
  const synced = app.synced_files ? (options.synced_files ?? indexed_db_files(`${app.id}-${app.synced_files.folder}`)) : null;

  let services: PhoneServices = {};
  const listeners = new Set<(change: DataChange | null) => void>();
  const event_listeners = new Map<string, Set<(data: unknown) => void>>();
  const emit_event = (event: string, data: unknown): void => {
    for (const listener of event_listeners.get(event) ?? []) listener(data);
  };

  // Added plugins travel in the synced setting with their zips in synced files; unpacked on demand from memory.
  const read_added_plugins = (): AddedPlugins => {
    const value = read_setting(database.connection, added_plugins_key);
    return is_added_plugins(value) ? value : {};
  };
  let last_added_snapshot = JSON.stringify(read_added_plugins());
  const unpacked_cache = new Map<string, PluginPackage>();
  const unpack_plugin = async (plugin: AddedPlugin): Promise<PluginPackage | null> => {
    const cached = unpacked_cache.get(plugin.file);
    if (cached) return cached;
    const bytes = await synced?.read(plugin.file);
    if (!bytes) return null;
    const pkg = read_plugin_package(bytes);
    unpacked_cache.set(plugin.file, pkg);
    return pkg;
  };

  const announce = (): void => {
    let change: DataChange | null = null;
    try {
      change = app.take_data_change(database.connection);
    } catch {
      // A database closed mid-restore cannot tell, so the page fetches everything.
    }
    for (const listener of listeners) listener(change);
    services.changed?.();
    const next_added = JSON.stringify(read_added_plugins());
    if (next_added !== last_added_snapshot) {
      last_added_snapshot = next_added;
      emit_event(plugins_changed_event, null);
    }
  };

  if (options.services) services = await options.services({ database: () => database.connection, files: synced, wrote: () => {
    app.record_writes(database.connection);
    announce();
  } });

  // The paired devices and keys stay in the app's private storage; before another copy replaces this one the data is
  // backed up to the folder, or beside the database while there is none.
  const before_sync_file = app.database_file.replace(/\.db$/, "") + "-before-sync.db";
  const back_up_before_replace = async () => ((await has_folder()) ? void (await kept.create()) : files.write(before_sync_file, database.export_bytes()));
  const storage = local_sync_storage({ key: `${app.id}-sync-peers`, back_up_before_replace });
  // An import is backed up first the same way.
  app.know_import_backup(() => database.connection, back_up_before_replace);
  // The phone's libp2p node reaches the app's daemons and takes calls they relay while the app is open, and the plugin
  // finds daemons and servers on the network.
  const kept_choices = options.storage ?? page_storage();
  let announce_on_network = kept_choices?.getItem(announce_on_network_key(app.id)) !== "false";
  const mesh = phone_mesh({ app: app.id, peer: () => sync, look_on_network: announce_on_network, ...(options.peer_listener ? { plugin: options.peer_listener } : {}) });
  const sync = create_sync_peer({
    app: app.id, require_peer_schema: app.require_peer_schema === true, engine: app.sync_engine, database: () => database.connection, storage, device_name: `${app.name} on Android`, device_kind: "phone", sync_port: app.ports.peer, on_remote_change: announce,
    quiet: () => !announce_on_network,
    set_announce_on_network: async (on) => {
      kept_choices?.setItem?.(announce_on_network_key(app.id), String(on));
      announce_on_network = on;
      await mesh.set_look_on_network(on);
    },
    addresses: () => mesh.addresses(), found_servers: () => mesh.found_servers(), peer_fetch: (address, path, init) => mesh.fetch(address, path, init), peer_stream: (address, signal) => mesh.open_wire(address, signal),
    ...(synced ? { files: { store: synced, referenced: app.synced_files!.referenced } } : {}),
    // A phone asks other devices but runs no command itself.
    commands: app.sync_commands(),
  });

  // Each kept file is read from IndexedDB once and shown from a blob address after; one not here yet is asked for
  // again later, once sync or the app's services have brought it.
  const file_sources = new Map<string, Promise<string>>();
  const file_src = (name: string): Promise<string> => {
    let source = file_sources.get(name);
    if (!source) {
      source = synced!.read(name).then((bytes) => (bytes ? URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>])) : ""));
      file_sources.set(name, source);
      void source.then((url) => url === "" && file_sources.delete(name));
    }
    return source;
  };

  // A phone may close the app at any moment once it is in the background, so the database is saved straight away.
  lifecycle.addListener("pause", () => void database.save_now());
  lifecycle.addListener("resume", () => {
    if (Date.now() - tidied_at >= tidy_every_ms) {
      tidied_at = Date.now();
      if (tidy_database(database.connection)) void database.save_now();
    }
    void sync.sync_now();
    services.changed?.();
  });
  sync.start();
  // An app built before the plugin was there still syncs; it only finds no devices on the network by itself.
  const mesh_started = mesh.start().catch(() => {});

  // A computer's code for a phone, scanned with the camera, opens the app on a link holding the computer's addresses:
  // the phone asks to link with it, or invites it from a group, and Sync shows the codes to compare.
  const scheme = app.link_scheme ?? app.id;
  const follow_link = async (url: string): Promise<void> => {
    await mesh_started;
    const followed = await follow_device_link(scheme, url, {
      in_group: () => sync.get_status().peers.length > 0,
      start_linking: sync.start_linking,
      invite_device: sync.invite_device,
    });
    if (!followed) return;
    if (typeof location !== "undefined") location.hash = "#/settings";
    if (!followed.linked) toast(`Couldn't link: ${plain_words(describe_call_error(followed.error))}`, { tone: "bad" });
  };
  lifecycle.addListener("appUrlOpen", (event) => void follow_link(event.url));
  void lifecycle.getLaunchUrl?.().then((launch) => (launch?.url ? follow_link(launch.url) : undefined), () => {});

  // Reads index.json and each added plugin's web files straight from its synced zip in IndexedDB.
  const read_plugin_file = async (path: string): Promise<string> => {
    const added = Object.values(read_added_plugins());
    if (path === "index.json") {
      const entries: string[] = [];
      const problems: { name: string; problem: string }[] = [];
      for (const plugin of added) {
        try {
          const pkg = await unpack_plugin(plugin);
          if (!pkg) continue;
          const web = web_entry_of(pkg);
          if (web) entries.push(`${folder_name_of(plugin.id)}/${web}`);
        } catch (error) {
          problems.push({ name: plugin.id, problem: error instanceof Error ? error.message : String(error) });
        }
      }
      return JSON.stringify({ entries, problems });
    }
    const slash = path.indexOf("/");
    if (slash <= 0) return "";
    const folder = path.slice(0, slash);
    const inner = path.slice(slash + 1);
    if (!inner || inner.startsWith("/") || inner.split("/").includes("..")) return "";
    const match = added.find((plugin) => folder_name_of(plugin.id) === folder);
    if (!match) return "";
    try {
      const pkg = await unpack_plugin(match);
      const file = pkg?.files[inner];
      return file ? strFromU8(file) : "";
    } catch {
      return "";
    }
  };

  const fetch_plugin_bytes = options.fetch_plugin_bytes ?? (async (url: string): Promise<Uint8Array> => {
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(`${url} answered ${answer.status}.`);
    return new Uint8Array(await answer.arrayBuffer());
  });

  const add_plugin_bytes = async (bytes: Uint8Array, url?: string): Promise<AddedPlugin> => {
    const unpacked = read_plugin_package(bytes);
    const file = await put_file(synced!, bytes);
    unpacked_cache.set(file, unpacked);
    const plugin: AddedPlugin = { id: unpacked.id, name: unpacked.name, version: unpacked.version, file, ...(url ? { url } : {}) };
    write_setting(database.connection, added_plugins_key, { ...read_added_plugins(), [plugin.id]: plugin });
    app.record_writes(database.connection);
    announce();
    return plugin;
  };

  const plugin_installs: PluginInstallMethods | null = synced ? {
    list_added_plugins: async () => Object.values(read_added_plugins()),
    add_plugin_from_url: async (url) => {
      if (!/^https:\/\//i.test(url)) throw new Error("A plugin's web address must start with https://.");
      return add_plugin_bytes(await fetch_plugin_bytes(url), url);
    },
    add_plugin_file: async (_name, base64) => add_plugin_bytes(bytes_of_base64(base64)),
    remove_added_plugin: async (id) => {
      const { [id]: _gone, ...rest } = read_added_plugins();
      write_setting(database.connection, added_plugins_key, rest);
      app.record_writes(database.connection);
      announce();
    },
  } : null;

  return {
    host: "android",
    // The page tells its own views of its writes, so a write here tells only the app's services.
    calls: as_client(app.bind_methods(() => database.connection, () => services.changed?.()), app.api_spec) as PageApi["calls"],
    ...(plugin_installs ? { tables: { [plugin_installs_table_name]: plugin_installs as unknown as Client<Record<string, (...args: never[]) => unknown>> } } : {}),
    device: as_client(sync_device_methods(sync)),
    certificates: phone_certificates(),
    backups: as_client(app.backup_methods(kept, () => database.connection, () => void keeper.check())),
    backup_folder: {
      name: kept.folder_name,
      // A first daily backup is taken as soon as a folder is picked.
      choose: async () => {
        const name = await kept.choose_folder();
        await keeper.check();
        return name;
      },
    },
    ...(synced ? { file_src, put_file: (bytes: Uint8Array) => put_file(synced, bytes), plugin_base: desktop_plugin_base, read_plugin_file } : {}),
    on_change: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    on_event: (event, listener) => {
      let set = event_listeners.get(event);
      if (!set) event_listeners.set(event, (set = new Set()));
      set.add(listener);
      return () => void set.delete(listener);
    },
  };
}
