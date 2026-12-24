// What a host without a page takes from the sync section of its configuration: the devices it trusts, by id, each with
// what it allows it, and the devices it follows. A device's id is the hash of its key, so naming the id pins the device.
// The section is applied at start and each time the file is read again: each device named gets the access written, a
// device the file named before and names no longer is removed, and the follows are the file's.

// ── Imports ──────────────────────────────────────────────────────────────────

import { follow_device, followed_devices, forget_holder, has_permission_tables, release_declared_holder, set_declared_grants, this_device, unfollow_device } from "./permission_store.ts";
import { parse_grant, template_grants, template_named, type Grant } from "./permissions.ts";
import type { SqlDatabase } from "./sql.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface DeclaredSync {
  // Each device named, by id, with what this device allows it; an empty list is No access.
  devices: ReadonlyMap<string, readonly Grant[]>;
  // Devices named with an access that could not be read, left as they are rather than removed.
  unreadable: readonly string[];
  // The devices this one follows.
  follow: readonly string[];
}

// What the file named when it was last applied, so a device taken out of it later is known to be removed.
export interface DeclaredSyncRecord {
  devices: string[];
  follows: string[];
}

export interface DeclaredSyncReport {
  error?: (message: string) => void;
  warn?: (message: string) => void;
}

// ── Settings ─────────────────────────────────────────────────────────────────

// The access names a device's entry may take besides the templates' ids.
export const no_access_name = "no_access";

// A device id: 32 letters of base32, the hash of its key.
const device_id_pattern = /^[A-Z2-7]{32}$/;

// ── Reading the section ──────────────────────────────────────────────────────

// A device id as written, shown in groups of eight or not, or null when it is not one.
export function read_device_id(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const bare = value.replace(/[\s-]+/g, "").toUpperCase();
  return device_id_pattern.test(bare) ? bare : null;
}

// The grants an entry's access gives: an access name, one grant, or a list of grants in the written form; null when wrong.
export function declared_access(value: unknown): Grant[] | null {
  if (value === no_access_name) return [];
  const template = template_named(value);
  if (template !== null) return template_grants(template);
  const texts = typeof value === "string" ? [value] : Array.isArray(value) ? value : null;
  if (texts === null) return null;
  const grants = texts.map((text) => (typeof text === "string" ? parse_grant(text) : null));
  return grants.every((grant) => grant !== null) ? (grants as Grant[]) : null;
}

// The section as the file has it, or null when the file has none, each entry that cannot be read said in the log.
export function read_declared_sync(section: unknown, report: DeclaredSyncReport = {}): DeclaredSync | null {
  const error = report.error ?? (() => {});
  if (section === undefined || section === null) return null;
  if (typeof section !== "object" || Array.isArray(section)) {
    error("sync must be a mapping of devices and follow; no device is trusted until it is one");
    return { devices: new Map(), unreadable: [], follow: [] };
  }
  const fields = section as Record<string, unknown>;
  const devices = new Map<string, Grant[]>();
  const unreadable: string[] = [];
  const written = fields.devices ?? {};
  if (typeof written !== "object" || written === null || Array.isArray(written)) error("sync.devices must map each device id to its access; no device is trusted until it does");
  else {
    for (const [key, value] of Object.entries(written)) {
      const id = read_device_id(key);
      if (id === null) {
        error(`sync.devices names ${JSON.stringify(key)}, which is not a device id; skipping it`);
        continue;
      }
      const grants = declared_access(value);
      if (grants === null) {
        error(`sync.devices gives ${id} ${JSON.stringify(value)}; write no_access, view_only, execute_only, standard, full_access or grants such as ["commands.media:use"]; it is left as it is`);
        unreadable.push(id);
        continue;
      }
      devices.set(id, grants);
    }
  }
  const follow: string[] = [];
  const follows = fields.follow ?? [];
  if (!Array.isArray(follows)) error("sync.follow must be a list of device ids; nothing is followed until it is");
  else {
    for (const value of follows) {
      const id = read_device_id(value);
      if (id === null) error(`sync.follow names ${JSON.stringify(value)}, which is not a device id; skipping it`);
      else if (!follow.includes(id)) follow.push(id);
    }
  }
  for (const id of follow) if (!devices.has(id)) report.warn?.(`sync.follow names ${id}, which sync.devices does not; it cannot link with this device, so it is followed only once it is linked another way`);
  return { devices, unreadable, follow };
}

// Whether the section lets the device link with this one: it is named with access above No access.
export function trusts_device(declared: DeclaredSync | null, device: string): boolean {
  return declared?.devices.get(device)?.some((grant) => grant.level !== "none") === true;
}

// ── Applying it ──────────────────────────────────────────────────────────────

// Gives each device named its access, removes each device named before and no longer, and follows what the file says.
export function apply_declared_sync(database: SqlDatabase, declared: DeclaredSync | null, before: DeclaredSyncRecord, remove_device: (device: string) => void, report: DeclaredSyncReport = {}): DeclaredSyncRecord {
  if (!has_permission_tables(database)) return before;
  const me = this_device(database);
  const named = new Set<string>();
  for (const [device, grants] of declared?.devices ?? []) {
    if (device === me) {
      report.warn?.(`sync.devices names this device itself (${device}); skipping it`);
      continue;
    }
    set_declared_grants(database, device, grants);
    named.add(device);
  }
  for (const device of declared?.unreadable ?? []) named.add(device);

  // With a sync section the follows are exactly the file's; without one, only the follows it made before end.
  const wanted = (declared?.follow ?? []).filter((device) => device !== me);
  const current = followed_devices(database);
  const ending = declared ? current.filter((device) => !wanted.includes(device)) : before.follows.filter((device) => current.includes(device));
  for (const device of ending) unfollow_device(database, device);
  for (const device of wanted) {
    if (current.includes(device)) continue;
    try {
      follow_device(database, device);
    } catch (problem) {
      report.error?.(`sync.follow: ${device}: ${(problem as Error).message}`);
    }
  }

  for (const device of before.devices) {
    if (named.has(device) || device === me) continue;
    release_declared_holder(database, device);
    forget_holder(database, device);
    remove_device(device);
  }
  return { devices: [...named].sort(), follows: declared ? wanted : [] };
}
