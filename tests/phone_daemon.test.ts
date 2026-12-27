import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { check_phone_daemon, connect_phone_daemon, daemon_fetch, phone_daemon_words, restart_phone_daemon, runtime_action, type PhoneDaemonHandshake, type PhoneDaemonPlugin } from "../src/phone_daemon.ts";
import { has_token, start_options, start_phone_daemon_entry, type PhoneDaemonEntry } from "../src/phone_daemon_entry.ts";

const token = "a".repeat(64);
const running: PhoneDaemonEntry[] = [];
afterEach(async () => {
  for (const entry of running.splice(0)) await entry.close();
});

async function entry(): Promise<{ entry: PhoneDaemonEntry; port_file: string; data_dir: string }> {
  const data_dir = mkdtempSync(join(tmpdir(), "phone-daemon-"));
  const port_file = join(data_dir, "port.json");
  const started = await start_phone_daemon_entry({ token, port_file, data_dir, app_id: "com.xtechlaboratories.xcontrol" });
  running.push(started);
  return { entry: started, port_file, data_dir };
}

function handshake_of(port: number): PhoneDaemonHandshake {
  return { port, token, pid: 1, started_at: 0, runtime_version_code: 14, node_version: "v24.22.1" };
}

// The service's side, as the plugin answers it, around an entry running here.
function fake_plugin(port: number, started: unknown[] = []): PhoneDaemonPlugin {
  return {
    runtime_state: async () => ({ state: "ok", detail: "", version_code: 14, min_version_code: 14, node_version: "v24.22.1", declared: true }),
    install_runtime: async () => ({ result: "confirming" }),
    start: async (options) => void started.push(options),
    stop: async () => undefined,
    get_state: async () => ({ running: true, start_at_boot: true }),
    get_daemon: async () => handshake_of(port),
    addListener: async () => ({ remove: async () => undefined }),
  };
}

describe("restart_phone_daemon", () => {
  it("starts it again once it has stopped, and says when it does not stop", async () => {
    const said: string[] = [];
    let running_for = 2;
    const plugin: PhoneDaemonPlugin = { ...fake_plugin(1), stop: async () => void said.push("stop"), get_state: async () => ({ running: running_for-- > 0, start_at_boot: true }), start: async () => void said.push(`start ${running_for}`) };
    expect((await restart_phone_daemon({ plugin })).handshake.port).toBe(1);
    expect(said).toEqual(["stop", "start -1"]);
    await expect(restart_phone_daemon({ plugin: fake_plugin(1), wait_ms: 0 })).rejects.toThrow("did not stop");
  });
});

describe("the daemon entry", () => {
  it("listens on 127.0.0.1 only and writes its port where the service reads it", async () => {
    const { entry: started, port_file } = await entry();
    expect(started.server.address()).toMatchObject({ address: "127.0.0.1", port: started.port });
    expect(JSON.parse(readFileSync(port_file, "utf8"))).toEqual({ port: started.port });
  });

  it("answers its health with Node's versions and a SQLite file opened in the app's data folder", async () => {
    const { entry: started, data_dir } = await entry();
    const reply = await fetch(`http://127.0.0.1:${started.port}/health`, { headers: { Authorization: `Bearer ${token}` } });
    expect(reply.status).toBe(200);
    expect(reply.headers.get("access-control-allow-origin")).toBe("*");
    const health = await reply.json();
    expect(health).toMatchObject({ app_id: "com.xtechlaboratories.xcontrol", pid: process.pid, versions: { node: process.versions.node }, sqlite: { file: join(data_dir, "daemon-check.db") } });
    expect(health.sqlite.version).toMatch(/^3\.\d+\.\d+$/);
  });

  it("answers nothing but a preflight without the token", async () => {
    const { entry: started } = await entry();
    const base = `http://127.0.0.1:${started.port}`;
    expect((await fetch(`${base}/health`)).status).toBe(401);
    expect((await fetch(`${base}/health`, { headers: { Authorization: `Bearer ${"b".repeat(64)}` } })).status).toBe(401);
    const preflight = await fetch(`${base}/health`, { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
  });

  it("closes on POST /stop, so Node's loop ends", async () => {
    const { entry: started } = await entry();
    const closed = new Promise((done) => started.server.once("close", done));
    const reply = await fetch(`http://127.0.0.1:${started.port}/stop`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    expect(reply.status).toBe(202);
    await closed;
    expect(started.server.listening).toBe(false);
  });

  it("refuses to start without a token", async () => {
    await expect(start_phone_daemon_entry({ token: "", data_dir: tmpdir(), app_id: "x" })).rejects.toThrow(/token/);
  });

  it("takes its start from the file the service names, and from the environment without one", () => {
    const file = JSON.stringify({ X_APP_DAEMON_TOKEN: token, X_APP_DAEMON_PORT_FILE: "/run/port.json", X_APP_DATA_DIR: "/data", X_APP_ID: "com.x" });
    expect(start_options(["node", "main.mjs", "/run/start.json"], { X_APP_DAEMON_TOKEN: "other" }, (path) => (expect(path).toBe("/run/start.json"), file))).toEqual({ token, port_file: "/run/port.json", data_dir: "/data", app_id: "com.x" });
    expect(start_options(["node", "main.mjs"], { X_APP_DAEMON_TOKEN: token, X_APP_DATA_DIR: "/data", X_APP_ID: "com.x" })).toEqual({ token, data_dir: "/data", app_id: "com.x" });
  });

  it("compares tokens whole", () => {
    expect(has_token(`Bearer ${token}`, token)).toBe(true);
    expect(has_token(token, token)).toBe(false);
    expect(has_token(`Bearer ${token.slice(1)}`, token)).toBe(false);
    expect(has_token(undefined, token)).toBe(false);
  });
});

describe("the page's side", () => {
  it("starts the daemon with the notification's text and reaches its health with the token", async () => {
    const { entry: started } = await entry();
    const starts: unknown[] = [];
    const check = await check_phone_daemon({ plugin: fake_plugin(started.port, starts), title: "X-Control", text: "Running" });
    expect(starts).toEqual([{ title: "X-Control", text: "Running" }]);
    expect(check).toMatchObject({ answered: true, port: started.port, health: { versions: { node: process.versions.node } } });
    expect(phone_daemon_words(check)).toMatch(new RegExp(`^Node ${process.versions.node}, SQLite 3\\.\\d+\\.\\d+, on 127\\.0\\.0\\.1:${started.port}$`));
  });

  it("says why when the daemon does not listen", async () => {
    const plugin = { ...fake_plugin(1), get_daemon: () => Promise.reject(new Error("the daemon is not listening; it last ended with -1")) };
    const check = await check_phone_daemon({ plugin });
    expect(check).toEqual({ answered: false, error: "the daemon is not listening; it last ended with -1" });
    expect(phone_daemon_words(check)).toBe("Not answering: the daemon is not listening; it last ended with -1");
  });

  it("sends every request to 127.0.0.1 with the token", async () => {
    const sent: { url: string; auth: string | null }[] = [];
    const send = (async (url: string, init: RequestInit) => (sent.push({ url, auth: new Headers(init.headers).get("authorization") }), new Response("{}"))) as unknown as typeof fetch;
    const connection = daemon_fetch(handshake_of(4321), send);
    await connection.fetch("health", { headers: { "X-Other": "1" } });
    expect(connection.base_url).toBe("http://127.0.0.1:4321");
    expect(sent).toEqual([{ url: "http://127.0.0.1:4321/health", auth: `Bearer ${token}` }]);
  });

  it("asks the plugin for the port and token after starting it", async () => {
    const connection = await connect_phone_daemon({ plugin: fake_plugin(5555) });
    expect(connection.handshake).toEqual(handshake_of(5555));
  });

  it("offers Install for a missing or foreign runtime and Update for an old one", () => {
    expect(runtime_action("ok")).toBeNull();
    expect(runtime_action("not_installed")).toBe("install");
    expect(runtime_action("wrong_signer")).toBe("install");
    expect(runtime_action("too_old")).toBe("update");
    expect(runtime_action("incompatible")).toBe("update");
  });
});
