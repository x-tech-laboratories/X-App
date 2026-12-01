// Files sent with ranges: the whole file, one range, the last bytes, HEAD, a range past the end, and a missing file.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { media_type, requested_range, send_file_ranges } from "../src/server/file_ranges.ts";

let folder: string;
let server: FastifyInstance;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "x-app-ranges-"));
  writeFileSync(join(folder, "song.flac"), "0123456789");
  writeFileSync(join(folder, "empty.mp3"), "");
  server = Fastify();
  server.route({ method: ["GET", "HEAD"], url: "/files/:name", handler: (request, reply) => send_file_ranges(request, reply, join(folder, (request.params as { name: string }).name)) });
});

afterEach(async () => {
  await server.close();
  rmSync(folder, { recursive: true, force: true });
});

describe("ranges asked for", () => {
  it("reads a whole range, an open end and the last bytes, clipped to the file", () => {
    expect(requested_range("bytes=2-5", 10)).toEqual({ start: 2, end: 5 });
    expect(requested_range("bytes=7-", 10)).toEqual({ start: 7, end: 9 });
    expect(requested_range("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(requested_range("bytes=-30", 10)).toEqual({ start: 0, end: 9 });
    expect(requested_range("bytes=8-99", 10)).toEqual({ start: 8, end: 9 });
  });

  it("gives the whole file for no range or several, and refuses one past the end", () => {
    expect(requested_range(undefined, 10)).toBeNull();
    expect(requested_range("bytes=0-1,4-5", 10)).toBeNull();
    expect(requested_range("bytes=-", 10)).toBeNull();
    expect(requested_range("bytes=10-", 10)).toBe("unsatisfiable");
    expect(requested_range("bytes=5-2", 10)).toBe("unsatisfiable");
    expect(requested_range("bytes=-0", 10)).toBe("unsatisfiable");
  });

  it("names audio and video by extension", () => {
    expect(["a.FLAC", "a.mp3", "a.opus", "a.m4a", "a.bin"].map(media_type)).toEqual(["audio/flac", "audio/mpeg", "audio/ogg", "audio/mp4", "application/octet-stream"]);
  });
});

describe("sending a file", () => {
  it("sends the whole file, saying ranges are taken", async () => {
    const reply = await server.inject({ url: "/files/song.flac" });
    expect(reply.statusCode).toBe(200);
    expect(reply.body).toBe("0123456789");
    expect(reply.headers).toMatchObject({ "accept-ranges": "bytes", "content-type": "audio/flac", "content-length": "10" });
  });

  it("sends the range asked for with 206", async () => {
    const reply = await server.inject({ url: "/files/song.flac", headers: { range: "bytes=2-5" } });
    expect(reply.statusCode).toBe(206);
    expect(reply.body).toBe("2345");
    expect(reply.headers).toMatchObject({ "content-range": "bytes 2-5/10", "content-length": "4" });
  });

  it("answers HEAD with the size alone, an empty file with nothing, and a range past the end with 416", async () => {
    const head = await server.inject({ method: "HEAD", url: "/files/song.flac" });
    expect(head.statusCode).toBe(200);
    expect(head.headers["content-length"]).toBe("10");
    expect(head.body).toBe("");
    const empty = await server.inject({ url: "/files/empty.mp3" });
    expect(empty.statusCode).toBe(200);
    expect(empty.body).toBe("");
    const past = await server.inject({ url: "/files/song.flac", headers: { range: "bytes=10-" } });
    expect(past.statusCode).toBe(416);
    expect(past.headers["content-range"]).toBe("bytes */10");
  });

  it("answers 404 for a file that is not there", async () => {
    expect((await server.inject({ url: "/files/gone.flac" })).statusCode).toBe(404);
  });
});
