import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { register_synced_files } from "../src/server/synced_file_route.ts";
import { bytes_to_base64 } from "../src/app/web/hosts.ts";
import { hash_bytes, type SyncFileStore } from "../src/sync_files.ts";

function memory_store(): SyncFileStore {
  const map = new Map<string, Uint8Array>();
  return {
    has: async (name) => map.has(name),
    read: async (name) => map.get(name),
    write: async (name, bytes) => {
      map.set(name, new Uint8Array(bytes));
    },
  };
}

describe("synced_file_route", () => {
  it("stores base64 bytes on POST /files and serves them back on GET /files/:name", async () => {
    const store = memory_store();
    const api = Fastify();
    register_synced_files(api, store);

    const payload = new Uint8Array([1, 2, 3, 4, 5, 255]);
    const expected = await hash_bytes(payload);

    const post = await api.inject({
      method: "POST",
      url: "/files",
      payload: { base64: bytes_to_base64(payload) },
    });
    expect(post.statusCode).toBe(200);
    expect(post.json()).toEqual({ name: expected });

    const get = await api.inject({ method: "GET", url: `/files/${expected}` });
    expect(get.statusCode).toBe(200);
    expect(new Uint8Array(get.rawPayload)).toEqual(payload);

    const missing = await api.inject({ method: "POST", url: "/files", payload: {} });
    expect(missing.statusCode).toBe(400);

    await api.close();
  });
});
