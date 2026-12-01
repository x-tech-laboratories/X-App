// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { phone_notice_shower, phone_notice_withdrawer, portal_api, read_notice_switches } from "../src/app/web/portal.ts";
import type { LocalNotificationsLike } from "../src/phone_notices.ts";
import { sample_app_with_tables } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

const app = sample_app_with_tables;
const daemon = { address: "https://dev.example.org", token: crypto.randomUUID() };

afterEach(() => {
  localStorage.clear();
});

// The phone's storage with one host chosen, as Settings → Connections leaves it.
function choose_host(): void {
  localStorage.setItem("x-sample-connections", JSON.stringify({ current: "home", remotes: [{ id: "home", name: "Workstation", address: daemon.address, user: "root", token: daemon.token }] }));
}

// A host's event stream with the events given, then each call's answer by path.
function fake_host(events: string, answers: Record<string, unknown>) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/events")) {
      const body = new ReadableStream<Uint8Array>({ start: (controller) => (controller.enqueue(new TextEncoder().encode(events)), controller.close()) });
      return new Response(body, { status: 200 });
    }
    const path = new URL(url).pathname;
    if (!(path in answers)) return new Response("no such call", { status: 404 });
    void init;
    const answer = answers[path];
    return answer === undefined ? new Response(null, { status: 204 }) : new Response(JSON.stringify(answer), { status: 200 });
  });
}

function fake_notifications(): LocalNotificationsLike & { shown: { title: string; extra?: Record<string, string> }[]; tap: (url: string) => void } {
  let tapped: ((action: { notification: { extra?: unknown } }) => void) | null = null;
  const shown: { title: string; extra?: Record<string, string> }[] = [];
  return {
    shown,
    tap: (url) => tapped?.({ notification: { extra: { url } } }),
    getPending: async () => ({ notifications: [] }),
    cancel: async () => undefined,
    checkPermissions: async () => ({ display: "granted" }),
    requestPermissions: async () => ({ display: "granted" }),
    schedule: async ({ notifications }) => void shown.push(...notifications),
    addListener: async (_event, listener) => void (tapped = listener),
  };
}

const lifecycle = { addListener: vi.fn() };

// ============================================================================
// Portal
// ============================================================================

describe("a phone that keeps no data", () => {
  it("makes every call on the host it chose, with its token, and reaches the tables that host lets it", async () => {
    choose_host();
    const fetch = fake_host("", { "/api/host/get_host_abilities": { admin: true, tables: ["files", "jobs"] }, "/api/call/list_notes": [{ id: "n1" }], "/api/jobs/start_job": "started echo" });

    const api = await portal_api(app, { lifecycle, fetch, reload: vi.fn() });

    expect(api.host).toBe("android");
    expect(api.device).toBeNull();
    expect(api.admin).toBe(true);
    expect(await api.calls.list_notes!()).toEqual([{ id: "n1" }]);
    expect(await (api.tables!.jobs as unknown as { start_job: (program: string) => Promise<string> }).start_job("echo")).toBe("started echo");
    expect(fetch).toHaveBeenCalledWith(`${daemon.address}/api/jobs/start_job`, expect.objectContaining({ headers: expect.objectContaining({ authorization: `Bearer ${daemon.token}` }), body: JSON.stringify(["echo"]) }));
    expect(api.backups).not.toBeNull();
    expect(api.connections).toBeDefined();
  });

  it("reaches the host's own routes for a page built on them, with the phone's token", async () => {
    choose_host();
    const fetch = fake_host("", { "/api/host/get_host_abilities": { admin: false, tables: [] }, "/api/repositories": [{ name: "home" }] });

    const api = await portal_api(app, { lifecycle, fetch, reload: vi.fn() });
    const answer = await api.fetch!("api/repositories");

    expect(await answer.json()).toEqual([{ name: "home" }]);
    expect(fetch).toHaveBeenCalledWith(`${daemon.address}/api/repositories`, expect.objectContaining({ headers: expect.arrayContaining([["authorization", `Bearer ${daemon.token}`]]) }));
  });

  it("plays the host's media through a link it signs, since an <audio> element cannot send the token", async () => {
    choose_host();
    const fetch = fake_host("", { "/api/host/get_host_abilities": { admin: false, tables: [] }, "/api/media_link": { link: "/api/stream/m1?link=signed" } });

    const api = await portal_api(app, { lifecycle, fetch, reload: vi.fn() });

    expect(await api.media_src!("/api/stream/m1")).toBe(`${daemon.address}/api/stream/m1?link=signed`);
    expect(fetch).toHaveBeenCalledWith(`${daemon.address}/api/media_link`, expect.objectContaining({ body: JSON.stringify(["/api/stream/m1"]) }));
    localStorage.clear();
    const nowhere = await portal_api(app, { lifecycle, fetch: vi.fn(), reload: vi.fn() });
    await expect(nowhere.media_src!("/api/stream/m1")).rejects.toThrow("Choose a server");
  });

  it("reaches nothing until a host is chosen, and offers its backups only to an admin there", async () => {
    expect((await portal_api(app, { lifecycle, fetch: vi.fn(), reload: vi.fn() })).tables).toEqual({});
    choose_host();
    const api = await portal_api(app, { lifecycle, fetch: fake_host("", { "/api/host/get_host_abilities": { admin: false, tables: ["status"] } }), reload: vi.fn() });
    expect(api.backups).toBeNull();
    expect(Object.keys(api.tables!)).toEqual(["status"]);
  });

  it("hears of changes and the host's events, and shows its notices by this phone's own switches", async () => {
    choose_host();
    const notice = (key: string) => JSON.stringify({ kind: "done", title: `Job ${key} done`, body: "", key, url: "x-sample://jobs/1" });
    const events = `event: hello\ndata: client-1\n\nevent: changed\ndata: null\n\nevent: notice\ndata: ${notice("1")}\n\nevent: reply\ndata: {"text":"Hi"}\n\n`;
    const notifications = fake_notifications();
    const api = await portal_api(app, { lifecycle, fetch: fake_host(events, { "/api/host/get_host_abilities": { admin: true, tables: [] } }), notifications, reload: vi.fn() });
    const changed = vi.fn();
    const replies: unknown[] = [];
    api.on_change(changed);
    api.on_event!("reply", (data) => void replies.push(data));

    await vi.waitFor(() => expect(notifications.shown.map((each) => each.title)).toEqual(["Job 1 done"]));
    expect(changed).toHaveBeenCalled();
    expect(replies).toEqual([{ text: "Hi" }]);
    notifications.tap("x-sample://jobs/1");
    expect(location.hash).toBe("#/jobs/1");

    await api.notice_switches!.set("notify_done", false);
    expect(await api.notice_switches!.get()).toEqual({ notify_done: false });
  });
});

describe("a phone that keeps no data, once a host is chosen", () => {
  it("leaves out the notices this phone switched off, stops hearing an event once asked, and reads again on coming back", async () => {
    choose_host();
    localStorage.setItem("x-sample-notice-kinds", JSON.stringify({ notify_done: false }));
    const notice = JSON.stringify({ kind: "done", title: "Job done", body: "", key: "job-1", url: "" });
    const notifications = fake_notifications();
    const resume: (() => void)[] = [];
    const lifecycle_with_resume = { addListener: vi.fn((event: string, listener: () => void) => void (event === "resume" && resume.push(listener))) };
    const api = await portal_api(app, { lifecycle: lifecycle_with_resume as never, fetch: fake_host(`event: notice\ndata: ${notice}\n\nevent: reply\ndata: 1\n\n`, { "/api/host/get_host_abilities": { admin: true, tables: [] } }), notifications, reload: vi.fn() });
    const replies: unknown[] = [];
    const stop = api.on_event!("reply", (data) => void replies.push(data));
    stop();
    const changed = vi.fn();
    api.on_change(changed)();

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(notifications.shown).toEqual([]);
    expect(replies).toEqual([]);
    const again = vi.fn();
    api.on_change(again);
    resume[0]!();
    expect(again).toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("a phone's notice switches", () => {
  it("are the app's notify_ switches at their defaults, read by kind as an older phone kept them too", () => {
    expect(read_notice_switches(app, null)).toEqual({ notify_done: true });
    expect(read_notice_switches(app, JSON.stringify({ done: false }))).toEqual({ notify_done: false });
    expect(read_notice_switches(app, JSON.stringify({ notify_done: false }))).toEqual({ notify_done: false });
    expect(read_notice_switches(app, "not json")).toEqual({ notify_done: true });
  });

  it("take a withdrawn notice off the screen and out of those still to show", async () => {
    const cancelled: unknown[] = [];
    const removed: unknown[] = [];
    const notifications = { ...fake_notifications(), cancel: async (options: unknown) => void cancelled.push(options), removeDeliveredNotifications: async (options: unknown) => void removed.push(options) };

    phone_notice_withdrawer(notifications)("job-1");

    await vi.waitFor(() => expect(removed).toHaveLength(1));
    expect(cancelled).toEqual(removed);
  });

  it("show a notice at once without an exact alarm", async () => {
    const notifications = fake_notifications();
    const show = phone_notice_shower(notifications, vi.fn());
    show({ kind: "done", title: "Done", body: "It worked.", key: "job-1", url: "x-sample://jobs/1" });
    await vi.waitFor(() => expect(notifications.shown).toEqual([expect.objectContaining({ title: "Done", isExactNotification: false, extra: { url: "x-sample://jobs/1" } })]));
  });
});
