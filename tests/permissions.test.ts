import { describe, expect, it } from "vitest";

import { allows, base_permission_scopes, check_permission, format_grant, grant_in_force, is_sensitive_scope, level_includes, parse_grant, permission_templates, read_grant, template_grants, template_of, type PermissionEntry, type PermissionScopes } from "../src/permissions.ts";

const scopes: PermissionScopes = {
  ...base_permission_scopes,
  commands: { media: {}, power: { sensitive: true, wait: "10m" } },
};

const now = Date.parse("2026-12-22T12:00:00Z");

function entries(holder: string, ...written: string[]): PermissionEntry[] {
  return written.map((text) => ({ holder, ...read_grant(text) }));
}

describe("the level ladder", () => {
  it("has each level include the ones before it", () => {
    expect(level_includes("manage", "view")).toBe(true);
    expect(level_includes("use", "use")).toBe(true);
    expect(level_includes("view", "use")).toBe(false);
    expect(level_includes("none", "view")).toBe(false);
  });
});

describe("the written form", () => {
  it("reads and writes a grant with and without a scope", () => {
    expect(parse_grant("commands.media:use")).toEqual({ domain: "commands", scope: "media", level: "use" });
    expect(parse_grant(" data:view ")).toEqual({ domain: "data", level: "view" });
    expect(format_grant({ domain: "commands", scope: "media", level: "use" })).toBe("commands.media:use");
    expect(format_grant({ domain: "data", level: "view", until: "2026-12-23T00:00:00Z" })).toBe("data:view");
  });

  it("refuses what is not a grant", () => {
    expect(parse_grant("files:view")).toBeNull();
    expect(parse_grant("data:admin")).toBeNull();
    expect(parse_grant("data.Media:use")).toBeNull();
    expect(parse_grant("data")).toBeNull();
    expect(() => read_grant("data:all")).toThrow("is not a grant");
  });
});

describe("templates", () => {
  it("are the sets of grants the spec lists", () => {
    expect(template_grants("full_access").map(format_grant)).toEqual(["data:manage", "commands:manage", "secrets:manage", "devices:manage"]);
    expect(template_grants("standard").map(format_grant)).toEqual(["data:use", "commands:use", "devices:view"]);
    expect(template_grants("execute_only").map(format_grant)).toEqual(["data.own:use", "secrets.own:use"]);
    expect(template_grants("view_only").map(format_grant)).toEqual(["data:view", "commands:view", "devices:view"]);
    expect(Object.keys(permission_templates)).toEqual(["view_only", "execute_only", "standard", "full_access"]);
  });

  it("names the template a set of grants matches, in any order, or none", () => {
    expect(template_of([...template_grants("standard")].reverse())).toBe("standard");
    expect(template_of([...template_grants("standard"), { domain: "secrets", level: "none" }])).toBe("standard");
    expect(template_of([...template_grants("standard"), read_grant("commands.power:use")])).toBeNull();
    expect(template_of(template_grants("standard").map((grant) => ({ ...grant, confirm: true })))).toBeNull();
    expect(template_of([])).toBeNull();
  });
});

describe("the check", () => {
  it("allows nothing without a grant, and None always", () => {
    expect(allows([], { holder: "phone", domain: "data", level: "view", at: now }, scopes)).toBe(false);
    expect(allows(entries("laptop", "data:manage"), { holder: "phone", domain: "data", level: "view", at: now }, scopes)).toBe(false);
    expect(allows([], { holder: "phone", domain: "data", level: "none", at: now }, scopes)).toBe(true);
  });

  it("allows the level held and those below it, in that domain only", () => {
    const list = entries("phone", "commands:use");
    expect(allows(list, { holder: "phone", domain: "commands", level: "view", at: now }, scopes)).toBe(true);
    expect(allows(list, { holder: "phone", domain: "commands", level: "use", at: now }, scopes)).toBe(true);
    expect(allows(list, { holder: "phone", domain: "commands", level: "manage", at: now }, scopes)).toBe(false);
    expect(allows(list, { holder: "phone", domain: "secrets", level: "view", at: now }, scopes)).toBe(false);
  });

  it("reaches ordinary scopes without naming them, and a sensitive one only by naming it or by Manage", () => {
    const standard = entries("phone", ...permission_templates.standard.grants);
    expect(allows(standard, { holder: "phone", domain: "commands", scope: "media", level: "use", at: now }, scopes)).toBe(true);
    expect(allows(standard, { holder: "phone", domain: "commands", scope: "power", level: "use", at: now }, scopes)).toBe(false);
    expect(allows(standard, { holder: "phone", domain: "data", scope: "settings", level: "view", at: now }, scopes)).toBe(false);
    expect(allows(standard, { holder: "phone", domain: "data", scope: "own", level: "use", at: now }, scopes)).toBe(true);
    expect(allows(entries("phone", "commands.power:use"), { holder: "phone", domain: "commands", scope: "power", level: "use", at: now }, scopes)).toBe(true);
    expect(allows(entries("laptop", "commands:manage"), { holder: "laptop", domain: "commands", scope: "power", level: "use", at: now }, scopes)).toBe(true);
  });

  it("has a grant naming a scope reach that scope only", () => {
    const execute_only = entries("server", ...permission_templates.execute_only.grants);
    expect(allows(execute_only, { holder: "server", domain: "data", scope: "own", level: "use", at: now }, scopes)).toBe(true);
    expect(allows(execute_only, { holder: "server", domain: "data", level: "view", at: now }, scopes)).toBe(false);
    expect(allows(execute_only, { holder: "server", domain: "data", scope: "settings", level: "view", at: now }, scopes)).toBe(false);
    expect(allows(execute_only, { holder: "server", domain: "secrets", scope: "own", level: "use", at: now }, scopes)).toBe(true);
    expect(allows(execute_only, { holder: "server", domain: "secrets", level: "view", at: now }, scopes)).toBe(false);
  });

  it("counts a scope no one declared as sensitive", () => {
    expect(is_sensitive_scope(scopes, "commands", "unheard_of")).toBe(true);
    expect(is_sensitive_scope(scopes, "commands", "media")).toBe(false);
    expect(allows(entries("phone", "commands:use"), { holder: "phone", domain: "commands", scope: "unheard_of", level: "use", at: now }, scopes)).toBe(false);
  });

  it("drops a grant once its end time has passed", () => {
    const list: PermissionEntry[] = [{ holder: "phone", domain: "commands", scope: "power", level: "use", until: "2026-12-22T13:00:00Z" }];
    const ask = { holder: "phone", domain: "commands" as const, scope: "power", level: "use" as const };
    expect(allows(list, { ...ask, at: now }, scopes)).toBe(true);
    expect(allows(list, { ...ask, at: Date.parse("2026-12-22T13:00:00Z") }, scopes)).toBe(false);
    expect(grant_in_force({ domain: "data", level: "view", until: "not a time" }, now)).toBe(false);
  });

  it("asks for confirmation when only a grant with confirm covers it", () => {
    const confirmed: PermissionEntry[] = [{ holder: "phone", domain: "commands", scope: "power", level: "use", confirm: true }];
    const ask = { holder: "phone", domain: "commands" as const, scope: "power", level: "use" as const, at: now };
    expect(check_permission(confirmed, ask, scopes)).toBe("confirm");
    expect(allows(confirmed, ask, scopes)).toBe(false);
    expect(check_permission([...confirmed, ...entries("phone", "commands:manage")], ask, scopes)).toBe("allowed");
    expect(check_permission([], ask, scopes)).toBe("refused");
  });
});
