import { describe, expect, it, vi } from "vitest";

import { no_server_text, server_fetch, server_headers, server_url } from "../src/app/server_fetch.ts";

describe("server_url", () => {
  it("puts the route the page asked for under the server's address", () => {
    expect(server_url("https://backups.example.org/", "/api/runs?limit=5")).toBe("https://backups.example.org/api/runs?limit=5");
  });

  it("reads the route from its /api/ on, whatever the page's own address", () => {
    expect(server_url("https://home.example.org/backups", "file:///opt/app/renderer/api/runs")).toBe("https://home.example.org/backups/api/runs");
    expect(server_url("http://192.168.1.5:7710", "https://localhost/api/events")).toBe("http://192.168.1.5:7710/api/events");
  });

  it("refuses anything outside the API", () => {
    expect(() => server_url("https://backups.example.org", "/index.html")).toThrow("not one of the server's routes");
  });
});

describe("server_headers", () => {
  it("sends the device's token in place of the page's credentials and origin", () => {
    const headers = server_headers([["Content-Type", "application/json"], ["Authorization", "Bearer old"], ["Cookie", "a=b"], ["Origin", "file://"]], "xb_token");

    expect(headers).toEqual([["Content-Type", "application/json"], ["authorization", "Bearer xb_token"]]);
  });
});

describe("server_fetch", () => {
  it("sends the page's request to the chosen server with the device's token, the body with it", async () => {
    const send = vi.fn(async () => new Response("ok"));
    const fetch_page = server_fetch(() => ({ address: "https://backups.example.org", token: "xb_token" }), send as unknown as typeof fetch);

    await fetch_page("api/repositories/home/run_backup", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });

    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://backups.example.org/api/repositories/home/run_backup");
    expect(init.method).toBe("POST");
    expect(init.headers).toContainEqual(["authorization", "Bearer xb_token"]);
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe("{}");
  });

  it("refuses while no server is chosen", async () => {
    await expect(server_fetch(() => null)("api/runs")).rejects.toThrow(no_server_text);
  });
});
