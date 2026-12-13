import { describe, expect, it } from "vitest";

import { accept_proof, checks_proof, commitment_of, hmac_sha512, link_code, link_emoji, link_secret, matches_commitment, one_time_key, type LinkTranscript } from "../src/sync_link.ts";
import { create_identity } from "../src/sync_seal.ts";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("linking cryptography", () => {
  it("computes HMAC-SHA512 as RFC 4231 sets out", () => {
    // RFC 4231 test cases 1 and 6 (a key longer than the block).
    expect(hex(hmac_sha512(new Uint8Array(20).fill(0x0b), new TextEncoder().encode("Hi There")))).toBe(
      "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854",
    );
    expect(hex(hmac_sha512(new Uint8Array(131).fill(0xaa), new TextEncoder().encode("Test Using Larger Than Block-Size Key - Hash Key First")))).toBe(
      "80b24263c7c1a3ebb71493c1dd7be8b49b46d1f41b4aeec1121b013783f8f3526b56d037e05f2598bd0fd2215d6a1e5295e64f73f63f0aec8b915a985d786598",
    );
  });

  it("has 64 emoji, each different", () => {
    expect(new Set(link_emoji).size).toBe(64);
  });

  it("gives both devices the same code and accepts each other's proof, and catches a changed key", () => {
    const new_device = create_identity();
    const linked = create_identity();
    const new_once = one_time_key();
    const linked_once = one_time_key();
    const commitment = commitment_of("r1", new_device.public_key, new_once.public_key);
    expect(matches_commitment(commitment, "r1", new_device.public_key, new_once.public_key)).toBe(true);
    expect(matches_commitment(commitment, "r1", new_device.public_key, one_time_key().public_key)).toBe(false);

    const transcript: LinkTranscript = { request: "r1", new_device_key: new_device.public_key, new_one_time: new_once.public_key, linked_device_key: linked.public_key, linked_one_time: linked_once.public_key };
    const on_new = link_secret(transcript, new_once.secret_key, linked_once.public_key)!;
    const on_linked = link_secret(transcript, linked_once.secret_key, new_once.public_key)!;
    expect(hex(on_new)).toBe(hex(on_linked));
    const code = link_code(on_new);
    expect(code.emoji).toHaveLength(7);
    expect(code.numbers.every((number) => number >= 1000 && number <= 9191)).toBe(true);
    expect(link_code(on_linked)).toEqual(code);

    // A device in between that swapped the linked device's one-time key for its own gets another code.
    const intruder = one_time_key();
    const fooled = link_secret({ ...transcript, linked_one_time: intruder.public_key }, new_once.secret_key, intruder.public_key)!;
    expect(link_code(fooled)).not.toEqual(code);

    const proof = accept_proof(on_linked, "linked", linked.public_key, "roster");
    expect(checks_proof(proof, on_new, "linked", linked.public_key, "roster")).toBe(true);
    expect(checks_proof(proof, on_new, "linked", linked.public_key, "another roster")).toBe(false);
    expect(checks_proof(proof, on_new, "new", linked.public_key, "roster")).toBe(false);
    expect(checks_proof("not base64!", on_new, "linked", linked.public_key)).toBe(false);
    expect(link_secret(transcript, new_once.secret_key, "AAAA")).toBeNull();
  });
});
