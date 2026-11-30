// An app's synced files, such as covers, served by name, the same on the web server and on the desktop daemon.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { FastifyInstance } from "fastify";

import { is_file_name, type SyncFileStore } from "../sync_files.ts";
import { send_text } from "./replies.ts";

// ── Route ────────────────────────────────────────────────────────────────────

// GET <prefix>/files/<name>: a kept file by its name, which names its content, so it may be cached for good.
export function register_synced_files(api: FastifyInstance, store: SyncFileStore): void {
  api.get<{ Params: { name: string } }>("/files/:name", async (request, reply) => {
    const { name } = request.params;
    const bytes = is_file_name(name) ? await store.read(name) : undefined;
    if (!bytes) return send_text(reply, 404, "no such file");
    return reply.header("cache-control", "private, max-age=31536000, immutable").type("application/octet-stream").send(Buffer.from(bytes));
  });
}
