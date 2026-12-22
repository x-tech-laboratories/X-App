// An app's synced files, such as covers or photos, served and stored by content hash on both the web server and the desktop daemon.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { FastifyInstance } from "fastify";

import { is_file_name, put_file, type SyncFileStore } from "../sync_files.ts";
import { send_text } from "./replies.ts";

// Allows a 10 MB binary file encoded as base64 in JSON (~13.3 MB).
export const max_synced_file_bytes = 10 * 1024 * 1024;
const synced_file_body_limit = 16 * 1024 * 1024;

// ── Route ────────────────────────────────────────────────────────────────────

// GET <prefix>/files/<name> reads a kept file; POST <prefix>/files stores base64 bytes and returns its hash name.
export function register_synced_files(api: FastifyInstance, store: SyncFileStore): void {
  api.get<{ Params: { name: string } }>("/files/:name", async (request, reply) => {
    const { name } = request.params;
    const bytes = is_file_name(name) ? await store.read(name) : undefined;
    if (!bytes) return send_text(reply, 404, "no such file");
    return reply.header("cache-control", "private, max-age=31536000, immutable").type("application/octet-stream").send(Buffer.from(bytes));
  });

  api.post<{ Body: { base64?: unknown } }>("/files", { bodyLimit: synced_file_body_limit }, async (request, reply) => {
    const base64 = request.body?.base64;
    if (typeof base64 !== "string" || base64.length === 0) return send_text(reply, 400, "file bytes are missing");
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length === 0 || bytes.length > max_synced_file_bytes) return send_text(reply, 413, "file is too large");
    const name = await put_file(store, bytes);
    return reply.send({ name });
  });
}
