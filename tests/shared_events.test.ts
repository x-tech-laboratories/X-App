// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { web_api } from "../src/app/web/hosts.ts";
import { follow_changes } from "../src/web/events.ts";
import { open_shared_events } from "../src/web/shared_events.ts";
import { create_events_host } from "../src/web/shared_events_host.ts";
import { sample_app } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

// The browser's stream to the server, which the test speaks for.
class FakeEventSource {
  static made: FakeEventSource[] = [];
  static get open_ones(): FakeEventSource[] {
    return FakeEventSource.made.filter((each) => each.readyState !== 2);
  }
  readyState = 0;
  listeners = new Map<string, ((event: { data?: string }) => void)[]>();
  url: string;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.made.push(this);
  }

  addEventListener(name: string, listener: (event: { data?: string }) => void): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }

  emit(name: string, data?: string): void {
    for (const listener of this.listeners.get(name) ?? []) listener({ data });
  }

  greet(stream_id: string, hello_event = "hello"): void {
    this.readyState = 1;
    this.emit("open");
    this.emit(hello_event, stream_id);
  }

  refuse(): void {
    this.readyState = 2;
    this.emit("error");
  }

  close(): void {
    this.readyState = 2;
  }
}

// The browser's one worker for every tab, which a test can kill or keep from loading.
class FakeSharedWorker {
  static host = create_events_host();
  static is_dead = false;
  static fails_to_load = false;
  static started = 0;
  static ports: MessagePort[] = [];
  onerror: (() => void) | null = null;
  port: MessagePort;

  constructor() {
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    FakeSharedWorker.started++;
    FakeSharedWorker.ports.push(port1, port2);
    if (FakeSharedWorker.fails_to_load) queueMicrotask(() => this.onerror?.());
    else if (!FakeSharedWorker.is_dead) FakeSharedWorker.host(port2);
  }
}

// What the server answers a tab that asks whether an open stream is of its session.
let session_answer: () => Promise<Response>;
const session_questions: string[] = [];
const calls: Record<string, string>[] = [];

// Lets every message between the tabs and the worker arrive.
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await new Promise((wake) => setImmediate(wake));
}

interface FakeTab {
  api: ReturnType<typeof web_api>;
  on_change: ReturnType<typeof vi.fn>;
  // The client id the tab sends with a save.
  save: () => Promise<string>;
}

function open_tab(): FakeTab {
  const api = web_api(sample_app);
  const on_change = vi.fn();
  api.on_change(on_change);
  return {
    api,
    on_change,
    save: async () => {
      await api.calls.list_notes!();
      return calls.at(-1)!["x-client-id"]!;
    },
  };
}

async function open_tabs(count: number): Promise<{ tabs: FakeTab[]; source: FakeEventSource }> {
  const tabs = Array.from({ length: count }, open_tab);
  await settle();
  const source = FakeEventSource.made.at(-1)!;
  source.greet("stream-1");
  await settle();
  return { tabs, source };
}

// Keeps each session question open until the test answers it with a status.
function hold_answers(): ((status: number) => void)[] {
  const answers: ((status: number) => void)[] = [];
  session_answer = () => new Promise((resolve) => answers.push((status) => resolve(new Response(null, { status }))));
  return answers;
}

const asked_about = (): (string | null)[] => session_questions.map((address) => new URL(address).searchParams.get("same_session_as"));

async function expect_questions(stream_ids: string[]): Promise<void> {
  await vi.waitFor(() => expect(asked_about()).toEqual(stream_ids));
}

// What the worker told a tab earlier has arrived by then too, as messages keep their order.
async function expect_on_stream(tab: FakeTab, stream_id: string): Promise<void> {
  await vi.waitFor(async () => expect((await tab.save()).split(".")[0]).toBe(stream_id));
}

// Opens tabs while the stream of the first is still connecting.
async function open_tabs_while_connecting(count: number): Promise<{ tabs: FakeTab[]; source: FakeEventSource }> {
  const first = open_tab();
  await vi.waitFor(() => expect(FakeEventSource.made).toHaveLength(1));
  const others = Array.from({ length: count - 1 }, open_tab);
  await settle();
  return { tabs: [first, ...others], source: FakeEventSource.made[0]! };
}

const reloads = (tabs: FakeTab[]): number[] => tabs.map((tab) => tab.on_change.mock.calls.length);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  FakeEventSource.made = [];
  Object.assign(FakeSharedWorker, { host: create_events_host(), is_dead: false, fails_to_load: false, started: 0 });
  session_answer = async () => new Response(null, { status: 204 });
  session_questions.length = 0;
  calls.length = 0;
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("SharedWorker", FakeSharedWorker);
  vi.stubGlobal("fetch", vi.fn(async (address: URL | string, init?: RequestInit) => {
    if (address instanceof URL) {
      session_questions.push(address.href);
      return session_answer();
    }
    calls.push(init!.headers as Record<string, string>);
    return new Response("[]", { status: 200 });
  }));
  vi.spyOn(window, "addEventListener");
});

afterEach(async () => {
  for (const [name, listener] of vi.mocked(window.addEventListener).mock.calls) window.removeEventListener(name, listener);
  vi.mocked(window.addEventListener).mockRestore();
  for (const port of FakeSharedWorker.ports.splice(0)) port.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ============================================================================
// Sharing
// ============================================================================

describe("one stream for all tabs", () => {
  it("opens one connection for seven tabs, at the page's address, and gives each tab an id of its own", async () => {
    const { tabs } = await open_tabs(7);

    const ids: string[] = [];
    for (const tab of tabs) ids.push(await tab.save());

    expect(FakeEventSource.made.map((each) => each.url)).toEqual([new URL("api/events", document.baseURI).href]);
    expect(new Set(ids).size).toBe(7);
    for (const id of ids) expect(id).toMatch(/^stream-1\.\d+$/);
    expect(reloads(tabs)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("tells every tab of a change but the one that saved it", async () => {
    const { tabs, source } = await open_tabs(3);
    const [, saving_tab] = (await tabs[1]!.save()).split(".");

    source.emit("except_tab", JSON.stringify({ tab: saving_tab, event: "changed", data: "" }));
    await settle();
    expect(reloads(tabs)).toEqual([1, 0, 1]);

    source.emit("changed", "");
    await settle();
    expect(reloads(tabs)).toEqual([2, 1, 2]);
  });

  it("brings the app's own events to the tabs that listen, also to a listener added late", async () => {
    const { tabs, source } = await open_tabs(2);
    const heard = vi.fn();
    const opened = vi.fn();
    const heard_in_another = vi.fn();

    tabs[0]!.api.on_event!("reply", heard);
    tabs[0]!.api.on_event!("open", opened);
    tabs[1]!.api.on_event!("notice", heard_in_another);
    await settle();
    source.emit("reply", JSON.stringify("Hello"));
    source.emit("open", JSON.stringify("/note/1"));
    source.emit("open");
    await settle();

    expect(heard.mock.calls).toEqual([["Hello"]]);
    expect(opened.mock.calls).toEqual([["/note/1"]]);
    expect(heard_in_another).not.toHaveBeenCalled();
  });

  it("follows the exported way with event names of the app's own", async () => {
    const feeds = [1, 2].map(() => follow_changes("api/events", { hello_event: "welcome", changed_event: "data" }));
    await settle();
    const source = FakeEventSource.made[0]!;
    source.greet("stream-1", "welcome");
    await settle();
    const [, second_tab] = feeds[1]!.client_id().split(".");

    source.emit("except_tab", JSON.stringify({ tab: second_tab, event: "data", data: "" }));
    await settle();
    expect(FakeEventSource.made).toHaveLength(1);
    expect(feeds.map((feed) => feed.watch.version())).toEqual([1, 0]);

    source.greet("stream-2", "welcome");
    await settle();
    expect(feeds.map((feed) => feed.watch.version())).toEqual([2, 1]);
    expect(feeds[1]!.client_id()).toBe(`stream-2.${second_tab}`);
  });
});

// ============================================================================
// Joining and leaving
// ============================================================================

describe("tabs that come and go", () => {
  it("greets a tab that joins later, and no other tab loads again for it", async () => {
    const { tabs, source } = await open_tabs(1);

    const late = open_tab();
    await settle();
    source.emit("changed", "");
    await settle();

    expect(await late.save()).toMatch(/^stream-1\.\d+$/);
    expect(session_questions).toEqual([`${source.url}?same_session_as=stream-1`]);
    expect(FakeEventSource.made).toHaveLength(1);
    expect(reloads([...tabs, late])).toEqual([1, 1]);
  });

  it("asks again for a tab that joined while the server did not answer", async () => {
    await open_tabs(1);
    session_answer = async () => { throw new TypeError("Failed to fetch"); };
    const late = open_tab();
    await settle();
    expect(await late.save()).toBe("");

    session_answer = async () => new Response(null, { status: 204 });
    vi.advanceTimersByTime(3000);
    await settle();

    expect(await late.save()).toMatch(/^stream-1\.\d+$/);
  });

  it("ends the connection when the last tab leaves, and not before", async () => {
    const tabs = [open_shared_events("api/events"), open_shared_events("api/events")];
    await settle();
    const source = FakeEventSource.made[0]!;
    source.greet("stream-1");
    await settle();

    tabs[0]!.close();
    await settle();
    expect(source.readyState).toBe(1);
    tabs[1]!.close();
    await settle();
    expect(source.readyState).toBe(2);
  });

  it("forgets a tab that crashed without leaving", async () => {
    await open_tabs(1);

    FakeSharedWorker.ports[0]!.close();
    await settle();

    expect(FakeEventSource.open_ones).toHaveLength(0);
  });

  it("lets go as the page is left, and catches up when the kept page is shown again", async () => {
    const stays = open_shared_events("api/events");
    const { tabs } = await open_tabs(1);
    const heard = vi.fn();
    tabs[0]!.api.on_event!("reply", heard);
    const first_id = await tabs[0]!.save();

    window.dispatchEvent(new Event("pagehide"));
    await settle();
    FakeEventSource.made[0]!.emit("changed", "");
    await settle();
    expect(reloads(tabs)).toEqual([0]);
    window.dispatchEvent(new Event("pageshow"));
    await settle();
    FakeEventSource.made[0]!.emit("reply", JSON.stringify("Heard"));
    await settle();

    expect(FakeEventSource.made).toHaveLength(1);
    expect(reloads(tabs)).toEqual([1]);
    expect(await tabs[0]!.save()).not.toBe(first_id);
    expect(heard.mock.calls).toEqual([["Heard"]]);
    stays.close();
  });
});

// ============================================================================
// Sign-in and lost streams
// ============================================================================

describe("sign-in and lost streams", () => {
  it("comes back in every tab once a refused stream is allowed", async () => {
    const tabs = [open_tab(), open_tab()];
    await settle();
    FakeEventSource.made[0]!.refuse();
    await settle();

    FakeEventSource.made[1]!.refuse();
    await settle();

    void tabs[0]!.api.reread_abilities!();
    await settle();
    expect(FakeEventSource.made).toHaveLength(3);
    FakeEventSource.made[2]!.greet("stream-2");
    await settle();
    vi.advanceTimersByTime(5000);
    await settle();

    expect(FakeEventSource.made).toHaveLength(3);
    expect(reloads(tabs)).toEqual([1, 1]);
    for (const tab of tabs) expect(await tab.save()).toMatch(/^stream-2\.\d+$/);
  });

  it("keeps a tab the server refuses off the stream another session opened", async () => {
    const { tabs, source } = await open_tabs(1);
    session_answer = async () => new Response(null, { status: 401 });

    const signed_out = open_tab();
    await settle();
    source.emit("changed", "");
    await settle();

    expect(reloads([...tabs, signed_out])).toEqual([1, 0]);
    expect(await signed_out.save()).toBe("");
    expect(FakeEventSource.made).toHaveLength(1);
  });

  it.each([
    ["for a tab signed in as somebody else", 409],
    ["where the server does not know the question", 200],
  ])("opens the stream anew %s", async (_case, status) => {
    const { tabs, source } = await open_tabs(1);
    session_answer = async () => new Response(null, { status });

    const other = open_tab();
    await settle();
    source.emit("changed", "");
    expect(FakeEventSource.open_ones).toEqual([FakeEventSource.made[1]]);
    FakeEventSource.made[1]!.greet("stream-2");
    await settle();

    expect(reloads([...tabs, other])).toEqual([1, 0]);
    expect(await other.save()).toMatch(/^stream-2\.\d+$/);
  });

  it("loads again once in every tab after the server started again", async () => {
    const { tabs, source } = await open_tabs(3);

    source.readyState = 0;
    source.emit("error");
    source.greet("stream-2");
    await settle();

    expect(reloads(tabs)).toEqual([1, 1, 1]);
    expect(await tabs[2]!.save()).toMatch(/^stream-2\.\d+$/);
  });
});

// ============================================================================
// The question about a tab's session
// ============================================================================

describe("a tab whose session is asked about", () => {
  it("hears nothing before the server has answered", async () => {
    const { tabs, source } = await open_tabs(1);
    const answers = hold_answers();
    const late = open_tab();
    await expect_questions(["stream-1"]);

    source.emit("changed", "");
    answers[0]!(204);
    await expect_on_stream(late, "stream-1");
    expect(reloads([...tabs, late])).toEqual([1, 0]);

    source.emit("changed", "");
    await vi.waitFor(() => expect(reloads([...tabs, late])).toEqual([2, 1]));
  });

  it.each([500, 502])("stays off the stream on a %i, and asks again later", async (status) => {
    const { tabs, source } = await open_tabs(1);
    const answers = hold_answers();
    const late = open_tab();
    await expect_questions(["stream-1"]);

    answers[0]!(status);
    await vi.waitFor(() => {
      vi.advanceTimersByTime(1000);
      expect(session_questions).toHaveLength(2);
    });
    source.emit("changed", "");
    await vi.waitFor(() => expect(reloads(tabs)).toEqual([1]));
    expect(reloads([late])).toEqual([0]);

    answers[1]!(204);
    await expect_on_stream(late, "stream-1");
    expect(FakeEventSource.made).toHaveLength(1);
    expect(reloads([...tabs, late])).toEqual([1, 1]);
  });

  it.each([
    ["was opened again", true],
    ["is still connecting again", false],
  ])("is asked about anew when the stream %s before the answer", async (_case, is_back_first) => {
    const { tabs, source } = await open_tabs(1);
    const answers = hold_answers();
    const late = open_tab();
    await expect_questions(["stream-1"]);

    source.readyState = 0;
    source.emit("error");
    if (is_back_first) source.greet("stream-2");
    answers[0]!(204);
    await settle();
    if (!is_back_first) source.greet("stream-2");
    await expect_questions(["stream-1", "stream-2"]);
    source.emit("changed", "");
    answers[1]!(204);
    await expect_on_stream(late, "stream-2");

    expect(reloads([...tabs, late])).toEqual([2, 0]);
    expect(FakeEventSource.made).toHaveLength(1);
  });

  it("opens no stream once it was closed before the answer", async () => {
    const first = open_shared_events("api/events");
    await vi.waitFor(() => expect(FakeEventSource.made).toHaveLength(1));
    FakeEventSource.made[0]!.greet("stream-1");
    const answers = hold_answers();
    const late = open_shared_events("api/events");
    await expect_questions(["stream-1"]);

    first.close();
    late.close();
    await vi.waitFor(() => expect(FakeEventSource.open_ones).toHaveLength(0));
    answers[0]!(409);
    await settle();

    expect(FakeEventSource.made).toHaveLength(1);
  });
});

// ============================================================================
// Tabs that join while the stream connects
// ============================================================================

describe("tabs that join while the stream connects", () => {
  it("are each asked about once it is open, but not the tab that opened it", async () => {
    const { tabs, source } = await open_tabs_while_connecting(3);
    const answers = hold_answers();
    expect(session_questions).toEqual([]);

    source.greet("stream-1");
    await expect_questions(["stream-1", "stream-1"]);
    source.emit("changed", "");
    for (const answer of answers) answer(204);
    for (const tab of tabs) await expect_on_stream(tab, "stream-1");

    expect(reloads(tabs)).toEqual([1, 0, 0]);
    expect(session_questions).toHaveLength(2);
    expect(FakeEventSource.made).toHaveLength(1);
  });

  it("share one new stream when they are of another session", async () => {
    const { tabs, source } = await open_tabs_while_connecting(3);
    const answers = hold_answers();
    source.greet("stream-1");
    await expect_questions(["stream-1", "stream-1"]);

    for (const answer of answers) answer(409);
    await vi.waitFor(() => expect(FakeEventSource.made).toHaveLength(2));
    await settle();
    FakeEventSource.made[1]!.greet("stream-2");
    await expect_questions(["stream-1", "stream-1", "stream-2"]);
    answers[2]!(204);
    for (const tab of tabs) await expect_on_stream(tab, "stream-2");

    expect(reloads(tabs)).toEqual([1, 0, 0]);
    expect(FakeEventSource.made).toHaveLength(2);
  });

  it("open a stream themselves when the first tab's is refused", async () => {
    const { tabs, source } = await open_tabs_while_connecting(3);

    source.refuse();
    await vi.waitFor(() => expect(FakeEventSource.made).toHaveLength(2));
    FakeEventSource.made[1]!.greet("stream-2");
    for (const tab of tabs.slice(1)) await expect_on_stream(tab, "stream-2");
    expect(asked_about()).toEqual(["stream-2"]);

    vi.advanceTimersByTime(5000);
    await expect_on_stream(tabs[0]!, "stream-2");
    expect(reloads(tabs)).toEqual([1, 0, 0]);
    expect(FakeEventSource.made).toHaveLength(2);
  });

  it("wait through the browser's own tries, also when the first tab is gone", async () => {
    const first = open_shared_events("api/events");
    await vi.waitFor(() => expect(FakeEventSource.made).toHaveLength(1));
    const late = open_tab();
    await settle();
    const source = FakeEventSource.made[0]!;

    source.emit("error");
    first.close();
    await settle();
    source.greet("stream-1");
    await expect_on_stream(late, "stream-1");

    expect(asked_about()).toEqual(["stream-1"]);
    expect(FakeEventSource.made).toHaveLength(1);
  });

  it("open none when they left before the first tab's was refused", async () => {
    open_shared_events("api/events");
    await vi.waitFor(() => expect(FakeEventSource.made).toHaveLength(1));
    const late = open_shared_events("api/events");
    await settle();

    late.close();
    await settle();
    FakeEventSource.made[0]!.refuse();
    await settle();

    expect(FakeEventSource.made).toHaveLength(1);
  });

  it("wait for the greeting of a stream the browser opened again", async () => {
    const { tabs, source } = await open_tabs(1);
    source.readyState = 0;
    source.emit("error");
    source.readyState = 1;
    source.emit("open");
    const late = open_tab();
    await settle();
    expect(session_questions).toEqual([]);

    source.emit("hello", "stream-2");
    await expect_on_stream(late, "stream-2");

    expect(asked_about()).toEqual(["stream-2"]);
    expect(FakeEventSource.made).toHaveLength(1);
    expect(reloads([...tabs, late])).toEqual([1, 0]);
  });
});

// ============================================================================
// The worker itself
// ============================================================================

describe("the worker", () => {
  it("is replaced when it stopped answering, and the tab catches up once", async () => {
    const { tabs } = await open_tabs(1);
    vi.advanceTimersByTime(20_000);
    await settle();
    vi.advanceTimersByTime(20_000);
    await settle();
    expect(FakeSharedWorker.started).toBe(1);

    for (const port of FakeSharedWorker.ports) port.onmessage = null;
    FakeSharedWorker.host = create_events_host();
    vi.advanceTimersByTime(20_000);
    await settle();
    vi.advanceTimersByTime(20_000);
    await settle();
    expect(FakeSharedWorker.started).toBe(2);
    FakeEventSource.made.at(-1)!.greet("stream-2");
    await settle();

    expect(reloads(tabs)).toEqual([1]);
    expect(await tabs[0]!.save()).toMatch(/^stream-2\.\d+$/);
  });

  it.each([
    ["does not exist", () => vi.stubGlobal("SharedWorker", undefined), 0],
    ["cannot be started", () => vi.stubGlobal("SharedWorker", class { constructor() { throw new Error("not allowed"); } }), 0],
    ["cannot be loaded", () => void (FakeSharedWorker.fails_to_load = true), 0],
    ["never answers", () => void (FakeSharedWorker.is_dead = true), 20_000],
  ])("leaves each tab a stream of its own where it %s", async (_case, arrange, wait) => {
    arrange();
    const tabs = [open_tab(), open_tab()];
    const heard = vi.fn();
    tabs[0]!.api.on_event!("reply", heard);
    await settle();
    vi.advanceTimersByTime(wait);

    expect(FakeEventSource.made).toHaveLength(2);
    FakeEventSource.made.forEach((source, index) => source.greet(`own-${index}`));
    FakeEventSource.made[0]!.emit("reply", JSON.stringify("Hello"));
    FakeEventSource.made[1]!.emit("changed", "");
    expect(reloads(tabs)).toEqual([0, 1]);
    expect(heard.mock.calls).toEqual([["Hello"]]);
    expect(await tabs[1]!.save()).toBe("own-1");

    FakeEventSource.made[0]!.refuse();
    vi.advanceTimersByTime(5000);
    await settle();
    vi.advanceTimersByTime(wait);
    expect(FakeEventSource.open_ones).toHaveLength(2);
  });
});
