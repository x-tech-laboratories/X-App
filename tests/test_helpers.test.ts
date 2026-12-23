import { X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { memory_connection_storage } from "../src/connection_protocol.ts";
import { fetch_own_daemon, free_port, is_loopback_url, make_checkout, self_signed_certificate, temp_folder } from "../src/test_helpers.ts";

describe("test helpers", () => {
  it("find a free loopback port and make throwaway folders and a checkout with one commit", async () => {
    const port = await free_port();
    const checkout = make_checkout();

    expect(port).toBeGreaterThan(0);
    expect(temp_folder("x-libs-helper")).toMatch(/x-libs-helper-/);
    expect(execFileSync("git", ["log", "--format=%s"], { cwd: checkout, encoding: "utf8" }).trim()).toBe("chore: start");
    expect(existsSync(join(checkout, "README.md"))).toBe(true);
  });

  it("make a certificate that signs itself for localhost, which a server can listen with", async () => {
    const { certificate_file, key_file } = self_signed_certificate();
    const certificate = new X509Certificate(readFileSync(certificate_file));

    expect(certificate.subject).toBe("CN=localhost");
    expect(certificate.subjectAltName).toContain("IP Address:127.0.0.1");
    const server = createServer({ cert: readFileSync(certificate_file), key: readFileSync(key_file) });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    await new Promise((resolve) => server.close(resolve));
  });

  it("fetch a daemon on this machine that serves a certificate it made itself", async () => {
    const { certificate_file, key_file } = self_signed_certificate();
    const server = createServer({ cert: readFileSync(certificate_file), key: readFileSync(key_file) }, (request, response) => response.end(`${request.method} reached`));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    expect(await (await fetch_own_daemon(`https://127.0.0.1:${port}/`, { method: "POST", body: "{}" })).text()).toBe("POST reached");
    expect(await (await fetch_own_daemon(`https://localhost:${port}/`)).text()).toBe("GET reached");
    await new Promise((resolve) => server.close(resolve));
  });

  it("refuse any host but this machine before connecting, since the fetch checks no certificate", async () => {
    const connected = vi.fn();
    const listener = createTcpServer(connected);
    await new Promise<void>((resolve) => listener.listen(0, "0.0.0.0", resolve));
    const { port } = listener.address() as AddressInfo;
    // This machine's own network address, which reaches the listener but is not loopback.
    const own = Object.values(networkInterfaces()).flat().find((each) => each?.family === "IPv4" && !each.internal)?.address;

    for (const url of [...(own ? [`https://${own}:${port}/`] : []), `https://example.org:${port}/`, `https://10.0.0.1:${port}/`, `https://[fe80::1]:${port}/`, `https://localhost.example.org:${port}/`, "not a url"]) {
      await expect(fetch_own_daemon(url)).rejects.toThrow("fetch_own_daemon reaches only a daemon on this machine");
    }
    expect(connected).not.toHaveBeenCalled();
    for (const url of ["https://localhost/", "https://app.localhost:8443/", "https://127.1.2.3/", "https://[::1]:7700/"]) expect(is_loopback_url(url), url).toBe(true);
    await new Promise((resolve) => listener.close(resolve));
  });

  it("keep the daemons a device knows in memory", () => {
    const storage = memory_connection_storage();
    expect(storage.read()).toBeNull();

    storage.write({ chosen: "local", remotes: [] } as never);

    expect(storage.read()).toEqual({ chosen: "local", remotes: [] });
  });
});
