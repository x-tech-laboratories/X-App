// A file on the server's disk sent with HTTP ranges, so an <audio> or <video> element can start anywhere in it and seek
// without fetching the whole file first: `send_file_ranges` answers one range of bytes with 206, the whole file with 200,
// HEAD with the size alone, and a range past the end with 416. The route decides which file a request may have; this
// only sends it.

// ── Imports ──────────────────────────────────────────────────────────────────

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";

import type { FastifyReply, FastifyRequest } from "fastify";

// ── Types of media ───────────────────────────────────────────────────────────

const media_types: Readonly<Record<string, string>> = {
  ".aac": "audio/aac",
  ".aif": "audio/aiff",
  ".aiff": "audio/aiff",
  ".alac": "audio/mp4",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".m4b": "audio/mp4",
  ".mka": "audio/x-matroska",
  ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".oga": "audio/ogg",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".wav": "audio/wav",
  ".weba": "audio/webm",
  ".webm": "video/webm",
  ".wv": "audio/x-wavpack",
};

// The media type a file's extension names, or a plain stream of bytes for one it does not.
export function media_type(path: string): string {
  return media_types[extname(path).toLowerCase()] ?? "application/octet-stream";
}

// ── Ranges ───────────────────────────────────────────────────────────────────

// The one range a Range header asks for in a file of the size given: a whole range, an open end, or the last bytes;
// null for no header or one asking for several ranges, which then gets the whole file, and "unsatisfiable" for a
// range past the end.
export function requested_range(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!match) return null;
  const [, first, last] = match;
  if (first === "" && last === "") return null;
  if (first === "") {
    const length = Number(last);
    if (length === 0) return "unsatisfiable";
    return { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(first);
  if (start >= size) return "unsatisfiable";
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return end < start ? "unsatisfiable" : { start, end };
}

export interface SendFileOptions {
  // The answer's media type; named by the file's extension unless set.
  type?: string;
  // How long a browser may keep it; "private, max-age=3600" unless set.
  cache_control?: string;
}

// Sends the file at path, or the range of it the request asks for; a missing file is a 404.
export async function send_file_ranges(request: FastifyRequest, reply: FastifyReply, path: string, options: SendFileOptions = {}): Promise<FastifyReply> {
  let size: number;
  try {
    const found = await stat(path);
    if (!found.isFile()) throw new Error("not a file");
    size = found.size;
  } catch {
    return reply.code(404).type("text/plain").send("That file is not on the server.");
  }
  reply.header("accept-ranges", "bytes").header("cache-control", options.cache_control ?? "private, max-age=3600").type(options.type ?? media_type(path));
  const range = requested_range(request.headers.range, size);
  if (range === "unsatisfiable") return reply.code(416).header("content-range", `bytes */${size}`).send();
  const { start, end } = range ?? { start: 0, end: size - 1 };
  if (range) reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`);
  reply.header("content-length", String(size === 0 ? 0 : end - start + 1));
  if (request.method === "HEAD" || size === 0) return reply.send();
  return reply.send(createReadStream(path, { start, end }));
}
