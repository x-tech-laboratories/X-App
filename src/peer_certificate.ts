// The https certificate a desktop daemon answers paired devices with: self-signed, made once on @peculiar/x509 and
// kept beside the database, so its fingerprint stays the same and a device that trusted it keeps reaching it. Only this user
// can read the file, since it holds the private key.

// ── Imports ──────────────────────────────────────────────────────────────────

import { webcrypto, X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

// The certificate library needs the metadata polyfill loaded before it.
import "reflect-metadata";
import * as x509 from "@peculiar/x509";

// ── Certificate ──────────────────────────────────────────────────────────────

export interface PeerCertificate {
  cert: string;
  key: string;
  // The SHA-256 fingerprint as colon-separated hex, the form the certificate dialog shows.
  fingerprint: string;
}

const valid_years = 10;

const signing = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;

// The names and addresses the certificate covers, so a device reaching one of them sees no wrong-name problem.
function alt_names(addresses: readonly string[]): x509.JsonGeneralNames {
  return [{ type: "dns", value: hostname() }, { type: "dns", value: `${hostname()}.local` }, { type: "dns", value: "localhost" }, ...addresses.map((ip) => ({ type: "ip" as const, value: ip }))];
}

function pem(label: string, der: ArrayBuffer): string {
  const lines = Buffer.from(der).toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

// An EC P-256 certificate for ten years, made with Node's own crypto.
export async function make_peer_certificate(name: string, addresses: readonly string[]): Promise<PeerCertificate> {
  const now = new Date();
  const until = new Date(now);
  until.setFullYear(until.getFullYear() + valid_years);
  const keys = (await webcrypto.subtle.generateKey(signing, true, ["sign", "verify"])) as webcrypto.CryptoKeyPair;
  const made = await x509.X509CertificateGenerator.createSelfSigned(
    {
      name: [{ CN: [name] }],
      notBefore: now,
      notAfter: until,
      signingAlgorithm: signing,
      // Node's and the DOM's key types differ in name only.
      keys: keys as never,
      extensions: [new x509.SubjectAlternativeNameExtension(alt_names(addresses))],
    },
    webcrypto as never,
  );
  const cert = made.toString("pem");
  return { cert, key: pem("PRIVATE KEY", await webcrypto.subtle.exportKey("pkcs8", keys.privateKey)), fingerprint: new X509Certificate(cert).fingerprint256 };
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
