// The cryptography of linking a new device, as verifying a session in Element works: the new device commits to a
// one-time key before it sees the linked device's, both derive a shared secret from the two one-time keys, both show
// the same short code made from that secret and both devices' keys, and once the user has compared the codes and
// pressed Accept on both, each proves it to the other with a MAC keyed by the secret. Whatever devices pass the messages
// on cannot fake a match: the commitment leaves them one guess at a 42-bit code. Built on tweetnacl alone (X25519 and
// SHA-512), so it runs on Node and in a phone's page.

// ── Imports ──────────────────────────────────────────────────────────────────

import nacl from "tweetnacl";

import { from_base64, to_base64 } from "./sync_seal.ts";

// ── Bytes ────────────────────────────────────────────────────────────────────

const encoder = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

// Each part with its length in front, so no two different lists of parts hash alike.
function framed(...parts: (string | Uint8Array)[]): Uint8Array {
  return concat(...parts.flatMap((part) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, bytes.length);
    return [length, bytes];
  }));
}

function equal_bytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let at = 0; at < a.length; at++) difference |= a[at]! ^ b[at]!;
  return difference === 0;
}

// HMAC-SHA512 (RFC 2104) on tweetnacl's SHA-512.
export function hmac_sha512(key: Uint8Array, message: Uint8Array): Uint8Array {
  const block = 128;
  const short_key = key.length > block ? nacl.hash(key) : key;
  const padded = new Uint8Array(block);
  padded.set(short_key);
  const inner = padded.map((byte) => byte ^ 0x36);
  const outer = padded.map((byte) => byte ^ 0x5c);
  return nacl.hash(concat(outer, nacl.hash(concat(inner, message))));
}

// ── One-time keys ────────────────────────────────────────────────────────────

export interface OneTimeKey {
  public_key: string;
  secret_key: string;
}

export function one_time_key(): OneTimeKey {
  const keys = nacl.box.keyPair();
  return { public_key: to_base64(keys.publicKey), secret_key: to_base64(keys.secretKey) };
}

// What the new device sends first: a hash binding its one-time key to the request and its device key.
export function commitment_of(request: string, device_key: string, one_time_public: string): string {
  return to_base64(nacl.hash(framed("x-sync link commitment", request, device_key, one_time_public)));
}

export function matches_commitment(commitment: string, request: string, device_key: string, one_time_public: string): boolean {
  return equal_bytes(from_base64(commitment), from_base64(commitment_of(request, device_key, one_time_public)));
}

// ── Codes and proofs ─────────────────────────────────────────────────────────

// What both sides know once the keys are exchanged: who the new device and the linked device are, and both one-time keys.
export interface LinkTranscript {
  request: string;
  new_device_key: string;
  new_one_time: string;
  linked_device_key: string;
  linked_one_time: string;
}

// The secret only the two devices know, bound to everything they exchanged; null when the other key is unusable.
export function link_secret(transcript: LinkTranscript, my_one_time_secret: string, their_one_time_public: string): Uint8Array | null {
  const their = from_base64(their_one_time_public);
  if (their.length !== nacl.box.publicKeyLength) return null;
  const shared = nacl.scalarMult(from_base64(my_one_time_secret), their);
  if (shared.every((byte) => byte === 0)) return null;
  return nacl.hash(framed("x-sync link secret", shared, transcript.request, transcript.new_device_key, transcript.new_one_time, transcript.linked_device_key, transcript.linked_one_time));
}

// Seven emoji from 42 bits of the secret, each one of 64 that are told apart at a glance.
export const link_emoji = [
  "🐶", "🐱", "🦁", "🐎", "🦄", "🐷", "🐘", "🐰", "🐼", "🐓", "🐧", "🐢", "🐟", "🐙", "🦋", "🌷",
  "🌳", "🌵", "🍄", "🌏", "🌙", "☁️", "🔥", "🍌", "🍎", "🍓", "🌽", "🍕", "🎂", "❤️", "😀", "🤖",
  "🎩", "👓", "🔧", "🎅", "👍", "☂️", "⌛", "⏰", "🎁", "💡", "📕", "✏️", "📎", "✂️", "🔒", "🔑",
  "🔨", "☎️", "🏁", "🚂", "🚲", "✈️", "🚀", "🏆", "⚽", "🎸", "🎺", "🔔", "⚓", "🎧", "📁", "📌",
] as const;

export interface LinkCode {
  emoji: string[];
  // Three numbers from 1000 to 9191, for those who would rather read digits.
  numbers: number[];
}

export function link_code(secret: Uint8Array): LinkCode {
  const bits = nacl.hash(concat(encoder.encode("x-sync link code"), secret));
  let value = 0n;
  for (const byte of bits.subarray(0, 6)) value = (value << 8n) | BigInt(byte);
  const emoji = Array.from({ length: 7 }, (_, at) => link_emoji[Number((value >> BigInt(42 - 6 * (at + 1))) & 63n)]!);
  const numbers = Array.from({ length: 3 }, (_, at) => Number((value >> BigInt(48 - 13 * (at + 1))) & 8191n) + 1000);
  return { emoji, numbers };
}

// What a device sends once the user pressed Accept on it: proof it holds the secret, over its own key and whatever it
// vouches for, such as the group's device list the linked device sends along.
export function accept_proof(secret: Uint8Array, role: "new" | "linked", device_key: string, vouched = ""): string {
  return to_base64(hmac_sha512(secret, framed("x-sync link accept", role, device_key, vouched)));
}

export function checks_proof(proof: string, secret: Uint8Array, role: "new" | "linked", device_key: string, vouched = ""): boolean {
  try {
    return equal_bytes(from_base64(proof), from_base64(accept_proof(secret, role, device_key, vouched)));
  } catch {
    return false;
  }
}
