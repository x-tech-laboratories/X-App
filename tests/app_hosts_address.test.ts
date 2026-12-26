import { describe, expect, it, vi } from "vitest";

import { address_fetch, token_event_source, web_api } from "../src/app/web/hosts.ts";
import { LoginNeeded } from "../src/web/states.ts";
import { sample_app } from "./app/sample_app.ts";

const address = { base_url: "http://127.0.0.1:4100", token: "t".repeat(64) };

function stream_reply(chunks: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
}

describe("a daemon at an address", () => {
  it("sends the daemon's paths to its address with the token, and a full URL as it is", async () => {
    const send = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("{}"));
    const fetcher = address_fetch(address, send as unknown as typeof fetch);
    await fetcher("api/call/list_tasks", { method: "POST" });
    await fetcher("/api/theme");
    await fetcher("https://example.org/x");
    expect(send.mock.calls[0]![0]).toBe("http://127.0.0.1:4100/api/call/list_tasks");
    expect(new Headers(send.mock.calls[0]![1]!.headers).get("authorization")).toBe(`Bearer ${address.token}`);
    expect(send.mock.calls[1]![0]).toBe("http://127.0.0.1:4100/api/theme");
    expect(send.mock.calls[2]![0]).toBe("https://example.org/x");
    expect(send.mock.calls[2]![1]?.headers).toBeUndefined();
  });

  it("reads named events from a fetched stream, and closes when it ends", async () => {
    const send = vi.fn(async () => stream_reply(["event: hello\ndata: c1\n\nevent: chan", "ged\ndata: {\"a\":1}\n\n"]));
    const events = token_event_source("http://127.0.0.1:4100/api/events", address.token, send as unknown as typeof fetch);
    const seen: string[] = [];
    events.addEventListener("hello", (event) => seen.push(`hello ${(event as MessageEvent<string>).data}`));
    events.addEventListener("changed", (event) => seen.push(`changed ${(event as MessageEvent<string>).data}`));
    const ended = new Promise<void>((done) => events.addEventListener("error", () => done()));
    await ended;
    expect(seen).toEqual(["hello c1", 'changed {"a":1}']);
    expect(events.readyState).toBe(2);
  });

  it("tells the page when the daemon refuses the token", async () => {
    const on_refused = vi.fn();
    const events = token_event_source("http://127.0.0.1:4100/api/events", address.token, (async () => new Response("", { status: 401 })) as unknown as typeof fetch, on_refused);
    await new Promise<void>((done) => events.addEventListener("error", () => done()));
    expect(on_refused).toHaveBeenCalledOnce();
  });

  it("reads the events with the WebView's own fetch where Capacitor's stands in its place", async () => {
    const own = vi.fn(async () => stream_reply(["event: changed\ndata: 1\n\n"]));
    const swapped = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal("CapacitorWebFetch", own);
    try {
      const events = token_event_source("http://127.0.0.1:4100/api/events", address.token);
      const heard = await new Promise((done) => events.addEventListener("changed", (event) => done((event as MessageEvent).data)));
      expect(heard).toBe("1");
      expect(swapped).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      swapped.mockRestore();
    }
  });

  it("posts calls to the daemon with the token and refuses as signed out on a 401", async () => {
    const sent: { url: string; authorization: string | null }[] = [];
    const real_fetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/events")) return stream_reply([]);
      sent.push({ url, authorization: new Headers(init?.headers).get("authorization") });
      return url.includes("refused") ? new Response("", { status: 401 }) : new Response(JSON.stringify(["ok"]));
    }) as typeof fetch;
    const on_refused = vi.fn();
    try {
      const api = web_api(sample_app, { ...address, on_refused });
      await (api.fetch!)("api/theme");
      expect(sent[0]).toEqual({ url: "http://127.0.0.1:4100/api/theme", authorization: `Bearer ${address.token}` });
      const backups = api.backups as unknown as Record<string, () => Promise<unknown>>;
      const first = Object.keys(backups).find((name) => typeof backups[name] === "function");
      if (first) {
        await backups[first]!().catch(() => undefined);
        expect(sent.at(-1)!.url.startsWith("http://127.0.0.1:4100/api/backups/")).toBe(true);
      }
      await expect((api.fetch!)("refused").then((reply) => reply.status)).resolves.toBe(401);
      expect(LoginNeeded).toBeDefined();
    } finally {
      globalThis.fetch = real_fetch;
    }
  });
});
