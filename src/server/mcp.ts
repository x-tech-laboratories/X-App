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
  // How the calls are listed. "search" (unless set) lists three tools, search_tools, run_read_tool and run_tool, so a
  // client's model reads a call's schema only once it looks for it, rather than every schema in every conversation;
  // "all" lists every call as its own tool.
  listing?: McpListingMode;
  // Why the request's token may not run a tool, such as the grants it lacks; the read-only and scope rules unless set.
  refusal?: (method: string, request: FastifyRequest) => string | null;
}

export type McpListingMode = "search" | "all";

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

// One offered call: what it is, and how it runs for the request it came in.
interface OfferedCall {
  method: string;
  spec: MethodSpec;
  read_only: boolean;
  run: (named: Record<string, unknown>) => Promise<unknown>;
}

// A result as a tool's answer, and a failure as a tool error in the call's own words.
type ToolAnswer = { isError?: true; content: { type: "text"; text: string }[] };

async function answer(run: () => Promise<unknown>): Promise<ToolAnswer> {
  try {
    return { content: [{ type: "text", text: as_text(await run()) }] };
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
  }
}

// Every call the endpoint offers, page-only calls left out, each running with the token's and the app's checks.
function offered_calls(options: McpRouteOptions): OfferedCall[] {
  const page_only = options.page_only ?? page_only_calls(options.api);
  return Object.entries(options.api)
    .filter(([method]) => !page_only.is_page_only(method))
    .map(([method, spec]) => {
      const read_only = options.is_read_only(method);
      return {
        method,
        spec,
        read_only,
        run: async (named) => {
          const request = current_request.getStore()!;
          const refusal = options.refusal ? options.refusal(method, request) : read_only ? null : refusal_for(request, method);
          if (refusal !== null) throw new Error(refusal);
          const args = positional_args(spec, named);
          if (page_only.is_page_only_call(method, args)) throw new Error(page_only.refusal);
          return options.call(method, args, request);
        },
      };
    });
}

function annotations_of(read_only: boolean, destructive: boolean | undefined): { readOnlyHint: boolean; destructiveHint?: boolean } {
  return { readOnlyHint: read_only, ...(!read_only && destructive !== undefined ? { destructiveHint: destructive } : {}) };
}

// ── Search ───────────────────────────────────────────────────────────────

// How many calls one search answers with its schemas, unless it asks for another number.
const search_limit = 8;

// The lower-case words of a name or a sentence, a name's parts split at its underscores.
function words_of(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== "");
}

// How well a call matches the words looked for: a word in its name counts most, then in an argument's name, then in
// its description; a word matches the start of another, so "note" finds "notes".
function score_of(call: OfferedCall, wanted: readonly string[]): number {
  const name = words_of(call.method);
  const params = call.spec.params.filter((param) => !param.unlisted).flatMap((param) => words_of(param.name));
  const description = words_of(call.spec.description);
  const has = (list: readonly string[], word: string) => list.some((each) => each.startsWith(word) || (word.startsWith(each) && each.length >= 3));
  return wanted.reduce((score, word) => score + (has(name, word) ? 3 : 0) + (has(params, word) ? 2 : 0) + (has(description, word) ? 1 : 0), 0);
}

// What search_tools answers: with words, the calls that match best with their schemas; without, every call's name and
// description, for a model to pick from.
function search_calls(calls: readonly OfferedCall[], query: string | undefined, limit = search_limit): unknown {
  const wanted = words_of(query ?? "");
  const brief = (call: OfferedCall) => ({ name: call.method, description: call.spec.description, reads_only: call.read_only });
  if (wanted.length === 0) return { tools: calls.map(brief) };
  const found = calls
    .map((call, index) => ({ call, index, score: score_of(call, wanted) }))
    .filter((each) => each.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, Math.max(1, limit))
    .map(({ call }) => ({ ...brief(call), ...(call.spec.destructive ? { destructive: true } : {}), input_schema: input_schema(call.spec) }));
  if (found.length > 0) return { tools: found };
  return { tools: [], note: `Nothing matches "${query}". The tools are: ${calls.map((call) => call.method).join(", ")}.` };
}

// Checks a call's arguments against its schema, as the SDK does for a tool listed on its own.
async function check_arguments(call: OfferedCall, named: Record<string, unknown>): Promise<void> {
  const checked = await fromJsonSchema<Record<string, unknown>>(input_schema(call.spec))["~standard"].validate(named);
  if (checked.issues) throw new Error(`Invalid arguments for ${call.method}: ${checked.issues.map((issue) => issue.message).join("; ")}`);
}

const run_input = {
  type: "object",
  properties: {
    name: { type: "string", description: "The tool's name, as search_tools gives it." },
    arguments: { type: "object", description: "The tool's arguments by name, as its input_schema describes them.", additionalProperties: true },
  },
  required: ["name"],
  additionalProperties: false,
} as const;

function register_search_tools(server: McpServer, calls: readonly OfferedCall[]): void {
  const by_name = new Map(calls.map((call) => [call.method, call]));
  const writes = calls.filter((call) => !call.read_only);

  server.registerTool(
    "search_tools",
    {
      description: `Finds this server's tools (${calls.length}) by what they do, such as "add note" or "list backups", and gives each one's input_schema. With no query it lists every tool's name and description. Run a tool that only reads with run_read_tool and any other with run_tool.`,
      inputSchema: fromJsonSchema<{ query?: string; limit?: number }>({
        type: "object",
        properties: {
          query: { type: "string", description: "Words for what the tool should do." },
          limit: { type: "integer", minimum: 1, description: `How many tools to give at most; ${search_limit} unless set.` },
        },
        additionalProperties: false,
      }),
      annotations: { readOnlyHint: true },
    },
    async (input) => answer(async () => search_calls(calls, input?.query, input?.limit)),
  );

  const run = (only_reads: boolean) => async (input: { name: string; arguments?: Record<string, unknown> }) =>
    answer(async () => {
      const call = by_name.get(input.name);
      if (call === undefined) throw new Error(`There is no tool ${input.name}; search_tools finds the tools.`);
      if (only_reads && !call.read_only) throw new Error(`${input.name} changes data; run it with run_tool.`);
      const named = input.arguments ?? {};
      await check_arguments(call, named);
      return call.run(named);
    });

  server.registerTool(
    "run_read_tool",
    {
      description: "Runs one of this server's tools that only reads, found with search_tools.",
      inputSchema: fromJsonSchema<{ name: string; arguments?: Record<string, unknown> }>(run_input),
      annotations: { readOnlyHint: true },
    },
    run(true),
  );
  if (writes.length === 0) return;
  // Not destructive only when every call that writes says it is not.
  server.registerTool(
    "run_tool",
    {
      description: "Runs any of this server's tools, found with search_tools; one that only reads may also run with run_read_tool.",
      inputSchema: fromJsonSchema<{ name: string; arguments?: Record<string, unknown> }>(run_input),
      annotations: annotations_of(false, writes.every((call) => call.spec.destructive === false) ? false : writes.some((call) => call.spec.destructive) ? true : undefined),
    },
    run(false),
  );
}

// ── Server ───────────────────────────────────────────────────────────────

export function create_mcp_server(options: McpRouteOptions): McpServer {
  const server = new McpServer({ name: options.name, version: options.version }, options.instructions ? { instructions: options.instructions } : {});
  const calls = offered_calls(options);
  if ((options.listing ?? "search") === "search") {
    register_search_tools(server, calls);
    return server;
  }
  for (const call of calls) {
    const config = {
      description: call.spec.description,
      inputSchema: fromJsonSchema<Record<string, unknown>>(input_schema(call.spec)),
      annotations: annotations_of(call.read_only, call.spec.destructive),
    };
    server.registerTool(call.method, config, async (named) => answer(async () => call.run(named ?? {})));
  }
  return server;
}

// ── Routes as tools ──────────────────────────────────────────────────────────

// Headers about the MCP request's own body and stream rather than about who sent it.
const transport_headers = new Set([
  "content-length", "content-type", "transfer-encoding", "connection", "accept", "accept-encoding",
  "mcp-session-id", "mcp-protocol-version", "last-event-id",
]);

// A request's headers as HTTP/1.1 names them: without HTTP/2's own, such as :path, and with the host.
function named_headers(request: FastifyRequest): [string, string | string[] | undefined][] {
  return Object.entries({ host: request.host, ...request.headers }).filter(([name]) => !name.startsWith(":"));
}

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
      const headers = Object.fromEntries(named_headers(request).filter(([name]) => !transport_headers.has(name)));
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
  for (const [name, value] of named_headers(request)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const url = new URL(request.url, `${request.protocol}://${request.host}`);
  return new Request(url, { method: request.method, headers, body: request.method === "GET" || request.method === "HEAD" ? undefined : body, signal });
}

async function send_web_response(reply: FastifyReply, response: Response): Promise<FastifyReply> {
  void reply.code(response.status);
  // The connection header is the server's own to send, and HTTP/2 has none.
  response.headers.forEach((value, name) => name !== "connection" && void reply.header(name, value));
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
