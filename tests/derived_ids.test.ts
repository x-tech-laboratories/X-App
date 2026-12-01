// Derived ids: the same parts give the same id on every run, different kinds and splits give different ones, and each
// is a UUID that sits beside random ones.

import { describe, expect, it } from "vitest";

import { derived_id } from "../src/derived_ids.ts";

describe("derived ids", () => {
  it("gives the same id for the same kind and parts, as every device works it out", () => {
    expect(derived_id("value", 3, "Jazz")).toBe(derived_id("value", 3, "Jazz"));
    expect(derived_id("value", 3, "Jazz")).toBe(derived_id("value", "3", "Jazz"));
  });

  it("tells kinds, values and splits apart", () => {
    const ids = [derived_id("value", 3, "Jazz"), derived_id("album", 3, "Jazz"), derived_id("value", 3, "jazz"), derived_id("value", "ab", "c"), derived_id("value", "a", "bc"), derived_id("value", "abc")];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("hashes text as UTF-8, as TextEncoder writes it", async () => {
    const nacl = (await import("tweetnacl")).default;
    const text = `4:song${"é€🎵".length}:é€🎵`;
    const expected = Array.from(nacl.hash(new TextEncoder().encode(text)).slice(0, 4), (byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(derived_id("song", "é€🎵").slice(0, 8)).toBe(expected);
  });

  it("is a version 8 UUID", () => {
    expect(derived_id("media", "/music/a.flac", 0)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("stays the same from one release to the next", () => {
    expect(derived_id("value", 3, "Jazz")).toMatchInlineSnapshot(`"4291da2d-d997-88c8-852a-7387bd008291"`);
  });
});
