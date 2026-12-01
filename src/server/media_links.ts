// Links to a server's media that carry their own sign-in, for an <audio> or <video> element, which cannot send a token:
// a signed-in page asks for a link to one path, such as /api/stream/<id>, and the link lets a GET of that path alone
// in as that user, read-only, until it runs out. Each link is an HMAC over the path, the user and the moment it ends,
// keyed by a secret the server makes as it starts, so a restart ends every link.

// ── Imports ──────────────────────────────────────────────────────────────────

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// ── Links ────────────────────────────────────────────────────────────────────

export interface MediaLinks {
  // The paths links are made for, such as "/api/stream/".
  readonly prefixes: readonly string[];
  // Whether a link may be made for the path: under a prefix, with no query and no step up.
  allows: (path: string) => boolean;
  // The link's query value for the path and user, ending lifetime_seconds from now.
  sign: (path: string, user: string, now?: number) => string;
  // The user a link was made for, or null for one that is forged, for another path or out of date.
  check: (path: string, link: string, now?: number) => string | null;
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
  const signature = (path: string, user: string, ends: number) => createHmac("sha256", secret).update(`${ends}\n${user}\n${path}`).digest();
  const allows = (path: string) => options.prefixes.some((prefix) => path.startsWith(prefix) && path.length > prefix.length) && !/[?#]/.test(path) && !path.split("/").includes("..");
  return {
    prefixes: options.prefixes,
    allows,
    sign: (path, user, now = Date.now()) => {
      const ends = Math.floor(now / 1000) + lifetime;
      return `${ends}.${base64url(Buffer.from(user))}.${base64url(signature(path, user, ends))}`;
    },
    check: (path, link, now = Date.now()) => {
      if (!allows(path)) return null;
      const [ends_text, user_text, given] = link.split(".");
      const ends = Number(ends_text);
      if (!Number.isInteger(ends) || user_text === undefined || given === undefined || ends < Math.floor(now / 1000)) return null;
      const user = Buffer.from(user_text, "base64url").toString();
      const expected = signature(path, user, ends);
      const presented = Buffer.from(given, "base64url");
      return presented.length === expected.length && timingSafeEqual(presented, expected) ? user : null;
    },
  };
}
