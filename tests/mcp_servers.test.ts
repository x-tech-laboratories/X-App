import { describe, expect, it } from "vitest";

import { sends_outside } from "../src/mcp_servers.ts";

describe("where an MCP server's tools run", () => {
  it("leaves this machine only over http to an address that is not its own", () => {
    expect(sends_outside({ transport: "http", address: "https://notes.example.org/mcp" })).toBe(true);
    expect(sends_outside({ transport: "http", address: "http://127.0.0.1:9000/mcp" })).toBe(false);
    expect(sends_outside({ transport: "http", address: "http://192.168.1.5/mcp" })).toBe(true);
    expect(sends_outside({ transport: "http" })).toBe(true);
    expect(sends_outside({ transport: "stdio" })).toBe(false);
  });
});
