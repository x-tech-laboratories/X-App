// The self-signed https certificate a device answers other devices with, made on @peculiar/x509 with whatever Web
// Crypto the platform has: Node's on a desktop, the WebView's on a phone. Every device listens over https, even though
// each call is sealed between the two devices as well.

// ── Imports ──────────────────────────────────────────────────────────────────

// The certificate library needs the metadata polyfill loaded before it.
import "reflect-metadata";
import * as x509 from "@peculiar/x509";

// ── Certificate ──────────────────────────────────────────────────────────────

// Web Crypto as the platform has it, named so for builds that type it only as a value.
export type WebCrypto = typeof globalThis.crypto;

export interface DeviceCertificate {
  cert: string;
  // The private key as PKCS #8 PEM.
  key: string;
  // The SHA-256 fingerprint as colon-separated upper-case hex, the form the certificate dialog shows.
  fingerprint: string;
}

export interface DeviceCertificateNames {
  dns: readonly string[];
  ip: readonly string[];
}

const valid_years = 10;

const signing = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;

function base64_of(der: ArrayBuffer): string {
  let text = "";
  for (const byte of new Uint8Array(der)) text += String.fromCharCode(byte);
  return btoa(text);
}

export function pem_of(label: string, der: ArrayBuffer): string {
  const lines = base64_of(der).match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

export async function fingerprint_of_der(crypto: WebCrypto, der: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", der));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(":");
}

// An EC P-256 certificate for ten years, covering the names and addresses given.
export async function make_device_certificate(crypto: WebCrypto, name: string, names: DeviceCertificateNames): Promise<DeviceCertificate> {
  const now = new Date();
  const until = new Date(now);
  until.setFullYear(until.getFullYear() + valid_years);
  const keys = await crypto.subtle.generateKey(signing, true, ["sign", "verify"]);
  const alt: x509.JsonGeneralNames = [...names.dns.map((value) => ({ type: "dns" as const, value })), ...names.ip.map((value) => ({ type: "ip" as const, value }))];
  const made = await x509.X509CertificateGenerator.createSelfSigned(
    { name: [{ CN: [name] }], notBefore: now, notAfter: until, signingAlgorithm: signing, keys, extensions: [new x509.SubjectAlternativeNameExtension(alt)] },
    crypto,
  );
  return { cert: made.toString("pem"), key: pem_of("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", keys.privateKey)), fingerprint: await fingerprint_of_der(crypto, made.rawData) };
}
