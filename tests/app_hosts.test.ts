// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { desktop_api, is_android, is_desktop, web_api } from "../src/app/web/hosts.ts";
import { calls, data_watch, host_table, page, page_hooks, set_page_api, set_page_reach } from "../src/app/web/page.ts";
import { LoginNeeded } from "../src/web/states.ts";
import { define_app } from "../src/app/define.ts";
import { run_preload } from "../src/app/preload.ts";
import { sample_app, sample_app_options, sample_app_with_mcp, sample_app_with_tables } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

const window_keys: string[] = [];
const { bridges } = sample_app;

afterEach(() => {
  for (const key of window_keys.splice(0)) delete (window as unknown as Record<string, unknown>)[key];
  vi.unstubAllGlobals();
});

// Puts what the preload would expose on the window, the connections answering with the daemon in use.
function expose(current: string): { changed: () => void; send: (name: string, payload: unknown) => void } {
  const listeners = new Map<string, (payload?: unknown) => void>();
  const exposed: Record<string, unknown> = {
    [bridges.calls.api_name]: { list_notes: vi.fn() },
    [bridges.device.api_name]: { get_sync_status: vi.fn() },
    [bridges.peer_listening.api_name]: { get_peer_listening: vi.fn() },
    [bridges.backups.api_name]: { list_backups: vi.fn() },
    [bridges.certificates.api_name]: { list_trusted_certificates: vi.fn() },
    [bridges.desktop.api_name]: { get_desktop_settings: vi.fn() },
    [bridges.connections.api_name]: { list_connections: vi.fn(async () => ({ connections: [], current })) },
    [bridges.local_mcp.api_name]: { get_local_mcp_settings: vi.fn() },
    [bridges.events.api_name]: { on: (event: string, given: (payload?: unknown) => void) => (listeners.set(event, given), () => undefined) },
  };
  Object.assign(window, exposed);
  window_keys.push(...Object.keys(exposed));
  return { changed: () => listeners.get("changed")?.(), send: (name, payload) => listeners.get(name)?.(payload) };
}

class FakeEventSource {
  static CLOSED = 2;
  static made: FakeEventSource[] = [];
  readyState = 1;
  listeners = new Map<string, (event: { data?: string }) => void>();
  url: string;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.made.push(this);
  }

  addEventListener(name: string, listener: (event: { data?: string }) => void): void {
    this.listeners.set(name, listener);
  }

  emit(name: string, data = ""): void {
    this.listeners.get(name)?.({ data });
  }

  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }
}

// ============================================================================
// Desktop
// ============================================================================

describe("desktop host", () => {
  it("is the desktop only where the preload put its calls", () => {
    expect(is_desktop(sample_app)).toBe(false);
    expose("local");
    expect(is_desktop(sample_app)).toBe(true);
  });

  it("throws a daemon's refusal with its status, which Electron takes off an error", async () => {
    expose("local");
    const { list_notes } = (window as unknown as Record<string, { list_notes: ReturnType<typeof vi.fn> }>)[bridges.calls.api_name]!;
    const exposed_calls = new Map<string, Record<string, unknown>>();
    run_preload(sample_app, {
      contextBridge: { exposeInMainWorld: (name, api) => void exposed_calls.set(name, api as Record<string, unknown>) },
      ipcRenderer: { invoke: async () => ({ ok: false, error: "too long", status: 413 }), on: vi.fn(), removeListener: vi.fn() } as never,
    });
    list_notes.mockImplementation(exposed_calls.get(bridges.calls.api_name)!.list_notes as () => unknown);

    await expect((await desktop_api(sample_app)).calls.list_notes!()).rejects.toMatchObject({ message: "too long", status: 413 });
  });

  it("offers this computer's sync and listening while its own daemon is in use", async () => {
    expose("local");

    const api = await desktop_api(sample_app);

    expect(api.host).toBe("desktop");
    expect(api.device).not.toBeNull();
    expect(api.peer_listening).toBeDefined();
    expect(api.connections).toBeDefined();
    expect(api.desktop).toBeDefined();
  });

  it("shows the app's synced files from its own scheme and reads the plugins' web files through the main process", async () => {
    expose("local");
    const desktop = (window as unknown as Record<string, Record<string, unknown>>)[bridges.desktop.api_name]!;
    desktop.read_plugin_file = vi.fn(async () => "export default {};");
    const with_files = define_app({ ...sample_app_options, synced_files: { folder: "covers", referenced: () => [] } });

    const api = await desktop_api(with_files);

    expect(await api.file_src!("a".repeat(64))).toBe(`x-sample-file://${"a".repeat(64)}`);
    expect(api.plugin_base).toBe("x-app-plugins://local/");
    expect(await api.read_plugin_file!("shelf/dist/web.js")).toBe("export default {};");
    expect((await desktop_api(sample_app)).file_src).toBeTypeOf("function");
  });

  it("sends the page's requests to its server's routes through the main process", async () => {
    expose("home");
    const http_fetch = vi.fn(async () => ({ status: 200, status_text: "OK", headers: [["content-type", "application/json"]], body: new TextEncoder().encode("[1]") }));
    Object.assign(window, { [bridges.fetch.api_name]: { http_fetch } });
    window_keys.push(bridges.fetch.api_name);

    const api = await desktop_api(sample_app);
    const answer = await api.fetch!("http://localhost/api/repositories");

    expect(await answer.json()).toEqual([1]);
    expect(http_fetch).toHaveBeenCalledWith(expect.objectContaining({ url: "http://localhost/api/repositories", method: "GET" }));
  });

  it("streams the app's outside sites through the main process, chunk by chunk", async () => {
    const { send } = expose("home");
    const outside_app = define_app({ ...sample_app_options, outside: { hosts: ["www.example.org"] } });
    const outside_stream = vi.fn(async ({ stream_id }: { stream_id: string }) => {
      setTimeout(() => {
        send("outside_chunk", { stream_id, bytes: new TextEncoder().encode("hello") });
        send("outside_chunk", { stream_id, done: true });
      });
      return { status: 200, status_text: "OK", headers: [["content-type", "text/plain"]] };
    });
    Object.assign(window, { [outside_app.bridges.outside.api_name]: { outside_stream, outside_stream_cancel: vi.fn() } });
    window_keys.push(outside_app.bridges.outside.api_name);

    const api = await desktop_api(outside_app);
    const answer = await api.outside_fetch!("https://www.example.org/feed");

    expect(await answer.text()).toBe("hello");
    expect((await desktop_api(sample_app)).outside_fetch).toBeUndefined();
  });

  it("leaves device sync out on a server's daemon, and passes changes on", async () => {
    const { changed } = expose("home-server");
    const listener = vi.fn();

    const api = await desktop_api(sample_app);
    api.on_change(listener);
    changed();

    expect(api.device).toBeNull();
    expect(api.peer_listening).toBeUndefined();
    expect(listener).toHaveBeenCalledOnce();
  });

  it("offers the app's own MCP endpoint on this computer's daemon, when the app serves one", async () => {
    expose("local");

    expect((await desktop_api(sample_app_with_mcp)).local_mcp).toBeDefined();
    expect((await desktop_api(sample_app)).local_mcp).toBeUndefined();
    expose("home-server");
    expect((await desktop_api(sample_app_with_mcp)).local_mcp).toBeUndefined();
  });

  it("hands the page the app's own events by name", async () => {
    const { send } = expose("local");
    const listener = vi.fn();

    const api = await desktop_api(sample_app);
    api.on_event!("reply", listener);
    send("app_event", { event: "other", data: 1 });
    send("app_event", { event: "reply", data: { text: "Hello" } });

    expect(listener).toHaveBeenCalledExactlyOnceWith({ text: "Hello" });
  });
});

// ============================================================================
// Web
// ============================================================================

describe("web host", () => {
  // Each test's page goes with it, so a later test's page is the only one that hears it is left or shown.
  beforeEach(() => void vi.spyOn(window, "addEventListener"));
  afterEach(() => {
    for (const [name, listener] of vi.mocked(window.addEventListener).mock.calls) window.removeEventListener(name, listener);
    vi.mocked(window.addEventListener).mockRestore();
  });

  it("posts calls to the server with the client id it was given, and hears of changes and reconnects", async () => {
    FakeEventSource.made = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    const fetch = vi.fn(async () => new Response(JSON.stringify([{ id: "note-1" }]), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const listener = vi.fn();

    const api = web_api(sample_app);
    api.on_change(listener);
    const events = FakeEventSource.made[0]!;
    events.emit("hello", "client-1");
    const notes = await api.calls.list_notes!();
    events.emit("changed");
    events.emit("hello", "client-2");

    expect(notes).toEqual([{ id: "note-1" }]);
    expect(fetch).toHaveBeenCalledWith("api/call/list_notes", expect.objectContaining({ headers: expect.objectContaining({ "x-client-id": "client-1" }) }));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("hears the app's own events by name, on the stream now and after it reconnects", async () => {
    vi.useFakeTimers();
    FakeEventSource.made = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    const listener = vi.fn();

    const api = web_api(sample_app);
    const stop = api.on_event!("reply", listener);
    const first = FakeEventSource.made[0]!;
    first.emit("reply", JSON.stringify({ text: "Hello" }));
    first.readyState = FakeEventSource.CLOSED;
    first.emit("error");
    vi.advanceTimersByTime(5000);
    FakeEventSource.made[1]!.emit("reply", JSON.stringify({ text: "Again" }));
    stop();
    FakeEventSource.made[1]!.emit("reply", JSON.stringify({ text: "Unheard" }));

    expect(listener.mock.calls).toEqual([[{ text: "Hello" }], [{ text: "Again" }]]);
    vi.useRealTimers();
  });

  it("takes the stream's own open event, which has no data, for none of the app's", () => {
    FakeEventSource.made = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    const listener = vi.fn();

    web_api(sample_app).on_event!("open", listener);
    const events = FakeEventSource.made[0]!;
    events.listeners.get("open")!({});
    events.emit("open", JSON.stringify("/note/1"));

    expect(listener.mock.calls).toEqual([["/note/1"]]);
  });

  it("follows the server's event stream again once the browser gave it up", async () => {
    vi.useFakeTimers();
    FakeEventSource.made = [];
    vi.stubGlobal("EventSource", FakeEventSource);

    web_api(sample_app);
    const first = FakeEventSource.made[0]!;
    first.readyState = FakeEventSource.CLOSED;
    first.emit("error");
    vi.advanceTimersByTime(5000);

    expect(FakeEventSource.made).toHaveLength(2);
    vi.useRealTimers();
  });

  it("closes its stream as the page is left, and catches up on a new one when the kept page is shown again", async () => {
    FakeEventSource.made = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    const fetch = vi.fn(async () => new Response("[]", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const on_change = vi.fn();
    const on_reply = vi.fn();

    const api = web_api(sample_app);
    api.on_change(on_change);
    api.on_event!("reply", on_reply);
    window.dispatchEvent(new Event("pageshow"));
    expect(FakeEventSource.made).toHaveLength(1);
    window.dispatchEvent(new Event("pagehide"));
    expect(FakeEventSource.made[0]!.readyState).toBe(FakeEventSource.CLOSED);
    window.dispatchEvent(new Event("pageshow"));
    const again = FakeEventSource.made[1]!;
    again.emit("hello", "client-2");
    again.emit("reply", JSON.stringify("Heard"));
    await api.calls.list_notes!();

    expect(FakeEventSource.made).toHaveLength(2);
    expect(on_change.mock.calls).toEqual([[null]]);
    expect(on_reply.mock.calls).toEqual([["Heard"]]);
    expect(fetch).toHaveBeenCalledWith("api/call/list_notes", expect.objectContaining({ headers: expect.objectContaining({ "x-client-id": "client-2" }) }));
  });

  it("opens one stream, not two, on a page left while it waited to reconnect", () => {
    vi.useFakeTimers();
    FakeEventSource.made = [];
    vi.stubGlobal("EventSource", FakeEventSource);

    web_api(sample_app);
    const refused = FakeEventSource.made[0]!;
    refused.readyState = FakeEventSource.CLOSED;
    refused.emit("error");
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pageshow"));
    vi.advanceTimersByTime(5000);

    expect(FakeEventSource.made).toHaveLength(2);
    vi.useRealTimers();
  });

  it("shows a change made between signing in and the first greeting of a stream refused while signed out", async () => {
    vi.useFakeTimers();
    FakeEventSource.made = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    const on_change = vi.fn();

    web_api(sample_app).on_change(on_change);
    const refused = FakeEventSource.made[0]!;
    refused.readyState = FakeEventSource.CLOSED;
    refused.emit("error");
    vi.advanceTimersByTime(5000);
    FakeEventSource.made[1]!.emit("hello", "client-1");

    expect(on_change.mock.calls).toEqual([[null]]);
    vi.useRealTimers();
  });

  it("opens no second stream on signing in once the refused one was tried again, nor on a page that was left", async () => {
    vi.useFakeTimers();
    FakeEventSource.made = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ admin: true, tables: [] }), { status: 200 })));

    const api = web_api(sample_app);
    const refuse_last = () => {
      const last = FakeEventSource.made.at(-1)!;
      last.readyState = FakeEventSource.CLOSED;
      last.emit("error");
    };
    refuse_last();
    vi.advanceTimersByTime(5000);
    await api.reread_abilities!();
    expect(FakeEventSource.made).toHaveLength(2);
    refuse_last();
    window.dispatchEvent(new Event("pagehide"));
    await api.reread_abilities!();
    vi.advanceTimersByTime(5000);

    expect(FakeEventSource.made).toHaveLength(2);
    vi.useRealTimers();
  });

  it.each(["signing in", "leaving the page and coming back"])("waits the whole time for a stream refused again after %s", async (way) => {
    vi.useFakeTimers();
    FakeEventSource.made = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ admin: true, tables: [] }), { status: 200 })));
    const refuse_last = () => {
      const last = FakeEventSource.made.at(-1)!;
      last.readyState = FakeEventSource.CLOSED;
      last.emit("error");
    };

    const api = web_api(sample_app);
    refuse_last();
    vi.advanceTimersByTime(3000);
    if (way === "signing in") await api.reread_abilities!();
    else for (const name of ["pagehide", "pageshow"]) window.dispatchEvent(new Event(name));
    refuse_last();
    vi.advanceTimersByTime(4900);
    expect(FakeEventSource.made).toHaveLength(2);
    vi.advanceTimersByTime(100);

    expect(FakeEventSource.made).toHaveLength(3);
    vi.useRealTimers();
  });

  it("opens a refused stream again as soon as the viewer signed in, once", async () => {
    vi.useFakeTimers();
    FakeEventSource.made = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ admin: true, tables: [] }), { status: 200 })));

    const api = web_api(sample_app);
    await api.reread_abilities!();
    expect(FakeEventSource.made).toHaveLength(1);
    const refused = FakeEventSource.made[0]!;
    refused.readyState = FakeEventSource.CLOSED;
    refused.emit("error");
    await api.reread_abilities!();
    expect(FakeEventSource.made).toHaveLength(2);
    await api.reread_abilities!();
    vi.advanceTimersByTime(5000);

    expect(FakeEventSource.made).toHaveLength(2);
    vi.useRealTimers();
  });

  it("shows the app's synced files and plugins from the server's routes", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const with_files = define_app({ ...sample_app_options, synced_files: { folder: "covers", referenced: () => [] } });

    const api = web_api(with_files);

    await expect(api.file_src!("a".repeat(64))).resolves.toBe(`api/files/${"a".repeat(64)}`);
    expect(api.plugin_base).toBe("api/plugins/");
    await expect(api.media_src!("/api/stream/m1")).resolves.toBe("api/stream/m1");
    expect(web_api(sample_app).file_src).toBeTypeOf("function");
    const fetch = vi.fn(async () => new Response("[]"));
    vi.stubGlobal("fetch", fetch);
    await api.fetch!("api/repositories");
    expect(fetch).toHaveBeenCalledWith("api/repositories", undefined);
  });

  it("reaches the server's sync and backups, and asks to sign in when signed out", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn(async (path: string) => (path.startsWith("api/sync/") ? new Response("", { status: 401 }) : new Response(null, { status: 204 }))));

    const api = web_api(sample_app);

    expect(await api.backups!.create_backup()).toBeUndefined();
    await expect(api.device!.get_sync_status()).rejects.toBeInstanceOf(LoginNeeded);
  });

  it("passes on a server's refusal in its own words", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("That note does not exist.", { status: 400 })));

    await expect(web_api(sample_app).calls.list_notes!()).rejects.toThrow("That note does not exist.");
  });

  it("says in a sentence what a proxy's own error page refused, and keeps its status", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const page = "<html><head><title>413 Request Entity Too Large</title></head></html>";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(page, { status: 413, headers: { "content-type": "text/html" } })));

    await expect(web_api(sample_app).calls.list_notes!()).rejects.toMatchObject({ message: "The server refused the request (HTTP 413).", status: 413 });
  });
});

// ============================================================================
// Phone and the page's api
// ============================================================================

describe("the page's api", () => {
  it("is on Android only where Capacitor says so", () => {
    expect(is_android()).toBe(false);
    vi.stubGlobal("Capacitor", { getPlatform: () => "android" });
    expect(is_android()).toBe(true);
  });

  it("bumps the data watch after a write and a change from elsewhere, but not after a read", async () => {
    let elsewhere: (change: { tables: readonly string[] } | null) => void = () => {};
    const list_notes = vi.fn(async () => []);
    const add_note = vi.fn(async () => "note-1");
    set_page_api({ host: "web", calls: { list_notes, add_note } as never, device: null, backups: null, on_change: (listener) => ((elsewhere = listener), () => undefined) });
    const bumped = vi.fn();
    data_watch.subscribe(bumped);

    await calls().list_notes!();
    expect(bumped).not.toHaveBeenCalled();
    await calls().add_note!("Groceries" as never);
    elsewhere(null);

    expect(bumped).toHaveBeenCalledTimes(2);
    expect(page().host).toBe("web");
    expect(page_hooks().calls()).toBe(calls());
  });
});

// ============================================================================
// Host tables
// ============================================================================

describe("host tables on the page", () => {
  const tables_app = sample_app_with_tables;

  it("on the desktop, are the ones the daemon in use lets the page reach, with who may connect on this computer's own", async () => {
    expose("local");
    const exposed = {
      x_sample_host: { get_host_abilities: vi.fn(async () => ({ admin: true, tables: ["files", "keys", "unknown"] })) },
      x_sample_files: { list_files: vi.fn(async () => ["a.txt"]) },
      x_sample_keys: { get_key: vi.fn(async () => "key-1") },
      x_sample_remote: { get_remote_access: vi.fn() },
    };
    Object.assign(window, exposed);
    window_keys.push(...Object.keys(exposed));

    const api = await desktop_api(tables_app);

    expect(Object.keys(api.tables!)).toEqual(["files", "keys"]);
    expect(api.admin).toBe(true);
    expect(api.daemon_is_here).toBe(true);
    expect(api.remote_access).toBe(exposed.x_sample_remote);
    set_page_api(api);
    const before = data_watch.version();
    expect(await host_table<{ list_files: () => string[] }>("files")!.list_files()).toEqual(["a.txt"]);
    expect(data_watch.version()).toBe(before);
    expect(host_table("jobs")).toBeNull();
  });

  it("on the desktop, are none and leave who may connect out on another computer's daemon that cannot be asked", async () => {
    expose("home-server");
    const exposed = { x_sample_host: { get_host_abilities: vi.fn(async () => Promise.reject(new Error("refused"))) }, x_sample_remote: { get_remote_access: vi.fn() } };
    Object.assign(window, exposed);
    window_keys.push(...Object.keys(exposed));

    const api = await desktop_api(tables_app);

    expect(api.tables).toEqual({});
    expect(api.admin).toBe(false);
    expect(api.daemon_is_here).toBe(false);
    expect(api.remote_access).toBeUndefined();
  });

  it("in a browser, are read from the server, a write telling the page's views", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const fetch = vi.fn(async (path: string) => (path.endsWith("get_host_abilities") ? new Response(JSON.stringify({ admin: true, tables: ["files", "status"] })) : new Response(null, { status: 204 })));
    vi.stubGlobal("fetch", fetch);

    const api = web_api(tables_app);
    expect(api.tables).toEqual({});
    const reach = await api.reread_abilities!();
    expect(reach.admin).toBe(true);
    expect(Object.keys(reach.tables!)).toEqual(["files", "status"]);
    set_page_api(api);
    set_page_reach(reach);
    const before = data_watch.version();
    await host_table<{ add_file: (name: string) => void }>("files")!.add_file("a.txt");
    expect(fetch).toHaveBeenLastCalledWith("api/files/add_file", expect.objectContaining({ body: JSON.stringify(["a.txt"]) }));
    expect(data_watch.version()).toBe(before + 1);
  });
});
