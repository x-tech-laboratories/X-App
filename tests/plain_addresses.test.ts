import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { create_sync_engine } from "../src/sync_engine.ts";
import { create_sync_peer, phone_needs_code_text } from "../src/sync_peer.ts";
import { dial_address, is_multiaddr, plain_address, plain_addresses, plain_words, type PeerIdentity, type PeerRecord, type PeerStorage } from "../src/sync_protocol.ts";

const desk = "12D3KooWDesk";
const webrtc = `/ip4/192.168.1.5/udp/23928/webrtc-direct/certhash/uEiHash/p2p/${desk}`;

describe("an address the user types", () => {
  it("is an IP address or a name, with a port or on the app's sync port, dialled over TCP with no peer ID", () => {
    expect(dial_address("192.168.1.5", 23928)).toBe("/ip4/192.168.1.5/tcp/23928");
    expect(dial_address(" 192.168.1.5:24000 ", 23928)).toBe("/ip4/192.168.1.5/tcp/24000");
    expect(dial_address("Host.Example.org", 23928)).toBe("/dns/host.example.org/tcp/23928");
    expect(dial_address("host.example.org:23929", 23928)).toBe("/dns/host.example.org/tcp/23929");
    expect(dial_address("[fd00::5]:24000", 23928)).toBe("/ip6/fd00::5/tcp/24000");
    expect(dial_address("fd00::5", 23928)).toBe("/ip6/fd00::5/tcp/23928");
  });

  it("takes a multiaddr pasted whole as it is", () => {
    expect(dial_address(`/ip4/192.168.1.5/tcp/23928/p2p/${desk}`, 23928)).toBe(`/ip4/192.168.1.5/tcp/23928/p2p/${desk}`);
  });

  it("says in plain words what is wrong with one that isn't an address", () => {
    expect(() => dial_address("", 23928)).toThrow("Enter an address.");
    expect(() => dial_address("192.168.1.300", 23928)).toThrow("192.168.1.300 isn't an IP address: each of its four numbers goes up to 255.");
    expect(() => dial_address("192.168.1", 23928)).toThrow("it has four numbers parted by dots");
    expect(() => dial_address("host:99999", 23928)).toThrow("a port is a number from 1 to 65535");
    expect(() => dial_address("host:port", 23928)).toThrow("host:port has no usable port");
    expect(() => dial_address("https://host.example.org", 23928)).toThrow("without https://");
    expect(() => dial_address("home server", 23928)).toThrow("it has a space in it");
    expect(() => dial_address("home_server", 23928)).toThrow("isn't a name a device can have");
    expect(() => dial_address("host.example.org", null)).toThrow("Add the port after host.example.org, such as host.example.org:23928.");
    expect(() => dial_address("/ip4/1.2.3.4", 23928)).toThrow("That isn't an address this app can use.");
  });
});

describe("an address on screen", () => {
  it("is its IP address or name and its port, never a multiaddr", () => {
    expect(plain_address(`/ip4/192.168.1.5/tcp/23928/p2p/${desk}`)).toBe("192.168.1.5:23928");
    expect(plain_address(webrtc)).toBe("192.168.1.5:23928");
    expect(plain_address("/ip6/fd00::5/tcp/24000")).toBe("[fd00::5]:24000");
    expect(plain_address("/dns/host.example.org/tcp/23928")).toBe("host.example.org:23928");
    expect(plain_address("https://tasks.example.org:8443/api/")).toBe("tasks.example.org:8443");
    expect(plain_address("https://tasks.example.org/")).toBe("tasks.example.org");
  });

  it("lists this device's own addresses once each, leaving out relayed ones", () => {
    expect(plain_addresses([`/ip4/192.168.1.5/tcp/23928/p2p/${desk}`, webrtc, "/ip6/fd00::5/tcp/23928", `/ip4/10.0.0.1/tcp/23928/p2p/Relay/p2p-circuit/p2p/${desk}`])).toEqual(["192.168.1.5:23928", "[fd00::5]:23928"]);
  });

  it("puts errors from the node in plain words", () => {
    expect(plain_words(`nothing answers at ${webrtc}: The dial request has no valid addresses`)).toBe("nothing answers at 192.168.1.5:23928: The dial request has no valid addresses");
    expect(plain_words(`refused by /p2p/${desk}`)).toBe("refused by ");
    expect(plain_words("Desktop answered 500")).toBe("Desktop answered 500");
  });

  it("knows a multiaddr with or without its peer ID", () => {
    expect(is_multiaddr("/ip4/192.168.1.5/tcp/23928")).toBe(true);
    expect(is_multiaddr(webrtc)).toBe(true);
    expect(is_multiaddr("192.168.1.5:23928")).toBe(false);
    expect(is_multiaddr("https://host/")).toBe(false);
  });
});

// ── On a phone ───────────────────────────────────────────────────────────────

function memory_storage(): PeerStorage {
  let identity: PeerIdentity | null = null;
  let peers: PeerRecord[] = [];
  return {
    read_identity: () => identity,
    write_identity: (written) => void (identity = written),
    read_peers: () => peers,
    write_peers: (written) => void (peers = written),
    back_up_before_replace: () => {},
  };
}

function phone(dialled: string[], extra: { dials_tcp?: boolean } = {}) {
  const engine = create_sync_engine({ tables: [] });
  const database = new DatabaseSync(":memory:");
  engine.install(database);
  return create_sync_peer({
    app: "x-test", engine, database: () => database, storage: memory_storage(), device_name: "Pixel", device_kind: "phone", sync_port: 23928,
    peer_fetch: async (address) => {
      dialled.push(address);
      throw new Error("unreachable in this test");
    },
    ...extra,
  });
}

describe("a phone given an IP address", () => {
  it("dials the device found on the network at that IP address, whose certificate hash it knows", async () => {
    const dialled: string[] = [];
    const peer = phone(dialled);
    peer.found_peer([webrtc]);
    dialled.length = 0;

    await expect(peer.start_linking("192.168.1.5")).rejects.toThrow("nothing answers");
    expect(dialled).toEqual([webrtc]);
  });

  it("dials it over TCP where the phone runs the app's own daemon", async () => {
    const dialled: string[] = [];
    await expect(phone(dialled, { dials_tcp: true }).start_linking("192.168.1.9")).rejects.toThrow("Nothing answered at 192.168.1.9:23928.");
    expect(dialled).toEqual(["/ip4/192.168.1.9/tcp/23928"]);
  });

  it("says to scan the computer's code when no device found has that IP address", async () => {
    const dialled: string[] = [];
    const peer = phone(dialled);

    await expect(peer.start_linking("192.168.1.9:23928")).rejects.toThrow(phone_needs_code_text);
    await expect(peer.invite_device("192.168.1.9")).rejects.toThrow("A phone can't reach a computer by its address alone. On that computer, open Link a device and scan its code.");
    expect(dialled).toEqual([]);
  });
});
