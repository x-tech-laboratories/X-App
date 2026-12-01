// Media links on their own: made for one path and user, ending on time, and refused when forged or for another path.

import { describe, expect, it } from "vitest";

import { create_media_links } from "../src/server/media_links.ts";

const secret = new Uint8Array(32).fill(7);
const links = create_media_links({ prefixes: ["/api/stream/", "/api/art/"], lifetime_seconds: 60, secret });
const now = 1_800_000_000_000;

describe("media links", () => {
  it("names the user they were made for, on their own path, until they end", () => {
    const link = links.sign("/api/stream/m1", "vera", now);
    expect(links.check("/api/stream/m1", link, now)).toBe("vera");
    expect(links.check("/api/stream/m1", link, now + 60_000)).toBe("vera");
    expect(links.check("/api/stream/m1", link, now + 61_000)).toBeNull();
    expect(links.check("/api/stream/m2", link, now)).toBeNull();
  });

  it("refuses a link signed with another key, a changed user, or one that is not a link", () => {
    const other = create_media_links({ prefixes: ["/api/stream/"], secret: new Uint8Array(32).fill(8) });
    expect(links.check("/api/stream/m1", other.sign("/api/stream/m1", "vera", now), now)).toBeNull();
    const [ends, , signature] = links.sign("/api/stream/m1", "vera", now).split(".");
    expect(links.check("/api/stream/m1", `${ends}.${Buffer.from("root").toString("base64url")}.${signature}`, now)).toBeNull();
    for (const junk of ["", "x", "1.2", "a.b.c", `${ends}.dmVyYQ.short`]) expect(links.check("/api/stream/m1", junk, now)).toBeNull();
  });

  it("allows only paths under a prefix, with something after it, no query and no step up", () => {
    expect(links.allows("/api/art/c1")).toBe(true);
    expect(["/api/stream/", "/api/stream", "/api/things/m1", "/api/stream/m1?x", "/api/stream/../calls", "/api/stream/a#b"].map(links.allows)).toEqual([false, false, false, false, false, false]);
  });
});
