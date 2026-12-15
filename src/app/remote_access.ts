// "Let other web UIs reach this daemon": the daemon's own network address, behind the same sign-in as the web server,
// kept in the profile folder with the owner's password other devices sign in with, as Syncthing's GUI keeps one. It
// listens only while turned on and only over https: with the user's certificate files when given, otherwise with a
// self-signed certificate the daemon makes once (web-ui.crt, web-ui.key). The settings and password change only over
// the daemon's own socket.

// ── Imports ──────────────────────────────────────────────────────────────────

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";

import { read_remote_access, remote_access_problem, type RemoteAccessMethods, type RemoteAccessSettings, type RemoteAccessStatus } from "../remote_access_protocol.ts";
import { hash_password, owner_password, owner_password_text, type OwnerPassword } from "../server/passwords.ts";
import { fingerprint_of_pem, kept_web_ui_certificate } from "../web_ui_certificate.ts";

// ── Options ──────────────────────────────────────────────────────────────────

export interface RemoteAccessOptions {
  // The profile folder, which keeps remote.json and the owner's password in remote-admins.
  profile: string;
  // Builds the server other devices reach, signing the owner in with the password given.
  build: (password: OwnerPassword, https: { cert: Buffer; key: Buffer }) => Promise<FastifyInstance>;
  // The port it listens on until one is set, such as the app's web server's.
  default_port: number;
  // What the daemon's own certificate names itself, such as "X-Tasks on laptop".
  certificate_name?: string;
}

export interface RemoteAccess {
  methods: RemoteAccessMethods;
  // Listens when turned on, or again after the database was swapped by a restore.
  restart: () => Promise<void>;
  stop: () => Promise<void>;
}

const shortest_password = 10;

// ── Remote access ────────────────────────────────────────────────────────────

export function create_remote_access({ profile, build, default_port, certificate_name = "X-App daemon" }: RemoteAccessOptions): RemoteAccess {
  const settings_file = join(profile, "remote.json");
  // Named for the admins an older version kept in it; its first entry is the owner's password.
  const accounts_file = join(profile, "remote-admins");
  let server: FastifyInstance | null = null;
  let listening = "";
  let problem = "";
  let fingerprint = "";
  const own_files = { cert: join(profile, "web-ui.crt"), key: join(profile, "web-ui.key") };

  function read_settings(): RemoteAccessSettings {
    return read_remote_access(existsSync(settings_file) ? JSON.parse(readFileSync(settings_file, "utf8")) : null, default_port);
  }

  function read_password(): OwnerPassword | null {
    return existsSync(accounts_file) ? owner_password(readFileSync(accounts_file, "utf8"), accounts_file) : null;
  }

  // Only this computer's user may read the hash.
  function write_password(text: string): void {
    mkdirSync(profile, { recursive: true });
    writeFileSync(accounts_file, text, { mode: 0o600 });
    chmodSync(accounts_file, 0o600);
  }

  function status(): RemoteAccessStatus {
    return { settings: read_settings(), has_password: read_password() !== null, listening, problem, fingerprint };
  }

  async function stop(): Promise<void> {
    const closing = server;
    server = null;
    listening = "";
    await closing?.close();
  }

  async function restart(): Promise<void> {
    await stop();
    const settings = read_settings();
    problem = "";
    if (!settings.enabled) return;
    try {
      const password = read_password();
      problem = remote_access_problem(settings, password !== null);
      if (problem || password === null) return;
      const https = settings.certificate_file
        ? { cert: readFileSync(settings.certificate_file, "utf8"), key: readFileSync(settings.key_file, "utf8") }
        : await kept_web_ui_certificate(own_files, certificate_name);
      fingerprint = fingerprint_of_pem(https.cert);
      const built = await build(password, { cert: Buffer.from(https.cert), key: Buffer.from(https.key) });
      await built.listen({ host: settings.host, port: settings.port });
      server = built;
      listening = `https://${settings.host.includes(":") ? `[${settings.host}]` : settings.host}:${settings.port}`;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
  }

  const methods: RemoteAccessMethods = {
    get_remote_access: status,
    set_remote_access: async (settings) => {
      mkdirSync(profile, { recursive: true });
      writeFileSync(settings_file, JSON.stringify(read_remote_access(settings, default_port), null, 2));
      await restart();
      return status();
    },
    set_remote_password: async (password) => {
      if (typeof password !== "string" || password.length < shortest_password) throw new Error(`A password needs at least ${shortest_password} characters.`);
      write_password(owner_password_text(hash_password(password)));
      await restart();
      return status();
    },
  };

  return { methods, restart, stop };
}
