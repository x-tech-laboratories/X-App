import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createSocket } from "node:dgram";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { this_device } from "../src/permission_store.ts";
import { start_daemon, type Daemon, type AheadNotice, type DaemonOptions } from "../src/app/daemon.ts";
import { run_phone_daemon } from "../src/app/phone_daemon_run.ts";
import type { HostContext } from "../src/app/services.ts";
import { call_daemon, DAEMON_RUNNER_VARIABLE, follow_daemon_events, is_answering } from "../src/local_daemon.ts";
import type { PeerListening, SyncStatus } from "../src/sync_protocol.ts";
import { keep_giving_scheduled_notices } from "../src/agent/scheduled_notices.ts";
import { define_app } from "../src/app/define.ts";
import { sample_app, sample_app_options, sample_app_with_mcp } from "./app/sample_app.ts";
import { announcements_begun, device_service, has_network, phone_service, record_datagrams, sign_in_service } from "./helpers/datagrams.ts";

// Android's side of the bridge, which only notes what it is asked.
const bridge_calls = vi.hoisted(() => [] as [string, unknown][]);
vi.mock("../src/phone_bridge.ts", async (original) => ({
  ...(await original<object>()),
  open_phone_bridge: () => ({ call: async (name: string, args: unknown) => void bridge_calls.push([name, args]), on: () => () => undefined, close: () => undefined }),
}));

// ============================================================================
// Helpers
// ============================================================================

let folder: string;
let socket_path: string;
const running: Daemon[] = [];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "x-libs-app-daemon-"));
  socket_path = join(folder, "daemon.sock");
});

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.shut_down();
  rmSync(folder, { recursive: true, force: true });
});

// A daemon on a throwaway database and socket, with a free port for other devices so tests never meet.
async function start(options: Partial<DaemonOptions> = {}): Promise<Daemon> {
  const daemon = await start_daemon(sample_app, { database_path: join(folder, "sample.db"), socket_path, on_stopped: () => undefined, default_peer_port: 0, ...options });
  running.push(daemon!);
  return daemon!;
}

async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 400 && !(await check()); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
}

function udp_port_is_free(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    socket.once("error", () => (socket.close(), resolve(false)));
    socket.bind(port, "0.0.0.0", () => socket.close(() => resolve(true)));
  });
}

// A UDP port nothing holds, from the dynamic range the system hands out.
function free_udp_port(): Promise<number> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    socket.bind(0, "0.0.0.0", () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
}

// ============================================================================
// Daemon
// ============================================================================

describe("app daemon", { timeout: 30_000 }, () => {
  it("tells other devices it is a computer, or a phone where it runs on one", async () => {
    const daemon = await start();
    expect(await call_daemon(socket_path, "/api/device/get_sync_status", [])).toMatchObject({ kind: "computer" });
    await daemon.shut_down();
    await start({ device_kind: "phone" });
    expect(await call_daemon(socket_path, "/api/device/get_sync_status", [])).toMatchObject({ kind: "phone" });
  });

  it("answers the page's calls on its socket, as the server does", async () => {
    await start();

    await call_daemon(socket_path, "/api/call/add_note", ["Groceries"]);

    expect(await call_daemon(socket_path, "/api/call/list_notes", [])).toEqual([expect.objectContaining({ title: "Groceries" })]);
  });

  it("runs the app's services on the open database, around a restore, and stops them before the database closes", async () => {
    const seen: string[] = [];
    let context: HostContext | null = null;
    let ids: { given?: string | undefined; stored: string } = { stored: "" };
    const daemon = await start({
      declared_file: join(folder, "declared.json"),
      services: (given) => {
        context = given;
        ids = { given: given.device_id?.(), stored: this_device(given.database()) };
        seen.push(`start ${given.kind}`);
        given.side_database("index").exec("CREATE TABLE IF NOT EXISTS words (word TEXT)");
        return {
          before_restore: () => void seen.push("before restore"),
          after_restore: () => void seen.push("after restore"),
          stop: () => void seen.push(`stop with ${(given.database().prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n} notes`),
        };
      },
    });
    await call_daemon(socket_path, "/api/call/add_note", ["Groceries"]);
    await call_daemon(socket_path, "/api/backups/create_backup", []);
    const backup = ((await call_daemon(socket_path, "/api/backups/list_backups", [])) as { name: string }[]).find((each) => !each.name.endsWith("-auto.db"));
    await call_daemon(socket_path, "/api/backups/restore_backup", [backup!.name]);
    // Sync is on, so the services may ask another device; the sync peer's own checks still apply.
    expect(context!.ask_device).toEqual(expect.any(Function));
    await expect(context!.ask_device!("NOTADEVICE", "ping")).rejects.toThrow("is not one of this device's devices");
    await expect(context!.open_stream!("NOTADEVICE", "echo")).rejects.toThrow("is not one of this device's devices");

    await daemon.shut_down();

    // This device's sync id, as the permission lists name it.
    expect(ids.given).toBe(ids.stored);
    expect(ids.given).not.toBe("");
    expect(context).toMatchObject({ kind: "desktop", profile: folder, plugins_folder: join(folder, "plugins"), declared_file: join(folder, "declared.json"), config: {}, config_file: null });
    // The desktop reads no config, so it declares no tokens, and reading them again leaves none.
    context!.reread_declared_tokens({ tokens: [{ name: "ignored" }] });
    expect(context!.declared_tokens()).toEqual([]);
    expect(seen).toEqual(["start desktop", "before restore", "after restore", "stop with 1 notes"]);
    expect(existsSync(join(folder, "sample-index.db"))).toBe(true);
  });

  it("hands the system the scheduled notices still to come, by the switch of their kind, again when a change arrives", async () => {
    const at = Date.now() + 3_600_000;
    const sets: AheadNotice[][] = [];
    let stop_giving = (): void => undefined;
    const app = define_app({ ...sample_app_options, desktop_settings: { notify_done: { default: true, label: "Tell when a job is done" } } });
    await start_daemon(app, {
      database_path: join(folder, "sample.db"), socket_path, on_stopped: () => undefined, default_peer_port: 0,
      // As slow as a bridge call, so a stop that does not wait for the set ends before it arrives.
      schedule_notices: async (notices) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        sets.push(notices);
      },
      services: (given) => {
        const titles = () => given.database().prepare("SELECT title FROM notes ORDER BY title").all() as { title: string }[];
        stop_giving = keep_giving_scheduled_notices({
          notify: () => undefined,
          due: () => [...titles().map(({ title }) => ({ key: title, title, body: "", urgency: "critical" as const, at })), { key: "off", title: "Off", body: "", kind: "done", at }],
        });
        return { stop: () => stop_giving() };
      },
    }).then((daemon) => running.push(daemon!));
    await call_daemon(socket_path, "/api/daemon/set_desktop_setting", ["notify_done", false]);

    await call_daemon(socket_path, "/api/call/add_note", ["Groceries"]);
    await until(() => sets.at(-1)?.some(({ key }) => key === "Groceries") === true);

    expect(sets.at(-1)).toEqual([{ key: "Groceries", title: "Groceries", body: "", url: "", urgency: "critical", at }]);

    // A change just before the daemon stops still reaches the phone, and what it holds stays there.
    await call_daemon(socket_path, "/api/call/add_note", ["Bread"]);
    await running.pop()!.shut_down();
    expect(sets.at(-1)?.map(({ key }) => key)).toEqual(["Bread", "Groceries"]);
  });

  it("answers its own MCP endpoint's settings when the app serves one, off until turned on, and not otherwise", async () => {
    const daemon = await start_daemon(sample_app_with_mcp, { database_path: join(folder, "mcp.db"), socket_path: join(folder, "mcp.sock"), on_stopped: () => undefined, default_peer_port: 0 });
    running.push(daemon!);
    await start();

    expect(await call_daemon(join(folder, "mcp.sock"), "/api/local_mcp/get_local_mcp_settings", [])).toMatchObject({ enabled: false, port: 7792 });
    await expect(call_daemon(socket_path, "/api/local_mcp/get_local_mcp_settings", [])).rejects.toThrow();
  });

  it("answers this computer's own tables: sync, letting devices connect, backups, certificates and its settings", async () => {
    await start();

    expect(await call_daemon(socket_path, "/api/device/get_sync_status", [])).toMatchObject({ state: "off", peers: [] });
    expect(await call_daemon(socket_path, "/api/peer_listening/get_peer_listening", [])).toMatchObject({ on: true });
    expect(await call_daemon(socket_path, "/api/backups/list_backups", [])).toEqual(expect.any(Array));
    expect(await call_daemon(socket_path, "/api/certificates/list_trusted_certificates", [])).toEqual([]);
    await call_daemon(socket_path, "/api/daemon/set_desktop_setting", ["start_at_login", false]);
    expect(await call_daemon(socket_path, "/api/daemon/get_desktop_settings", [])).toEqual({ show_tray_icon: true, keep_running_in_background: true, start_at_login: false, start_in_tray: false });
  });

  it("keeps the app's synced files beside the database, hands them to its services and serves them on its socket", async () => {
    const bytes = new TextEncoder().encode("a cover");
    const name = createHash("sha256").update(bytes).digest("hex");
    const with_files = define_app({ ...sample_app_options, synced_files: { folder: "covers", referenced: () => [name] } });
    let context: HostContext | null = null;
    const daemon = await start_daemon(with_files, {
      database_path: join(folder, "sample.db"), socket_path, on_stopped: () => undefined, default_peer_port: 0,
      services: async (given) => {
        context = given;
        await given.files!.write(name, bytes);
        return { stop: () => undefined };
      },
    });
    running.push(daemon!);

    const get = (path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      request({ socketPath: socket_path, path, method: "GET" }, (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      }).on("error", reject).end();
    });

    expect(context!.files).not.toBeNull();
    expect(existsSync(join(folder, "covers", name))).toBe(true);
    expect(await get(`/api/files/${name}`)).toEqual({ status: 200, body: "a cover" });
    expect((await get(`/api/files/${"0".repeat(64)}`)).status).toBe(404);
  });

  it("tells other windows of a change, but not the one that made it", async () => {
    await start();
    const seen: string[] = [];
    let client_id = "";
    const stop = follow_daemon_events(socket_path, "/api/events", (event, data) => {
      if (event === "hello") client_id = data;
      else seen.push(event);
    });
    await until(() => client_id !== "");

    await call_daemon(socket_path, "/api/call/add_note", ["Mine"], { "x-client-id": client_id });
    await call_daemon(socket_path, "/api/call/add_note", ["Another window's"]);
    await until(() => seen.length > 0);
    stop();

    expect(seen).toEqual(["changed"]);
  });

  it("leaves a second daemon on the same database out, since the first already answers", async () => {
    await start();

    expect(await start_daemon(sample_app, { database_path: join(folder, "sample.db"), socket_path, on_stopped: () => undefined })).toBeNull();
  });

  it("stops when asked, and only once", async () => {
    const on_stopped = vi.fn();
    const daemon = await start({ on_stopped });

    await call_daemon(socket_path, "/api/daemon/stop_daemon", []);
    await until(() => on_stopped.mock.calls.length > 0);
    await daemon.shut_down();

    expect(on_stopped).toHaveBeenCalledTimes(1);
    expect(await is_answering(socket_path)).toBe(false);
  });

  it("stops a while after its last window closed when it is not to keep running", async () => {
    const on_stopped = vi.fn();
    await start({ on_stopped, unused_exit_ms: 100, unused_check_ms: 20 });

    await call_daemon(socket_path, "/api/daemon/set_desktop_setting", ["keep_running_in_background", false]);
    await until(() => on_stopped.mock.calls.length > 0);

    expect(on_stopped).toHaveBeenCalledTimes(1);
  });

  it("runs as a program of its own from the environment, as the window starts it", async () => {
    const program = spawn(process.execPath, ["tests/app/daemon_main.ts"], { env: { ...process.env, X_SAMPLE_DB: join(folder, "sample.db"), X_SAMPLE_SOCKET: socket_path }, stdio: ["ignore", "ignore", "inherit"] });
    await until(() => is_answering(socket_path));

    await call_daemon(socket_path, "/api/daemon/stop_daemon", []);

    expect(await new Promise((resolve) => program.once("exit", resolve))).toBe(0);
  });

  it("starts a fresh copy of itself to change its sync port, which frees the old port's UDP socket", async () => {
    const [old_port, new_port] = [await free_udp_port(), await free_udp_port()];
    writeFileSync(join(folder, "sync-listening.json"), JSON.stringify({ on: true, port: old_port }));
    const env: NodeJS.ProcessEnv = { ...process.env, X_SAMPLE_DB: join(folder, "sample.db"), X_SAMPLE_SOCKET: socket_path, X_SAMPLE_LOG: join(folder, "daemon.log") };
    delete env[DAEMON_RUNNER_VARIABLE];
    const program = spawn(process.execPath, ["tests/app/daemon_main.ts"], { env, stdio: ["ignore", "ignore", "inherit"] });
    await until(async () => (await is_answering(socket_path)) && ((await call_daemon(socket_path, "/api/peer_listening/get_peer_listening", [])) as PeerListening).addresses.length > 0);

    const answered = (await call_daemon(socket_path, "/api/peer_listening/set_peer_listening", [true, new_port])) as PeerListening;
    expect(answered).toMatchObject({ port: new_port, restarting: true });
    expect(await new Promise((resolve) => program.once("exit", resolve))).toBe(0);
    let read: PeerListening | null = null;
    await until(async () => (read = (await call_daemon(socket_path, "/api/peer_listening/get_peer_listening", []).catch(() => null)) as PeerListening | null)?.addresses.some((address) => address.includes(`/udp/${new_port}/`)) === true);

    expect(read).toMatchObject({ on: true, port: new_port, error: "" });
    expect(await udp_port_is_free(old_port)).toBe(true);
    await call_daemon(socket_path, "/api/daemon/stop_daemon", []);
    await until(async () => !(await is_answering(socket_path)));
  });

  it("will not run without a database named", async () => {
    const program = spawn(process.execPath, ["tests/app/daemon_main.ts"], { env: { ...process.env, X_SAMPLE_DB: "" }, stdio: "ignore" });

    expect(await new Promise((resolve) => program.once("exit", resolve))).toBe(2);
  });
});

// ============================================================================
// Finding devices on this network
// ============================================================================

describe("a daemon's switch for finding devices on this network", { timeout: 40_000 }, () => {
  const real_versions = Object.getOwnPropertyDescriptor(process, "versions")!;
  const listening_file = () => join(folder, "sync-listening.json");
  const save_choice = (announce_on_network: boolean) => writeFileSync(listening_file(), JSON.stringify({ announce_on_network }));
  const call_device = (name: string, ...args: unknown[]) => call_daemon(socket_path, `/api/device/${name}`, args);
  const read_status = () => call_device("get_sync_status") as Promise<SyncStatus>;
  const waiting = { timeout: 15_000, interval: 50 };

  // The daemon's last words on the network go to the recording too, so it stops before the real sockets are back.
  afterEach(async () => {
    for (const daemon of running.splice(0)) await daemon.shut_down();
    vi.restoreAllMocks();
    Object.defineProperty(process, "versions", real_versions);
  });

  // The options run_phone_daemon gives a phone's daemon, which then starts as on a phone, without WebRTC and router ports.
  async function phone_options(): Promise<Partial<DaemonOptions>> {
    let given: Partial<DaemonOptions> = {};
    bridge_calls.splice(0);
    vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    Object.defineProperty(process, "versions", { ...real_versions, value: { ...process.versions, mobile: "test" } });
    await run_phone_daemon({
      app: sample_app, argv: [], env: { X_APP_DAEMON_TOKEN: "t".repeat(64), X_APP_DATA_DIR: folder, X_APP_ID: sample_app.id, X_APP_BRIDGE_FD: "9" },
      start: async (_app, options) => {
        given = options;
        throw new Error("only the options are wanted");
      },
    });
    return { ...given, socket_path, database_path: join(folder, "sample.db"), on_stopped: () => undefined };
  }

  it("on, as with nothing saved: a computer looks for devices, servers and a router, and announces itself for phones", async () => {
    const { sent, bound_ports } = record_datagrams();
    await start();
    await call_device("list_found_servers");
    // With only loopback neither a router search nor the announcement for phones comes, which only time can show.
    if (!has_network) await announcements_begun();

    await vi.waitFor(() => {
      expect(sent.some((datagram) => datagram.includes(device_service))).toBe(true);
      expect(sent.some((datagram) => datagram.includes(sign_in_service))).toBe(true);
      expect(sent.some((datagram) => datagram.includes(phone_service))).toBe(has_network);
      expect(sent.some((datagram) => datagram.startsWith("M-SEARCH"))).toBe(has_network);
      expect(bound_ports).toContain(5353);
      expect(bound_ports.includes(1900)).toBe(has_network);
    }, waiting);
    expect(await read_status()).toMatchObject({ quiet_can_change: true });
    expect((await read_status()).quiet).toBeUndefined();
  });

  it("off: a computer sends no datagram, takes no UDP port to hear one, and still lets devices connect", async () => {
    save_choice(false);
    const { sent, bound_ports } = record_datagrams();
    await start();
    const servers = await call_device("list_found_servers");
    await announcements_begun();

    expect(sent).toEqual([]);
    expect(bound_ports).toEqual([]);
    expect(servers).toEqual([]);
    expect(await read_status()).toMatchObject({ quiet: true, quiet_can_change: true });
    expect(await call_daemon(socket_path, "/api/peer_listening/get_peer_listening", [])).toMatchObject({ on: true, error: "" });
  });

  it("turned off while the daemon runs, silences it at once and after a restart, until turned on again", async () => {
    const { sent, bound_ports } = record_datagrams();
    const daemon = await start();
    await call_device("list_found_servers");
    await vi.waitFor(() => expect(sent.some((datagram) => datagram.includes(sign_in_service))).toBe(true), waiting);

    const turned_off = await call_device("set_announce_on_network", false);
    sent.splice(0);
    bound_ports.splice(0);
    await announcements_begun();
    const while_off = [...sent];
    await daemon.shut_down();
    running.splice(0);
    await start();
    await announcements_begun();
    const after_restart = [...sent];
    const ports_while_off = [...bound_ports];
    const turned_on = (await call_device("set_announce_on_network", true)) as SyncStatus;

    expect(turned_off).toMatchObject({ quiet: true });
    expect(while_off).toEqual([]);
    expect(after_restart).toEqual([]);
    expect(ports_while_off).toEqual([]);
    expect(turned_on.quiet).toBeUndefined();
    await vi.waitFor(() => expect(sent.some((datagram) => datagram.includes(device_service))).toBe(true), waiting);
  });

  it("starts no search for servers while off, stops one it started when turned off, and starts anew when turned on", async () => {
    record_datagrams();
    save_choice(false);
    const stop = vi.fn();
    const find_servers = vi.fn(() => ({ list: () => [{ name: "Home server", address: "https://notes.example.org/" }], stop }));
    await start({ find_servers });

    expect(await call_device("list_found_servers")).toEqual([]);
    expect(find_servers).not.toHaveBeenCalled();
    await call_device("set_announce_on_network", true);
    expect(await call_device("list_found_servers")).toHaveLength(1);
    expect(find_servers).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    await call_device("set_announce_on_network", false);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(await call_device("list_found_servers")).toEqual([]);
    await call_device("set_announce_on_network", true);
    await call_device("list_found_servers");
    expect(find_servers).toHaveBeenCalledTimes(2);
  });

  it("on: a phone's daemon holds Android's multicast lock and looks for devices and servers, with no router search or announcement for phones", async () => {
    const options = await phone_options();
    const { sent } = record_datagrams();
    await start(options);
    await call_device("list_found_servers");
    await announcements_begun();

    expect(bridge_calls).toEqual([["wifi.multicast_lock", { held: true }]]);
    expect(sent.some((datagram) => datagram.includes(device_service))).toBe(true);
    expect(sent.some((datagram) => datagram.includes(sign_in_service))).toBe(true);
    expect(sent.filter((datagram) => datagram.startsWith("M-SEARCH") || datagram.includes(phone_service))).toEqual([]);
    expect(await read_status()).toMatchObject({ kind: "phone", quiet_can_change: true });
  });

  it("off: a phone's daemon leaves the multicast lock alone and sends nothing; turning it on takes the lock, and off lets it go", async () => {
    save_choice(false);
    const options = await phone_options();
    const { sent, bound_ports } = record_datagrams();
    await start(options);
    await call_device("list_found_servers");
    await announcements_begun();

    expect(bridge_calls).toEqual([]);
    expect(sent).toEqual([]);
    expect(bound_ports).toEqual([]);
    await call_device("set_announce_on_network", true);
    expect(bridge_calls).toEqual([["wifi.multicast_lock", { held: true }]]);
    await call_device("set_announce_on_network", false);
    expect(bridge_calls.slice(1)).toEqual([["wifi.multicast_lock", { held: false }]]);
  });

  it("turned off when the sync node cannot start again, still stops the search for servers, lets the lock go and says what failed", async () => {
    const options = await phone_options();
    record_datagrams();
    const stop = vi.fn();
    await start({ ...options, find_servers: () => ({ list: () => [], stop }) });
    await call_device("list_found_servers");
    // A folder where the node's key was, so every start of the node fails.
    rmSync(join(folder, "sync-peer-key"));
    mkdirSync(join(folder, "sync-peer-key"));

    await expect(call_device("set_announce_on_network", false)).rejects.toThrow("EISDIR");

    expect(stop).toHaveBeenCalledTimes(1);
    expect(bridge_calls).toEqual([["wifi.multicast_lock", { held: true }], ["wifi.multicast_lock", { held: false }]]);
    expect(await read_status()).toMatchObject({ quiet: true });
  });

  it.each([{ choices: [true, false] }, { choices: [true, false, true] }])("follows the last of the choices $choices made while the first waits for the multicast lock", async ({ choices }) => {
    save_choice(false);
    const { sent, bound_ports } = record_datagrams();
    const stop = vi.fn();
    const find_servers = vi.fn(() => ({ list: () => [], stop }));
    const held: boolean[] = [];
    let give_lock = (): void => undefined;
    const lock_given = new Promise<void>((resolve) => (give_lock = resolve));
    await start({ find_servers, hold_multicast: (hold) => (held.push(hold), hold ? lock_given : Promise.resolve()) });

    const answers: Promise<unknown>[] = [];
    for (const [index, on] of choices.entries()) {
      answers.push(call_device("set_announce_on_network", on));
      await vi.waitFor(() => expect(held).toHaveLength(index + 1), waiting);
    }
    give_lock();
    await Promise.all(answers);
    await call_device("list_found_servers");
    await announcements_begun();

    const last = choices.at(-1)!;
    expect(JSON.parse(readFileSync(listening_file(), "utf8"))).toEqual({ announce_on_network: last });
    expect(held).toEqual(choices);
    expect(sent.some((datagram) => datagram.includes(device_service))).toBe(last);
    expect(bound_ports.includes(5353)).toBe(last);
    expect(find_servers).toHaveBeenCalledTimes(last ? 1 : 0);
  });
});
