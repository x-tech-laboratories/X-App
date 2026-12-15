// Links to a server's media that carry their own sign-in, for an <audio> or <video> element, which cannot send a token:
// a signed-in page asks for a link to one path, such as /api/stream/<id>, and the link lets a GET of that path alone
// in as the owner, read-only, until it runs out. Each link is an HMAC over the path and the moment it ends,
// keyed by a secret the server makes as it starts, so a restart ends every link.

// ── Imports ──────────────────────────────────────────────────────────────────

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// ── Links ────────────────────────────────────────────────────────────────────

export interface MediaLinks {
  // The paths links are made for, such as "/api/stream/".
  readonly prefixes: readonly string[];
  // Whether a link may be made for the path: under a prefix, with no query and no step up.
  allows: (path: string) => boolean;
  // The link's query value for the path, ending lifetime_seconds from now.
  sign: (path: string, now?: number) => string;
  // Whether a link was made for the path and still lasts; false for one that is forged, for another path or out of date.
  check: (path: string, link: string, now?: number) => boolean;
}

export interface MediaLinkOptions {
  prefixes: readonly string[];
  // How long a link lasts; twelve hours unless set, long enough for a long album paused for lunch.
  lifetime_seconds?: number;
  // A key for tests; a fresh random one unless set.
  secret?: Uint8Array;
}

const base64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

export function create_media_links(options: MediaLinkOptions): MediaLinks {
  const secret = options.secret ?? randomBytes(32);
  const lifetime = options.lifetime_seconds ?? 12 * 60 * 60;
  const signature = (path: string, ends: number) => createHmac("sha256", secret).update(`${ends}\n${path}`).digest();
  const allows = (path: string) => options.prefixes.some((prefix) => path.startsWith(prefix) && path.length > prefix.length) && !/[?#]/.test(path) && !path.split("/").includes("..");
  return {
    prefixes: options.prefixes,
    allows,
    sign: (path, now = Date.now()) => {
      const ends = Math.floor(now / 1000) + lifetime;
      return `${ends}.${base64url(signature(path, ends))}`;
    },
    check: (path, link, now = Date.now()) => {
      if (!allows(path)) return false;
      const [ends_text, given, extra] = link.split(".");
      const ends = Number(ends_text);
      if (!Number.isInteger(ends) || given === undefined || extra !== undefined || ends < Math.floor(now / 1000)) return false;
      const expected = signature(path, ends);
      const presented = Buffer.from(given, "base64url");
      return presented.length === expected.length && timingSafeEqual(presented, expected);
    },
  };
}
