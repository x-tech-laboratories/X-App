// An app's calls as MCP tools on its own server, over the official SDK's streamable HTTP, so an AI client can read and
// change the app's data with the same sign-in as every other program.

// ── Imports ──────────────────────────────────────────────────────────────────

import { AsyncLocalStorage } from "node:async_hooks";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { McpServer, createMcpHandler, fromJsonSchema } from "@modelcontextprotocol/server";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { input_schema, page_only_calls, positional_args, type MethodSpec, type PageOnlyCalls, type RouteSpec } from "../api_spec.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface McpRouteOptions {
  // The server's name and version as the client sees them.
  name: string;
  version: string;
  // What the client's model reads first: what the app holds and how its values are written.
  instructions?: string;
  // Where the endpoint answers, under the plugin's prefix; "/mcp" unless set.
  path?: string;
  // Every call offered as a tool, by name.
  api: Record<string, MethodSpec>;
  // Marks a tool that only reads, so a client may run it without asking.
  is_read_only: (method: string) => boolean;
  // Runs one call with its arguments in order, for the request the call came in.
  call: (method: string, args: unknown[], request: FastifyRequest) => unknown;
  // The calls only the user at the app's own page may make, from `page_only_calls`: a marked call is not offered, and a
  // use the app's rule names is refused. The specs' own marks unless set.
  page_only?: PageOnlyCalls;
}

// A REST route offered as a tool.
export type RouteToolSpec = RouteSpec;

// The request each tool call arrives in, so the call can act as whoever sent it.
const current_request = new AsyncLocalStorage<FastifyRequest>();

// What a read-only token of server/account_sign_in may not run: any tool that changes data, except its scope's calls.
function refusal_for(request: FastifyRequest, method: string): string | null {
  const viewer = (request as { viewer?: { read_only?: boolean; scope?: { label: string; calls: readonly string[] } } | null }).viewer;
  if (viewer?.read_only !== true) return null;
  if (viewer.scope === undefined) return "This token can only read.";
  return viewer.scope.calls.includes(method) ? null : `This token is kept to ${viewer.scope.label}, which does not include ${method}.`;
}

// ── Tools ────────────────────────────────────────────────────────────────────

// A result as the text a model reads; a call that returns nothing says so.
function as_text(result: unknown): string {
  if (result === undefined) return "done";
  return typeof result === "string" ? result : JSON.stringify(result);
}

export function create_mcp_server(options: McpRouteOptions): McpServer {
  const server = new McpServer({ name: options.name, version: options.version }, options.instructions ? { instructions: options.instructions } : {});
  const page_only = options.page_only ?? page_only_calls(options.api);
  for (const [method, spec] of Object.entries(options.api)) {
    if (page_only.is_page_only(method)) continue;
    const read_only = options.is_read_only(method);
    const config = {
      description: spec.description,
      inputSchema: fromJsonSchema<Record<string, unknown>>(input_schema(spec)),
      annotations: { readOnlyHint: read_only, ...(!read_only && spec.destructive !== undefined ? { destructiveHint: spec.destructive } : {}) },
    };
    server.registerTool(method, config, async (named) => {
      try {
        const request = current_request.getStore()!;
        const refusal = config.annotations.readOnlyHint ? null : refusal_for(request, method);
        if (refusal !== null) throw new Error(refusal);
        const args = positional_args(spec, named ?? {});
        if (page_only.is_page_only_call(method, args)) throw new Error(page_only.refusal);
        const result = await options.call(method, args, request);
        return { content: [{ type: "text" as const, text: as_text(result) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
      }
    });
  }
  return server;
}

// ── Routes as tools ──────────────────────────────────────────────────────────

// Headers about the MCP request's own body and stream rather than about who sent it.
const transport_headers = new Set([
  "content-length", "content-type", "transfer-encoding", "connection", "accept", "accept-encoding",
  "mcp-session-id", "mcp-protocol-version", "last-event-id",
]);

// A query value as text: strings as they are, anything else as JSON.
function query_value(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

// The words a refusal gives, from its { error } or { message } or its plain text.
function refusal_of(answer: unknown, status: number): string {
  if (typeof answer === "object" && answer !== null) {
    const { error, message } = answer as { error?: unknown; message?: unknown };
    if (typeof error === "string") return error;
    if (typeof message === "string") return message;
  }
  return typeof answer === "string" && answer !== "" ? answer : `The server answered ${status}.`;
}

// A REST app's routes as tools: each runs its route inside the app as the caller, with the caller's own headers and
// address, so it is signed in and checked exactly as the page's request would be; a GET only reads.
export function route_tools(app: FastifyInstance, routes: Record<string, RouteToolSpec>): Pick<McpRouteOptions, "api" | "is_read_only" | "call"> {
  return {
    api: routes,
    is_read_only: (method) => routes[method]!.route.startsWith("GET "),
    call: async (method, args, request) => {
      const spec = routes[method]!;
      const [verb, template] = spec.route.split(" ") as [string, string];
      const rest = new Map(spec.params.map((param, index) => [param.name, args[index]]));
      const path = template.replace(/:(\w+)/g, (_match, name: string) => {
        const value = rest.get(name);
        rest.delete(name);
        return encodeURIComponent(query_value(value));
      });
      const given = [...rest].filter(([, value]) => value !== undefined);
      const in_query = verb === "GET" || verb === "DELETE";
      const query = in_query ? new URLSearchParams(given.map(([name, value]): [string, string] => [name, query_value(value)])).toString() : "";
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !transport_headers.has(name)));
      const answer = await app.inject({
        method: verb as "GET",
        url: query === "" ? path : `${path}?${query}`,
        headers,
        remoteAddress: request.ip,
        ...(!in_query && given.length > 0 ? { payload: Object.fromEntries(given) } : {}),
      });
      const is_json = String(answer.headers["content-type"] ?? "").includes("json") && answer.body !== "";
      const body: unknown = is_json ? JSON.parse(answer.body) : answer.body;
      // The refusal keeps the route's status, for a caller that passes it on.
      if (answer.statusCode >= 400) throw Object.assign(new Error(refusal_of(body, answer.statusCode)), { status: answer.statusCode });
      return body === "" ? undefined : body;
    },
  };
}

// ── Route ────────────────────────────────────────────────────────────────────

function to_web_request(request: FastifyRequest, body: string | undefined, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const url = new URL(request.url, `${request.protocol}://${request.host}`);
  return new Request(url, { method: request.method, headers, body: request.method === "GET" || request.method === "HEAD" ? undefined : body, signal });
}

async function send_web_response(reply: FastifyReply, response: Response): Promise<FastifyReply> {
  void reply.code(response.status);
  response.headers.forEach((value, name) => void reply.header(name, value));
  return reply.send(response.body ? Readable.fromWeb(response.body as NodeReadableStream) : null);
}

// Answers MCP at the path given; the body reaches the SDK as sent, so it parses and refuses requests in MCP's own terms.
export async function register_mcp_route(app: FastifyInstance, options: McpRouteOptions): Promise<void> {
  const handler = createMcpHandler(() => create_mcp_server(options));
  app.addHook("onClose", async () => handler.close());

  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "string" }, (_request, body, done) => done(null, body));
    scope.all(options.path ?? "/mcp", async (request, reply) => {
      const aborted = new AbortController();
      reply.raw.on("close", () => aborted.abort());
      const response = await current_request.run(request, () => handler.fetch(to_web_request(request, request.body as string | undefined, aborted.signal)));
      return send_web_response(reply, response);
    });
  });
}
