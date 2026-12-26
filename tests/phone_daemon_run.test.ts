import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { is_phone_node, phone_daemon_paths, phone_notices, start_token_front, type TokenFront } from "../src/app/phone_daemon_run.ts";
import type { PhoneBridge } from "../src/phone_bridge.ts";

const token = "a".repeat(64);
let folder: string | undefined;
let daemon: Server | undefined;
let front: TokenFront | undefined;

afterEach(async () => {
  await front?.close();
  await new Promise<void>((done) => (daemon ? daemon.close(() => done()) : done()));
  daemon = front = undefined;
  if (folder) rmSync(folder, { recursive: true, force: true });
  folder = undefined;
});

// A stand-in for the daemon on its socket: it echoes what it got, and /api/events streams two events.
async function start_socket_daemon(): Promise<string> {
  folder = mkdtempSync(join(tmpdir(), "phone-daemon-run-"));
  const socket_path = join(folder, "daemon.sock");
  daemon = createServer((request, response) => {
    if (request.url === "/api/events") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("event: hello\ndata: one\n\n");
      setTimeout(() => response.end("event: changed\ndata: two\n\n"), 20);
      return;
    }
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ method: request.method, url: request.url, authorization: request.headers.authorization ?? null, body })));
  });
  await new Promise<void>((done) => daemon!.listen(socket_path, done));
  return socket_path;
}

describe("phone daemon front", () => {
  it("tells the phone's Node by its mobile version", () => {
    expect(is_phone_node({ node: "24.22.1", mobile: "24.22.1-2" } as unknown as NodeJS.ProcessVersions)).toBe(true);
    expect(is_phone_node({ node: "24.22.1" } as unknown as NodeJS.ProcessVersions)).toBe(false);
  });

  it("keeps the database and socket in the app's data folder", () => {
    expect(phone_daemon_paths("/data/files/x-app-data", "x-control")).toEqual({ database_path: "/data/files/x-app-data/x-control.db", socket_path: "/data/files/x-app-data/run/daemon.sock" });
  });

  it("refuses a request without the token and passes one with it to the socket, without the token", async () => {
    const socket_path = await start_socket_daemon();
    const port_file = join(folder!, "port.json");
    front = await start_token_front({ token, socket_path, port_file });
    expect(JSON.parse(readFileSync(port_file, "utf8"))).toEqual({ port: front.port });
    const base = `http://127.0.0.1:${front.port}`;

    const refused = await fetch(`${base}/api/call/list`, { method: "POST", body: "[]" });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("access-control-allow-origin")).toBe("*");
    expect((await fetch(`${base}/api/call/list`, { method: "POST", headers: { authorization: `Bearer ${"b".repeat(64)}` } })).status).toBe(401);

    const passed = await fetch(`${base}/api/call/list?x=1`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "[1]" });
    expect(passed.status).toBe(200);
    expect(passed.headers.get("access-control-allow-origin")).toBe("*");
    expect(await passed.json()).toEqual({ method: "POST", url: "/api/call/list?x=1", authorization: null, body: "[1]" });

    expect((await fetch(`${base}/api/call/list`, { method: "OPTIONS" })).status).toBe(204);
  });

  it("streams the event stream through", async () => {
    front = await start_token_front({ token, socket_path: await start_socket_daemon() });
    const events = await fetch(`http://127.0.0.1:${front.port}/api/events`, { headers: { authorization: `Bearer ${token}` } });
    expect(events.headers.get("content-type")).toBe("text/event-stream");
    expect(await events.text()).toBe("event: hello\ndata: one\n\nevent: changed\ndata: two\n\n");
  });

  it("answers 502 when the daemon is not on its socket", async () => {
    folder = mkdtempSync(join(tmpdir(), "phone-daemon-run-"));
    front = await start_token_front({ token, socket_path: join(folder!, "none.sock") });
    expect((await fetch(`http://127.0.0.1:${front.port}/api/call/list`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).status).toBe(502);
  });
});

describe("phone notices", () => {
  it("shows and withdraws the daemon's notices through the bridge", async () => {
    const calls: [string, unknown][] = [];
    const bridge: PhoneBridge = { call: async <T>(name: string, args?: Record<string, unknown>) => (calls.push([name, args]), true as T), on: () => () => {}, close: () => {} };
    const notices = phone_notices(bridge, "x-control");
    notices.show_notice({ kind: "ring", title: "Ringing", body: "From the laptop", key: "ring", url: "" });
    notices.withdraw_notice("ring");
    await new Promise((done) => setImmediate(done));
    expect(calls).toEqual([
      ["notice.show", { key: "ring", title: "Ringing", body: "From the laptop", url: "", urgency: "normal" }],
      ["notice.cancel", { key: "ring" }],
    ]);
  });
});
