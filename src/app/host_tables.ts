// The app's host tables as a host serves them: each call posted under its table's path, answered by what the app's
// services handed in once they started, the network and MCP reaching only the tables and calls they may, and the
// tools MCP offers being the data calls and those tables together.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { FastifyInstance, FastifyRequest } from "fastify";

import { positional_args, type ApiSpec, type NamedParams } from "../api_spec.ts";
import type { EventStream } from "../server/events.ts";
import { route_tools, type RouteToolSpec } from "../server/mcp.ts";
import { send_text } from "../server/replies.ts";
import { with_viewer } from "../server/viewer_scope.ts";
import type { SqlDatabase } from "../sql.ts";
import { route_of, type App, type HostKind, type HostTable } from "./define.ts";
import type { HostAbilities } from "./protocol.ts";
import type { HostServices } from "./services.ts";

// ── Reaching ─────────────────────────────────────────────────────────────────

export interface HostReach {
  kind: HostKind;
  // True on the web server and a daemon other devices connect to; false on the daemon's own socket.
  from_network: boolean;
  // Whether the request comes from someone holding the top role; always true on the socket.
  is_admin: (request: FastifyRequest) => boolean;
  // Whether the one asking holds the role given or a more able one; always true on the socket.
  has_role: (request: FastifyRequest, role: string) => boolean;
}

// Why the one asking may not make a call of a table's that needs a role of its own, or null when they may.
function role_refusal(table: HostTable, reach: HostReach, method: string, request: FastifyRequest | undefined): string | null {
  const role = table.needs?.(method);
  if (!role || !request || reach.has_role(request, role)) return null;
  return `${method} needs the ${role} role.`;
}

// Runs a route table's call as its route, inside the server, as the one asking, so their sign-in and the route's own
// rules decide as they would for the page's request.
function run_route(table: HostTable, method: string, args: unknown[], request: FastifyRequest): Promise<unknown> {
  return route_tools(request.server, table.api as unknown as Record<string, RouteToolSpec>).call(method, args, request) as Promise<unknown>;
}

// The tables the one asking may reach on this host, as the page reads them to know what it can offer.
export function host_abilities(app: App, reach: HostReach, request: FastifyRequest): HostAbilities {
  const admin = reach.is_admin(request);
  const tables = app.tables_on(reach.kind, reach.from_network).filter((name) => admin || !reach.from_network || app.host_tables[name]!.network === "any");
  return { admin, tables };
}

// What answers a table's calls for this caller, or null before the services handed it in.
function served_methods(services: () => HostServices, name: string, from_elsewhere: boolean): Record<string, (...args: unknown[]) => unknown> | null {
  const served = services().tables?.[name];
  if (!served) return null;
  return (from_elsewhere ? (served.elsewhere ?? served.methods) : served.methods) as Record<string, (...args: unknown[]) => unknown>;
}

// ── Routes ───────────────────────────────────────────────────────────────────

// Every host table this host answers, as POST <api>/<table>/<call> with the arguments as a JSON list or by name; an
// admin's table refuses anyone else on the network, and a change is announced to every page but the one that made it.
export function register_host_tables(api: FastifyInstance, app: App, reach: HostReach, services: () => HostServices, changes: EventStream): void {
  api.post("/host/get_host_abilities", async (request, reply) => reply.type("application/json").header("cache-control", "no-store").send(JSON.stringify(host_abilities(app, reach, request))));

  for (const name of app.tables_on(reach.kind, reach.from_network)) {
    const table = app.host_tables[name]!;
    const params = table.api as Partial<Record<string, NamedParams>>;
    api.post<{ Params: { method: string } }>(`/${name}/:method`, async (request, reply) => {
      const { method } = request.params;
      if (!Object.hasOwn(table.api, method)) return send_text(reply, 404, `no call named ${method}`);
      if (reach.from_network && table.network !== "any" && !reach.is_admin(request)) return send_text(reply, 403, `${method} needs an admin.`);
      const refusal = reach.from_network ? role_refusal(table, reach, method, request) : null;
      if (refusal) return send_text(reply, 403, refusal);
      const methods = route_of(table, method) ? null : served_methods(services, name, reach.from_network);
      if (!route_of(table, method) && (!methods || typeof methods[method] !== "function")) return send_text(reply, 503, `${app.name} is still starting; try ${method} again in a moment.`);
      const body: unknown = request.body ?? [];
      let args: unknown[];
      if (Array.isArray(body)) args = body;
      else if (typeof body === "object" && body !== null && params[method]) {
        try {
          args = positional_args(params[method]!, body as Record<string, unknown>);
        } catch (error) {
          return send_text(reply, 400, (error as Error).message);
        }
      } else return send_text(reply, 400, "send the arguments as a JSON list or object");
      let result: unknown;
      try {
        result = route_of(table, method) ? await run_route(table, method, args, request) : await with_viewer(request.viewer, () => methods![method]!(...args));
      } catch (error) {
        // A route's refusal comes back in its own words and status.
        if (route_of(table, method)) return send_text(reply, (error as { status?: number }).status ?? 500, (error as Error).message);
        throw error;
      }
      const read_only = app.is_read_only(method);
      if (!read_only) changes.announce_change(changes.client_id_of(request));
      if (result === undefined) return reply.code(204).send();
      if (read_only) reply.header("cache-control", "no-store");
      // Fastify would send a string as bare text, which the caller could not tell from JSON.
      return reply.type("application/json").send(JSON.stringify(result));
    });
  }
}

// ── MCP ──────────────────────────────────────────────────────────────────────

export interface McpTools {
  api: ApiSpec<Record<string, (...args: never[]) => unknown>>;
  // Runs one tool as a program; a host table's calls go as from elsewhere, an admin's only for an admin.
  call: (method: string, args: unknown[], request?: FastifyRequest) => Promise<unknown>;
}

// The data calls and the host tables this host answers, as one set of MCP tools.
export function mcp_tools(app: App, reach: HostReach, services: () => HostServices, database: () => SqlDatabase, announce: () => void): McpTools {
  const names = app.tables_on(reach.kind, true);
  const api = Object.assign({}, app.mcp.api, ...names.map((name) => app.host_tables[name]!.api)) as McpTools["api"];
  return {
    api,
    call: async (method, args, request) => {
      const name = names.find((each) => Object.hasOwn(app.host_tables[each]!.api, method));
      if (name === undefined) return app.mcp.call(database, announce, method, args);
      if (app.host_tables[name]!.network !== "any" && request && !reach.is_admin(request)) throw new Error(`${method} needs an admin's token`);
      const refusal = role_refusal(app.host_tables[name]!, reach, method, request);
      if (refusal) throw new Error(refusal);
      if (route_of(app.host_tables[name]!, method)) {
        if (!request) throw new Error(`${method} is answered only on the server.`);
        return run_route(app.host_tables[name]!, method, args, request);
      }
      const methods = served_methods(services, name, true);
      if (!methods || typeof methods[method] !== "function") throw new Error(`${app.name} is still starting; try ${method} again in a moment.`);
      const result = await with_viewer(request?.viewer, () => methods[method]!(...args));
      if (!app.is_read_only(method)) announce();
      return result;
    },
  };
}

// The path each call is posted under, for the OpenAPI document.
export function call_path_of(app: App, kind: HostKind): (method: string) => string {
  return (method) => {
    const name = app.table_of_call(method, kind);
    return name ? `/api/${name}/${method}` : `/api/call/${method}`;
  };
}
