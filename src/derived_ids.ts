// Ids every device works out alike from what a row is, for rows two devices may make at once, such as a genre a scan
// meets on a laptop and on the server before they sync: both make the same id, so sync merges the two into one row
// instead of keeping two that clash on the row's natural key. An id is the first 128 bits of the SHA-512 of the kind and
// the parts, written as a UUID (version 8, the form for ids made some other way), so it sits beside random ids made by
// crypto.randomUUID() in the same column. No `node:` or DOM imports.

// ── Imports ──────────────────────────────────────────────────────────────────

import nacl from "tweetnacl";

// ── Ids ──────────────────────────────────────────────────────────────────────

const encoder = new TextEncoder();

// The id of a row of a kind, such as "genre", from its natural key's parts, such as the field and the value; the same
// parts always give the same id, and different kinds never share one.
export function derived_id(kind: string, ...parts: readonly (string | number)[]): string {
  // Each part's length goes in front of it, so ("ab", "c") and ("a", "bc") differ.
  const text = [kind, ...parts.map(String)].map((part) => `${part.length}:${part}`).join("");
  const bytes = nacl.hash(encoder.encode(text)).slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
