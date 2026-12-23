// Secrets kept out of ordinary sync: the secret cells a peer may have, sealed to it with sync_seal's box and carried
// beside an exchange, so only the two devices can read them and each knows the other wrote them. See docs/permissions.md.

// ── Imports ──────────────────────────────────────────────────────────────────

import { is_change_list, type SyncChange } from "./sync_protocol.ts";
import { from_base64, open_sealed, seal, to_base64 } from "./sync_seal.ts";

// ── Sealing ──────────────────────────────────────────────────────────────────

// This device's id and secret key, and the other device's id and public key.
export interface SecretEnds {
  me: string;
  secret_key: string;
  other: string;
  other_key: string;
}

// The secret cells sealed from this device to the other, naming both, so a third device can neither read nor pass them off.
export function seal_secrets(changes: SyncChange[], ends: SecretEnds): string {
  return to_base64(seal({ kind: "secrets", from: ends.me, to: ends.other, changes }, undefined, ends.other_key, ends.secret_key).body);
}

// The secret cells the other device sealed to this one; null when the seal does not open as its, or names other devices.
export function open_secrets(text: string, ends: SecretEnds): SyncChange[] | null {
  let body: Uint8Array;
  try {
    body = from_base64(text);
  } catch {
    return null;
  }
  const json = open_sealed(body, ends.other_key, ends.secret_key)?.json as { kind?: unknown; from?: unknown; to?: unknown; changes?: unknown } | undefined;
  if (!json || json.kind !== "secrets" || json.from !== ends.other || json.to !== ends.me || !is_change_list(json.changes)) return null;
  return json.changes;
}
