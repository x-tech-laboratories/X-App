// Where the page runs and how it reaches the data there: a browser posts every call to the server it was loaded from
// and follows its event stream; the desktop app's preload has put the main process's calls on the window, which go to
// this computer's daemon or to the server Settings → Connections chose.

// ── Imports ──────────────────────────────────────────────────────────────────

import { args_body } from "../../api_spec.ts";
import type { BackupClient } from "../../backups.ts";
import type { CertificateClient } from "../../certificate_protocol.ts";
import { create_page_fetch, create_page_stream_fetch, type FetchAnswer, type FetchRequest } from "../../electron/fetch.ts";
import { web_outside_fetch } from "../outside_fetch.ts";
import { LOCAL_CONNECTION_ID, type ConnectionClient } from "../../connection_protocol.ts";
import { refusal_in, type Client } from "../../electron/bridge.ts";
import type { EventsClient } from "../../electron/events.ts";
import type { LocalMcpClient } from "../../local_mcp_protocol.ts";
import type { PeerListeningClient, SyncDeviceClient } from "../../sync_protocol.ts";
import { ApiError, refusal_message } from "../../web/api.ts";
import { open_while_page_is_used } from "../../web/events.ts";
import { open_shared_events } from "../../web/shared_events.ts";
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
// A daemon's, as on a computer's socket.
const daemon_device_path = "api/device/";
const events_path = "api/events";
const host_path = "api/host/";
const client_id_header = "x-client-id";
const reconnect_delay_ms = 5000;

// The app's own events the page listens for, by name, each with its listeners.
type NamedListeners = Map<string, Set<(data: unknown) => void>>;

interface FollowedChanges {
  // Listens for one of the app's own events on the stream as it is now and after every reconnect.
  listen_for: (event: string) => void;
  // Tries a refused stream again now rather than after the wait, such as once the viewer signed in.
  retry_now: () => void;
}

// A greeting after the first, or after a refused try, means changes may have been missed, so the page reloads too.
// The stream is closed as the page is left, and opened again when the browser shows the kept page once more.
function follow_changes(on_change: (change: DataChange | null) => void, on_client_id: (client_id: string) => void, named: NamedListeners, open_events: () => EventSource = () => open_shared_events(events_path)): FollowedChanges {
  let may_have_missed = false;
  let current: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const listen = (events: EventSource, event: string): void =>
    events.addEventListener(event, (message) => {
      const text = (message as MessageEvent<string | undefined>).data;
      // EventSource has events of its own by the names open and error, which carry no data and are not the app's.
      if (text === undefined) return;
      const data: unknown = text === "" ? null : JSON.parse(text);
      for (const listener of named.get(event) ?? []) listener(data);
    });
  const connect = (): void => {
    const events = open_events();
    current = events;
    for (const event of named.keys()) listen(events, event);
    events.addEventListener("hello", (event) => {
      on_client_id((event as MessageEvent<string>).data);
      if (may_have_missed) on_change(null);
      may_have_missed = true;
    });
    events.addEventListener("changed", (message) => on_change(data_change_of((message as MessageEvent<string>).data)));
    // The browser retries a dropped stream by itself but gives up on a refused one, so the page tries again later.
    events.addEventListener("error", () => {
      // 2 is EventSource.CLOSED, written out since a stream read by fetch runs where EventSource is not defined.
      if (events.readyState !== 2) return;
      may_have_missed = true;
      retry = setTimeout(retry_now, reconnect_delay_ms);
    });
  };
  const retry_now = (): void => {
    if (retry === undefined) return;
    clearTimeout(retry);
    retry = undefined;
    connect();
  };
  open_while_page_is_used(() => {
    connect();
    return () => {
      clearTimeout(retry);
      retry = undefined;
      current?.close();
      // Changes are missed from here on, even by a page left before its first greeting.
      may_have_missed = true;
    };
  });
  return {
    listen_for: (event) => {
      if (current) listen(current, event);
    },
    retry_now,
  };
}

// The WebView's own fetch: with CapacitorHttp on, Capacitor's in its place reads an answer whole before giving any of it, so an event stream never says a thing.
const browser_fetch: typeof fetch = (input, init) => ((globalThis as { CapacitorWebFetch?: typeof fetch }).CapacitorWebFetch ?? fetch)(input, init);

// A daemon at an address of its own with a token in every request, such as the phone's on 127.0.0.1.
export interface DaemonAddress {
  // http://127.0.0.1:<port>, without a trailing slash.
  base_url: string;
  token: string;
  // Runs when the daemon refuses the token, as after it started again with a new one; the phone reloads the page then.
  on_refused?: () => void;
}

export function web_api(app: Pick<App, "bridges"> & Partial<Pick<App, "sync" | "synced_files" | "outside">>, address?: DaemonAddress): PageApi {
  // Given by the server when the page connects, so the page is not told about its own changes.
  let client_id = "";
  // The server's relative paths, or the daemon's at its address with the token.
  const send: typeof fetch = address ? address_fetch(address) : (input, init) => fetch(input, init);

  // A signed-out page shows the sign-in form, which listens for LoginNeeded, rather than stale data.
  async function post_call(path: string, method: string, args: unknown[]): Promise<unknown> {
    const response = await send(path + method, {
      method: "POST",
      headers: { "content-type": "application/json", [client_id_header]: client_id },
      body: args_body(args),
    });
    if (response.status === 401) {
      address?.on_refused?.();
      throw new LoginNeeded();
    }
    if (!response.ok) throw new ApiError(refusal_message(await response.text(), response), response.status);
    const text = await response.text();
    return text === "" ? undefined : JSON.parse(text);
  }

  const listeners = new Set<(change: DataChange | null) => void>();
  const named: NamedListeners = new Map();
  const { listen_for, retry_now } = follow_changes(
    (change) => {
      for (const listener of listeners) listener(change);
    },
    (given) => (client_id = given),
    named,
    ...(address ? [() => token_event_source(`${address.base_url}/${events_path}`, address.token, undefined, address.on_refused)] : []),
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
    // Asked for once the viewer signed in, when the server no longer refuses the event stream either.
    reread_abilities: async () => {
      retry_now();
      return reach(await read_abilities());
    },
    calls: bridges.calls.web_rpc((method, args) => post_call(call_path, method, args)) as PageApi["calls"],
    // The server's own sync peer and backups, which only an admin reaches; an app whose server is the only copy has no peer.
    device: app.sync === false ? null : bridges.device.web_rpc((method, args) => post_call(address ? daemon_device_path : device_path, method, args)),
    // The headless daemon's "Let other devices connect" and its port.
    ...(app.sync === false ? {} : { peer_listening: bridges.peer_listening.web_rpc((method, args) => post_call("api/peer_listening/", method, args)) as PeerListeningClient }),
    backups: bridges.backups.web_rpc((method, args) => post_call(backups_path, method, args)),
    ...(app.synced_files ? { file_src: async (name: string) => (address ? blob_url(send, `api/files/${encodeURIComponent(name)}`) : `api/files/${encodeURIComponent(name)}`), put_file: (bytes: Uint8Array) => upload_synced_file(send, "api/files", bytes) } : {}),
    // The browser's own sign-in goes with the element's request, so the path plays as it is, from the page's base.
    media_src: async (path: string) => (address ? blob_url(send, path.replace(/^\//, "")) : path.replace(/^\//, "")),
    // At an address, the plugins' web files are read with the token, as a desktop window reads them through its bridge.
    ...(address ? { plugin_base: desktop_plugin_base, read_plugin_file: async (path: string) => {
      const reply = await send(`api/plugins/${path}`);
      return reply.ok ? reply.text() : "";
    } } : { plugin_base: "api/plugins/" }),
    // The server's own routes, with the browser's sign-in.
    fetch: send,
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

// ── A daemon at an address ───────────────────────────────────────────────────

// A fetch of the daemon's paths at its address, each with the token; a full URL goes as it is, without it.
export function address_fetch(address: DaemonAddress, send: typeof fetch = (input, init) => fetch(input, init)): typeof fetch {
  return (input, init = {}) => {
    const given = input instanceof Request ? input.url : String(input);
    if (/^[a-z][a-z0-9+.-]*:/i.test(given)) return send(input, init);
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${address.token}`);
    return send(`${address.base_url}/${given.replace(/^\//, "")}`, { ...init, headers, cache: "no-store" });
  };
}

// An element cannot send the token, so a file or media path is fetched with it and shown from memory.
async function blob_url(send: typeof fetch, path: string): Promise<string> {
  const reply = await send(path);
  if (!reply.ok) throw new Error(`the daemon answered ${reply.status} for ${path}`);
  return URL.createObjectURL(await reply.blob());
}

// The event stream read with fetch, as EventSource sends no header; as much of an EventSource as follow_changes uses.
export function token_event_source(url: string, token: string, send: typeof fetch = browser_fetch, on_refused?: () => void): EventSource {
  const target = new EventTarget() as EventTarget & { readyState: number; close: () => void };
  const stop = new AbortController();
  target.readyState = 0;
  target.close = () => {
    target.readyState = 2;
    stop.abort();
  };
  const fail = (): void => {
    if (target.readyState === 2) return;
    target.readyState = 2;
    target.dispatchEvent(new Event("error"));
  };
  void (async () => {
    const reply = await send(url, { headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" }, signal: stop.signal, cache: "no-store" });
    if (reply.status === 401) on_refused?.();
    if (!reply.ok || !reply.body) return fail();
    target.readyState = 1;
    const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return fail();
      buffer += value.replace(/\r\n/g, "\n");
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        let event = "message";
        const data: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (data.length > 0 || event !== "message") target.dispatchEvent(new MessageEvent(event, { data: data.join("\n") }));
      }
    }
  })().catch(fail);
  return target as unknown as EventSource;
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
    calls: with_statuses(exposed[bridges.calls.api_name] as PageApi["calls"]),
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

// An error loses all but its message on its way from the preload, so that one hands a refusal over as an answer.
function with_statuses(calls: PageApi["calls"]): PageApi["calls"] {
  return Object.fromEntries(
    Object.entries(calls).map(([name, call]) => [name, async (...args: never[]) => {
      const answer: unknown = await call(...args);
      const refusal = refusal_in(answer);
      if (refusal) throw new ApiError(refusal.error, refusal.status);
      return answer;
    }]),
  ) as PageApi["calls"];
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
