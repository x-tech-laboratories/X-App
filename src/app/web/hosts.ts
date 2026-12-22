// Where the page runs and how it reaches the data there: a browser posts every call to the server it was loaded from
// and follows its event stream; the desktop app's preload has put the main process's calls on the window, which go to
// this computer's daemon or to the server Settings → Connections chose.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { BackupClient } from "../../backups.ts";
import type { CertificateClient } from "../../certificate_protocol.ts";
import { create_page_fetch, create_page_stream_fetch, type FetchAnswer, type FetchRequest } from "../../electron/fetch.ts";
import { web_outside_fetch } from "../outside_fetch.ts";
import { LOCAL_CONNECTION_ID, type ConnectionClient } from "../../connection_protocol.ts";
import type { Client } from "../../electron/bridge.ts";
import type { EventsClient } from "../../electron/events.ts";
import type { LocalMcpClient } from "../../local_mcp_protocol.ts";
import type { PeerListeningClient, SyncDeviceClient } from "../../sync_protocol.ts";
import { LoginNeeded } from "../../web/states.ts";
import type { App, AppEvents, OutsideMethods } from "../define.ts";
import type { RemoteAccessClient } from "../../remote_access_protocol.ts";
import { data_change_of, desktop_plugin_base, file_scheme_of, type DataChange, type DesktopMethods, type HostAbilities, type PageApi } from "../protocol.ts";

// ── Host tables ──────────────────────────────────────────────────────────────

// What the host lets the page reach, or nothing while it cannot be asked, such as before signing in.
export async function read_host_abilities(read: () => Promise<unknown>): Promise<HostAbilities> {
  try {
    const found = (await read()) as Partial<HostAbilities> | undefined;
    return { admin: found?.admin === true, tables: Array.isArray(found?.tables) ? found.tables.filter((name): name is string => typeof name === "string") : [] };
  } catch {
    return { admin: false, tables: [] };
  }
}

// The host tables the abilities name, each a client built by the host's own way of calling.
export function host_tables_of(app: Pick<App, "bridges">, abilities: HostAbilities, client_of: (name: string) => unknown): NonNullable<PageApi["tables"]> {
  const known = abilities.tables.filter((name) => Object.hasOwn(app.bridges.host_tables, name));
  return Object.fromEntries(known.map((name) => [name, client_of(name) as NonNullable<PageApi["tables"]>[string]]));
}

// Encodes bytes as base64 in chunks so large files never exceed call-stack limits.
export function bytes_to_base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

async function upload_synced_file(fetcher: typeof fetch, path: string, bytes: Uint8Array): Promise<string> {
  const reply = await fetcher(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ base64: bytes_to_base64(bytes) }),
  });
  if (!reply.ok) throw new Error((await reply.text()) || `Could not store file (${reply.status}).`);
  return ((await reply.json()) as { name: string }).name;
}

// ── Web ──────────────────────────────────────────────────────────────────────

// Relative, so a server behind a proxy under a folder keeps it.
const call_path = "api/call/";
const backups_path = "api/backups/";
// The server's own sync calls sit beside the route paired devices sync through.
const device_path = "api/sync/";
const events_path = "api/events";
const host_path = "api/host/";
const client_id_header = "x-client-id";
const reconnect_delay_ms = 5000;

// The app's own events the page listens for, by name, each with its listeners.
type NamedListeners = Map<string, Set<(data: unknown) => void>>;

// A greeting after the first means the stream reconnected and may have missed changes, so the page reloads too.
// Returns how to listen for one of the app's own events on the stream as it is now and after every reconnect.
function follow_changes(on_change: (change: DataChange | null) => void, on_client_id: (client_id: string) => void, named: NamedListeners): (event: string) => void {
  let has_connected = false;
  let current: EventSource | null = null;
  const listen = (events: EventSource, event: string): void =>
    events.addEventListener(event, (message) => {
      const text = (message as MessageEvent<string>).data;
      const data: unknown = text === "" ? null : JSON.parse(text);
      for (const listener of named.get(event) ?? []) listener(data);
    });
  const connect = (): void => {
    const events = new EventSource(events_path);
    current = events;
    for (const event of named.keys()) listen(events, event);
    events.addEventListener("hello", (event) => {
      on_client_id((event as MessageEvent<string>).data);
      if (has_connected) on_change(null);
      has_connected = true;
    });
    events.addEventListener("changed", (message) => on_change(data_change_of((message as MessageEvent<string>).data)));
    // The browser retries a dropped stream by itself but gives up on a refused one, so the page tries again later.
    events.addEventListener("error", () => {
      if (events.readyState === EventSource.CLOSED) setTimeout(connect, reconnect_delay_ms);
    });
  };
  connect();
  return (event) => {
    if (current) listen(current, event);
  };
}

export function web_api(app: Pick<App, "bridges"> & Partial<Pick<App, "sync" | "synced_files" | "outside">>): PageApi {
  // Given by the server when the page connects, so the page is not told about its own changes.
  let client_id = "";

  // A signed-out page shows the sign-in form, which listens for LoginNeeded, rather than stale data.
  async function post_call(path: string, method: string, args: unknown[]): Promise<unknown> {
    const response = await fetch(path + method, {
      method: "POST",
      headers: { "content-type": "application/json", [client_id_header]: client_id },
      body: JSON.stringify(args),
    });
    if (response.status === 401) throw new LoginNeeded();
    if (!response.ok) throw new Error(await response.text());
    const text = await response.text();
    return text === "" ? undefined : JSON.parse(text);
  }

  const listeners = new Set<(change: DataChange | null) => void>();
  const named: NamedListeners = new Map();
  const listen_for = follow_changes(
    (change) => {
      for (const listener of listeners) listener(change);
    },
    (given) => (client_id = given),
    named,
  );
  const { bridges } = app;
  // What this viewer reaches on the server, read again once they sign in.
  const read_abilities = () => read_host_abilities(() => post_call(host_path, "get_host_abilities", []));
  const reach = (abilities: HostAbilities) => ({
    admin: abilities.admin,
    tables: host_tables_of(app, abilities, (name) => bridges.host_tables[name]!.web_rpc((method, args) => post_call(`api/${name}/`, method, args))),
  });
  return {
    host: "web",
    // None until read, which render_app does before the page shows, and again once the viewer signs in.
    tables: {},
    admin: false,
    reread_abilities: async () => reach(await read_abilities()),
    calls: bridges.calls.web_rpc((method, args) => post_call(call_path, method, args)) as PageApi["calls"],
    // The server's own sync peer and backups, which only an admin reaches; an app whose server is the only copy has no peer.
    device: app.sync === false ? null : bridges.device.web_rpc((method, args) => post_call(device_path, method, args)),
    // The headless daemon's "Let other devices connect" and its port.
    ...(app.sync === false ? {} : { peer_listening: bridges.peer_listening.web_rpc((method, args) => post_call("api/peer_listening/", method, args)) as PeerListeningClient }),
    backups: bridges.backups.web_rpc((method, args) => post_call(backups_path, method, args)),
    ...(app.synced_files ? { file_src: async (name: string) => `api/files/${encodeURIComponent(name)}`, put_file: (bytes: Uint8Array) => upload_synced_file(fetch, "api/files", bytes) } : {}),
    // The browser's own sign-in goes with the element's request, so the path plays as it is, from the page's base.
    media_src: async (path: string) => path.replace(/^\//, ""),
    plugin_base: "api/plugins/",
    // The server's own routes, with the browser's sign-in.
    fetch: (input, init) => fetch(input, init),
    ...(app.outside ? { outside_fetch: web_outside_fetch() } : {}),
    on_change: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    on_event: (event, listener) => {
      let kept = named.get(event);
      if (!kept) {
        named.set(event, (kept = new Set()));
        listen_for(event);
      }
      kept.add(listener);
      return () => void kept.delete(listener);
    },
  };
}

// ── Desktop ──────────────────────────────────────────────────────────────────

export function is_desktop(app: Pick<App, "bridges">): boolean {
  return app.bridges.calls.api_name in window;
}

// The window starts again whenever another daemon is chosen, so where it runs is read once here.
export async function desktop_api(app: Pick<App, "bridges"> & Partial<Pick<App, "id" | "local_mcp" | "remote_access" | "synced_files" | "outside">>): Promise<PageApi> {
  const exposed = window as unknown as Record<string, unknown>;
  const { bridges } = app;
  const events = exposed[bridges.events.api_name] as EventsClient<AppEvents>;
  const connections = exposed[bridges.connections.api_name] as ConnectionClient;
  const is_here = (await connections.list_connections()).current === LOCAL_CONNECTION_ID;
  const host = exposed[bridges.host.api_name] as { get_host_abilities: () => Promise<HostAbilities> } | undefined;
  const abilities = await read_host_abilities(async () => host?.get_host_abilities());
  const desktop = exposed[bridges.desktop.api_name] as Client<DesktopMethods>;
  return {
    host: "desktop",
    admin: abilities.admin,
    tables: host_tables_of(app, abilities, (name) => exposed[bridges.host_tables[name]!.api_name]),
    daemon_is_here: is_here,
    ...(is_here && app.remote_access && exposed[bridges.remote_access.api_name] ? { remote_access: exposed[bridges.remote_access.api_name] as RemoteAccessClient } : {}),
    calls: exposed[bridges.calls.api_name] as PageApi["calls"],
    // Sync belongs to this computer's own daemon, so it shows only while that daemon is in use.
    device: is_here ? (exposed[bridges.device.api_name] as SyncDeviceClient) : null,
    ...(is_here ? { peer_listening: exposed[bridges.peer_listening.api_name] as PeerListeningClient } : {}),
    ...(is_here && app.local_mcp ? { local_mcp: exposed[bridges.local_mcp.api_name] as LocalMcpClient } : {}),
    backups: exposed[bridges.backups.api_name] as BackupClient,
    certificates: exposed[bridges.certificates.api_name] as CertificateClient,
    connections,
    desktop,
    ...(app.synced_files && app.id ? { file_src: async (name: string) => `${file_scheme_of(app.id!)}://${name}`, put_file: (bytes: Uint8Array) => desktop.put_file(bytes_to_base64(bytes)) } : {}),
    plugin_base: desktop_plugin_base,
    read_plugin_file: (path) => desktop.read_plugin_file(path),
    // The routes of the server the window works on, sent on by the main process with this device's token.
    ...(exposed[bridges.fetch.api_name] ? { fetch: create_page_fetch((request) => (exposed[bridges.fetch.api_name] as { http_fetch: (request: FetchRequest) => Promise<FetchAnswer> }).http_fetch(request)) } : {}),
    ...(app.outside && exposed[bridges.outside.api_name] ? { outside_fetch: desktop_outside_fetch(exposed[bridges.outside.api_name] as Client<OutsideMethods>, events) } : {}),
    on_change: (listener) => events.on("changed", listener),
    on_event: (event, listener) => events.on("app_event", (sent) => sent.event === event && listener(sent.data)),
  };
}

// The outside sites through the main process, the answer's body streaming in as its chunks land.
function desktop_outside_fetch(outside: Client<OutsideMethods>, events: EventsClient<AppEvents>): NonNullable<PageApi["outside_fetch"]> {
  return create_page_stream_fetch({
    start: (request) => outside.outside_stream(request),
    cancel: (stream_id) => outside.outside_stream_cancel(stream_id),
    on_chunk: (handler) => events.on("outside_chunk", handler),
  });
}

// ── Phone ────────────────────────────────────────────────────────────────────

// Capacitor's native shell names its platform on the window.
export function is_android(): boolean {
  const capacitor = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  return capacitor?.getPlatform?.() === "android";
}
