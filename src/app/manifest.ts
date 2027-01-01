// An app as one object: who it is, the entities it declares, its commands, pages and widgets, and its own functions under
// where they run (the daemon, the server, the page) and what runs them (a schedule, a change, a key). define_app only
// takes the object, so nothing here runs anything: X-App's build (app_build) writes each host's entry from it and leaves
// out of each what only another host runs (config/manifest_split), so one file can hold them all.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { ReactNode } from "react";

import type { Caller } from "../caller.ts";
import type { EntityAddedAt, EntityAddResult, EntityCall, EntityChanges, EntityField, EntityKey, EntityRecord, HasUpdate, IsOrdered, MovedUnder } from "../entity.ts";
import type { ItemFields } from "../items.ts";
import type { SecurityHeadersOptions } from "../server/security_headers.ts";
import type { SettingsMethods } from "../settings.ts";
import type { SqlDatabase } from "../sql.ts";
import type { LauncherAction } from "../config/launcher_actions.ts";
import type { Shortcut } from "../web/react/shortcuts.ts";
import type { IconGlyph } from "../web/react/icons.tsx";
import type { AppOptions, Feature } from "./define.ts";
import type { DesktopOptions } from "./desktop.ts";
import type { EntityWidget } from "./entity_widgets.ts";
import type { ItemKind as HistoryItemKind, Snapshot } from "./item_history.ts";
import type { AppNotice } from "./protocol.ts";
import type { AppRoutes, HostContext, ServedTable } from "./services.ts";
import type { AppPage, AppPages } from "./web/settings_page.tsx";
import type { WidgetSpec } from "./widgets.ts";

// ── Entities ────────────────────────────────────────────────────────────────

export interface ManifestField extends EntityField {
  // What an empty text shows, such as "Write anything".
  placeholder?: string;
  // Marks a text column that holds a synced_files SHA-256 hash so referenced_files can collect it automatically.
  synced_file?: boolean;
}

type ManifestFields = Readonly<Record<string, ManifestField>>;

// One kind of entity; its key in the manifest is its name in calls, such as "task" for list_tasks and add_task.
export interface EntitySpec {
  // Its name on screen, such as "Task", and the plural where English's usual endings get it wrong.
  label: string;
  plural_label?: string;
  // Its name in the plural in calls, and its table; the name and an s unless set.
  plural?: string;
  table?: string;
  fields: ManifestFields;
  // The app keeps only one of it, there from the start, such as a scratchpad: it has get_ and update_ alone.
  single?: boolean;
  // The text field that is its content, for search, snippets and the text other programs read; a single record needs one.
  body?: string;
  // The fields add_ takes, in order; every required field is among them.
  add_with?: readonly string[];
  // How list_ orders them, as SQL, by id unless set; naming the number field with writable: false that holds each record's place makes add_ put a record last and move_ give it another place.
  order?: string;
  // The cascading link field naming the record it is part of, whose history keeps it, such as "workout_id" on a set.
  part_of?: string;
  // The calls the page and other programs may make, all unless set, such as ["list", "remove"] where a command adds them.
  calls?: readonly EntityCall[];
  // update_ and remove_ refuse an id no record has, as get_ does, where they would otherwise do nothing.
  must_exist?: boolean;
  // add_ takes the record's id from its caller, first, and refuses a blank one and one a record has; the page then has no Add button for it.
  given_id?: boolean;
  // The fields that form the record's key, in order, in place of an id, such as ["task_id", "tag_id"]: get_, update_ and remove_ take their values, and add_ takes them first. It has no page, widget, history or item.
  key?: readonly string[];
  // Older names of its calls, kept for programs that use them, such as { delete_task: "remove" }.
  aliases?: Readonly<Record<string, EntityCall>>;
  // Named indexes on its columns, such as { workouts_by_date: ["date"] }.
  indexes?: Readonly<Record<string, readonly string[]>>;
  // Its history's name in the database, where an older version chose another than "<record>_history".
  history_name?: string;
  // Set false to omit this record from automatic item history.
  history?: boolean;
  // Custom display title for a history version snapshot.
  history_name_of?: (snapshot: Snapshot) => string;
  // Custom one-line summary for a history version snapshot.
  history_summary?: (snapshot: Snapshot) => string;
  // Set false to omit this record from cross-app search_items / list_item_kinds.
  item?: boolean;
  // Custom cross-app item fields (title, snippet, status, detail) for a row or snapshot.
  item_fields?: (row: Record<string, unknown>) => Omit<ItemFields, "id" | "kind" | "changed_at">;
}

export type Entities = Readonly<Record<string, EntitySpec>>;

type PluralOf<Name extends string, Spec extends EntitySpec> = Spec["plural"] extends string ? Spec["plural"] : `${Name}s`;
type FieldsOf<Spec extends EntitySpec> = { -readonly [Key in keyof Spec["fields"]]: Spec["fields"][Key] };
type KeyOf<Spec extends EntitySpec> = Spec["key"] extends infer Keys extends readonly string[] ? Keys : [];
type AtOf<Spec extends EntitySpec> = EntityKey<FieldsOf<Spec>, KeyOf<Spec>>;
type RowOf<Spec extends EntitySpec> = EntityRecord<FieldsOf<Spec>, KeyOf<Spec>>;
type ChangesOf<Spec extends EntitySpec> = EntityChanges<FieldsOf<Spec>, KeyOf<Spec>>;
// The values of the fields add_ takes, in their order.
type ValuesOf<Spec extends EntitySpec, Keys extends readonly string[]> = { -readonly [Index in keyof Keys]: RowOf<Spec>[Keys[Index] & keyof RowOf<Spec>] };
type AddedOf<Spec extends EntitySpec> = EntityAddedAt<FieldsOf<Spec>, Spec["add_with"] extends infer Keys extends readonly string[] ? ValuesOf<Spec, Keys> : [], Spec["given_id"] extends true ? true : false, KeyOf<Spec>>;

interface SingleTools<Spec extends EntitySpec> {
  get: () => RowOf<Spec>;
  update: (changes: ChangesOf<Spec>, typed_on?: readonly string[] | null, save_id?: string | null) => void;
}

interface PlainTools<Spec extends EntitySpec> {
  list: (where?: Partial<RowOf<Spec>>) => RowOf<Spec>[];
  get: (...key: AtOf<Spec>) => RowOf<Spec>;
  add: (...values: AddedOf<Spec>) => EntityAddResult<KeyOf<Spec>>;
  update: (...key_and_changes: [...AtOf<Spec>, ChangesOf<Spec>]) => void;
  remove: (...key: AtOf<Spec>) => void;
}

// Whether the entity is kept in an order, and so has move_.
type OrderedOf<Spec extends EntitySpec> = Spec["order"] extends string ? IsOrdered<FieldsOf<Spec>, Spec["order"]> : false;
type MoveTool<Spec extends EntitySpec> = { move: (id: string, position?: number | null, ...under: MovedUnder<FieldsOf<Spec>>) => void };
type ListedTools<Spec extends EntitySpec> = (HasUpdate<FieldsOf<Spec>, KeyOf<Spec>> extends true ? PlainTools<Spec> : Omit<PlainTools<Spec>, "update">) & (OrderedOf<Spec> extends true ? MoveTool<Spec> : unknown);

// An entity's calls, such as entities.task.update(id, { done: true }).
export type EntityTools<Kept extends Entities> = { [Name in keyof Kept & string]: Kept[Name]["single"] extends true ? SingleTools<Kept[Name]> : ListedTools<Kept[Name]> };

// The calls an entity offers outside the app's own commands, which may make every one.
type OfferedOf<Spec extends EntitySpec> = (Spec["calls"] extends readonly (infer Call extends EntityCall)[] ? Call : EntityCall) & keyof ListedTools<Spec>;
export type OfferedTools<Kept extends Entities> = { [Name in keyof Kept & string]: Kept[Name]["single"] extends true ? SingleTools<Kept[Name]> : Pick<ListedTools<Kept[Name]>, OfferedOf<Kept[Name]>> };

// The same calls by the names every program knows them by, such as update_task.
type NamedCalls<Name extends string, Spec extends EntitySpec> = Spec["single"] extends true
  ? { [Key in `get_${Name}`]: SingleTools<Spec>["get"] } & { [Key in `update_${Name}`]: SingleTools<Spec>["update"] }
  : { [Call in OfferedOf<Spec> as Call extends "list" ? `list_${PluralOf<Name, Spec>}` : `${Call}_${Name}`]: ListedTools<Spec>[Call] };

type UnionToIntersection<Union> = (Union extends unknown ? (value: Union) => void : never) extends (value: infer All) => void ? All : never;
type Bound<Methods> = { [Key in keyof Methods]: Methods[Key] extends (database: SqlDatabase, ...args: infer Args) => infer Result ? (...args: Args) => Result : never };

type EntityCalls<Kept extends Entities> = UnionToIntersection<{ [Name in keyof Kept & string]: NamedCalls<Name, Kept[Name]> }[keyof Kept & string]>;

// ── Commands ─────────────────────────────────────────────────────────────────

interface ArgumentKinds {
  text: string;
  number: number;
  integer: number;
  boolean: boolean;
  date: string;
  json: unknown;
}

export type ArgumentKind = keyof ArgumentKinds;

// What a command takes: a kind, or a kind with what it means, for the programs that read the app's API.
export type ArgumentSpec = ArgumentKind | { type: ArgumentKind; hint?: string; optional?: boolean };

export type Takes = Readonly<Record<string, ArgumentSpec>>;

type KindOf<Spec extends ArgumentSpec> = Spec extends ArgumentKind ? ArgumentKinds[Spec] : Spec extends { type: infer Kind extends ArgumentKind } ? ArgumentKinds[Kind] : never;
type OptionalKeys<Taken extends Takes> = { [Key in keyof Taken]: Taken[Key] extends { optional: true } ? Key : never }[keyof Taken];

export type ArgumentsOf<Taken extends Takes> = { [Key in Exclude<keyof Taken, OptionalKeys<Taken>>]: KindOf<Taken[Key]> } & { [Key in OptionalKeys<Taken>]?: KindOf<Taken[Key]> };

// What a command works with: the database and the entities in it, on whichever host was asked.
export interface CommandTools<Kept extends Entities> {
  database: SqlDatabase;
  entities: EntityTools<Kept>;
}

// A call of the app's own. One whose name starts with list_, get_, search_, lookup_ or export_ only reads.
export interface CommandSpecOf<Kept extends Entities, Taken extends Takes, Result> {
  // What it does, in words a person or a model reads before using it.
  does: string;
  takes?: Taken;
  // It deletes or overwrites data, so an MCP client asks first.
  destructive?: boolean;
  // Only the user may make it, at the app's own page.
  page_only?: boolean;
  run: (tools: CommandTools<Kept>, args: ArgumentsOf<Taken>) => Result;
}

// Handed to commands, so that each command's arguments are typed from what it takes.
export type MakeCommand<Kept extends Entities> = <const Taken extends Takes = Record<never, never>, Result = unknown>(spec: CommandSpecOf<Kept, Taken, Result>) => CommandSpecOf<Kept, Taken, Result>;

type CommandArguments<Taken extends Takes> = keyof Taken extends never ? [] : Record<never, never> extends ArgumentsOf<Taken> ? [args?: ArgumentsOf<Taken>] : [args: ArgumentsOf<Taken>];

type CommandCalls<Commands> = { [Name in keyof Commands]: Commands[Name] extends CommandSpecOf<infer _Kept, infer Taken, infer Result> ? (...args: CommandArguments<Taken>) => Result : never };

// Every call the app answers, as its own functions make them.
export type Calls<Kept extends Entities, Commands> = EntityCalls<Kept> & CommandCalls<Commands> & Bound<SettingsMethods>;

type Asked<Table> = { [Key in keyof Table]: Table[Key] extends (...args: infer Args) => infer Result ? (...args: Args) => Promise<Awaited<Result>> : Table[Key] extends object ? Asked<Table[Key]> : never };

// ── The daemon and the server ────────────────────────────────────────────────

export interface DaemonTools<Kept extends Entities, AppCalls> {
  // Which host runs it: "desktop" for a computer's or a phone's own daemon, "server" for the web server.
  host: HostContext["kind"];
  commands: AppCalls;
  entities: OfferedTools<Kept>;
  // The same calls made as another caller, such as calls_as("engine") for the app's own assistant; the ones above are the page's.
  calls_as: (caller: Caller) => { commands: AppCalls; entities: OfferedTools<Kept> };
  notify: (notice: AppNotice) => void;
  withdraw: (key: string) => void;
  // The rest of what the host gives, such as its folder, config, synced files and other devices.
  context: HostContext;
}

export interface ScheduleSpec<Tools> {
  // How long between runs, such as "15m", the first as the daemon starts; or a cron expression, such as "0 3 * * *".
  every?: string;
  cron?: string;
  run: (tools: Tools) => unknown;
}

type EntityOf<Event extends string, Kept extends Entities> = Event extends `${infer Name}.${string}` ? (Name extends keyof Kept ? Name : never) : never;

// The entities that have events: those whose records have an id.
type Followed<Kept extends Entities> = { [Name in keyof Kept & string]: KeyOf<Kept[Name]> extends readonly [] ? Name : never }[keyof Kept & string];

// Runs after an entity was added or changed, whoever did it and on whichever device, and after one was removed.
type OnEvents<Kept extends Entities, Tools> = {
  [Event in `${Followed<Kept>}.changed`]?: (tools: Tools, record: RowOf<Kept[EntityOf<Event, Kept>]>) => unknown;
} & { [Event in `${Followed<Kept>}.removed`]?: (tools: Tools, id: string) => unknown };

export type StopService = () => unknown;

// What a service that does more than stop gives back; the host waits for each.
export interface ServiceHooks {
  stop?: StopService;
  // Before a restore replaces the database, such as to finish writing; one that throws refuses the restore.
  before_restore?: () => unknown;
  // After the database reopens on the restored copy.
  after_restore?: () => unknown;
}

export interface HostPart<Kept extends Entities, Tools> {
  schedules?: Readonly<Record<string, ScheduleSpec<Tools>>>;
  on?: OnEvents<Kept, Tools>;
  // oxlint-disable-next-line typescript/no-invalid-void-type -- a service gives back what stops it, its hooks or nothing
  services?: Readonly<Record<string, (tools: Tools) => void | StopService | ServiceHooks | Promise<void | StopService | ServiceHooks>>>;
  // What answers the app's host_tables, by name.
  tables?: (tools: Tools) => Readonly<Record<string, ServedTable>>;
  // The app's own routes beside its calls.
  routes?: AppRoutes;
}

// ── The page ─────────────────────────────────────────────────────────────────

export interface PageTools<Kept extends Entities, AppCalls> {
  commands: Asked<AppCalls>;
  entities: Asked<OfferedTools<Kept>>;
  // Opens a page by its route, such as "task/12".
  open: (route: string) => void;
}

export interface PageSpec<Shows extends string> {
  label: string;
  // An entity by its name, "history" for the latest changes to every entity, or one of web.views.
  shows: Shows | "history";
  subtitle?: string;
  icon?: IconGlyph;
  // Whether the sidebar lists it, as it does unless false.
  in_sidebar?: boolean;
  // The page whose sidebar row it lights up, for one the sidebar does not list, such as one task's.
  active_as?: string;
  // A window where only the page scrolls, for a page that fills it, such as a calendar.
  contained?: boolean;
}

// What a page says with functions: its rows in the sidebar, its window's title, its settings and its dashboards.
export type PageParts = Pick<AppPage, "use_badge" | "use_items" | "children" | "title" | "view_key" | "settings" | "dashboard">;

export interface WebPart<Views extends string, Tools> extends Partial<Omit<AppPages, "app" | "pages" | "phone_services" | "phone_notifications">> {
  // The app's own components, for what no entity's page shows; each is given the route's parts after its page.
  views?: Readonly<Record<Views, (tools: Tools, parts: readonly string[]) => ReactNode>>;
  // More of a page by its id in pages, such as { inbox: { use_badge: use_unread } }.
  page_parts?: Readonly<Record<string, PageParts>>;
  // By keys, such as "mod+n"; quiet while text is typed or a dialog is open unless it says otherwise.
  shortcuts?: Readonly<Record<string, ((tools: Tools) => unknown) | (Omit<Shortcut, "keys" | "run"> & { run: (tools: Tools) => unknown })>>;
}

// ── The app ──────────────────────────────────────────────────────────────────

export interface AppIdentity {
  // Such as "x-notes", which names its links, files, folder and variables, and "X-Notes".
  id: string;
  name: string;
  // One line on what the app is, for menus and packages.
  description: string;
  // One sentence for the server's --help, and what an MCP client is told first.
  summary: string;
  instructions: string;
  // The data in plain words, such as "notes", used in Sync and Backups.
  data_name: string;
  // The web server's port, the one other devices sync on (10000 to 32767), and the local MCP endpoint's, for an app with one.
  ports: { server: number; sync: number; mcp?: number };
  // A server address shown as an example, such as "https://notes.example.org".
  server_example: string;
  // What an app older than the manifest kept under another name; each is worked out from the id otherwise.
  env_prefix?: string;
  database_file?: string;
  backup_prefix?: string;
  link_scheme?: string;
  // Whose steps migrations/ counts as in the database.
  migrations_owner?: string;
}

// What define_app's older options give an app that the manifest does not name itself, as they were.
type KeptOptions = Partial<Omit<AppOptions<readonly Feature[]>, keyof AppIdentity | "version" | "features" | "commands" | "widgets" | "local_mcp" | "phone" | "desktop" | "security_headers">>;

export interface ManifestWidget<Shows extends string> extends Omit<WidgetSpec, "id" | "shows">, Pick<EntityWidget, "fields" | "filter" | "sort" | "limit" | "empty"> {
  // The entity it shows; one without is drawn by web.widget_views.
  shows?: Shows;
}

// Android's side of the app.
export interface AndroidPart {
  // Android's application id; com.xtechlaboratories.<id without hyphens> unless set.
  app_id?: string;
  min_runtime_version?: number;
  // The app's own Java handlers for the daemon's bridge, permissions and manifest components (see x-app-android).
  handlers?: readonly string[];
  permissions?: readonly string[];
  components?: readonly string[];
  // Where text shared from another app goes, such as { entity: "note", field: "title" }, or false for an app that takes none; the first page's entity that one text is enough for unless set.
  shared_text?: false | { entity: string; field: string };
}

export interface PackagePart {
  // freedesktop.org categories, such as ["Office"]; Utility unless given.
  categories?: readonly string[];
  // What a right click on the app's icon offers; the first five pages of the sidebar unless given, none for [].
  launcher_actions?: readonly LauncherAction[];
  // What else the Flatpak may reach, such as "--socket=pulseaudio".
  flatpak_permissions?: readonly string[];
  // More of what nix/lib.nix reads of an app, such as { native_modules: ["better-sqlite3"] }.
  nix?: Readonly<Record<string, unknown>>;
}

export interface ManifestParts<Kept extends Entities, AppCalls, Views extends string> {
  pages: Readonly<Record<string, PageSpec<(keyof Kept & string) | Views>>>;
  widgets?: Readonly<Record<string, ManifestWidget<keyof Kept & string>>>;
  // Runs in the app's daemon wherever that is: on a computer, on a phone and in the web server.
  daemon?: HostPart<Kept, DaemonTools<Kept, AppCalls>>;
  // Runs in the web server alone, beside what daemon says.
  server?: HostPart<Kept, DaemonTools<Kept, AppCalls>>;
  // The desktop app's window and tray.
  desktop?: Pick<DesktopOptions, "default_size" | "min_size" | "external_schemes" | "tray" | "route_of_link" | "daemon_env">;
  android?: AndroidPart;
  package?: PackagePart;
  // Pictures from other sites the page may show, such as ["https:"], and the server's headers where that is not enough.
  security?: { images_from?: readonly string[]; headers?: SecurityHeadersOptions };
  // What only a developer's own copy has: seed fills a new development database through the app's calls, and server_config is the server's config keys beside its database and backups folder, as x-app dev server runs with them.
  dev?: { seed?: (tools: { commands: AppCalls; database: SqlDatabase }) => void; server_config?: Readonly<Record<string, unknown>> };
  // Features written with define_feature, for an app moving onto the manifest a part at a time.
  features?: readonly Feature[];
  // Additional non-id item history kinds merged alongside manifest entities' generated history.
  extra_history_kinds?: readonly HistoryItemKind[];
  // Custom item_id parameter description for list_item_history / restore_version.
  history_item_id_description?: string;
}

// oxlint-disable typescript/no-explicit-any -- any app's manifest, with entities and calls X-App cannot know
export type Manifest = AppIdentity &
  KeptOptions & { entities?: Entities; commands?: (command: any) => Readonly<Record<string, CommandSpecOf<any, any, unknown>>>; web?: WebPart<string, any> } & Omit<ManifestParts<any, any, string>, "pages"> & {
    pages: Readonly<Record<string, PageSpec<string>>>;
  };
// oxlint-enable typescript/no-explicit-any

// ── Parts kept in files of their own ─────────────────────────────────────────

// Entities and commands apart from the manifest, whose types functions in other files take, as it imports those files.
export function define_entities<const Kept extends Entities>(entities: Kept): Kept {
  return entities;
}

export function define_commands<Kept extends Entities, Commands>(_entities: Kept, commands: (command: MakeCommand<Kept>) => Commands): (command: MakeCommand<Kept>) => Commands {
  return commands;
}

type CommandsMade<Made> = [Made] extends [never] ? Record<never, never> : Made extends (...args: never[]) => infer Commands ? Commands : Record<never, never>;

// What a view and a shortcut, and what a daemon's function, is handed: PageToolsOf<typeof entities, typeof commands>.
export type PageToolsOf<Kept extends Entities, Made = never> = PageTools<Kept, Calls<Kept, CommandsMade<Made>>>;
export type DaemonToolsOf<Kept extends Entities, Made = never> = DaemonTools<Kept, Calls<Kept, CommandsMade<Made>>>;

// ── define_app ───────────────────────────────────────────────────────────────

// The app as one object, where a wrong field, argument, event, call or page name fails to compile.
export function define_app<const Kept extends Entities = Record<never, never>, Commands = Record<never, never>, Views extends string = never>(
  manifest: AppIdentity &
    KeptOptions & {
      entities?: Kept;
      commands?: (command: MakeCommand<Kept>) => Commands;
      web?: WebPart<string, PageTools<NoInfer<Kept>, Calls<NoInfer<Kept>, NoInfer<Commands>>>> & { views?: Readonly<Record<Views, unknown>> };
    } & ManifestParts<NoInfer<Kept>, Calls<NoInfer<Kept>, NoInfer<Commands>>, NoInfer<Views>>,
): Manifest {
  return manifest as unknown as Manifest;
}

// ── The launcher ─────────────────────────────────────────────────────────────

export function launcher_actions_of_manifest(manifest: Pick<Manifest, "pages" | "package">): readonly LauncherAction[] {
  const listed = Object.entries(manifest.pages).filter(([, page]) => page.in_sidebar !== false);
  return manifest.package?.launcher_actions ?? listed.slice(0, 5).map(([id, page]) => ({ label: page.label, opens: id }));
}

// ── Names ────────────────────────────────────────────────────────────────────

// The id's last part, such as "notes" in x-notes.
const short_name = (id: string): string => id.replace(/^x-/, "");

// Every name an app is known by, worked out from its id where the manifest gives none.
export function names_of_manifest(manifest: Pick<Manifest, "id" | "env_prefix" | "database_file" | "backup_prefix" | "link_scheme" | "migrations_owner" | "android">) {
  const short = short_name(manifest.id);
  return {
    env_prefix: manifest.env_prefix ?? manifest.id.replaceAll("-", "_").toUpperCase(),
    database_file: manifest.database_file ?? `${short}.db`,
    backup_prefix: manifest.backup_prefix ?? short,
    link_scheme: manifest.link_scheme ?? manifest.id,
    migrations_owner: manifest.migrations_owner ?? short,
    app_id: manifest.android?.app_id ?? `com.xtechlaboratories.${manifest.id.replaceAll("-", "")}`,
  };
}

// An entity's names in calls and in the database.
export function names_of_entity(name: string, spec: EntitySpec): { plural: string; table: string } {
  const plural = spec.plural ?? `${name}s`;
  return { plural, table: spec.table ?? plural };
}
