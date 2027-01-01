// A manifest turned into the app every host runs: build_app gives define_app its options and features from it, and
// host_services runs the functions under daemon and server on what starts them. The entries X-App's build writes
// (app_build) call these; an app never does.

// ── Imports ──────────────────────────────────────────────────────────────────

import { positional_args, type ApiSpec, type JsonSchema, type ParamSpec } from "../api_spec.ts";
import type { Caller } from "../caller.ts";
import { CronSchedule } from "../cron.ts";
import { parse_duration } from "../durations.ts";
import type { DrizzleMigration } from "../drizzle.ts";
import { order_field } from "../entity.ts";
import type { SqlDatabase } from "../sql.ts";
import { is_file_name } from "../sync_files.ts";
import { define_app, define_feature, type App, type Feature, type StoreMethod } from "./define.ts";
import { names_of_manifest, names_of_entity, type ArgumentKind, type ArgumentSpec, type CommandSpecOf, type HostPart, type Manifest, type ScheduleSpec, type ServiceHooks, type StopService, type Takes } from "./manifest.ts";
import { entities_feature, type KeptEntity, type EntitiesFeature } from "./entities_feature.ts";
import type { AppRoutes, HostContext, HostServices, ServedTable, StartServices } from "./services.ts";
import type { WidgetSpec } from "./widgets.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// What the build reads beside the manifest: package.json's version and the steps drizzle-kit wrote into migrations/.
export interface BuiltParts {
  version: string;
  migrations: readonly DrizzleMigration[];
}

type AnyCall = (...args: unknown[]) => unknown;
type AnyCalls = Record<string, AnyCall>;
// oxlint-disable-next-line typescript/no-explicit-any -- each app's own records and arguments
type AnyCommand = CommandSpecOf<any, Takes, unknown>;
// oxlint-disable-next-line typescript/no-explicit-any -- each app's own records and calls
type AnyPart = HostPart<any, any>;

// ── Entities ─────────────────────────────────────────────────────────────────

export function kept_entities(manifest: Pick<Manifest, "entities">): KeptEntity[] {
  return Object.entries(manifest.entities ?? {}).map(([name, spec]) => ({ ...spec, name, ...names_of_entity(name, spec) }));
}

export function records_of(manifest: Manifest, migrations: readonly DrizzleMigration[]): EntitiesFeature {
  const names = names_of_manifest(manifest);
  const extra = manifest.features ?? [];
  const include_history = !extra.some((feature) => Object.hasOwn(feature.methods, "list_item_history"));
  const include_items = !extra.some((feature) => Object.hasOwn(feature.methods, "list_item_kinds"));
  const claimed_tables = new Set(extra.flatMap((feature) => feature.tables.map((table) => table.name)));
  return entities_feature(kept_entities(manifest), {
    id: names.migrations_owner,
    link_scheme: names.link_scheme,
    migrations: migrations.map((migration) => migration.statements),
    include_history,
    include_items,
    claimed_tables,
    ...(manifest.extra_history_kinds ? { extra_history_kinds: manifest.extra_history_kinds } : {}),
    ...(manifest.history_item_id_description ? { history_item_id_description: manifest.history_item_id_description } : {}),
  });
}

// Each entity's calls, made through whatever makes the app's calls by name.
export function entity_tools(manifest: Pick<Manifest, "entities">, call: (name: string, args: unknown[]) => unknown): Record<string, AnyCalls> {
  const made = (name: string): AnyCall => (...args) => call(name, args);
  return Object.fromEntries(
    kept_entities(manifest).map(({ name, plural, single, fields, order, key }): [string, AnyCalls] => [
      name,
      single
        ? { get: made(`get_${name}`), update: made(`update_${name}`) }
        : {
            list: made(`list_${plural}`),
            get: made(`get_${name}`),
            add: made(`add_${name}`),
            ...(key?.length === Object.keys(fields).length ? {} : { update: made(`update_${name}`) }),
            remove: made(`remove_${name}`),
            ...(order_field({ fields, order }) === undefined ? {} : { move: made(`move_${name}`) }),
          },
    ]),
  );
}

// ── Commands ─────────────────────────────────────────────────────────────────

const argument_schemas: Record<ArgumentKind, JsonSchema> = {
  text: { type: "string" },
  number: { type: "number" },
  integer: { type: "integer" },
  boolean: { type: "boolean" },
  date: { type: "string", format: "date" },
  json: {},
};

function param_of([name, spec]: [string, ArgumentSpec]): ParamSpec {
  const { type, hint, optional } = typeof spec === "string" ? { type: spec, hint: undefined, optional: undefined } : spec;
  return { name, schema: { ...argument_schemas[type], ...(hint ? { description: hint } : {}) }, ...(optional ? { optional } : {}) };
}

// Arguments that may be left out come last, as positional calls need.
function params_of(command: AnyCommand): ParamSpec[] {
  const params = Object.entries(command.takes ?? {}).map(param_of);
  return [...params.filter((param) => !param.optional), ...params.filter((param) => param.optional)];
}

export function commands_of(manifest: Pick<Manifest, "commands">): Record<string, AnyCommand> {
  return { ...manifest.commands?.((command: AnyCommand) => command) };
}

// The app's commands as a feature: programs give their arguments in order or by name, as they do any call's.
function commands_feature(manifest: Manifest, records: EntitiesFeature): Feature {
  const commands = commands_of(manifest);
  const taken = Object.keys(commands).filter((name) => Object.hasOwn(records.methods, name));
  if (taken.length > 0) throw new Error(`${manifest.name}'s command ${taken.join(", ")} has the name of a call its entities already have.`);
  const methods: Record<string, StoreMethod> = {};
  const api: ApiSpec<Record<string, StoreMethod>> = {};
  for (const [name, command] of Object.entries(commands)) {
    const params = params_of(command);
    methods[name] = (database: SqlDatabase, ...given: unknown[]) => {
      // The page's and the window's builds hold a command's name and arguments alone.
      if (typeof command.run !== "function") throw new Error(`${name} runs in ${manifest.name}'s daemon, not here.`);
      const args = Object.fromEntries(params.map((param, index) => [param.name, given[index]]).filter(([, value]) => value !== undefined));
      const run_record: (call: string, call_args: unknown[]) => unknown = (call, call_args) => (records.own_calls[call] as unknown as AnyCall)(database, ...call_args);
      return command.run({ database, entities: entity_tools(manifest, run_record) as never }, args as never);
    };
    api[name] = { description: command.does, params, ...(command.destructive ? { destructive: true } : {}), ...(command.page_only ? { page_only: true } : {}) };
  }
  return define_feature({ id: "commands", migrations: [], tables: [], catalogue: false, methods, api });
}

// The app's calls as its own functions make them: a command takes one object of arguments, any other call its own list.
export function call_tools(manifest: Manifest, calls: AnyCalls): { commands: AnyCalls; entities: Record<string, AnyCalls> } {
  const own = commands_of(manifest);
  return {
    commands: new Proxy(calls, {
      get: (target, name) => {
        const call: AnyCall | undefined = target[name as string];
        const command = typeof name === "string" && Object.hasOwn(own, name) ? own[name] : undefined;
        return call !== undefined && command !== undefined ? (args: Record<string, unknown> = {}) => call(...positional_args({ params: params_of(command) }, args)) : call;
      },
    }),
    entities: entity_tools(manifest, (name, args) => calls[name]!(...args)),
  };
}

// ── The app ──────────────────────────────────────────────────────────────────

// The keys only the manifest has, which define_app is not given.
const manifest_keys = ["description", "ports", "migrations_owner", "entities", "commands", "pages", "widgets", "daemon", "server", "web", "desktop", "android", "package", "security", "dev", "features", "extra_history_kinds", "history_item_id_description"] as const;

// Collects every synced_files hash from columns marked synced_file: true in manifest entities and their recent history snapshots.
export function referenced_entity_files(manifest: Pick<Manifest, "entities">, records: Pick<EntitiesFeature, "histories_by_kind">): (database: SqlDatabase) => string[] {
  const specs = Object.entries(manifest.entities ?? {}).flatMap(([name, spec]) => {
    const columns = Object.entries(spec.fields).filter(([, field]) => field.synced_file).map(([key, field]) => field.column ?? key);
    return columns.length ? [{ name, table: names_of_entity(name, spec).table, columns }] : [];
  });
  return (database) => {
    const refs = new Set<string>();
    const add = (value: unknown) => {
      if (typeof value === "string" && is_file_name(value)) refs.add(value);
    };
    for (const { name, table, columns } of specs) {
      const rows = database.prepare(`SELECT ${columns.join(", ")} FROM ${table}`).all() as Record<string, unknown>[];
      for (const row of rows) for (const col of columns) add(row[col]);
      const history = records.histories_by_kind.get(name);
      if (!history) continue;
      for (const version of history.read_recent(database, 500)) {
        for (const row of version.snapshot[table] ?? []) for (const col of columns) add(row[col]);
      }
    }
    return [...refs];
  };
}

function widgets_of(manifest: Manifest, records: EntitiesFeature): WidgetSpec[] {
  return Object.entries(manifest.widgets ?? {}).map(([id, { shows, fields, filter, sort, limit, empty, ...widget }]) => {
    if (!shows) return { ...widget, id };
    const entity = records.entities[shows];
    if (!entity) throw new Error(`${manifest.name}'s widget ${id} shows ${shows}, which is none of its entities.`);
    if (manifest.entities![shows]!.key) throw new Error(`${manifest.name}'s widget ${id} shows ${shows}, which has a key: a widget shows only records with an id.`);
    const spec = manifest.entities![shows]!;
    const says = empty ?? (spec.body ? spec.fields[spec.body]?.placeholder : undefined);
    return { ...widget, id, shows: { entity, ...(fields ? { fields } : {}), ...(filter ? { filter } : {}), ...(sort ? { sort } : {}), ...(limit === undefined ? {} : { limit }), ...(says ? { empty: says } : {}) } };
  });
}

export type ManifestApp = App & Readonly<Pick<EntitiesFeature, "entities" | "schema_problems" | "own_calls" | "histories_by_kind">>;

export function build_app(manifest: Manifest, { version, migrations }: BuiltParts): ManifestApp {
  const names = names_of_manifest(manifest);
  const records = records_of(manifest, migrations);
  for (const [id, page] of Object.entries(manifest.pages)) {
    if (manifest.entities?.[page.shows]?.key && !Object.hasOwn(manifest.web?.views ?? {}, page.shows)) throw new Error(`${manifest.name}'s page ${id} shows ${page.shows}, which has a key: a page shows only records with an id.`);
  }
  const images = manifest.security?.images_from;
  const headers = manifest.security?.headers ?? (images ? { content_security_policy: { "img-src": ["'self'", "data:", "blob:", ...images] } } : undefined);
  const kept = Object.fromEntries(Object.entries(manifest).filter(([key]) => !(manifest_keys as readonly string[]).includes(key)));
  const synced_files = manifest.synced_files
    ? { ...manifest.synced_files, referenced: manifest.synced_files.referenced ?? referenced_entity_files(manifest, records) }
    : undefined;
  const app = define_app({
    ...(kept as Pick<Manifest, "id" | "name" | "summary" | "instructions" | "data_name" | "server_example">),
    ...(synced_files ? { synced_files } : {}),
    env_prefix: names.env_prefix,
    database_file: names.database_file,
    backup_prefix: names.backup_prefix,
    link_scheme: names.link_scheme,
    version,
    ports: { server: manifest.ports.server, peer: manifest.ports.sync },
    ...(manifest.ports.mcp ? { local_mcp: { default_port: manifest.ports.mcp } } : {}),
    // The app's own daemon runs on a phone too, so what the manifest says of the daemon holds there.
    phone: "daemon",
    ...(headers ? { security_headers: headers } : {}),
    widgets: widgets_of(manifest, records),
    features: [records, commands_feature(manifest, records), ...(manifest.features ?? [])],
  });
  return Object.assign(app, { entities: records.entities, schema_problems: records.schema_problems, own_calls: records.own_calls, histories_by_kind: records.histories_by_kind }) as unknown as ManifestApp;
}

// ── Schedules ────────────────────────────────────────────────────────────────

// A timer sleeps at most this long, so a run due while the computer was asleep comes soon after it wakes.
const longest_sleep_ms = 60_000;

// When a schedule next runs after the moment given.
export function next_run(name: string, { every, cron }: Pick<ScheduleSpec<never>, "every" | "cron">, after: number): number {
  if ((every === undefined) === (cron === undefined)) throw new Error(`The schedule ${name} needs either every or cron.`);
  if (every !== undefined) {
    const seconds = parse_duration(every, `${name}.every`);
    if (seconds < 1) throw new Error(`The schedule ${name} needs at least a second between runs.`);
    return after + seconds * 1000;
  }
  return CronSchedule.parse(cron!).next_after(new Date(after))!.getTime();
}

// Runs one schedule until stopped, never two runs of it at once.
function keep_schedule(name: string, schedule: ScheduleSpec<unknown>, run: () => Promise<void>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let due = schedule.every === undefined ? next_run(name, schedule, Date.now()) : Date.now();
  // Refused at the start rather than after the first run.
  next_run(name, schedule, Date.now());
  const wait = (): void => {
    if (!stopped) timer = setTimeout(() => void look(), Math.min(Math.max(due - Date.now(), 0), longest_sleep_ms));
  };
  async function look(): Promise<void> {
    if (Date.now() >= due) {
      await run();
      due = next_run(name, schedule, Date.now());
    }
    wait();
  }
  wait();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

// ── Services ─────────────────────────────────────────────────────────────────

// The functions under daemon and server, started with the host and stopped with it.
export function host_services(manifest: Manifest, app: ManifestApp, on_error: (message: string) => void = console.error): StartServices {
  return async (context: HostContext): Promise<HostServices> => {
    const parts: AnyPart[] = [manifest.daemon, context.kind === "server" ? manifest.server : undefined].filter((part): part is AnyPart => part !== undefined);
    const calls_as = (caller: Caller) => call_tools(manifest, app.bind_methods(context.database, () => context.announce(), caller) as unknown as AnyCalls);
    const tools = { host: context.kind, ...calls_as("page"), calls_as, notify: context.notify, withdraw: context.withdraw, context };

    // One function that fails says so and leaves the rest running.
    async function attempt(name: string, work: () => unknown): Promise<unknown> {
      try {
        return await work();
      } catch (error) {
        on_error(`${manifest.id} ${name}: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      }
    }

    // ── Changes ──

    const tables = new Map(kept_entities(manifest).map((record) => [record.table, record]));
    const listens = parts.some((part) => Object.keys(part.on ?? {}).length > 0);
    const position = () => app.sync_engine.read_state(context.database());
    for (const event of parts.flatMap((part) => Object.keys(part.on ?? {}))) {
      if (manifest.entities?.[event.split(".")[0]!]?.key) throw new Error(`${manifest.name} listens to ${event}, but ${event.split(".")[0]} has a key, and only records with an id have events.`);
    }
    let seen = listens ? position() : null;
    // Handlers run one after another, in the order the changes came.
    let handled: Promise<unknown> = Promise.resolve();

    function tell(event: string, given: unknown): void {
      for (const part of parts) {
        const handler = (part.on as Record<string, (tools: unknown, given: unknown) => unknown> | undefined)?.[event];
        if (handler) handled = handled.then(() => attempt(event, () => handler(tools, given)));
      }
    }

    function follow_changes(): void {
      if (!seen) return;
      const now = position();
      // A restored database starts its own count, and what it holds is not a change anyone made.
      const since = now.generation === seen.generation ? seen.last_seq : now.last_seq;
      seen = now;
      for (const { table, row_key } of app.sync_engine.changed_rows_since(context.database(), since)) {
        const record = tables.get(table);
        if (!record || record.key) continue;
        const is_kept = context.database().prepare(`SELECT 1 FROM ${record.table} WHERE id = ?`).get(row_key) !== undefined;
        const row = is_kept ? (app.own_calls[`get_${record.name}`] as unknown as AnyCall)(context.database(), ...(record.single ? [] : [row_key])) : undefined;
        if (row) tell(`${record.name}.changed`, row);
        else tell(`${record.name}.removed`, row_key);
      }
    }

    // ── Starting ──

    const stops: StopService[] = [];
    const hooks: [string, ServiceHooks][] = [];
    for (const part of parts) {
      for (const [name, start] of Object.entries(part.services ?? {})) {
        const given = (await attempt(name, () => start(tools))) as StopService | ServiceHooks | null | undefined;
        const service: ServiceHooks = typeof given === "function" ? { stop: given } : (given ?? {});
        hooks.push([name, service]);
        stops.push(() => attempt(name, () => service.stop?.()));
      }
      for (const [name, schedule] of Object.entries(part.schedules ?? {})) stops.push(keep_schedule(name, schedule, async () => void (await attempt(name, () => schedule.run(tools)))));
    }
    const served = parts.flatMap((part) => (part.tables ? [part.tables(tools)] : []));

    return {
      ...(served.length > 0 ? { tables: Object.assign({}, ...served) as Record<string, ServedTable> } : {}),
      after_change: follow_changes,
      // One that throws refuses the restore, so nothing is replaced under a service still writing.
      before_restore: async () => {
        for (const [, service] of hooks) await service.before_restore?.();
      },
      after_restore: async () => {
        if (listens) seen = position();
        for (const [name, service] of hooks) await attempt(name, () => service.after_restore?.());
      },
      stop: async () => {
        for (const stop of stops.toReversed()) await stop();
        await handled;
      },
    };
  };
}

// The app's own routes on this host; daemon's reach the web server too, which takes one set, so only one part has them.
export function host_routes(manifest: Manifest, host: HostContext["kind"]): AppRoutes | undefined {
  const own = host === "server" ? manifest.server?.routes : undefined;
  if (own && manifest.daemon?.routes) throw new Error(`${manifest.name} gives routes under both daemon and server; the web server takes one set.`);
  return own ?? manifest.daemon?.routes;
}
