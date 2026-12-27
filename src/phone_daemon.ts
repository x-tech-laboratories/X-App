// The page's side of an Android app's own daemon, which runs Node from the X-Tech Node runtime package in a foreground
// service of its own process (X-App's DaemonService and XLibsPhoneDaemon plugin). The page asks whether the runtime is
// installed and usable, has it installed or updated when not, starts the daemon, and reaches it over http on
// 127.0.0.1 at the port it listens on, with the token made for that start in every request's Authorization header.
//
// An app opts in with `phone: "daemon"` on define_app, and `"plugins": { "XLibsPhoneDaemon": { "enabled": true } }` in
// its capacitor.config.json, from which x-app-android adds the service, its permissions and the daemon entry
// (phone_daemon_entry) to the Android project. `minRuntimeVersion` there names the oldest runtime the app works with.

// ── Imports ──────────────────────────────────────────────────────────────────

import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

import type { PhoneDaemonCheck, PhoneDaemonHealth, PhonePermissionState } from "./phone_daemon_protocol.ts";

export type { PhoneDaemonCheck, PhoneDaemonHealth, PhonePermissionState } from "./phone_daemon_protocol.ts";
export { phone_daemon_words } from "./phone_daemon_protocol.ts";

// ── Plugin ───────────────────────────────────────────────────────────────────

// OK, or why the runtime cannot be used: missing, signed by someone other than X-Tech, older than the app needs, or built for another Node major or an older N-API.
export type NodeRuntimeStateName = "ok" | "not_installed" | "wrong_signer" | "too_old" | "incompatible";

export interface NodeRuntimeState {
  state: NodeRuntimeStateName;
  detail: string;
  // The installed runtime's versionCode, -1 when none is installed, and the oldest the app works with.
  version_code: number;
  min_version_code: number;
  node_version: string | null;
  // Whether the app's manifest declares the daemon's service, which x-app-android adds for an app that opts in.
  declared: boolean;
}

// What the service hands the page once the daemon listens.
export interface PhoneDaemonHandshake {
  port: number;
  token: string;
  pid: number;
  started_at: number;
  runtime_version_code: number;
  node_version: string;
}

export interface PhoneDaemonExit {
  code: number;
  at: number;
  log: string;
  error?: string;
}

export type RuntimeInstallEvent = { status: "downloading"; received: number; total: number } | { status: "installed" | "failed"; message?: string | null };

export interface PhoneDaemonPlugin {
  runtime_state: () => Promise<NodeRuntimeState>;
  // "needs_permission" once it opened the setting that lets the app install apps; "confirming" once Android asks the user to confirm the install. The runtime's release on GitHub unless a url is given.
  install_runtime: (options?: { url?: string }) => Promise<{ result: "needs_permission" | "confirming" }>;
  // Starts the daemon, or updates its notification and settings when it runs; start_at_boot is on unless turned off. The first call since the app opened asks to show notifications where that is not allowed yet, and the daemon starts whatever the answer.
  start: (options: { title?: string; text?: string; start_at_boot?: boolean }) => Promise<void>;
  stop: () => Promise<void>;
  // last_exit is how it ended since its last start, unless it ended its whole process; log is the end of what it wrote since then.
  get_state: () => Promise<{ running: boolean; start_at_boot: boolean; last_exit?: PhoneDaemonExit; log?: string }>;
  // Waits up to wait_ms for the daemon to listen; fails with why not and how it last ended when it does not.
  get_daemon: (options: { wait_ms: number }) => Promise<PhoneDaemonHandshake>;
  addListener: (event: "install", listener: (event: RuntimeInstallEvent) => void) => Promise<PluginListenerHandle>;
}

// The same plugin's calls for the permissions under plugins.XLibsPhoneDaemon.permissions, which app/web/phone_permissions makes; one not listed there is refused.
export interface PhonePermissionsPlugin {
  // Every declared permission unless names are given.
  permission_states: (options: { names?: readonly string[] }) => Promise<{ states: Record<string, PhonePermissionState> }>;
  request_permissions: (options: { names: readonly string[] }) => Promise<{ states: Record<string, PhonePermissionState> }>;
  open_app_settings: () => Promise<void>;
  // When a request finishes, and when the app comes back to the front with a state changed: every declared permission's state.
  addListener: (event: "permissions", listener: (event: { states: Record<string, PhonePermissionState> }) => void) => Promise<PluginListenerHandle>;
}

export const phone_daemon_plugin = registerPlugin<PhoneDaemonPlugin & PhonePermissionsPlugin>("XLibsPhoneDaemon");

// ── The runtime ──────────────────────────────────────────────────────────────

// What the runtime screen offers: Install for a runtime that is missing, or one signed by someone else, which has to be replaced; Update for one too old or built for another Node; none when it is usable.
export type RuntimeAction = "install" | "update";

export function runtime_action(state: NodeRuntimeStateName): RuntimeAction | null {
  if (state === "ok") return null;
  return state === "too_old" || state === "incompatible" ? "update" : "install";
}

// ── The daemon ───────────────────────────────────────────────────────────────

export interface PhoneDaemonConnection {
  handshake: PhoneDaemonHandshake;
  // http://127.0.0.1:<port>
  base_url: string;
  // A fetch of the daemon's own routes, such as "/health", carrying the token.
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
}

export interface ConnectOptions {
  plugin?: PhoneDaemonPlugin;
  fetch?: typeof fetch;
  // The notification Android shows while the daemon runs; the app's name unless set.
  title?: string;
  text?: string;
  start_at_boot?: boolean;
  // How long it waits for the daemon to listen; Node's first start on a slow phone takes a few seconds.
  wait_ms?: number;
}

export function daemon_fetch(handshake: PhoneDaemonHandshake, send: typeof fetch = globalThis.fetch.bind(globalThis)): PhoneDaemonConnection {
  const base_url = `http://127.0.0.1:${handshake.port}`;
  return {
    handshake,
    base_url,
    fetch: (path, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${handshake.token}`);
      return send(`${base_url}${path.startsWith("/") ? path : `/${path}`}`, { ...init, headers, cache: "no-store" });
    },
  };
}

// Starts the daemon, or finds it running, and returns how to reach it.
export async function connect_phone_daemon({ plugin = phone_daemon_plugin, fetch: send, title, text, start_at_boot, wait_ms = 60_000 }: ConnectOptions = {}): Promise<PhoneDaemonConnection> {
  await plugin.start({ ...(title !== undefined ? { title } : {}), ...(text !== undefined ? { text } : {}), ...(start_at_boot !== undefined ? { start_at_boot } : {}) });
  const handshake = await plugin.get_daemon({ wait_ms });
  return daemon_fetch(handshake, send);
}

// Ends the daemon's process and starts it anew, such as for it to open another database.
export async function restart_phone_daemon(options: ConnectOptions = {}): Promise<PhoneDaemonConnection> {
  const { plugin = phone_daemon_plugin, wait_ms = 60_000 } = options;
  await plugin.stop();
  const until = Date.now() + wait_ms;
  while ((await plugin.get_state()).running) {
    if (Date.now() >= until) throw new Error("the daemon did not stop");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return connect_phone_daemon(options);
}

export async function read_daemon_health(connection: PhoneDaemonConnection): Promise<PhoneDaemonHealth> {
  const reply = await connection.fetch("/health");
  if (!reply.ok) throw new Error(`the daemon answered ${reply.status}`);
  return (await reply.json()) as PhoneDaemonHealth;
}

export async function check_phone_daemon(options: ConnectOptions = {}): Promise<PhoneDaemonCheck> {
  try {
    const connection = await connect_phone_daemon(options);
    return { answered: true, port: connection.handshake.port, health: await read_daemon_health(connection) };
  } catch (error) {
    return { answered: false, error: error instanceof Error ? error.message : String(error) };
  }
}
