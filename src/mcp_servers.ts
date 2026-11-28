// The MCP servers a user adds, as a page and a server both see them: each server, reached over streamable HTTP or
// started as a local command over stdio, the tools it lists, and whether its tools stay on this machine. It needs
// nothing of Node or a page, so it runs anywhere; `server/mcp_client` reaches the servers.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { JsonSchema } from "./api_spec.ts";
import { is_loopback_address } from "./endpoints.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export type McpTransport = "http" | "stdio";

// A server as the user added it; an app's own record with more fields fits.
export interface McpServerTarget {
  id: string;
  // Named in its failures, such as "Notes".
  name: string;
  transport: McpTransport;
  // For http: the address it answers at, and a bearer token, empty for none.
  address?: string;
  token?: string;
  // For stdio: the program started, without a shell, its arguments, and the names of the app's own environment
  // variables passed to it.
  command?: string;
  args?: string[];
  variables?: string[];
}

// A tool as the server listed it; its description is the server's own words.
export interface McpToolRecord {
  name: string;
  description: string;
  // The server marks it read-only; every other tool counts as changing something.
  read_only: boolean;
  input_schema: JsonSchema;
}

// What a server answers when its tools are listed: the tools, and its instructions, empty for none.
export interface McpListing {
  tools: McpToolRecord[];
  instructions: string;
}

// ── Where it runs ────────────────────────────────────────────────────────────

// A server's tools stay on this machine only when it is a local command or answers on a loopback address
// (`endpoints` `is_loopback_address`).
export function sends_outside(server: Pick<McpServerTarget, "transport" | "address">): boolean {
  return server.transport === "http" && !is_loopback_address(server.address ?? "");
}
