// Asking for Android's run-time permissions from the page of an app whose daemon runs on the phone: how the permissions
// the app declares under plugins.XLibsPhoneDaemon.permissions stand, asking the user for them, and Android's settings
// for one refused for good. Off a phone nothing needs asking, and the same calls say so. The daemon learns the same from
// the bridge: `permission.state` and the event `permission.changed` (phone_bridge).

// ── Imports ──────────────────────────────────────────────────────────────────

import type { PhonePermissionsPlugin } from "../../phone_daemon.ts";
import type { PhonePermissionState } from "../../phone_daemon_protocol.ts";
import { is_android } from "./hosts.ts";

export type { PhonePermissionState } from "../../phone_daemon_protocol.ts";

// ── Plugin ───────────────────────────────────────────────────────────────────

// Loaded only on a phone, as elsewhere there is no Capacitor to register it with.
async function phone_plugin(): Promise<PhonePermissionsPlugin | null> {
  if (!is_android()) return null;
  // Held in an object, since a Capacitor plugin returned from an async function would be asked for a `then`.
  const { phone_daemon_plugin: plugin } = await import("../../phone_daemon.ts");
  return {
    permission_states: (options) => plugin.permission_states(options),
    request_permissions: (options) => plugin.request_permissions(options),
    open_app_settings: () => plugin.open_app_settings(),
    addListener: (event, listener) => plugin.addListener(event, listener),
  };
}

function nothing_to_ask<Name extends string>(names: readonly Name[]): Record<Name, PhonePermissionState> {
  return Object.fromEntries(names.map((name) => [name, "not_needed"])) as Record<Name, PhonePermissionState>;
}

// ── Calls ────────────────────────────────────────────────────────────────────

// How the named permissions stand, by full name (android.permission.READ_SMS); rejects for one the app does not declare.
export async function read_permissions<Name extends string>(names: readonly Name[]): Promise<Record<Name, PhonePermissionState>> {
  const plugin = await phone_plugin();
  return plugin ? (await plugin.permission_states({ names })).states : nothing_to_ask(names);
}

// Asks the user for the named permissions not granted yet, and gives how each stands once they answered.
export async function request_permissions<Name extends string>(names: readonly Name[]): Promise<Record<Name, PhonePermissionState>> {
  const plugin = await phone_plugin();
  return plugin ? (await plugin.request_permissions({ names })).states : nothing_to_ask(names);
}

// Opens the app's own page in Android's settings, the only place a permission refused for good can be granted; false off a phone.
export async function open_app_settings(): Promise<boolean> {
  const plugin = await phone_plugin();
  await plugin?.open_app_settings();
  return plugin !== null;
}

// Hears every declared permission's state when a request finishes, and when the app comes back to the front with one changed; returns how to stop.
export function on_permissions(listener: (states: Record<string, PhonePermissionState>) => void): () => void {
  let stopped = false;
  const handle = phone_plugin().then((plugin) => plugin?.addListener("permissions", ({ states }) => void (stopped || listener(states))));
  return () => {
    stopped = true;
    void handle.then((each) => each?.remove());
  };
}
