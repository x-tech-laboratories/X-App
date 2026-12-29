// The base app's description of one X-app: its name, ports and files, and its features, each bringing tables, calls
// and settings. define_app puts them together into the one database every device keeps, the calls the page makes
// through whichever host it runs on, and the names every host shares, so the server, the daemon, the desktop window and
// the page are all run from the same object.

// ── Imports ──────────────────────────────────────────────────────────────────

import { page_only_calls, type ApiSpec, type MethodSpec, type PageOnlyCalls } from "../api_spec.ts";
import { call_grants } from "./call_grants.ts";
import { backup_naming, default_backup_schedule, type BackupMethods, type Backups, type BackupNaming } from "../backups.ts";
import type { BackupSchedule } from "../backup_protocol.ts";
import { as_caller, type Caller } from "../caller.ts";
import { apply_import, base_formats, catalogues_of, differing_refusal, file_content, format_context, preview_import, read_catalogue_tables, transfer_file, type Catalogue, type CatalogueOption, type CatalogueTables, type ExportFormat, type ImportFormat, type ImportPreview, type ImportReport, type KeepChoice, type TransferFile } from "../catalogues.ts";
import { transfer_plugin_host, transfer_plugin_kinds, type TransferPlugin } from "../transfer_plugins.ts";
import { certificate_method_names, type CertificateMethods } from "../certificate_protocol.ts";
import { connection_method_names, type ConnectionMethods } from "../connection_protocol.ts";
import { define_bridge, type Bridge } from "../electron/bridge.ts";
import type { FetchMethod, StreamCancelMethod, StreamChunk, StreamStartMethod } from "../electron/fetch.ts";
import { define_events, type EventsBridge } from "../electron/events.ts";
import type { History } from "../history.ts";
import type { AccountPrefsOptions } from "../server/account_prefs.ts";
import type { TokenScope } from "../server/account_store.ts";
import type { ScopeSpec } from "../server/declared_tokens.ts";
import type { McpListingMode } from "../server/mcp.ts";
import { local_mcp_method_names, type LocalMcpMethods } from "../local_mcp_protocol.ts";
import { create_settings_store, read_setting, settings_of, write_setting, type SettingSpec, type SettingsMethods, type SettingsStore, type SettingsStoreOptions } from "../settings.ts";
import { in_transaction, migrate, type MigrationStep, type SqlDatabase } from "../sql.ts";
import { create_sync_engine, type SyncedTable } from "../sync_engine.ts";
import type { FileReference } from "../sync_files.ts";
import { backup_method_names } from "../backups.ts";
import { is_sync_port, peer_listening_method_names, sync_device_method_names, sync_port_range, type PeerListeningMethods, type SyncDeviceMethods, type SyncStatus } from "../sync_protocol.ts";
import { remote_access_method_names, type RemoteAccessMethods } from "../remote_access_protocol.ts";
import type { SecurityHeadersOptions } from "../server/security_headers.ts";
import type { OutsideSites } from "./outside_fetch.ts";
import { hide_secrets, keep_secrets, type PluginKind, type PluginManifest, type PluginRecords } from "../plugins.ts";
import { added_plugin_files, added_plugins_key, plugin_installs_table, plugin_installs_table_name, plugins_key } from "./plugin_installs_table.ts";
import { permission_scopes_of, permissions_feature, type PermissionMethods } from "./permissions_feature.ts";
import type { Grant, PermissionScopes } from "../permissions.ts";
import { echo_stream, type DeviceStream } from "../device_streams.ts";
import { command_migrations, command_owner, command_tables, type CommandContext, type CommandSpec } from "../command_requests.ts";
import type { HostServices } from "./services.ts";
import { icon_count_switch } from "./icon_count.ts";
import { check_widgets, type WidgetSpec } from "./widgets.ts";
import { page_build_stamp, unknown_stamp, type About, type BuildStamp } from "./about.ts";
import { desktop_method_names, host_ability_method_names, type DataChange, type DesktopMethods, type DesktopSettingSpec, type HostAbilityMethods } from "./protocol.ts";

// ── Features ─────────────────────────────────────────────────────────────────

// A call runs where the database is: on the server, in the desktop app's daemon, or in the phone's page.
export type StoreMethod = (database: SqlDatabase, ...args: never[]) => unknown;

// The parts of a history the store runs, whatever the items are.
// drop_triggers takes its triggers off while migrations reshape the tables they name.
export type KeptHistory = Pick<History<unknown>, "synced_table" | "install" | "forget_touched" | "record" | "prune"> & Partial<Pick<History<unknown>, "drop_triggers">>;

// What a command's handler is told on the device asked: the device that asked, this one, and the host's database and services.
export interface AppCommandContext extends CommandContext {
  database: () => SqlDatabase;
  services: () => HostServices;
}

// A command other devices may ask of this one, in a declared Commands scope or the ordinary part; it runs on a daemon or server, never in a page.
export type AppCommand = CommandSpec<AppCommandContext>;

export interface Feature<Methods extends Record<string, StoreMethod> = Record<string, StoreMethod>> {
  id: string;
  // The commands it offers other devices, by name such as "lock".
  commands?: Readonly<Record<string, AppCommand>>;
  // Each step runs once, in order; a released step is never edited, only followed by a new one.
  migrations: readonly MigrationStep[];
  // Parents before children; every table the page writes syncs unless it is only this device's.
  tables: readonly SyncedTable[];
  // Names that read start with list_, get_, search_, lookup_ or export_, so a write is the only call that announces a change.
  methods: Methods;
  // What each call does and takes, for programs that reach them through MCP or the API.
  api: ApiSpec<Methods>;
  // The settings this feature owns, by key such as "budget.rollup_mode".
  settings?: Record<string, SettingSpec>;
  // Its tables are a catalogue every app exports and imports, named for its id unless it gives a label; false keeps them out.
  catalogue?: CatalogueOption;
  // The versions kept of the feature's items, recorded after every write and synced with them.
  histories?: readonly KeptHistory[];
  // Run each time the database opens, once it is up to date, such as to repair what an older version left.
  on_open?: (database: SqlDatabase) => void;
  // Run after every write, before its history is recorded, so the feature can catch up, such as on derived rows.
  after_write?: (database: SqlDatabase) => void;
}

// Every scope a synced table names, for itself or by a row's value, is one the app or X-App declares.
function checked_table_access(app: string, tables: readonly SyncedTable[], scopes: PermissionScopes): void {
  for (const table of tables) {
    const domain = table.access?.domain ?? "data";
    const named = [...(table.access?.scope === undefined ? [] : [table.access.scope]), ...Object.values(table.row_scope?.scopes ?? {})];
    if (table.device_column !== undefined) named.push("own");
    for (const scope of named) {
      if (!Object.hasOwn(scopes[domain] ?? {}, scope)) throw new Error(`${app}'s table ${table.name} names the ${domain} scope ${scope}, which no permission_scopes declares; declare it, such as permission_scopes: { ${domain}: { ${scope}: {} } }.`);
    }
    // A secret column or row, a secret setting among them, is in a Secrets scope the app or X-App declares.
    for (const scope of new Set([...Object.values(table.secret_columns ?? {}), ...Object.values(table.secret_keys ?? {})])) {
      // own is never declared: a secret column of a table with a device column is in it for the device its row is about.
      if (scope === "own") throw new Error(`${app}'s table ${table.name} keeps a secret in the secrets scope own, which only a row's device column gives; name a scope of its own and a device_column.`);
      if (!Object.hasOwn(scopes.secrets ?? {}, scope)) throw new Error(`${app}'s table ${table.name} keeps a secret in the secrets scope ${scope}, which no permission_scopes declares; declare it, such as permission_scopes: { secrets: { ${scope}: { sensitive: true } } }.`);
    }
  }
}

// X-App's own command: the device answers with its name and its time, so every app has something to ask.
const ping_command: AppCommand = { scope: "ping", handler: (_args, context) => ({ name: context.device_name, at: new Date().toISOString() }) };

// Sends back what it is sent, so a stream between two devices can be tried in every app.
const echo_command: AppCommand = { scope: "ping", stream: echo_stream };

// Each command has a plain name, one owner, and a Commands scope the app or X-App declared.
function checked_commands(app: string, sets: readonly Readonly<Record<string, AppCommand>>[], scopes: PermissionScopes): Readonly<Record<string, AppCommand>> {
  const merged: Record<string, AppCommand> = {};
  for (const set of sets) {
    for (const [name, command] of Object.entries(set)) {
      if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`${app}'s command ${name} needs a name of lower case letters, digits and underscores, starting with a letter.`);
      if (Object.hasOwn(merged, name)) throw new Error(`${app} offers the command ${name} twice; give one of them another name.`);
      if ((typeof command?.handler === "function") === (typeof command?.stream === "function")) throw new Error(`${app}'s command ${name} needs a handler, or a stream instead of one.`);
      if (command.scope !== undefined && !Object.hasOwn(scopes.commands ?? {}, command.scope)) throw new Error(`${app}'s command ${name} names the commands scope ${command.scope}, which no permission_scopes declares; declare it, such as permission_scopes: { commands: { ${command.scope}: {} } }.`);
      merged[name] = command;
    }
  }
  return merged;
}

export function define_feature<Methods extends Record<string, StoreMethod>>(feature: Feature<Methods>): Feature<Methods> {
  return feature;
}

// A call that only reads, so it announces no change and keeps no version.
export function is_read_only(method: string): boolean {
  return /^(list|get|search|lookup|export)_/.test(method);
}

// ── Catalogues ───────────────────────────────────────────────────────────────

// One format a catalogue is written in or read from, as list_transfer_formats names it.
export interface TransferFormat {
  // Such as "json", which export_catalogue and import_catalogue take.
  id: string;
  label: string;
  description?: string;
  // Without the dot; an import may take several.
  extensions: string[];
  media_type: string;
}

export interface CatalogueFormats {
  catalogue: string;
  label: string;
  tables: string[];
  exports: TransferFormat[];
  imports: TransferFormat[];
}

// The calls every app has for its catalogues, each a feature's synced tables.
export interface TransferMethods {
  list_transfer_formats: (database: SqlDatabase) => Promise<CatalogueFormats[]>;
  export_catalogue: (database: SqlDatabase, catalogue: string, format: string) => Promise<TransferFile>;
  get_import_preview: (database: SqlDatabase, catalogue: string, format: string, file: unknown) => Promise<ImportPreview>;
  import_catalogue: (database: SqlDatabase, catalogue: string, format: string, file: unknown, keep?: KeepChoice) => Promise<ImportReport>;
}

// The id of the feature that carries them.
export const transfer_owner = "transfer";

// ── Host tables ──────────────────────────────────────────────────────────────

// Where an app's work runs beside its data: the web server, or the desktop app's daemon.
export type HostKind = "server" | "desktop";

// A table of the app's own calls that a host answers itself rather than on the database, such as files it keeps or
// programs it runs. Its calls are described here, so every host, the page, MCP and OpenAPI know them; the app's
// services hand in what answers them as they start.
export interface HostTable<Methods = Record<string, (...args: never[]) => unknown>> {
  api: ApiSpec<Methods>;
  // The hosts that answer it.
  hosts: readonly HostKind[];
  // Who reaches it from the network or MCP: the owner, which anyone signed in is ("admin", the default, or "any", the
  // same since an install has one owner), or nobody, so only this computer's own window reaches it over the daemon's
  // socket ("none").
  network?: "admin" | "any" | "none";
  // Answered by the app's own REST routes rather than by its services: each call's spec names its route, such as
  // "GET /api/hosts/:name", which runs as the caller with their own sign-in, a GET only reading.
  routes?: boolean;
}

// The route a call of a route table runs, such as "GET /api/hosts/:name", or null for a call no route answers.
export function route_of(table: HostTable, method: string): string | null {
  if (!table.routes) return null;
  const route = (table.api as Record<string, { route?: unknown } | undefined>)[method]?.route;
  return typeof route === "string" ? route : null;
}

// The path a host table's calls are posted under, such as /api/stages/.
const host_table_route = (name: string) => `/api/${name}/`;

// ── Types ────────────────────────────────────────────────────────────────────

type UnionToIntersection<Union> = (Union extends unknown ? (value: Union) => void : never) extends (value: infer Both) => void ? Both : never;

// A call's answer while its work goes on, such as a library refresh: the caller has the answer at once, and the
// features' catch-up, the history and the other pages follow once the work has finished, as after any write.
export class Background<Answer> {
  readonly answer: Answer;
  readonly finished: Promise<unknown>;

  constructor(answer: Answer, finished: Promise<unknown>) {
    this.answer = answer;
    this.finished = finished;
  }
}

// What a call answers as the page makes it: a Background's answer, the call's own result otherwise.
type Answer<Result> = Result extends Background<infer Carried> ? Carried : Result;

type Bound<Methods> = {
  [Name in keyof Methods]: Methods[Name] extends (database: SqlDatabase, ...args: infer Args) => infer Result ? (...args: Args) => Answer<Result> : never;
};

type StoreMethodsOf<Features extends readonly Feature[]> = UnionToIntersection<Features[number]["methods"]>;

// Every call the page can make, as it makes them, without the database.
export type AppMethods<Features extends readonly Feature[]> = Bound<SettingsMethods & TransferMethods & PermissionMethods & StoreMethodsOf<Features>>;

// ── Definition ───────────────────────────────────────────────────────────────

export interface AppOptions<Features extends readonly Feature[]> {
  // The app's id and name, such as "x-budget" and "X-Budget".
  id: string;
  name: string;
  // Its environment variables' start, such as "X_BUDGET" for X_BUDGET_CONFIG.
  env_prefix: string;
  version: string;
  // One sentence for the server's --help, such as "Serves X-Budget as a web app and syncs its devices."
  summary: string;
  // What other programs reading the calls through MCP are told first.
  instructions: string;
  // The data in plain words, such as "budgets", for "Keep this device's budgets alike with your other devices".
  data_name: string;
  // The database file and the start of each backup's name, such as "budget.db" and "budget".
  database_file: string;
  backup_prefix: string;
  // The end of each backup's name, ".db" unless set, such as ".sqlite" for an app whose older backups were named so.
  backup_suffix?: string;
  // The web server's port, and the port other devices reach a desktop's sync on once it lets them connect.
  ports: { server: number; peer: number };
  // A server address as an example, such as "https://budget.example.org".
  server_example: string;
  features: Features;
  // Settings the whole app shares, such as the currency, beside the base's own.
  settings?: Record<string, SettingSpec>;
  settings_descriptions?: SettingsStoreOptions["descriptions"];
  setting_key_example?: string;
  // Keys with no spec of their own that an import still takes, such as "diet.target_protein" for any nutrient.
  settings_knows?: (key: string) => boolean;
  // A database laid out by a version older than the base's own bookkeeping, such as a versions table keyed another
  // way: when needed says so, the database is backed up and run brings it in line before any migration.
  upgrade_layout?: { needed: (database: SqlDatabase) => boolean; run: (database: SqlDatabase) => void };
  // What a token or an MCP client is told when it makes a call only the user at the page may make.
  page_only_refusal?: string;
  // The calls MCP offers in place of the page's, such as tools that take names rather than ids or do several of the
  // page's steps at once; each runs as the program caller, its writes recorded and announced like the page's.
  tools?: Feature;
  // How MCP lists the calls: "search" (unless set) offers search_tools, run_read_tool and run_tool, so a client reads a
  // call's schema only once it looks for it; "all" lists every call as its own tool (server/mcp's `listing`).
  mcp_listing?: McpListingMode;
  // The start of the server's access tokens, such as "cx" for cx_…; "xt" when not given.
  token_prefix?: string;
  // Deprecated, use a token's grants: narrower tokens by id, each reading plus its calls, still read and mapped onto grants.
  token_scopes?: Readonly<Record<string, TokenScope>>;
  // Parts of each permission domain granted apart, such as { commands: { power: { sensitive: true, wait: "10m" } } }.
  permission_scopes?: PermissionScopes;
  // The commands other devices may ask of this one beside its features', by name, such as { lock: { scope: "lock", handler } }.
  commands?: Readonly<Record<string, AppCommand>>;
  // How many days of changes the history keeps until the user chooses; 365 unless set.
  history_days?: number;
  // The desktop app's own switches beside the base's, kept on the computer, such as which notifications it shows.
  desktop_settings?: Readonly<Record<string, DesktopSettingSpec>>;
  // The scheme of the app's links, such as "x-notes" for x-notes://note/<id>, which open the desktop app on that page.
  link_scheme?: string;
  // The widgets it offers a desktop's sidebar, a phone's lock and home screens and Glass; X-App draws one that shows an entity, render_app's widget_views the others.
  widgets?: readonly WidgetSpec[];
  // The call whose answer is the count on the app's icon, such as "get_due_count": one of the app's own that only reads, needs no argument and answers a number.
  icon_count?: string;
  // The desktop app's own MCP endpoint on 127.0.0.1 for AI clients on the same computer, off until turned on in
  // Settings, on its own default port so several apps can run at once.
  local_mcp?: { default_port: number };
  // Files kept beside the database that travel with sync, such as covers: the folder they are kept in, and which of them
  // the data still names, so sync sends those and forgets the rest. The page shows one with file_src(name), and the
  // services keep them through context.files.
  synced_files?: { folder: string; referenced: (database: SqlDatabase) => (string | FileReference)[] };
  // The app's own plugin kinds, beside import and export; an app with any hands render_app their host as plugins: { host }.
  plugin_kinds?: readonly PluginKind[];
  // The import and export plugins the app ships, such as iCalendar for tasks; every app takes added ones too.
  transfer_plugins?: readonly TransferPlugin[];
  // The manifests of the plugins the app ships, whose secret fields the synced plugins setting hides from its readers.
  plugin_manifests?: readonly PluginManifest[];
  // Keeps the light, dark or system theme as a synced setting, theme, so every device shows the one picked last;
  // otherwise each browser and window keeps its own.
  synced_theme?: boolean;
  // Tables of calls the hosts answer themselves, by name, such as "stages" for /api/stages/<call>.
  host_tables?: Readonly<Record<string, HostTable>>;
  // The desktop daemon's "Let other devices connect": its calls, and its host tables but those kept to this computer,
  // served on its own address behind the owner's password, which this computer sets.
  remote_access?: boolean;
  // "portal" makes the desktop app a window onto a server chosen under Connections, running no daemon and keeping no
  // data, such as for an app whose one server holds everything; it keeps its own copy in a daemon unless set.
  desktop?: "daemon" | "portal";
  // "portal" makes the phone a window onto a daemon or server chosen under Connections, keeping no data of its own,
  // such as for an app whose work needs a computer; "daemon" also runs its daemon on the phone (phone_daemon); a phone keeps its own synced copy unless set.
  phone?: "device" | "portal" | "daemon";
  // The preferences the owner keeps on the server, such as their dashboards, each key with its check, as
  // server/account_prefs reads them; none unless set.
  account_prefs?: AccountPrefsOptions;
  // False for an app whose one server is the only copy of its data, such as one watching other machines: the server
  // keeps no sync peer and Settings shows no Sync section.
  sync?: boolean;
  // Refuse to sync with a device too old to say which migration steps it has run, for a release whose layout such a
  // device would sync wrongly; devices that say are always compared, and one keeping an older layout refused.
  require_peer_schema?: boolean;
  // Tokens a server's config declares under this key, each taking one of these scopes, as server/declared_tokens reads
  // them, so a script's or a scraper's token can live in a NixOS config.
  declared_tokens?: { key: string; scopes: Record<string, ScopeSpec>; limit_key?: string };
  // The server's answers carry a content security policy loading scripts only from the app, and refuse framing by
  // other sites, as server/security_headers sets them, with any directives of its own; off unless set.
  security_headers?: boolean | SecurityHeadersOptions;
  // Outside sites the page reaches with page().outside_fetch, such as a video site's API, which a browser's
  // cross-origin rules would block: sent from the desktop's main process, by the server for a browser, and with
  // Android's own HTTP on a phone.
  outside?: OutsideSites;
}

// The settings every app keeps: how long its history reaches back, and this device's backup schedule.
export const base_setting_defaults = {
  // How many days of changes the history keeps, each item keeping its newest version; 0 keeps them all.
  history_days: 365,
};

export const backup_schedule_key = "backup_schedule";

// The synced setting an app with synced_theme keeps its theme in.
export const theme_key = "theme";

const base_settings: Record<string, SettingSpec> = {
  ...settings_of(base_setting_defaults),
  // How this device backs up is its own, never synced.
  [backup_schedule_key]: { local: true },
};

export function is_backup_schedule(value: unknown): value is BackupSchedule {
  const schedule = value as BackupSchedule | null;
  return typeof schedule?.automatic === "boolean" && Number.isInteger(schedule.to_keep) && schedule.to_keep >= 0;
}

// What every host's backups can restore, beside listing, making and removing them.
export interface Restorable extends Backups {
  restore: (name: string) => Promise<void>;
}

// The events the desktop app's main process sends its pages: the data changed elsewhere, sync's status moved, or one
// of the app's own events its services emitted, by name.
// outside_chunk carries the pieces of an outside site's answer as they arrive.
export type AppEvents = { changed: DataChange | null; sync_status: SyncStatus; app_event: { event: string; data: unknown }; outside_chunk: StreamChunk };

// The desktop main process's requests to the app's outside sites, the answer's body following as outside_chunk events.
export interface OutsideMethods {
  outside_stream: StreamStartMethod;
  outside_stream_cancel: StreamCancelMethod;
}

export interface AppBridges<Methods extends Record<keyof Methods, (...args: never[]) => unknown>> {
  calls: Bridge<Methods>;
  device: Bridge<SyncDeviceMethods>;
  peer_listening: Bridge<PeerListeningMethods>;
  backups: Bridge<BackupMethods>;
  certificates: Bridge<CertificateMethods>;
  desktop: Bridge<DesktopMethods>;
  connections: Bridge<ConnectionMethods>;
  local_mcp: Bridge<LocalMcpMethods>;
  events: EventsBridge<AppEvents>;
  // What the host the page works on lets it reach: whether it is the owner there, and which host tables it answers.
  host: Bridge<HostAbilityMethods>;
  remote_access: Bridge<RemoteAccessMethods>;
  // The page's requests to its own server's routes, sent on by the main process with this device's token.
  fetch: Bridge<{ http_fetch: FetchMethod }>;
  // The page's requests to the app's outside sites, sent by the main process.
  outside: Bridge<OutsideMethods>;
  // One per host table, by its name.
  host_tables: Readonly<Record<string, Bridge<Record<string, (...args: never[]) => unknown>>>>;
}

// The synced plugins setting, each built-in plugin's secrets hidden from readers and kept when written back hidden.
function plugin_records_setting(manifests: readonly PluginManifest[]): SettingSpec {
  const records_of = (value: unknown): PluginRecords => (value && typeof value === "object" && !Array.isArray(value) ? (value as PluginRecords) : {});
  return {
    default: {},
    hide: (value) => hide_secrets([...manifests], records_of(value)),
    keep: (stored, incoming) => keep_secrets([...manifests], records_of(stored), records_of(incoming)),
  };
}

export function define_app<const Features extends readonly Feature[]>(options: AppOptions<Features>) {
  type Methods = AppMethods<Features>;

  // A daemon's sync listens on the app's peer port unless its user picks another, so the default sits in the range.
  if (!is_sync_port(options.ports.peer)) {
    throw new Error(`${options.name}'s sync port ${options.ports.peer} must be from ${sync_port_range.lowest} to ${sync_port_range.highest}.`);
  }

  // ── Settings ─────────────────────────────────────────────────────────

  const declares = (key: string): boolean => Object.hasOwn(options.settings ?? {}, key) || options.features.some((feature) => Object.hasOwn(feature.settings ?? {}, key));

  const own_base_settings = {
    ...(options.history_days === undefined ? base_settings : { ...base_settings, history_days: { ...base_settings.history_days, default: options.history_days } }),
    ...(options.synced_theme ? { [theme_key]: { default: "system" } } : {}),
    // Every app takes plugins, at least its import and export plugins.
    [added_plugins_key]: { default: {} },
    // An app that declares the plugins setting itself keeps its own.
    ...(!declares(plugins_key) ? { [plugins_key]: plugin_records_setting([...(options.plugin_manifests ?? []), ...(options.transfer_plugins ?? [])]) } : {}),
  };
  const settings_store: SettingsStore = create_settings_store([own_base_settings, options.settings ?? {}, ...options.features.map((feature) => feature.settings ?? {})], {
    app: { id: options.id, name: options.name },
    ...(options.settings_descriptions ? { descriptions: options.settings_descriptions } : {}),
    ...(options.setting_key_example ? { key_example: options.setting_key_example } : {}),
    ...(options.settings_knows ? { knows: options.settings_knows } : {}),
  });
  const settings_feature: Feature = { id: settings_store.id, migrations: settings_store.migrations, tables: settings_store.tables, methods: { ...settings_store.methods }, api: settings_store.api as ApiSpec<Record<string, StoreMethod>> };

  // ── Catalogues ───────────────────────────────────────────────────────

  // Each of the app's features with synced tables is a catalogue, written and read as JSON and CSV.
  const catalogues: readonly Catalogue[] = catalogues_of(options.features as readonly Feature[]);
  const app_info = { id: options.id, name: options.name, version: options.version };

  // Each host's backup of the database it opened, made before an import writes; a test's own store has none.
  const import_backups = new Set<{ database: () => SqlDatabase; back_up: () => Promise<void> }>();

  async function back_up_before_import(database: SqlDatabase): Promise<void> {
    for (const host of import_backups) if (host.database() === database) return host.back_up();
  }

  function catalogue_of(id: string): Catalogue {
    const catalogue = catalogues.find((each) => each.id === id);
    if (!catalogue) throw new Error(`${options.name} has no catalogue ${id}; it has ${catalogues.map((each) => each.id).join(", ") || "none"}.`);
    return catalogue;
  }

  // The app's import and export plugins, run beside the data; their formats follow JSON's and CSV's.
  const transfer_plugins = transfer_plugin_host(app_info, options.transfer_plugins ?? [], ["json", "csv"]);
  const plugin_kinds: readonly PluginKind[] = [...transfer_plugin_kinds, ...(options.plugin_kinds ?? [])];

  // The plugins the database's synced plugins setting turns off are left out.
  async function formats_of(database: SqlDatabase, catalogue: Catalogue): Promise<{ exports: Record<string, ExportFormat>; imports: Record<string, ImportFormat> }> {
    const base = base_formats(catalogue);
    const records = read_setting(database, plugins_key);
    const added = await transfer_plugins.formats(catalogue.id, records && typeof records === "object" && !Array.isArray(records) ? (records as PluginRecords) : {});
    return { exports: { ...base.exports, ...added.exports }, imports: { ...base.imports, ...added.imports } };
  }

  function format_of<Format>(formats: Record<string, Format>, id: string, catalogue: Catalogue): Format {
    if (!Object.hasOwn(formats, id)) throw new Error(`${catalogue.label} has no format ${id}; it has ${Object.keys(formats).join(", ")}.`);
    return formats[id]!;
  }

  // A file read by its format into the catalogue's rows.
  async function read_file(database: SqlDatabase, catalogue_id: string, format_id: string, file: unknown): Promise<{ catalogue: Catalogue; tables: CatalogueTables }> {
    const catalogue = catalogue_of(catalogue_id);
    const format = format_of((await formats_of(database, catalogue)).imports, format_id, catalogue);
    const { content, name } = file_content(file);
    return { catalogue, tables: await format.read(content, format_context(database, app_info, catalogue, { kept: true, ...(name ? { file_name: name } : {}) })) };
  }

  const transfer_methods: TransferMethods = {
    list_transfer_formats: (database) => Promise.all(catalogues.map(async (catalogue) => {
      const { exports, imports } = await formats_of(database, catalogue);
      return {
        catalogue: catalogue.id,
        label: catalogue.label,
        tables: catalogue.tables.map((table) => table.name),
        exports: Object.entries(exports).map(([id, format]) => ({ id, label: format.label, ...(format.description ? { description: format.description } : {}), extensions: [format.extension], media_type: format.media_type })),
        imports: Object.entries(imports).map(([id, format]) => ({ id, label: format.label, ...(format.description ? { description: format.description } : {}), extensions: [...format.extensions], media_type: format.media_type })),
      };
    })),
    export_catalogue: async (database, catalogue_id, format_id) => {
      const catalogue = catalogue_of(catalogue_id);
      const format = format_of((await formats_of(database, catalogue)).exports, format_id, catalogue);
      const context = format_context(database, app_info, catalogue);
      return transfer_file(await format.write(read_catalogue_tables(database, catalogue), context), format, context);
    },
    get_import_preview: async (database, catalogue_id, format_id, file) => {
      const { catalogue, tables } = await read_file(database, catalogue_id, format_id, file);
      return preview_import(database, catalogue, tables);
    },
    import_catalogue: async (database, catalogue_id, format_id, file, keep) => {
      const { catalogue, tables } = await read_file(database, catalogue_id, format_id, file);
      const preview = preview_import(database, catalogue, tables);
      if (preview.differing.length > 0 && keep === undefined) throw new Error(differing_refusal(preview.differing.length));
      // Nothing is written before a backup of what is kept now, unless the file brings nothing new.
      if (preview.added + preview.differing.length > 0) await back_up_before_import(database);
      return apply_import(database, catalogue, tables, keep);
    },
  };

  const file_schema = { description: "The file: its text, or { name, text } or { name, base64 } as export_catalogue answers; the name tells a lone CSV's table." };
  const transfer_api: ApiSpec<TransferMethods> = {
    list_transfer_formats: { description: `Each of ${options.name}'s catalogues with its tables and the formats it is exported in and imported from, by id, such as json and csv.`, params: [], grant: "data:view" },
    export_catalogue: {
      description: "One catalogue as a file in the format given: its name, media type, and its text or, for a zip, its bytes as base64. JSON is one file holding every table as rows by column name; CSV is one file per table, zipped when there are several.",
      params: [{ name: "catalogue", schema: { type: "string", description: "The catalogue's id from list_transfer_formats." } }, { name: "format", schema: { type: "string", description: "The format's id, such as json." } }],
    },
    get_import_preview: {
      description: "What importing a file would do, writing nothing: how many rows it adds, how many are already kept alike, and each row kept under the same key with different values, field by field as mine and theirs.",
      params: [{ name: "catalogue", schema: { type: "string" } }, { name: "format", schema: { type: "string" } }, { name: "file", schema: file_schema }],
    },
    import_catalogue: {
      description: "Imports a file into one catalogue after backing up: rows are matched by their table's key, new ones added, and rows the file lacks left alone. Where a row differs from the one kept, keep says which wins: \"mine\", \"theirs\", or one of them per row under \"<table>/<key>\"; with differing rows and no keep it is refused, so see get_import_preview first.",
      params: [
        { name: "catalogue", schema: { type: "string" } },
        { name: "format", schema: { type: "string" } },
        { name: "file", schema: file_schema },
        { name: "keep", schema: { description: "\"mine\", \"theirs\", or an object of them by \"<table>/<key>\"." }, optional: true },
      ],
      destructive: true,
      // Importing is Manage, as restoring and wiping are.
      grant: "data:manage",
    },
  };
  const transfer_feature: Feature = { id: transfer_owner, migrations: [], tables: [], methods: { ...transfer_methods } as unknown as Record<string, StoreMethod>, api: transfer_api as ApiSpec<Record<string, StoreMethod>> };

  // Each device's own list of what it allows the others, and the published row the others read it from.
  const permission_scopes = permission_scopes_of(options.name, options.permission_scopes);
  const permission_feature = permissions_feature(permission_scopes);

  // Requests other devices make of this one and their results, which every app keeps, with X-App's own ping.
  const command_feature: Feature = { id: command_owner, migrations: command_migrations, tables: command_tables, methods: {}, api: {}, catalogue: false, commands: { ping: ping_command, echo: echo_command } };

  // Which build answers: the page's own stamp until a daemon or server tells what it read at start (know_build).
  let build: BuildStamp = page_build_stamp() ?? unknown_stamp;
  const about_feature: Feature = {
    id: "about",
    migrations: [],
    tables: [],
    catalogue: false,
    methods: { get_about: (): About => ({ name: options.name, version: options.version, ...build }) },
    api: { get_about: { description: "Which build of the app answers: its name and version, the release build number and the commit it was built from (null where the build did not say), the X-App version inside it, its SPDX licence and its source repository.", params: [] } },
  };

  const features: readonly Feature[] = [settings_feature, transfer_feature, permission_feature, command_feature, about_feature, ...(options.features as readonly Feature[])];
  check_widgets(options.name, options.widgets ?? []);
  const commands = checked_commands(options.name, [...features.map((feature) => feature.commands ?? {}), options.commands ?? {}], permission_scopes);

  // What sync needs to answer requests: each command's scope, and its handler run with the host's database and services.
  function sync_commands(host?: { database: () => SqlDatabase; services: () => HostServices }) {
    return {
      scope_of: (command: string): string | undefined | null => (Object.hasOwn(commands, command) && commands[command]!.handler ? commands[command]!.scope : null),
      stream_scope_of: (command: string): string | undefined | null => (Object.hasOwn(commands, command) && commands[command]!.stream ? commands[command]!.scope : null),
      ...(host ? {
        run: (command: string, args: unknown, context: CommandContext) => commands[command]!.handler!(args, { ...context, ...host }),
        run_stream: (command: string, stream: DeviceStream, args: unknown, context: CommandContext) => commands[command]!.stream!(stream, args, { ...context, ...host }),
      } : {}),
    };
  }
  const histories = features.flatMap((feature) => feature.histories ?? []);

  // ── Sync ─────────────────────────────────────────────────────────────

  // A history's versions sync like its items; versions are recorded by the device that made a change, never on arrival.
  const synced_tables = [...features.flatMap((feature) => feature.tables), ...histories.map((history) => history.synced_table)];
  checked_table_access(options.name, synced_tables, permission_scopes);
  const sync_engine = create_sync_engine({
    permission_scopes,
    tables: synced_tables,
    after_apply: (database) => histories.forEach((history) => history.forget_touched(database)),
  });

  // Where each open connection's last announced change reached, so the next one names only the tables written since.
  const announced = new WeakMap<SqlDatabase, { generation: string; seq: number }>();

  // The synced tables changed since the last call for this connection; the first call, and any after a restore, cannot tell.
  function take_data_change(database: SqlDatabase): DataChange | null {
    const { generation, last_seq } = sync_engine.read_state(database);
    const since = announced.get(database);
    const { tables, up_to_seq } = sync_engine.changed_tables_since(database, since?.seq ?? last_seq);
    announced.set(database, { generation, seq: up_to_seq });
    if (!since || since.generation !== generation || since.seq > last_seq) return null;
    return { tables };
  }

  // ── Opening ──────────────────────────────────────────────────────────

  // Whether a database already holding data has steps to run, so it can be backed up before its schema is upgraded.
  function needs_upgrade(database: SqlDatabase): boolean {
    if (options.upgrade_layout?.needed(database)) return true;
    const has_versions = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_versions'").get();
    if (!has_versions) return false;
    return features.some((feature) => {
      const row = database.prepare("SELECT version FROM schema_versions WHERE owner = ?").get(feature.id) as { version: number } | undefined;
      return (row?.version ?? 0) < feature.migrations.length;
    });
  }

  // Brings an open connection up to date and sets sync to stamp every change; run once each time the database opens.
  function open_store(database: SqlDatabase): void {
    database.exec("PRAGMA foreign_keys = ON");
    if (options.upgrade_layout?.needed(database)) options.upgrade_layout.run(database);
    // Sync's and history's triggers name columns, so they come off while a step reshapes a table; install puts them back.
    // Each group is one transaction: a commit per trigger made opening take seconds where every commit waits on the disk.
    in_transaction(database, () => {
      sync_engine.drop_triggers(database);
      for (const history of histories) history.drop_triggers?.(database);
    });
    // Each feature keeps its own schema version, so features grow apart without renumbering each other's steps.
    for (const feature of features) migrate(database, feature.migrations, { owner: feature.id });
    migrate_legacy_history_days(database);
    in_transaction(database, () => {
      for (const history of histories) history.install(database);
      sync_engine.install(database);
    });
    for (const feature of features) feature.on_open?.(database);
    // What opening changed, such as rows an upgrade moved, is kept as a change made on this device.
    for (const history of histories) history.record(database);
    prune_history(database);
    pruned_at.set(database, Date.now());
  }

  // Older apps kept history retention under history.keep_days; move it once to history_days.
  function migrate_legacy_history_days(database: SqlDatabase): void {
    const old = read_setting(database, "history.keep_days");
    if (old === undefined) return;
    if (read_setting(database, "history_days") === undefined) write_setting(database, "history_days", old);
    database.prepare("DELETE FROM settings WHERE key = 'history.keep_days'").run();
  }

  // Versions older than the days set go, each item keeping its newest; 0 keeps them all.
  function prune_history(database: SqlDatabase): void {
    const days = Math.floor(Number(settings_store.value_of(database, "history_days")));
    if (!(days > 0)) return;
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    for (const history of histories) history.prune(database, cutoff);
  }

  // When each connection's history was last pruned, so a server that runs for weeks still prunes once a day.
  const pruned_at = new WeakMap<SqlDatabase, number>();
  const prune_every_ms = 24 * 60 * 60 * 1000;

  function prune_daily(database: SqlDatabase): void {
    const last = pruned_at.get(database);
    if (last !== undefined && Date.now() - last < prune_every_ms) return;
    pruned_at.set(database, Date.now());
    prune_history(database);
  }

  // ── Calls ────────────────────────────────────────────────────────────

  const all_methods: Record<string, (database: SqlDatabase, ...args: unknown[]) => unknown> = Object.assign({}, ...features.map((feature) => feature.methods));
  const method_names = Object.keys(all_methods) as (keyof Methods & string)[];

  // Every call described once, for MCP and OpenAPI.
  const api_spec = Object.assign({}, ...features.map((feature) => feature.api)) as ApiSpec<Methods>;

  // The calls a spec marks page-only and the writes of settings only the user may change, which every host refuses a
  // token and an MCP client.
  // A token scope may only name calls the app answers, its own or a host table's.
  for (const [id, scope] of Object.entries(options.token_scopes ?? {})) {
    const unknown = scope.calls.filter((call) => !Object.hasOwn(all_methods, call) && !Object.values(options.host_tables ?? {}).some((table) => Object.hasOwn(table.api, call)));
    if (unknown.length > 0) throw new Error(`${options.name}'s token scope ${id} names ${unknown.join(", ")}, which the app has no call for.`);
  }

  const { icon_count } = options;
  if (icon_count !== undefined && !(Object.hasOwn(all_methods, icon_count) && is_read_only(icon_count))) throw new Error(`${options.name}'s icon_count names ${icon_count}, which is not one of the app's calls that only read, such as get_due_count.`);
  const count_params = icon_count === undefined ? [] : ((api_spec as Partial<Record<string, MethodSpec>>)[icon_count]?.params ?? []);
  const needed = count_params.filter((param) => !param.optional).map((param) => param.name);
  if (needed.length > 0) throw new Error(`${options.name}'s icon_count names ${icon_count}, which cannot be called without ${needed.join(", ")}.`);

  const page_only: PageOnlyCalls = page_only_calls(api_spec, { rule: settings_store.is_user_only_call, ...(options.page_only_refusal ? { refusal: options.page_only_refusal } : {}) });

  // The calls run on the database given as the caller given, telling on_change after each write so the other pages
  // and devices hear of it.
  function bind_methods(database: () => SqlDatabase, on_change: () => void, caller: Caller = "page"): Methods {
    return bind_table(all_methods, database, on_change, caller) as Methods;
  }

  // Any table of calls run on the database as the caller, each write followed by the features' catch-up, its versions
  // recorded and on_change told.
  function bind_table(table: Record<string, (database: SqlDatabase, ...args: unknown[]) => unknown>, database: () => SqlDatabase, on_change: () => void, caller: Caller): Record<string, (...args: unknown[]) => unknown> {
    const bound = Object.keys(table).map((name) => {
      const method = table[name]!;
      const call = (...args: unknown[]): unknown => {
        const result = as_caller(caller, () => method(database(), ...args));
        if (is_read_only(name)) return result;
        const done = (value: unknown) => {
          for (const feature of features) feature.after_write?.(database());
          for (const history of histories) history.record(database());
          prune_daily(database());
          on_change();
          return value;
        };
        if (result instanceof Promise) return result.then(done);
        if (!(result instanceof Background)) return done(result);
        // The write so far is announced now, and again once the work it left running has finished.
        done(undefined);
        void result.finished.then(() => done(undefined), () => done(undefined));
        return result.answer;
      };
      return [name, call];
    });
    return Object.fromEntries(bound);
  }

  // After the app's own work wrote to the database outside a call, such as a job's progress: the features catch up and
  // the versions are recorded, as after a call that writes.
  function record_writes(database: SqlDatabase): void {
    for (const feature of features) feature.after_write?.(database);
    for (const history of histories) history.record(database);
    prune_daily(database);
  }

  // What MCP offers: the app's own tools when it has them, otherwise the page's calls.
  const tools = options.tools;
  const mcp = {
    api: (tools ? tools.api : api_spec) as ApiSpec<Record<string, StoreMethod>>,
    listing: options.mcp_listing ?? "search",
    page_only: tools ? page_only_calls(tools.api, options.page_only_refusal ? { refusal: options.page_only_refusal } : {}) : page_only,
    // Runs one tool by name as the program caller, refusing a name it does not offer.
    call: (database: () => SqlDatabase, on_change: () => void, method: string, args: unknown[]): unknown => {
      const table = (tools ? tools.methods : all_methods) as Record<string, (database: SqlDatabase, ...args: unknown[]) => unknown>;
      if (!Object.hasOwn(table, method)) throw new Error(`${options.name} has no tool ${method}`);
      return bind_table({ [method]: table[method]! }, database, on_change, "program")[method]!(...args);
    },
  };

  // ── Backups ──────────────────────────────────────────────────────────

  // Names such as budget-2026-06-10T09-30-00Z-auto.db.
  const naming: BackupNaming = backup_naming(options.backup_prefix, options.backup_suffix ?? ".db");

  // This device's schedule, kept in a settings row that never syncs.
  function read_backup_schedule(database: SqlDatabase): BackupSchedule {
    const stored = read_setting(database, backup_schedule_key);
    return is_backup_schedule(stored) ? stored : default_backup_schedule;
  }

  // A schedule an older version kept apart from the database, such as in backup-schedule.json, moves into the setting
  // once, unless the setting holds one already; a damaged one is dropped.
  function adopt_backup_schedule(database: SqlDatabase, saved: unknown): void {
    if (read_setting(database, backup_schedule_key) !== undefined || !is_backup_schedule(saved)) return;
    write_setting(database, backup_schedule_key, { automatic: saved.automatic, to_keep: saved.to_keep });
  }

  // The page's backup calls on any host's backups; a new schedule is checked at once, such as to take a first daily backup.
  function backup_methods(kept: Restorable, database: () => SqlDatabase, check_schedule: () => void): BackupMethods {
    return {
      list_backups: kept.list,
      create_backup: () => kept.create(),
      restore_backup: kept.restore,
      remove_backup: kept.remove,
      get_backup_schedule: () => read_backup_schedule(database()),
      set_backup_schedule: (schedule) => {
        if (!is_backup_schedule(schedule)) throw new Error("A schedule needs automatic as true or false and a whole number to keep.");
        write_setting(database(), backup_schedule_key, schedule);
        check_schedule();
      },
    };
  }

  // ── Bridges ──────────────────────────────────────────────────────────

  // The app's host tables, and the added plugins' when it takes plugins.
  const own_host_tables: Readonly<Record<string, HostTable>> = {
    ...options.host_tables,
    [plugin_installs_table_name]: plugin_installs_table as unknown as HostTable,
  };
  // The app's synced files, carrying the added plugins' zips beside its own.
  const own_files = options.synced_files;
  const synced_files = { folder: own_files?.folder ?? "files", referenced: (database: SqlDatabase) => [...(own_files?.referenced(database) ?? []), ...added_plugin_files(database)] };

  const prefix = options.id.replaceAll("-", "_");
  const bridges: AppBridges<Methods> = {
    calls: define_bridge<Methods>(prefix, method_names as never),
    // Sync with the paired devices: this device's own, or in a browser the server's, which the owner signed in there reaches.
    device: define_bridge<SyncDeviceMethods>(`${prefix}_device`, sync_device_method_names),
    // Whether other devices may reach this computer's sync, and on which port.
    peer_listening: define_bridge<PeerListeningMethods>(`${prefix}_peer_listening`, peer_listening_method_names),
    // Backups of this device's data, or in a browser, of the server's, which the owner signed in there reaches.
    backups: define_bridge<BackupMethods>(`${prefix}_backups`, backup_method_names),
    // Server certificates the user chose to trust, such as a home sync server's self-signed one.
    certificates: define_bridge<CertificateMethods>(`${prefix}_certificates`, certificate_method_names),
    // The desktop app's own settings and quitting it completely.
    desktop: define_bridge<DesktopMethods>(`${prefix}_desktop`, desktop_method_names),
    // The daemons the desktop app can work on: this computer's, or a server signed in to as this device.
    connections: define_bridge<ConnectionMethods>(`${prefix}_connections`, connection_method_names),
    // The desktop app's own MCP endpoint, for AI clients on the same computer.
    local_mcp: define_bridge<LocalMcpMethods>(`${prefix}_local_mcp`, local_mcp_method_names),
    events: define_events<AppEvents>(`${prefix}_events`),
    host: define_bridge<HostAbilityMethods>(`${prefix}_host`, host_ability_method_names),
    fetch: define_bridge<{ http_fetch: FetchMethod }>(`${prefix}_fetch`, ["http_fetch"]),
    outside: define_bridge<OutsideMethods>(`${prefix}_outside`, ["outside_stream", "outside_stream_cancel"]),
    // Letting other devices reach this computer's daemon, answered over its socket alone.
    remote_access: define_bridge<RemoteAccessMethods>(`${prefix}_remote`, remote_access_method_names),
    host_tables: Object.fromEntries(Object.entries(own_host_tables).map(([name, table]) => [name, define_bridge(`${prefix}_${name}`, Object.keys(table.api) as never)])),
  };

  // ── Host tables ──────────────────────────────────────────────────────

  const host_tables: Readonly<Record<string, HostTable>> = own_host_tables;

  // The tables a kind of host answers, and of those, the ones the network and MCP reach.
  function tables_on(kind: HostKind, from_network: boolean): string[] {
    return Object.entries(host_tables)
      .filter(([, table]) => table.hosts.includes(kind) && !(from_network && table.network === "none"))
      .map(([name]) => name);
  }

  // A route table's call only reads when its route is a GET; any other call by its name.
  const route_reads = new Map(Object.values(host_tables).flatMap((table) => Object.keys(table.api).flatMap((method) => {
    const route = route_of(table, method);
    return route === null ? [] : [[method, route.startsWith("GET ")] as const];
  })));
  const app_is_read_only = (method: string): boolean => route_reads.get(method) ?? is_read_only(method);

  // What a token needs to make each call, the host tables' and MCP's own tools included, as server/token_access checks it.
  const grants_of_call = call_grants({
    app: options.name,
    features,
    others: Object.assign({}, tools?.api, ...Object.values(host_tables).map((table) => table.api)) as Record<string, MethodSpec>,
    every_table_feature: transfer_owner,
    scopes: permission_scopes,
    is_read_only: app_is_read_only,
  });

  // Deprecated: a token scope's grants, read and every call it names at what that call needs, as an old token kept to it is adopted.
  function token_scope_grants(id: string): Grant[] | null {
    const scope = options.token_scopes?.[id];
    return scope ? scope.calls.flatMap((call) => grants_of_call(call)) : null;
  }

  // The table one of the host tables' calls belongs to, or null for any other call.
  function table_of_call(method: string, kind: HostKind): string | null {
    return tables_on(kind, true).find((name) => Object.hasOwn(host_tables[name]!.api, method)) ?? null;
  }

  return {
    ...options,
    ...(icon_count === undefined ? {} : { desktop_settings: { ...icon_count_switch, ...options.desktop_settings } }),
    features,
    // The app's permission scopes with X-App's own.
    permission_scopes,
    // The commands other devices may ask of this one, X-App's ping included, and what sync answers them with.
    commands,
    sync_commands,
    // A daemon or server tells which build it is, as read at start (build_stamp's read_build_stamp).
    know_build: (stamp: BuildStamp): void => void (build = stamp),
    catalogues,
    plugin_kinds,
    // The import and export plugins the app ships, for its Plugins section to list.
    transfer_plugins: options.transfer_plugins ?? [],
    // Whether the app has plugins or a plugins setting of its own, so it gives its page the host of them itself.
    has_own_plugins: Boolean(options.plugin_kinds?.length || options.plugin_manifests?.length || declares(plugins_key)),
    // The host gives the plugins in its plugins folder, their server side, in place of those it gave before.
    set_added_transfer_plugins: (plugins: readonly TransferPlugin[]): Promise<void> => transfer_plugins.set_added(plugins),
    // A host says how it backs up the database it opened, so an import into it is backed up first; the answer forgets it.
    know_import_backup: (database: () => SqlDatabase, back_up: () => Promise<void>): (() => void) => {
      const host = { database, back_up };
      import_backups.add(host);
      return () => void import_backups.delete(host);
    },
    settings_store,
    setting_defaults: settings_store.defaults,
    sync_engine,
    take_data_change,
    needs_upgrade,
    open_store,
    method_names,
    api_spec,
    is_read_only: app_is_read_only,
    page_only,
    bind_methods,
    record_writes,
    mcp,
    backup_naming: naming,
    read_backup_schedule,
    adopt_backup_schedule,
    backup_methods,
    bridges,
    ...(synced_files ? { synced_files } : {}),
    host_tables,
    tables_on,
    table_of_call,
    grants_of_call,
    token_scope_grants,
    host_table_path: host_table_route,
  };
}

// The calls of whichever app a host runs, so the server, daemon, window and page take every app; an app's own code
// keeps its typed calls from define_app.
type ErasedCalls = any;

// Any X-app as define_app made it, as the hosts that run one whatever its calls see it.
export type App = Omit<ReturnType<typeof define_app<readonly Feature[]>>, "bridges" | "bind_methods" | "api_spec" | "method_names"> & {
  bridges: AppBridges<ErasedCalls>;
  bind_methods: (database: () => SqlDatabase, on_change: () => void, caller?: Caller) => ErasedCalls;
  api_spec: ApiSpec<ErasedCalls>;
  method_names: readonly string[];
};

// The calls of an app define_app made, such as AppMethodsOf<typeof app>.
export type AppMethodsOf<Defined> = Defined extends { bind_methods: (...args: never[]) => infer Methods } ? Methods : never;
