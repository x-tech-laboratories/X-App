import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { create_remote_access, type RemoteAccess } from "../src/app/remote_access.ts";
import { read_remote_access, remote_access_defaults, remote_access_problem } from "../src/remote_access_protocol.ts";
import { verify_password, type OwnerPassword } from "../src/server/passwords.ts";
import { free_port } from "../src/test_helpers.ts";

const password = "a long enough password";
let remote: RemoteAccess | null = null;

afterEach(async () => {
  await remote?.stop();
});

// Remote access whose server only says whether the password it was built with is the one set.
function setup() {
  const profile = mkdtempSync(join(tmpdir(), "x-libs-remote-"));
  remote = create_remote_access({
    profile,
    default_port: 7790,
    build: async (owner: OwnerPassword, https) => {
      const server = fastify();
      server.get("/admins", async () => ({ matches: verify_password(password, owner.hash), identity: owner.identity, https: https !== undefined }));
      return server;
    },
  });
  return { profile, remote };
}

describe("letting other devices connect", () => {
  it("stays off the network until turned on with the owner password set", async () => {
    const { remote } = setup();
    const port = await free_port();

    expect(remote.methods.get_remote_access()).toMatchObject({ settings: { enabled: false, port: 7790 }, listening: "" });
    const without_password = await remote.methods.set_remote_access({ enabled: true, host: "127.0.0.1", port, certificate_file: "", key_file: "" });
    expect(without_password).toMatchObject({ has_password: false, listening: "", problem: "Set the owner password first, so a device can sign in." });
    await expect(fetch(`http://127.0.0.1:${port}/admins`)).rejects.toThrow();
  });

  it("builds its server with the owner password it keeps, and stops when turned off", async () => {
    const { remote } = setup();
    const port = await free_port();
    await remote.methods.set_remote_access({ enabled: true, host: "127.0.0.1", port, certificate_file: "", key_file: "" });
    expect((await remote.methods.set_remote_password(password)).has_password).toBe(true);

    expect(await (await fetch(`http://127.0.0.1:${port}/admins`)).json()).toEqual({ matches: true, identity: "admin", https: false });
    expect((await remote.methods.set_remote_access({ enabled: false, host: "127.0.0.1", port, certificate_file: "", key_file: "" })).listening).toBe("");
    await expect(fetch(`http://127.0.0.1:${port}/admins`)).rejects.toThrow();
  });

  it("refuses short passwords", async () => {
    const { remote } = setup();

    await expect(remote.methods.set_remote_password("short")).rejects.toThrow("at least 10 characters");
  });

  it("takes the first admin of an older version's file as the owner", async () => {
    const { profile, remote } = setup();
    const { hash_password } = await import("../src/server/passwords.ts");
    writeFileSync(join(profile, "remote-admins"), `root:${hash_password(password)}\nvera:${hash_password("another password")}\n`);
    const port = await free_port();

    await remote.methods.set_remote_access({ enabled: true, host: "127.0.0.1", port, certificate_file: "", key_file: "" });

    expect(await (await fetch(`http://127.0.0.1:${port}/admins`)).json()).toEqual({ matches: true, identity: "root", https: false });
  });

  it("says why it cannot listen, such as a missing certificate file", async () => {
    const { remote } = setup();
    await remote.methods.set_remote_password(password);

    const status = await remote.methods.set_remote_access({ enabled: true, host: "127.0.0.1", port: await free_port(), certificate_file: "/nonexistent/cert.pem", key_file: "/nonexistent/key.pem" });

    expect(status.listening).toBe("");
    expect(status.problem).toContain("/nonexistent/cert.pem");
  });
});

describe("remote access settings", () => {
  it("fall back to their defaults where missing or damaged", () => {
    expect(read_remote_access(null, 7760)).toEqual(remote_access_defaults(7760));
    expect(read_remote_access({ enabled: true, host: "bad host;", port: 70000, certificate_file: " /c.pem " }, 7760)).toEqual({ enabled: true, host: "0.0.0.0", port: 7760, certificate_file: "/c.pem", key_file: "" });
  });

  it("need both https files or neither", () => {
    const settings = { ...read_remote_access(null, 7760), enabled: true, certificate_file: "/c.pem" };

    expect(remote_access_problem(settings, true)).toBe("Give both the certificate and its key, or neither.");
    expect(remote_access_problem({ ...settings, key_file: "/k.pem" }, true)).toBe("");
    expect(remote_access_problem({ ...settings, enabled: false }, false)).toBe("");
  });
});
