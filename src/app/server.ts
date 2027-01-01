// The base app's web server: the page, every data call the page makes, the calls described for other programs over
// OpenAPI and MCP, the server's backups and its own sync peer, all on one database. run_server starts it from the
// app's config, as `npm start` and the NixOS module run it.

// ── Imports ──────────────────────────────────────────────────────────────────

import { read_build_stamp } from "../build_stamp.ts";
import { clean_page_dashboards } from "../dashboard.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Http2ServerResponse, type Http2Session, type ServerHttp2Stream } from "node:http2";
import type { Socket } from "node:net";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import fastify, { type FastifyInstance, type FastifyRequest, type FastifyServerOptions } from "fastify";

import { openapi_document, positional_args, route_openapi_document, type MethodSpec } from "../api_spec.ts";
import { keep_backing_up, type BackupMethods } from "../backups.ts";
import { backup_method_names } from "../backups.ts";
import { calls_under, default_token_need, register_accounts, type ProxySignIn, type TokenNeed } from "../server/account_sign_in.ts";
import { create_token_access } from "../server/token_access.ts";
import type { Grant } from "../permissions.ts";
import { this_device } from "../permission_store.ts";
import { read_declared_tokens, type DeclaredToken } from "../server/declared_tokens.ts";
import { OidcClient, oidc_from_environment } from "../server/oidc.ts";
import { caller_of, use_caller_scope } from "../caller.ts";
import { node_caller_scope } from "../node_caller_scope.ts";
import { AccountStore, holds_accounts, move_accounts } from "../server/account_store.ts";
import { register_call_table } from "../server/call_table.ts";
import { register_open_cors } from "../server/cors.ts";
import { is_loopback, read_server_config } from "../server/config.ts";
import { register_canonical_paths } from "../server/canonical_paths.ts";
import { read_channels, type Channel } from "../server/notify/channels.ts";
import { register_security_headers, type SecurityHeadersOptions } from "../server/security_headers.ts";
import { EventStream } from "../server/events.ts";
import { regexp_matches } from "../filter_sql.ts";
import { register_mcp_route } from "../server/mcp.ts";
import { create_media_links } from "../server/media_links.ts";
import { register_plugin_files } from "../server/plugin_files.ts";
import { register_synced_files } from "../server/synced_file_route.ts";
import { register_outside_route } from "./outside_route.ts";
import { folder_file_store } from "../node_file_store.ts";
import type { SyncFileStore } from "../sync_files.ts";
import { load_owner_password } from "../server/passwords.ts";
import { BAD_JSON, register_error_replies, register_lenient_json_body, send_text } from "../server/replies.ts";
import { sqlite_backups } from "../server/sqlite_backups.ts";
import { register_sync_peer_routes, sync_peer_headers } from "../server/sync_peer_routes.ts";
import { register_web_folder } from "../server/web_folder.ts";
import { tidy_database, tidy_every_ms, type SqlDatabase } from "../sql.ts";
import { file_sync_storage } from "../sync_file_storage.ts";
import { read_server_theme, type ServerTheme } from "../web/theme.ts";
import { create_sync_peer, sync_device_methods, type SyncPeer } from "../sync_peer.ts";
import { apply_declared_sync, read_declared_sync, type DeclaredSync, type DeclaredSyncRecord } from "../sync_declared.ts";
import { file_digest, watch_config } from "../config_watch.ts";
import { announce_server, sign_in_address_of } from "../sync_peer_discovery.ts";
import { data_change_of, is_stream_call, stream_method_names, type DataChange, type PeerListeningMethods } from "../sync_protocol.ts";
import { keep_listening_for_peers, type PeerListeningControl } from "../sync_peer_listening.ts";
import { route_of, type App, type HostKind } from "./define.ts";
import { call_body_limit, call_path_of, mcp_tools, register_host_tables, type HostReach } from "./host_tables.ts";
import { add_folder_transfer_plugins, with_plugin_installs } from "./plugin_installs.ts";
import { notice_event, notice_withdrawn_event, type AppNotice } from "./protocol.ts";
import { declared_file_of, no_services, services_ask_device, side_databases, type AppRoutes, type HostServices, type StartServices } from "./services.ts";


// The server and the daemon run on Node, so a call's caller holds across its awaits.
use_caller_scope(node_caller_scope());

// ── Database ─────────────────────────────────────────────────────────────────

export interface AppDatabase {
  // The open connection, which a restore replaces.
  database: () => DatabaseSync;
  // A backup made by hand, such as before a device's data replaces this one.
  back_up: () => Promise<void>;
  backup_methods: BackupMethods;
  // What else is told around a restore, such as the app's services, set once they have started.
  on_restore: (hooks: { before?: () => void | Promise<void>; after?: () => void | Promise<void> }) => void;
  close: () => void;
}

// The app's database as the server and the desktop daemon keep it: a file opened and brought up to date, backed up
// before its schema is upgraded, before another copy replaces it, and daily, and restored from a backup.
export function open_app_database(app: App, path: string, backups_folder: string): AppDatabase {
  mkdirSync(dirname(path), { recursive: true });
  const existed = existsSync(path);
  let database = new DatabaseSync(path);
  let restore_hooks: { before?: () => void | Promise<void>; after?: () => void | Promise<void> } = {};

  const kept = sqlite_backups({
    folder: () => (mkdirSync(backups_folder, { recursive: true }), backups_folder),
    naming: app.backup_naming,
    database: () => database,
    database_path: () => path,
    close: async () => {
      await restore_hooks.before?.();
      database.close();
    },
    open: async () => {
      database = new DatabaseSync(path);
      start(database);
      tidy_database(database);
      await restore_hooks.after?.();
    },
    // The restored data no longer matches other devices', so sync asks again which copy wins.
    after_restore: (restored) => app.sync_engine.forget_history(restored),
  });

  // An upgrade is backed up first, since it cannot be undone any other way.
  function start(connection: DatabaseSync): void {
    connection.exec("PRAGMA journal_mode = WAL");
    // The REGEXP that filter_sql's regex test compiles to, which SQLite leaves to the host.
    connection.function("REGEXP", { deterministic: true }, regexp_matches);
    if (existed && app.needs_upgrade(connection)) connection.prepare("VACUUM INTO ?").run(join(backups_folder, app.backup_naming.name_for(new Date(), false)));
    app.open_store(connection);
  }
  mkdirSync(backups_folder, { recursive: true });
  start(database);
  adopt_schedule_file(app, database, join(dirname(path), "backup-schedule.json"));

  const keeper = keep_backing_up(kept, () => app.read_backup_schedule(database));
  const forget_import_backup = app.know_import_backup(() => database, async () => void (await kept.create()));

  // The file is tidied on opening and once a day, so space freed by pruning and clean-ups goes back to the disk.
  tidy_database(database);
  const tidy_timer = setInterval(() => {
    try {
      tidy_database(database);
    } catch {
      // Closed for a restore, which tidies the copy it opens.
    }
  }, tidy_every_ms);
  tidy_timer.unref?.();

  return {
    database: () => database,
    back_up: async () => void (await kept.create()),
    backup_methods: app.backup_methods(kept, () => database, () => void keeper.check()),
    on_restore: (hooks) => void (restore_hooks = hooks),
    close: () => {
      keeper.stop();
      forget_import_backup();
      clearInterval(tidy_timer);
      database.close();
    },
  };
}

// An older version kept this device's backup schedule in a file beside the database; it moves into the setting once.
function adopt_schedule_file(app: App, database: SqlDatabase, file: string): void {
  if (!existsSync(file)) return;
  let saved: unknown = null;
  try {
    saved = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // A damaged file holds no schedule worth keeping.
  }
  app.adopt_backup_schedule(database, saved);
  rmSync(file, { force: true });
}

// What a change event carries: the tables written since the last one, or nothing when that cannot be told, as
// mid-restore. after hears of each change as it is announced, such as the app's services following a setting.
export function data_change_text(app: Pick<App, "take_data_change">, database: () => SqlDatabase, after?: (change: DataChange | null) => void): () => string {
  return () => {
    let text = "";
    try {
      text = JSON.stringify(app.take_data_change(database()));
    } catch {
      text = "";
    }
    try {
      after?.(data_change_of(text));
    } catch (error) {
      console.error(`after a change: ${error instanceof Error ? error.message : String(error)}`);
    }
    return text;
  };
}

// Another program, such as an older build of the app, may write the database file; SQLite moves data_version only
// for another connection's commits, so this one's own writes never count. Checked every second; returns how to stop.
export function watch_outside_changes(database: () => SqlDatabase, on_change: () => void, every_ms = 1000): () => void {
  const version_of = (): number | null => {
    try {
      return (database().prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
    } catch {
      // Closed for a restore, which announces its own change.
      return null;
    }
  };
  let connection = database();
  let last = version_of();
  const timer = setInterval(() => {
    const now = version_of();
    // A restore opens a new connection, whose count starts afresh.
    if (database() !== connection) {
      connection = database();
      last = now;
      return;
    }
    if (now !== null && last !== null && now !== last) on_change();
    last = now;
  }, every_ms);
  return () => clearInterval(timer);
}

// ── Calls ────────────────────────────────────────────────────────────────────

export { call_body_limit };

// Turns a body into the call's arguments: a JSON list in order, or a JSON object by name.
export function call_args(app: App, method: string, body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  const spec = (app.api_spec as Record<string, Parameters<typeof positional_args>[0] | undefined>)[method];
  if (spec && typeof body === "object" && body !== null) return positional_args(spec, body as Record<string, unknown>);
  throw new Error("send the arguments as a JSON list or object");
}

// The page's data calls as routes, the same on the web server and on the desktop app's daemon: POST /call/<method>
// with the arguments as a JSON list, or by name as a JSON object. A change reaches every page and window but the one
// that made it, which already shows it.
export function register_app_calls(api: FastifyInstance, app: App, database: () => SqlDatabase, changes: EventStream): void {
  api.post<{ Params: { method: string } }>("/call/:method", { bodyLimit: call_body_limit }, async (request, reply) => {
    let args: unknown[];
    try {
      args = call_args(app, request.params.method, request.body ?? []);
    } catch (error) {
      return send_text(reply, 400, (error as Error).message);
    }
    const methods = app.bind_methods(database, () => changes.announce_change(changes.client_id_of(request)), caller_of(request));
    const result = await app.bridges.calls.dispatch(methods, request.params.method, args);
    if (result === undefined) return reply.code(204).send();
    // Always JSON, since Fastify sends a bare string such as a new id as plain text the page cannot parse.
    reply.type("application/json");
    if (app.is_read_only(request.params.method)) reply.header("cache-control", "no-store");
    return reply.send(JSON.stringify(result));
  });
}

// ── Server ───────────────────────────────────────────────────────────────────

export interface ServerOptions {
  // The open connection, which a restore replaces.
  database: () => SqlDatabase;
  // Who may sign in: browsers with a session, and desktop apps working on this server with a token of their own.
  accounts: AccountStore;
  web_folder: string;
  // The server's copy as a sync peer, which other devices pair with and send their sealed changes to; a daemon other
  // devices connect to leaves it out, as sync listens apart.
  sync?: SyncPeer;
  // "Let other devices connect" and its port, which the owner may change from the web UI.
  peer_listening?: PeerListeningMethods;
  // Every page's event stream, also told when another device's changes arrived.
  changes: EventStream;
  // The server's own backups.
  backup_methods: BackupMethods;
  // Which host this is, for the host tables it answers: the web server unless a daemon other devices connect to.
  kind?: HostKind;
  // The app's services once they started, which answer its host tables and its own routes.
  services?: () => HostServices;
  // The app's own routes beside its calls.
  routes?: AppRoutes;
  // The certificate and key to serve https with, over HTTP/2 and HTTP/1.1; plain http without them.
  https?: { cert: Buffer; key: Buffer };
  // Single sign-on through an OpenID Connect provider, beside the owner's password.
  oidc?: OidcClient | null;
  // Whether the owner's password signs in; true unless set.
  password_sign_in?: boolean;
  // How long a session lasts unticked and with "Keep me signed in", in seconds; the sign-in's own unless set.
  session_seconds?: number | null;
  remembered_seconds?: number | null;
  // The look the config pins for every browser, served before signing in so the sign-in page has it too.
  theme?: ServerTheme;
  // The plugins folder, whose plugins' page side is served under /api/plugins for the page to load.
  plugins_folder?: string | null;
  // The app's synced files, served under /api/files/ to those signed in.
  files?: SyncFileStore | null;
  // Whether the owner must set up a second factor before changing anything; false unless set.
  second_factor_required?: boolean;
  // A reverse proxy's sign-in, by the header it names the owner in; none unless set.
  proxy?: ProxySignIn | null;
}

// The backup calls MCP offers; restoring and removing stay with the user at the page.
export const backup_tools: Record<"list_backups" | "create_backup" | "get_backup_schedule", MethodSpec> = {
  list_backups: { description: "Lists the backups of the server's database, newest first.", params: [] },
  create_backup: { description: "Backs up the server's database now, and answers with the new backup.", params: [] },
  get_backup_schedule: { description: "Shows whether the server's database is backed up daily, and how many backups are kept.", params: [] },
};

// Backup calls only the owner at the page may make, since a restored backup could undo what only the user may change.
export const user_only_backup_calls: ReadonlySet<string> = new Set(["restore_backup", "remove_backup", "set_backup_schedule"]);

// The device calls only the user at the page may make, as the permission writes are: asking another device, reading the answer, and the streams it opens.
export const page_only_sync_calls: ReadonlySet<string> = new Set(["ask_device", "get_request", ...stream_method_names]);

// What a token needs for a backup call: reading the list is View, making one Use, and the rest, kept to the page, Manage.
export function backup_grants(method: string): Grant[] {
  const level = method === "list_backups" || method === "get_backup_schedule" ? "view" : method === "create_backup" ? "use" : "manage";
  return [{ domain: "data", level }];
}

// What a token needs for a call on this device's sync and its listening: View of the device list to read, Manage to change it.
export function device_grants(method: string, is_read_only: (method: string) => boolean): Grant[] {
  return [{ domain: "devices", level: is_read_only(method) ? "view" : "manage" }];
}

// Paths a token reaches with nothing more than signing in: what the page needs to start, and MCP, which checks each tool.
const token_open_paths = new Set(["/api/theme", "/api/openapi.json", "/api/host/get_host_abilities", "/api/auth/info", "/api/mcp"]);

// Every app takes added plugins, whose web sides the page imports from data: URLs, so its policy allows them.
function with_plugin_scripts(options: SecurityHeadersOptions): SecurityHeadersOptions {
  if (options.content_security_policy === null) return options;
  return { ...options, content_security_policy: { "script-src": ["'self'", "data:"], ...options.content_security_policy } };
}

// ── HTTP/2 ───────────────────────────────────────────────────────────────────

// Headers about an HTTP/1.1 connection, which an HTTP/2 answer may not carry.
const connection_headers = ["connection", "http2-settings", "keep-alive", "proxy-connection", "te", "transfer-encoding", "upgrade"];

// How much of an upload is on its way before the server has read it, 4 MiB each and 8 MiB for a connection, as a distant line needs.
const upload_window_in_bytes = 4 * 1024 * 1024;
const connection_window_in_bytes = 8 * 1024 * 1024;

// As many as Node takes over HTTP/1.1.
const most_request_headers = 2000;

// An answer over HTTP/2 that behaves as over HTTP/1.1 where Node's own does not.
class Http2Answer extends Http2ServerResponse {
  // Leaves out the connection headers, for which Node would send no answer at all.
  constructor(stream: ServerHttp2Stream) {
    super(stream);
    const respond = stream.respond.bind(stream);
    stream.respond = (headers, options) => {
      if (headers) for (const name of connection_headers) delete (headers as Record<string, unknown>)[name];
      respond(headers, options);
    };
  }

  // An answer broken off is reset as failed; without an error Node resets it as done, and half a download looks whole.
  override destroy(error?: Error): this {
    const is_broken_off = !this.writableFinished && !this.stream.closed;
    super.destroy(error ?? (is_broken_off ? new Error("The answer was broken off.") : undefined));
    return this;
  }
}

// Over https a browser's tabs share one HTTP/2 connection, so any number of open event streams holds none of them up; HTTP/1.1 stays for WebSockets and older clients.
export function https_options(https: { cert: Buffer; key: Buffer }): object {
  return {
    http2: true,
    https: { ...https, allowHTTP1: true, Http2ServerResponse: Http2Answer, settings: { initialWindowSize: upload_window_in_bytes }, maxHeaderListPairs: most_request_headers },
  };
}

// The further servers Fastify opens for a host with several addresses, such as localhost, which it keeps under a symbol of its own.
function further_servers(server: FastifyInstance): FastifyInstance["server"][] {
  const bindings = Object.getOwnPropertySymbols(server).find((symbol) => symbol.description === "fastify.serverBindings");
  return bindings === undefined ? [] : (server as unknown as Record<symbol, FastifyInstance["server"][]>)[bindings]!;
}

// Gives Node's HTTP/2 servers what Fastify gives its other servers: the same time limits for HTTP/1.1 clients, and every connection cut as it closes. Answers with the connections open now.
export function finish_http2_server(server: FastifyInstance): ReadonlySet<Socket> {
  const connections = new Set<Socket>();
  const finish = (each: FastifyInstance["server"]): void => {
    Object.assign(each, { keepAliveTimeout: server.initialConfig.keepAliveTimeout, requestTimeout: 0 });
    // A client may be gone before its session starts, and setting the window then throws where nothing catches it.
    each.on("session", (session: Http2Session) => session.once("connect", () => {
      if (!session.destroyed) session.setLocalWindowSize(connection_window_in_bytes);
    }));
    each.on("secureConnection", (socket: Socket) => {
      connections.add(socket);
      socket.once("close", () => connections.delete(socket));
    });
  };
  finish(server.server);
  server.addHook("onListen", async () => further_servers(server).forEach(finish));
  // A WebSocket says goodbye by itself, so its connection is left to it.
  server.addHook("onRequest", async (request) => {
    if ((request.raw as { upgrade?: boolean }).upgrade) connections.delete(request.raw.socket);
  });
  // Closing otherwise waits for every open stream, and an event stream never ends by itself.
  server.addHook("preClose", async () => {
    for (const socket of connections) socket.destroy();
  });
  return connections;
}

// ── Building ─────────────────────────────────────────────────────────────────

export async function build_server(app: App, options: ServerOptions): Promise<FastifyInstance> {
  // A reverse proxy on this machine passes on the visitor's address and whether they came over https.
  const server = fastify({ forceCloseConnections: true, trustProxy: ["127.0.0.1", "::1"], ...(options.https ? https_options(options.https) : {}) } as FastifyServerOptions);
  if (options.https) finish_http2_server(server);
  // A path the router would read differently from how it is spelled is refused before sign-in or any route sees it.
  register_canonical_paths(server);
  if (app.security_headers) register_security_headers(server, with_plugin_scripts(app.security_headers === true ? {} : app.security_headers));
  // A body that is not JSON is refused before any route takes it for no arguments.
  register_lenient_json_body(server, { refuse_bad_json: "text" });
  register_error_replies(server);
  const kind = options.kind ?? "server";
  const services = options.services ?? (() => no_services);
  // A phone that keeps no data calls from a page of its own with a token, the sign-in included; the event stream
  // writes its own head, so it carries the open origin itself.
  if (app.phone === "portal") {
    // An app built on its REST routes takes PUT and DELETE from its portals too.
    await register_open_cors(server, { allowed_headers: sync_peer_headers, methods: ["GET", "POST", "PUT", "DELETE"] });
    server.addHook("onRequest", async (request, reply) => {
      if (request.url.split("?")[0] === "/api/events") reply.raw.setHeader("access-control-allow-origin", "*");
    });
  }
  const table_paths = app.tables_on(kind, true).map((name) => `/api/${name}/`);
  // Whoever is signed in is the owner, or a program of theirs, which read-only and scoped tokens keep to less.
  const is_admin = (request: FastifyRequest): boolean => request.viewer !== null && request.viewer !== undefined;
  const reach: HostReach = { kind, from_network: true, is_admin };
  // Each token is a holder in this device's own list; one made before grants is adopted with what it could do then.
  const token_access = create_token_access({ database: options.database, scopes: app.permission_scopes, token_scope_grants: app.token_scope_grants });
  for (const token of options.accounts.tokens()) token_access.grants_of(token);
  const call_under = (path: string, prefix: string): string | null => {
    const method = path.startsWith(prefix) ? path.slice(prefix.length) : "";
    return /^[\w-]+$/.test(method) ? method : null;
  };
  // What a request needs of a token: a call what its table says, the device's own calls Devices, and the rest by its verb.
  const token_needs = (request: FastifyRequest, path: string): TokenNeed | null => {
    if (token_open_paths.has(path)) return null;
    const call = [call_under(path, "/api/call/"), ...table_paths.map((table_path) => call_under(path, table_path))].find((each) => each !== null);
    if (call) return { needs: app.grants_of_call(call), asked: call };
    const device_call = call_under(path, "/api/sync/") ?? call_under(path, "/api/peer_listening/");
    if (device_call) return { needs: device_grants(device_call, app.is_read_only), asked: device_call };
    const backup_call = call_under(path, "/api/backups/");
    if (backup_call) return { needs: backup_grants(backup_call), asked: backup_call };
    return default_token_need(request, path);
  };
  await register_accounts(server, {
    accounts: options.accounts,
    cookie_name: `${app.id.replaceAll("-", "_")}_session`,
    // Each peer call is sealed between the two devices, so it needs no sign-in, and the app's open routes check their
    // callers themselves.
    open_paths: ["/api/sync/peer", "/api/sync/peer/hello", "/api/theme", ...(options.routes?.open_paths ?? [])],
    open_prefixes: options.routes?.open_prefixes ?? [],
    guarded_paths: options.routes?.guarded_paths ?? [],
    oidc: options.oidc ?? null,
    password_sign_in: options.password_sign_in ?? true,
    proxy: options.proxy ?? null,
    ...(options.session_seconds !== undefined ? { session_seconds: options.session_seconds } : {}),
    ...(options.remembered_seconds !== undefined ? { remembered_seconds: options.remembered_seconds } : {}),
    ...(options.second_factor_required ? { second_factor_required: true } : {}),
    // A read-only token may still list and read through MCP, which posts every request.
    read_only_paths: ["/api/mcp"],
    media_links: options.routes?.media_prefixes?.length ? create_media_links({ prefixes: options.routes.media_prefixes }) : null,
    needed: (method, path, route) => {
      // A host table's calls follow its own reach, and a route table's each run its route, which the app's rule checks.
      if (table_paths.some((table_path) => path.startsWith(table_path))) return "any";
      return options.routes?.needed?.(method, path, route) ?? "any";
    },
    // A token is refused the calls only the page may make; a read-only one may make those that only read, a host table's too.
    call_of: calls_under("/api/call", ...table_paths),
    is_read_only: app.is_read_only,
    // Every page's dashboards are kept for the owner beside the app's own preferences.
    prefs: { ...app.account_prefs, keys: { dashboards: clean_page_dashboards, ...app.account_prefs?.keys } },
    page_only: app.page_only,
    token_access,
    token_needs,
  });

  const { changes, database } = options;
  const description = { title: app.name, version: app.version, description: app.instructions };
  // A change made through MCP is announced to every page, since no page made it.
  const tools = mcp_tools(app, reach, services, database, () => changes.announce_change());
  const documented = Object.assign({}, app.api_spec, ...app.tables_on(kind, true).map((name) => app.host_tables[name]!.api));
  const route_calls = new Set(app.tables_on(kind, true).flatMap((name) => Object.keys(app.host_tables[name]!.api).filter((method) => route_of(app.host_tables[name]!, method) !== null)));

  await server.register(
    async (api) => {
      changes.register(api, "/events");
      api.get("/theme", async () => options.theme ?? read_server_theme(null));
      register_app_calls(api, app, database, changes);
      register_host_tables(api, app, reach, services, changes);
      if (options.files) register_synced_files(api, options.files);
      if (app.outside) register_outside_route(api, app.outside);

      // A route table's calls are documented as the routes they run, the rest as the calls posted under /api.
      api.get("/openapi.json", async () => {
        const called = Object.fromEntries(Object.entries(documented).filter(([method]) => !route_calls.has(method))) as Record<string, MethodSpec>;
        const document = openapi_document(called, { ...description, path_of: call_path_of(app, kind), is_read_only: app.is_read_only }) as { paths: Record<string, unknown> };
        const routed = route_openapi_document(Object.fromEntries([...route_calls].map((method) => [method, documented[method]])) as never, description) as { paths: Record<string, unknown> };
        return { ...document, paths: { ...document.paths, ...routed.paths } };
      });

      await register_mcp_route(api, {
        name: app.id,
        version: app.version,
        instructions: app.instructions,
        api: { ...tools.api, ...backup_tools },
        is_read_only: (method) => method === "list_backups" || method === "get_backup_schedule" || app.is_read_only(method),
        page_only: app.mcp.page_only,
        listing: app.mcp.listing,
        // A token runs a tool only with the grants the call needs, as it would post it.
        refusal: (method, request) => {
          const viewer = request.viewer;
          if (viewer?.holder === undefined) return null;
          return token_access.refusal(viewer.holder, viewer.grants ?? [], Object.hasOwn(backup_tools, method) ? backup_grants(method) : app.grants_of_call(method), method);
        },
        call: async (method, args, request) => {
          if (!Object.hasOwn(backup_tools, method)) return tools.call(method, args, request);
          if (!is_admin(request)) throw new Error(`${method} needs a token.`);
          return app.bridges.backups.dispatch(options.backup_methods, method, []);
        },
      });

      // The server's backups, as the page's Settings reach them.
      api.post<{ Params: { method: string } }>("/backups/:method", async (request, reply) => {
        const via = request.viewer?.via;
        if (!(backup_method_names as readonly string[]).includes(request.params.method)) return send_text(reply, 404, `There is no backup call ${request.params.method}.`);
        if (user_only_backup_calls.has(request.params.method) && via !== "session" && via !== "proxy") return send_text(reply, 403, app.page_only.refusal);
        const args: unknown = request.body ?? [];
        if (args === BAD_JSON || !Array.isArray(args)) return send_text(reply, 400, "send the arguments as a JSON list");
        const result = await app.bridges.backups.dispatch(options.backup_methods, request.params.method, args);
        if (result === undefined) return reply.code(204).send();
        return reply.type("application/json").header("cache-control", "no-store").send(JSON.stringify(result));
      });

      if (options.sync) {
        register_sync_peer_routes(api, options.sync);
        register_call_table(api, "/sync", sync_device_methods(options.sync), {
          is_read_only: (method) => is_stream_call(method) || app.is_read_only(method),
          refusal: (method, request) => (page_only_sync_calls.has(method) && request.viewer?.via !== "session" && request.viewer?.via !== "proxy" ? app.page_only.refusal : null),
        });
      }
      if (options.peer_listening) register_call_table(api, "/peer_listening", options.peer_listening, { is_read_only: app.is_read_only });
    },
    { prefix: "/api" },
  );

  if (options.plugins_folder) register_plugin_files(server, { folder: options.plugins_folder, prefix: "/api/plugins", side: "web" });
  await options.routes?.register(server, services);
  await register_web_folder(server, { folder: options.web_folder });
  return server;
}

// ── Running ──────────────────────────────────────────────────────────────────

// What the config file holds.
interface ServerConfig {
  database: string;
  backups_folder: string;
  // Each subfolder a plugin the app's services load; none unless set.
  plugins_folder?: string;
  // Where other devices reach this server's sync, such as "https://budget.example.org/api/"; none unless set.
  sync_address?: string;
  // The port this daemon's libp2p node listens on for other devices, TCP and UDP; the app's sync port unless set, or
  // <PREFIX>_PEER_PORT.
  sync_port?: number;
  // False keeps the server silent on the local network, so devices connect at an address they were given; on unless set, and any value but true or false stops the start.
  announce_on_network?: boolean;
  // How long a session lasts unticked and with "Keep me signed in", in seconds.
  session_seconds?: number;
  remembered_seconds?: number;
  // A scheme pinned for every browser and Halon tokens set to other colours: { scheme: "dark", colors: { accent: "#7c3aed" } }.
  theme?: unknown;
  // Where the server's notices go beside its pages, such as ntfy or a webhook, each secret read from a file.
  notify_channels?: unknown;
  // Whether the owner must set up a second factor before changing anything. An older config's `second_factor_from`,
  // which named a role, requires it too.
  second_factor_required?: boolean;
  second_factor_from?: string;
  // The longest a token lasts, in whole days; null for no limit, which is the default.
  token_days?: number | null;
  // The name a line of the accounts file holding a hash alone stands for, which single sign-on and the proxy must give
  // to sign the owner in; "admin" unless set.
  admin_name?: string;
  // A reverse proxy that has signed the owner in already names them in this header, such as "x-remote-user", believed
  // only from the trusted addresses, 127.0.0.1 and ::1 unless set.
  proxy_user_header?: string;
  trusted_proxies?: string[];
  // The certificate and its key, in PEM files, to serve the page over https; plain http without them.
  https_cert_file?: string;
  https_key_file?: string;
  // The devices a host without a page links with and follows: { devices: { <device id>: <access> }, follow: [<device id>] }.
  sync?: unknown;
}

// The certificate and key the config or <PREFIX>_HTTPS_CERT_FILE and <PREFIX>_HTTPS_KEY_FILE name, the variables winning.
export function read_https_files(config: Pick<ServerConfig, "https_cert_file" | "https_key_file">, prefix: string, env: NodeJS.ProcessEnv): { cert: Buffer; key: Buffer } | null {
  const cert_file = env[`${prefix}_HTTPS_CERT_FILE`] || config.https_cert_file;
  const key_file = env[`${prefix}_HTTPS_KEY_FILE`] || config.https_key_file;
  if (!cert_file && !key_file) return null;
  if (!cert_file || !key_file) throw new Error(`https needs both a certificate and its key: set https_cert_file and https_key_file in the config, or ${prefix}_HTTPS_CERT_FILE and ${prefix}_HTTPS_KEY_FILE.`);
  return { cert: readFileSync(cert_file), key: readFileSync(key_file) };
}

// What the server says at start when other devices reach its page over plain http, or null when that is not so.
export function plain_http_warning(host: string, https: boolean, prefix: string): string | null {
  if (https || is_loopback(host)) return null;
  return `The page is served over plain http on ${host}, so other devices send passwords and data unencrypted. ` +
    `Set https_cert_file and https_key_file in the config (or ${prefix}_HTTPS_CERT_FILE and ${prefix}_HTTPS_KEY_FILE), ` +
    "or keep the host on 127.0.0.1 behind a reverse proxy on this machine that serves https.";
}

// A notice the server passes on through each of its channels; a channel that fails is only logged.
export function notify_through(channels: readonly Channel[], notice: AppNotice): void {
  const level = notice.urgency === "critical" ? "warning" : "info";
  for (const channel of channels) void channel({ title: notice.title, body: notice.body, level }).catch((error: unknown) => console.warn(`notify: ${error instanceof Error ? error.message : String(error)}`));
}

export interface RunServerOptions {
  // The built page, such as new URL("../../out/web", import.meta.url) from the app's src/server/main.ts.
  web_folder: URL;
  // The command line and environment, which a test hands in.
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  // The app's own work beside its calls, started once the server listens and stopped before sync and the database.
  services?: StartServices;
  // The app's own routes beside its calls, such as a webhook's.
  routes?: AppRoutes;
  // Announces the server on the local network; a test hands in its own.
  announce?: typeof announce_server;
}

export interface RunningServer {
  server: FastifyInstance;
  address: string;
  // Closes the server, then sync, the database and the accounts.
  stop: () => Promise<void>;
}

// What the config's sync section named when last applied, kept beside the database; nothing before it was first applied.
export function read_declared_record(file: string): DeclaredSyncRecord {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<DeclaredSyncRecord>;
    const ids = (value: unknown) => (Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : []);
    return { devices: ids(parsed.devices), follows: ids(parsed.follows) };
  } catch {
    return { devices: [], follows: [] };
  }
}

export interface DeclaredSyncOptions {
  sync: SyncPeer;
  database: () => SqlDatabase;
  config_file: string;
  // Where what the section named is kept between starts, beside the database.
  record_file: string;
  // The section as last read, and taking the one read from a changed file.
  current: () => DeclaredSync | null;
  take: (declared: DeclaredSync | null) => void;
  report: { error: (message: string) => void; warn: (message: string) => void };
  // How often the file is checked; config_watch's 3 seconds unless set.
  interval_ms?: number;
}

// Applies the config's sync section now and whenever the file changes; returns how to stop.
export async function keep_declared_sync(options: DeclaredSyncOptions): Promise<() => void> {
  const { sync, config_file, record_file, current, report } = options;
  const apply = (): void => {
    const before = read_declared_record(record_file);
    const declared = current();
    if (declared === null && before.devices.length === 0 && before.follows.length === 0) return;
    const after = apply_declared_sync(options.database(), declared, before, (device) => void sync.remove_device(device), report);
    writeFileSync(record_file, `${JSON.stringify(after, null, 2)}\n`);
  };
  apply();
  let digest = await file_digest(config_file);
  const watch = watch_config({
    path: config_file,
    loaded_digest: () => digest,
    reload: async () => {
      const config = JSON.parse(readFileSync(config_file, "utf8")) as { sync?: unknown };
      digest = await file_digest(config_file);
      options.take(read_declared_sync(config.sync, report));
      apply();
    },
    ...(options.interval_ms !== undefined ? { interval_in_milliseconds: options.interval_ms } : {}),
  });
  return () => watch.stop();
}

// Starts the app's web server on the database its config names, and stops it on SIGINT and SIGTERM.
export async function run_server(app: App, options: RunServerOptions): Promise<RunningServer> {
  const prefix = app.env_prefix;
  const server_config = read_server_config({
    program: app.id,
    summary: app.summary,
    env_prefix: prefix,
    default_port: app.ports.server,
    web_folder_default: fileURLToPath(options.web_folder),
    // Accounts sign people in, so no shared token is needed to listen beyond this machine.
    secret: false,
    options: {
      config: { variable: `${prefix}_CONFIG`, help: "the JSON config naming the database and the backups folder", placeholder: "<file>", required: true },
      password_hash_file: { variable: `${prefix}_PASSWORD_HASH_FILE`, help: "the owner's password hash, made with `npm run hash-password -- <file>`", placeholder: "<file>", required: true },
    },
    ...(options.argv ? { argv: options.argv } : {}),
    ...(options.env ? { env: options.env } : {}),
  });

  const config = JSON.parse(readFileSync(server_config.values.config!, "utf8")) as ServerConfig;
  // A mistyped value stops the start, since taking it as true would announce a server meant to be quiet.
  const announce_setting: unknown = config.announce_on_network;
  if (announce_setting !== undefined && typeof announce_setting !== "boolean") throw new Error(`announce_on_network in the config must be true or false, not ${JSON.stringify(announce_setting)}.`);
  const https = read_https_files(config, prefix, options.env ?? process.env);
  const database_path = resolve(config.database);
  const opened = open_app_database(app, database_path, resolve(config.backups_folder));
  // Which build this server is, from the build.json its page's build left, for the About section.
  app.know_build(read_build_stamp());

  // Accounts are a file of their own beside the data, so restoring it never changes who can sign in.
  const accounts_database = new DatabaseSync(join(dirname(database_path), "accounts.db"));
  // An older version kept them in the data's own file; they move out once, after a backup of the file as it was.
  if (holds_accounts(opened.database()) && !holds_accounts(accounts_database)) {
    await opened.back_up();
    move_accounts(opened.database(), accounts_database);
  }
  // Tokens the config declares, read again whenever the app's services read a changed config.
  const declare_tokens = (from: Readonly<Record<string, unknown>>): DeclaredToken[] => {
    const declared = app.declared_tokens;
    if (!declared) return [];
    return read_declared_tokens(from[declared.key], {
      scopes: declared.scopes,
      ...(declared.limit_key ? { limit_key: declared.limit_key } : {}),
      // Said in the server's log, so a token entry that is skipped, or kept in plain text, is not left unnoticed.
      warn: (message) => console.warn(`${declared.key}: ${message}`),
      error: (message) => console.error(`${declared.key}: ${message}`),
    });
  };
  let declared_tokens = declare_tokens(config as unknown as Record<string, unknown>);
  const accounts = new AccountStore({
    database: accounts_database,
    app_name: app.name,
    ...(app.token_prefix ? { token_prefix: app.token_prefix } : {}),
    ...(app.token_scopes ? { token_scopes: app.token_scopes } : {}),
    ...(config.token_days !== undefined ? { longest_token_days: config.token_days } : {}),
    owner_password: load_owner_password(`${prefix}_PASSWORD_HASH_FILE`, server_config.values.password_hash_file, config.admin_name?.toLowerCase()),
    declared_tokens: declared_tokens.filter((token) => token.signs_in),
  });
  const oidc_settings = oidc_from_environment(prefix, options.env ?? process.env);
  const password_sign_in = (options.env ?? process.env)[`${prefix}_PASSWORD_SIGN_IN`] !== "off";
  if (!password_sign_in && !oidc_settings) throw new Error(`${prefix}_PASSWORD_SIGN_IN is off, so ${prefix}_OIDC_ISSUER must be set, or no one could sign in.`);

  // Every page hears of a change, whether a page or another device made it, and which tables it touched.
  // Answers the host tables and the app's routes once started; before then they say the server is still starting.
  let services: HostServices = no_services;
  const changes = new EventStream({ change_data: data_change_text(app, opened.database, (change) => services.after_change?.(change)) });
  // A mistake in a channel, or a secret file that cannot be read, stops the server starting.
  const channels = read_channels(config.notify_channels, { name: "notify_channels" });

  // The server is one sync peer among the devices, kept beside the data so a restore leaves its pairings be; an app
  // whose server is the only copy keeps none.
  // The app's synced files, such as covers, kept beside the data.
  const files = app.synced_files ? folder_file_store(join(dirname(database_path), app.synced_files.folder)) : null;
  // The config's plugins folder, or for an app that takes plugins, one beside the data that added plugins unpack into.
  const plugins_folder = config.plugins_folder ? resolve(config.plugins_folder) : app.plugin_kinds ? join(dirname(database_path), "plugins") : null;

  // A headless daemon is one more peer, its libp2p node listening for the app's other devices as a desktop's does.
  // A port the config or <PREFIX>_PEER_PORT sets (the NixOS module's syncPort) is fixed; Settings cannot change it.
  const env_port = Number((options.env ?? process.env)[`${app.env_prefix}_PEER_PORT`] ?? NaN);
  const fixed_port = config.sync_port ?? (Number.isInteger(env_port) ? env_port : undefined);
  const quiet = config.announce_on_network === false;
  const listening: PeerListeningControl | null = app.sync === false ? null : keep_listening_for_peers({
    peer: (): SyncPeer => sync!, app: app.id, file: join(dirname(database_path), "sync-listening.json"),
    default_port: fixed_port ?? app.ports.peer,
    ...(fixed_port !== undefined ? { fixed_port } : {}),
    // Always given, so only the config decides, never a saved file.
    announce_on_network: !quiet,
  });

  // The config's sync section, read again whenever the file changes; null where it has none, which links as before.
  const report = { error: (message: string) => console.error(message), warn: (message: string) => console.warn(message) };
  let declared: DeclaredSync | null = read_declared_sync(config.sync, report);
  const sync: SyncPeer | null = app.sync === false ? null : create_sync_peer({
    app: app.id,
    require_peer_schema: app.require_peer_schema === true,
    engine: app.sync_engine,
    database: opened.database,
    storage: file_sync_storage({ file: join(dirname(database_path), "sync-peers.json"), back_up_before_replace: opened.back_up }),
    ...(files ? { files: { store: files, referenced: app.synced_files!.referenced } } : {}),
    device_name: `${app.name} server on ${hostname()}`,
    device_kind: "always_on",
    sync_port: app.ports.peer,
    quiet,
    // Requests other devices make of this server run here, with its database and services.
    commands: app.sync_commands({ database: opened.database, services: () => services }),
    addresses: () => [...(listening?.addresses() ?? []), ...(config.sync_address ? [config.sync_address] : [])],
    peer_fetch: (address, path, init) => listening!.fetch(address, path, init),
    peer_stream: (address, signal) => listening!.open_wire(address, signal),
    declared: () => declared,
    on_remote_change: () => {
      changes.announce_change();
      services.after_remote_change?.();
    },
  });

  const server = await build_server(app, {
    database: opened.database, accounts, web_folder: server_config.web_folder, changes, backup_methods: opened.backup_methods, services: () => services,
    ...(sync ? { sync } : {}),
    ...(listening ? { peer_listening: listening.methods } : {}),
    ...(options.routes ? { routes: options.routes } : {}),
    ...(oidc_settings ? { oidc: new OidcClient(oidc_settings) } : {}),
    password_sign_in,
    ...(config.session_seconds !== undefined ? { session_seconds: config.session_seconds } : {}),
    ...(config.remembered_seconds !== undefined ? { remembered_seconds: config.remembered_seconds } : {}),
    ...(config.second_factor_required === true || config.second_factor_from ? { second_factor_required: true } : {}),
    ...(config.proxy_user_header ? { proxy: { header: config.proxy_user_header.toLowerCase(), trusted: new Set(config.trusted_proxies ?? ["127.0.0.1", "::1"]) } } : {}),
    theme: read_server_theme(config.theme),
    plugins_folder,
    files,
    ...(https ? { https } : {}),
  });
  const stop_watching = watch_outside_changes(opened.database, () => changes.announce_change());
  const address = await server.listen({ host: server_config.host, port: server_config.port });
  const plain_http = plain_http_warning(server_config.host, https !== null, prefix);
  if (plain_http) console.warn(plain_http);
  await listening?.start();
  sync?.start();
  const stop_declaring = sync ? await keep_declared_sync({
    sync, database: opened.database, config_file: resolve(server_config.values.config!), record_file: join(dirname(database_path), "sync-declared.json"),
    current: () => declared, take: (next) => void (declared = next), report,
  }) : () => {};
  const announcement = sync && config.sync_address && !quiet
    ? (options.announce ?? announce_server)({ app: app.id, name: `${app.name} server on ${hostname()}`, address: sign_in_address_of(config.sync_address), port: server_config.port })
    : null;

  const sides = side_databases(database_path);
  services = options.services
    ? await options.services({
        kind: "server",
        database: opened.database,
        profile: dirname(database_path),
        device_name: `${app.name} server on ${hostname()}`,
        device_id: () => sync?.device ?? this_device(opened.database()),
        config: config as unknown as Record<string, unknown>,
        config_file: resolve(server_config.values.config!),
        declared_tokens: () => declared_tokens,
        reread_declared_tokens: (from) => {
          declared_tokens = declare_tokens(from);
          accounts.set_declared_tokens(declared_tokens.filter((token) => token.signs_in));
        },
        plugins_folder,
        files,
        declared_file: declared_file_of(app, options.env ?? process.env),
        announce: (client_id) => changes.announce_change(client_id),
        wrote: () => {
          app.record_writes(opened.database());
          changes.announce_change();
        },
        emit: (event, data) => changes.send(JSON.stringify(data), { event }),
        side_database: sides.open,
        back_up: opened.back_up,
        window_in_front: () => false,
        icon_path: null,
        // The server shows no notice itself: it goes out through the config's channels, and the pages and phones
        // working on the server show it.
        notify: (notice: AppNotice) => {
          notify_through(channels, notice);
          changes.send(JSON.stringify(notice), { event: notice_event });
        },
        withdraw: (key) => changes.send(JSON.stringify(key), { event: notice_withdrawn_event }),
        ...(sync ? { ask_device: services_ask_device(sync), open_stream: sync.open_stream } : {}),
      })
    : no_services;
  if (app.plugin_kinds && files && plugins_folder) {
    services = await with_plugin_installs(services, {
      database: opened.database, files, folder: plugins_folder,
      wrote: () => {
        app.record_writes(opened.database());
        changes.announce_change();
      },
      emit: (event, data) => changes.send(JSON.stringify(data), { event }),
      load: (reload) => add_folder_transfer_plugins(app, plugins_folder, { reload }),
    });
  } else {
    await add_folder_transfer_plugins(app, plugins_folder);
  }
  opened.on_restore({ before: () => services.before_restore?.(), after: () => services.after_restore?.() });
  // A host that takes its devices from its config says its own device id, which those devices check when they link.
  console.info(`${app.name} is serving ${address}/${sync && declared !== null ? `; its device id is ${sync.device}` : ""}`);

  let stopping: Promise<void> | null = null;
  const stop = (): Promise<void> =>
    (stopping ??= server.close().then(async () => {
      await services.stop();
      stop_declaring();
      stop_watching();
      announcement?.stop();
      sync?.stop();
      await listening?.stop();
      sides.close_all();
      opened.close();
      accounts_database.close();
    }));
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void stop().then(() => process.exit()));
  return { server, address, stop };
}
