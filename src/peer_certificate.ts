// The https certificate a desktop daemon answers paired devices with: self-signed, made once on @peculiar/x509 and
// kept beside the database, so its fingerprint stays the same and a device that trusted it keeps reaching it. Only this user
// can read the file, since it holds the private key.

// ── Imports ──────────────────────────────────────────────────────────────────

import { webcrypto, X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

import { make_device_certificate, type WebCrypto } from "./device_certificate.ts";

// ── Certificate ──────────────────────────────────────────────────────────────

export interface PeerCertificate {
  cert: string;
  key: string;
  // The SHA-256 fingerprint as colon-separated hex, the form the certificate dialog shows.
  fingerprint: string;
}

// An EC P-256 certificate for ten years, made with Node's own crypto, covering this computer's names and the addresses given.
export function make_peer_certificate(name: string, addresses: readonly string[]): Promise<PeerCertificate> {
  return make_device_certificate(webcrypto as unknown as WebCrypto, name, { dns: [hostname(), `${hostname()}.local`, "localhost"], ip: addresses });
}

// Reads the kept certificate, or makes and keeps one when there is none or the file is damaged.
export async function read_or_make_peer_certificate(file: string, name: string, addresses: readonly string[]): Promise<PeerCertificate> {
  try {
    if (existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Partial<PeerCertificate>;
      if (typeof saved.cert === "string" && typeof saved.key === "string") return { cert: saved.cert, key: saved.key, fingerprint: new X509Certificate(saved.cert).fingerprint256 };
    }
  } catch {
    // A damaged file is replaced by a new certificate below.
  }
  const made = await make_peer_certificate(name, addresses);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ cert: made.cert, key: made.key }, null, 2), { mode: 0o600 });
  chmodSync(file, 0o600);
  return made;
}
