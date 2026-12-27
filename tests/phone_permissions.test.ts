// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { on_permissions, open_app_settings, read_permissions, request_permissions } from "../src/app/web/phone_permissions.ts";

const sms = "android.permission.READ_SMS";
const contacts = "android.permission.READ_CONTACTS";

const native = vi.hoisted(() => ({
  states: {} as Record<string, string>,
  listener: null as ((event: { states: Record<string, string> }) => void) | null,
  settings_opened: 0,
  removed: 0,
}));

// The Java side as Capacitor's proxy gives it: any name answers as a method, `then` included.
vi.mock("@capacitor/core", () => {
  const pick = (names: readonly string[]) => ({ states: Object.fromEntries(names.map((name) => [name, native.states[name]!])) });
  const methods: Record<string, (...args: never[]) => unknown> = {
    permission_states: async ({ names }: { names: string[] }) => pick(names),
    request_permissions: async ({ names }: { names: string[] }) => {
      for (const name of names) native.states[name] = "granted";
      return pick(names);
    },
    open_app_settings: async () => void native.settings_opened++,
    addListener: async (_event: string, listener: typeof native.listener) => ((native.listener = listener), { remove: async () => void native.removed++ }),
  };
  return { registerPlugin: () => new Proxy({}, { get: (_target, name: string) => methods[name] ?? (() => Promise.reject(new Error(`${name} is not implemented`))) }) };
});

function on_a_phone(): void {
  (window as unknown as { Capacitor?: unknown }).Capacitor = { getPlatform: () => "android" };
}

afterEach(() => {
  delete (window as unknown as { Capacitor?: unknown }).Capacitor;
});

describe("run-time permissions off a phone", () => {
  it("say there is nothing to ask, and open no settings", async () => {
    expect(await read_permissions([sms])).toEqual({ [sms]: "not_needed" });
    expect(await request_permissions([sms, contacts])).toEqual({ [sms]: "not_needed", [contacts]: "not_needed" });
    expect(await open_app_settings()).toBe(false);
    on_permissions(() => expect.unreachable())();
    expect(native.settings_opened).toBe(0);
  });
});

describe("run-time permissions on a phone", () => {
  it("give the states, ask for them and open Android's settings", async () => {
    on_a_phone();
    native.states = { [sms]: "denied", [contacts]: "not_asked" };
    expect(await read_permissions([sms, contacts])).toEqual({ [sms]: "denied", [contacts]: "not_asked" });
    expect(await request_permissions([sms])).toEqual({ [sms]: "granted" });
    expect(await open_app_settings()).toBe(true);
    expect(native.settings_opened).toBe(1);
  });

  it("are heard until the listener stops", async () => {
    on_a_phone();
    const heard: unknown[] = [];
    const stop = on_permissions((states) => heard.push(states));
    await vi.waitFor(() => expect(native.listener).not.toBeNull());
    native.listener!({ states: { [sms]: "granted" } });
    stop();
    native.listener!({ states: { [sms]: "denied" } });
    expect(heard).toEqual([{ [sms]: "granted" }]);
    await vi.waitFor(() => expect(native.removed).toBe(1));
  });
});
