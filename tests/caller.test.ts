import { expect, it } from "vitest";

import { as_caller, caller_of, current_caller, use_caller_scope } from "../src/caller.ts";
import { node_caller_scope } from "../src/node_caller_scope.ts";

it("runs work as the caller given and brings the one before back, even when the work throws", () => {
  expect(as_caller("program", () => as_caller("engine", current_caller))).toBe("engine");
  expect(() => as_caller("program", () => { throw new Error("stopped"); })).toThrow("stopped");
  expect(current_caller()).toBe("page");
});

it("takes a request with a token for a program and any other for the user at the page", () => {
  expect(caller_of({ viewer: { via: "token" } })).toBe("program");
  expect(caller_of({ viewer: { via: "session" } })).toBe("page");
  expect(caller_of({})).toBe("page");
});

it("keeps the caller across a call's awaits once a scope is in use, and only its synchronous part without one", async () => {
  const later = async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return current_caller();
  };
  expect(await as_caller("program", later)).toBe("page");

  use_caller_scope(node_caller_scope());
  try {
    const [program, engine] = await Promise.all([as_caller("program", later), as_caller("engine", later)]);
    expect([program, engine]).toEqual(["program", "engine"]);
    expect(current_caller()).toBe("page");
  } finally {
    use_caller_scope(null);
  }
});
