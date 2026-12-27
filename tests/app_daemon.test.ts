import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createSocket } from "node:dgram";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { this_device } from "../src/permission_store.ts";
import { start_daemon, type Daemon, type DaemonOptions } from "../src/app/daemon.ts";
import type { HostContext } from "../src/app/services.ts";
import { call_daemon, DAEMON_RUNNER_VARIABLE, follow_daemon_events, is_answering } from "../src/local_daemon.ts";
import type { PeerListening } from "../src/sync_protocol.ts";
import { define_app } from "../src/app/define.ts";
import { sample_app, sample_app_options, sample_app_with_mcp } from "./app/sample_app.ts";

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
