// A table of calls served over HTTP, as a desktop app's daemon and a web server both answer them: POST <path>/<method>
// with the arguments as a JSON list, or by name as a JSON object for a call whose argument names it is given, every
// answer sent as JSON, and the other pages told after any call that changes data.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { FastifyInstance, FastifyRequest } from "fastify";

import { positional_args, type NamedParams } from "../api_spec.ts";
import { default_client_id_header } from "./events.ts";
import { send_text } from "./replies.ts";

// ── Options ──────────────────────────────────────────────────────────────────

export interface CallTableOptions {
  // Whether a call only reads, so it announces nothing and is not cached by a browser.
  is_read_only: (method: string) => boolean;
  // Runs after a call that changes data, with the client id of the page that made it, or "" for none.
  on_change?: (client_id: string, method: string, request: FastifyRequest) => void;
  // The header a page sends its client id in; X-App's event stream's unless set.
  client_id_header?: string;
  // The largest body taken, such as for an import arriving as one call's argument; Fastify's own unless set.
  body_limit?: number;
  // Each call's argument names in order, such as the app's `api_spec`, so a call also takes its arguments by name as
  // a JSON object; a call missing here takes only a list, and none does unless set.
  params?: Partial<Record<string, NamedParams>>;
  // Why a call is refused to this caller, such as one only the user at the page may make; taken unless it says.
  refusal?: (method: string, request: FastifyRequest) => string | null;
}

// ── Route ────────────────────────────────────────────────────────────────────

// A name that is not the table's own, such as toString, is refused like any other missing call.
export function register_call_table(api: FastifyInstance, path: string, methods: object, options: CallTableOptions): void {
  const header = options.client_id_header ?? default_client_id_header;
  const route_options = options.body_limit === undefined ? {} : { bodyLimit: options.body_limit };
  api.post<{ Params: { method: string } }>(`${path}/:method`, route_options, async (request, reply) => {
    const { method } = request.params;
    if (!Object.hasOwn(methods, method)) return send_text(reply, 404, `no call named ${method}`);
    const refused = options.refusal?.(method, request) ?? null;
    if (refused !== null) return send_text(reply, 403, refused);
    const body: unknown = request.body ?? [];
    const spec = options.params && Object.hasOwn(options.params, method) ? options.params[method] : undefined;
    let args: unknown[];
    if (Array.isArray(body)) args = body;
    else if (spec && typeof body === "object" && body !== null) {
      try {
        args = positional_args(spec, body as Record<string, unknown>);
      } catch (error) {
        return send_text(reply, 400, (error as Error).message);
      }
    } else return send_text(reply, 400, spec ? "send the arguments as a JSON list or object" : "send the arguments as a JSON list");

    const result: unknown = await (methods as Record<string, (...args: unknown[]) => unknown>)[method]!(...args);
    const is_read_only = options.is_read_only(method);
    if (!is_read_only) options.on_change?.(String(request.headers[header] ?? ""), method, request);

    if (result === undefined) return reply.code(204).send();
    if (is_read_only) reply.header("cache-control", "no-store");
    // Fastify would send a string as bare text, which the caller could not tell from JSON.
    return reply.type("application/json").send(JSON.stringify(result));
  });
}
