import { describe, expect, it, vi } from "vitest";

import { EventEmitter } from "node:events";

import { announce_server, find_servers, sign_in_address_of } from "../src/sync_peer_discovery.ts";

describe("finding servers", () => {
  it("announces a server's sign-in address, and lists the app's servers while they are up", () => {
    const published = { publish: vi.fn(), destroy: vi.fn() };
    const announcement = announce_server({ app: "x-tasks", name: "X-Tasks server on nas", address: "https://tasks.example.org", port: 3900, bonjour: published as never });
    expect(published.publish).toHaveBeenCalledWith({ name: "X-Tasks server on nas", type: "x-app-server", port: 3900, txt: { app: "x-tasks", address: "https://tasks.example.org" } });
    announcement.stop();
    expect(published.destroy).toHaveBeenCalled();

    const browser = Object.assign(new EventEmitter(), { stop: vi.fn() });
    const bonjour = { find: vi.fn(() => browser), destroy: vi.fn() };
    const finder = find_servers({ app: "x-tasks", bonjour: bonjour as never });
    browser.emit("up", { name: "X-Tasks server on nas", txt: { app: "x-tasks", address: "https://tasks.example.org" } });
    browser.emit("up", { name: "Another", txt: { app: "x-tasks", address: "http://10.0.0.2:3900" } });
    browser.emit("up", { name: "Fitness", txt: { app: "x-fitness", address: "https://fit.example.org" } });
    browser.emit("up", { name: "Odd", txt: { app: "x-tasks", address: "ftp://odd" } });
    expect(finder.list()).toEqual([{ name: "X-Tasks server on nas", address: "https://tasks.example.org" }]);

    browser.emit("down", { name: "Another" });
    expect(finder.list().map((server) => server.name)).toEqual(["X-Tasks server on nas"]);
    finder.stop();
    expect(browser.stop).toHaveBeenCalled();
    expect(bonjour.destroy).toHaveBeenCalled();
  });

  it("takes a server's sign-in address from its sync address", () => {
    expect(sign_in_address_of("https://tasks.example.org/api/")).toBe("https://tasks.example.org");
    expect(sign_in_address_of("https://example.org/tasks/api")).toBe("https://example.org/tasks");
  });
});
