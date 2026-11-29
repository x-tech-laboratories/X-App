import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { create_remote_access, type RemoteAccess } from "../src/app/remote_access.ts";
import { read_remote_access, remote_access_defaults, remote_access_problem } from "../src/remote_access_protocol.ts";
import type { Accounts } from "../src/server/passwords.ts";
import { free_port } from "../src/test_helpers.ts";

const password = "a long enough password";
let remote: RemoteAccess | null = null;

afterEach(async () => {
  await remote?.stop();
});

// Remote access whose server only says which admins it was built with.
function setup() {
  const profile = mkdtempSync(join(tmpdir(), "x-libs-remote-"));
  remote = create_remote_access({
    profile,
    default_port: 7790,
    build: async (admins: Accounts, https) => {
      const server = fastify();
      server.get("/admins", async () => ({ admins: [...admins.keys()], https: https !== undefined }));
      return server;
    },
  });
  return { profile, remote };
}

describe("letting other devices connect", () => {
  it("stays off the network until turned on with an admin", async () => {
    const { remote } = setup();
    const port = await free_port();

    expect(remote.methods.get_remote_access()).toMatchObject({ settings: { enabled: false, port: 7790 }, listening: "" });
    const without_admin = await remote.methods.set_remote_access({ enabled: true, host: "127.0.0.1", port, certificate_file: "", key_file: "" });
    expect(without_admin).toMatchObject({ listening: "", problem: "Add an admin first, so a device has someone to sign in as." });
    await expect(fetch(`http://127.0.0.1:${port}/admins`)).rejects.toThrow();
  });

  it("builds its server with the admins it keeps, and stops when turned off", async () => {
    const { remote } = setup();
    const port = await free_port();
    await remote.methods.set_remote_access({ enabled: true, host: "127.0.0.1", port, certificate_file: "", key_file: "" });
    await remote.methods.set_remote_admin("Root", password);

    expect(await (await fetch(`http://127.0.0.1:${port}/admins`)).json()).toEqual({ admins: ["root"], https: false });
    expect((await remote.methods.remove_remote_admin("root")).problem).toBe("Add an admin first, so a device has someone to sign in as.");
    await remote.methods.set_remote_admin("root", password);
    expect((await remote.methods.set_remote_access({ enabled: false, host: "127.0.0.1", port, certificate_file: "", key_file: "" })).listening).toBe("");
    await expect(fetch(`http://127.0.0.1:${port}/admins`)).rejects.toThrow();
  });

  it("refuses short passwords and names that are not account names", async () => {
    const { remote } = setup();

    await expect(remote.methods.set_remote_admin("root", "short")).rejects.toThrow("at least 10 characters");
    await expect(remote.methods.set_remote_admin("no spaces", password)).rejects.toThrow("lowercase letters");
  });

  it("says why it cannot listen, such as a missing certificate file", async () => {
    const { remote } = setup();
    await remote.methods.set_remote_admin("root", password);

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

    expect(remote_access_problem(settings, ["root"])).toBe("Give both the certificate and its key, or neither.");
    expect(remote_access_problem({ ...settings, key_file: "/k.pem" }, ["root"])).toBe("");
    expect(remote_access_problem({ ...settings, enabled: false }, [])).toBe("");
  });
});
