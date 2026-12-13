import { X509Certificate } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { kept_phone_certificate, phone_mesh, type FoundServiceEvent, type PeerListenerPlugin, type PeerRequestEvent } from "../src/phone_mesh.ts";

function fake_plugin() {
  const listeners: Record<string, ((event: never) => void)[]> = {};
  const replies: { id: number; status: number; body: string; base64: boolean; content_type: string }[] = [];
  const plugin = {
    start: vi.fn(async () => ({ port: 3921, addresses: ["https://192.168.1.20:3921/"] })),
    network_addresses: vi.fn(async () => ({ addresses: ["192.168.1.20"] })),
    stop: vi.fn(async () => {}),
    addresses: vi.fn(async () => ({ addresses: ["https://10.0.0.7:3921/"] })),
    reply: vi.fn(async (answer: (typeof replies)[number]) => void replies.push(answer)),
    announce: vi.fn(async () => {}),
    unannounce: vi.fn(async () => {}),
    discover: vi.fn(async () => {}),
    stop_discovering: vi.fn(async () => {}),
    addListener: vi.fn(async (event: string, listener: (event: never) => void) => {
      (listeners[event] ??= []).push(listener);
      return { remove: async () => {} };
    }),
  };
  const emit = (event: string, value: PeerRequestEvent | FoundServiceEvent) => listeners[event]!.forEach((listener) => listener(value as never));
  return { plugin: plugin as unknown as PeerListenerPlugin & typeof plugin, replies, emit };
}

describe("a phone in the mesh", () => {
  it("listens over https, announces itself as the desktops do, answers the hello and sealed calls, and finds devices and servers", async () => {
    const { plugin, replies, emit } = fake_plugin();
    const peer = {
      device: "PHONE",
      hello: () => ({ app: "x-tasks", device: "PHONE", public_key: "key", name: "X-Tasks on Android" }),
      answer: vi.fn(async () => ({ status: 200, body: new Uint8Array([1, 2, 3]) })),
      found_address: vi.fn(),
    };
    const certificate = vi.fn(async () => ({ cert: "CERT", key: "KEY", fingerprint: "AB:CD" }));
    const mesh = phone_mesh({ app: "x-tasks", peer: () => peer, port: 3920, plugin, certificate });
    expect(mesh.fingerprint()).toBe("");
    await mesh.start();

    expect(certificate).toHaveBeenCalledWith(["192.168.1.20"]);
    expect(plugin.start).toHaveBeenCalledWith({ port: 3920, cert: "CERT", key: "KEY" });
    expect(mesh.fingerprint()).toBe("AB:CD");
    expect(mesh.addresses()).toEqual(["https://192.168.1.20:3921/"]);
    expect(plugin.announce).toHaveBeenCalledWith({ name: "x-tasks-PHONE", type: "_x-sync._tcp", port: 3921, txt: { app: "x-tasks", device: "PHONE" } });
    expect(plugin.discover).toHaveBeenCalledWith({ types: ["_x-sync._tcp", "_x-app-server._tcp"] });

    emit("request", { id: 1, method: "GET", path: "/sync/peer/hello", headers: {}, body: "" });
    emit("request", { id: 2, method: "POST", path: "/sync/peer", headers: { "x-sync-device": "LAPTOP", "x-sync-key": "k" }, body: "AQID" });
    emit("request", { id: 3, method: "GET", path: "/elsewhere", headers: {}, body: "" });
    await vi.waitFor(() => expect(replies).toHaveLength(3));
    expect(replies.find((each) => each.id === 1)).toMatchObject({ status: 200, base64: false, content_type: "application/json", body: JSON.stringify(peer.hello()) });
    expect(peer.answer).toHaveBeenCalledWith({ device: "LAPTOP", key: "k", body: new Uint8Array([1, 2, 3]) });
    expect(replies.find((each) => each.id === 2)).toMatchObject({ status: 200, base64: true, body: "AQID", content_type: "application/octet-stream" });
    expect(replies.find((each) => each.id === 3)).toMatchObject({ status: 404 });

    emit("found", { name: "x-tasks-LAPTOP", type: "._x-sync._tcp", host: "192.168.1.5", port: 3920, txt: { app: "x-tasks", device: "LAPTOP" } });
    emit("found", { name: "x-tasks-PHONE", type: "._x-sync._tcp", host: "192.168.1.20", port: 3921, txt: { app: "x-tasks", device: "PHONE" } });
    emit("found", { name: "fitness", type: "._x-sync._tcp", host: "192.168.1.9", port: 3930, txt: { app: "x-fitness", device: "OTHER" } });
    emit("found", { name: "X-Tasks server on nas", type: "._x-app-server._tcp", host: "192.168.1.2", port: 3900, txt: { app: "x-tasks", address: "https://tasks.example.org" } });
    expect(peer.found_address.mock.calls).toEqual([["LAPTOP", "https://192.168.1.5:3920/"]]);
    expect(mesh.found_servers()).toEqual([{ name: "X-Tasks server on nas", address: "https://tasks.example.org" }]);
    emit("lost", { name: "X-Tasks server on nas", type: "._x-app-server._tcp" });
    expect(mesh.found_servers()).toEqual([]);

    await mesh.refresh();
    expect(mesh.addresses()).toEqual(["https://10.0.0.7:3921/"]);
    await mesh.stop();
    expect(plugin.stop).toHaveBeenCalled();
    expect(mesh.addresses()).toEqual([]);
  });

  it("makes its certificate once and keeps it, making it again when the kept one is damaged", async () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
    const certificate = kept_phone_certificate("x-tasks", storage);
    const made = await certificate(["192.168.1.20"]);
    expect(made.cert).toContain("BEGIN CERTIFICATE");
    expect(made.key).toContain("BEGIN PRIVATE KEY");
    expect(made.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(new X509Certificate(made.cert).fingerprint256).toBe(made.fingerprint);
    expect(new X509Certificate(made.cert).subjectAltName).toContain("IP Address:192.168.1.20");
    expect(await certificate([])).toEqual(made);
    kept.set("x-tasks-peer-certificate", "not json");
    expect((await certificate([])).fingerprint).not.toBe(made.fingerprint);
  });
});
