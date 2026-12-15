// The https certificate a daemon serves its web UI with when the user gave none: made once, self-signed, on
// @peculiar/x509 with Node's Web Crypto, and kept beside the data, so a browser or the phone app trusts it on first use
// by its fingerprint, which Daemon settings shows. Every web UI is served over https, never plain http.

// ── Imports ──────────────────────────────────────────────────────────────────

// The certificate library needs the metadata polyfill loaded before it.
import "reflect-metadata";

import { X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { dirname } from "node:path";
import { webcrypto } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import type * as X509 from "@peculiar/x509";

// The certificate library from where js-libp2p's WebRTC transport finds it. Each copy of @peculiar/x509 registers its
// algorithms in one shared tsyringe container, so when an app's install keeps two copies (one under X-App, one under
// @libp2p/webrtc) a certificate is built with one copy's classes and written with the other's, and fails with "Cannot get
// schema for 'AlgorithmIdentifier'". Using the transport's copy keeps it to one. X-App's own copy when that fails.
let x509_module: Promise<typeof X509> | null = null;
function load_x509(): Promise<typeof X509> {
  x509_module ??= (async () => {
    try {
      const webrtc = createRequire(import.meta.url).resolve("@libp2p/webrtc");
      return (await import(pathToFileURL(createRequire(webrtc).resolve("@peculiar/x509")).href)) as typeof X509;
    } catch {
      return import("@peculiar/x509");
    }
  })();
  return x509_module;
}

// ── Certificate ──────────────────────────────────────────────────────────────

export interface WebUiCertificate {
  cert: string;
  key: string;
  // The SHA-256 fingerprint as colon-separated upper-case hex, the form the trust dialogs show.
  fingerprint: string;
}

const valid_years = 10;
const signing = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;

function pem_of(label: string, der: ArrayBuffer): string {
  const lines = Buffer.from(der).toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

// The names a browser on the network may use for this computer: its host name, localhost, and its addresses.
export function names_of_this_computer(): { dns: string[]; ip: string[] } {
  const host = hostname();
  const ip = Object.values(networkInterfaces()).flat().filter((each) => each !== undefined).map((each) => each.address.replace(/%.*$/, ""));
  return { dns: [...new Set([host, `${host}.local`, "localhost"])], ip: [...new Set(["127.0.0.1", "::1", ...ip])] };
}

// An EC P-256 certificate for ten years, covering the names and addresses given.
export async function make_web_ui_certificate(name: string, names = names_of_this_computer()): Promise<WebUiCertificate> {
  const crypto = webcrypto as unknown as typeof globalThis.crypto;
  const now = new Date();
  const until = new Date(now);
  until.setFullYear(until.getFullYear() + valid_years);
  const keys = await crypto.subtle.generateKey(signing, true, ["sign", "verify"]);
  const x509 = await load_x509();
  const alt: X509.JsonGeneralNames = [...names.dns.map((value) => ({ type: "dns" as const, value })), ...names.ip.map((value) => ({ type: "ip" as const, value }))];
  const made = await x509.X509CertificateGenerator.createSelfSigned(
    { name: [{ CN: [name] }], notBefore: now, notAfter: until, signingAlgorithm: signing, keys, extensions: [new x509.SubjectAlternativeNameExtension(alt)] },
    crypto,
  );
  const cert = made.toString("pem");
  return { cert, key: pem_of("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", keys.privateKey)), fingerprint: fingerprint_of_pem(cert) };
}

export function fingerprint_of_pem(pem: string): string {
  return new X509Certificate(pem).fingerprint256;
}

// The certificate kept in the two files, made the first time; only this computer's user may read the key.
export async function kept_web_ui_certificate(files: { cert: string; key: string }, name: string): Promise<WebUiCertificate> {
  if (existsSync(files.cert) && existsSync(files.key)) {
    const cert = readFileSync(files.cert, "utf8");
    return { cert, key: readFileSync(files.key, "utf8"), fingerprint: fingerprint_of_pem(cert) };
  }
  const made = await make_web_ui_certificate(name);
  mkdirSync(dirname(files.cert), { recursive: true });
  writeFileSync(files.cert, made.cert);
  writeFileSync(files.key, made.key, { mode: 0o600 });
  chmodSync(files.key, 0o600);
  return made;
}
