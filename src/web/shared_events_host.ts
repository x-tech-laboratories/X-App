// The shared worker's side of web/shared_events: holds one event stream per address and passes what comes to every tab
// that joined it, so many tabs take one of the browser's six connections to the server.

// ── Messages ─────────────────────────────────────────────────────────────────

export type TabMessage =
  | { ask: "join"; url: string; hello_event: string; names: string[] }
  | { ask: "listen"; name: string }
  | { ask: "leave" }
  | { ask: "ping" };

export type HostMessage =
  | { say: "here" }
  | { say: "opened" }
  // The server refused the stream, and the tab is forgotten until it joins again.
  | { say: "refused" }
  | { say: "event"; name: string; data: string };

// An event for all tabs of this stream but one, as server/events sends it.
interface SentExceptTab {
  tab: string;
  event?: string;
  data: string;
}

// ── Settings ─────────────────────────────────────────────────────────────────

const except_tab_event = "except_tab";
const ask_again_in_milliseconds = 3000;

// ── Stream ───────────────────────────────────────────────────────────────────

interface Tab {
  id: string;
  names: Set<string>;
  tell: (message: HostMessage) => void;
}

class SharedStream {
  private readonly tabs = new Set<Tab>();
  // The tabs that hear the stream; the others still wait for the server's word on their session.
  private readonly joined = new Set<Tab>();
  // The tabs whose session is asked about once the server greets the stream.
  private readonly waiting = new Set<Tab>();
  private source: EventSource | null = null;
  private heard_names = new Set<string>();
  // The server's id for the stream, "" while it connects.
  private stream_id = "";
  private readonly url: string;
  private readonly hello_event: string;

  constructor(url: string, hello_event: string) {
    this.url = url;
    this.hello_event = hello_event;
  }

  get is_empty(): boolean {
    return this.tabs.size === 0;
  }

  join(tab: Tab): void {
    this.tabs.add(tab);
    for (const name of tab.names) this.hear(name);
    void this.admit(tab);
  }

  leave(tab: Tab): void {
    this.tabs.delete(tab);
    this.joined.delete(tab);
    this.waiting.delete(tab);
    if (!this.is_empty) return;
    this.source?.close();
    this.source = null;
  }

  // Listens on the stream once for each name, however many tabs ask for it.
  hear(name: string): void {
    const source = this.source;
    if (source === null || this.heard_names.has(name)) return;
    this.heard_names.add(name);
    source.addEventListener(name, (event) => {
      if (this.source === source) this.on_event(name, (event as MessageEvent<string | undefined>).data);
    });
  }

  private open(): void {
    this.source?.close();
    this.source =new EventSource(this.url);
    this.stream_id = "";
    this.heard_names = new Set();
    for (const name of ["open", "error", this.hello_event, except_tab_event]) this.hear(name);
    for (const tab of this.tabs) for (const name of tab.names) this.hear(name);
  }

  // An open stream belongs to the session it was opened with, so the server is asked whether the tab is in the same one.
  private async admit(tab: Tab): Promise<void> {
    // The tab whose join opens the stream is in its session already.
    if (this.source === null) {
      this.open();
      return void this.joined.add(tab);
    }
    const stream_id = this.stream_id;
    if (stream_id === "") return void this.waiting.add(tab);
    const status = await this.session_status(stream_id);
    if (!this.tabs.has(tab)) return;
    // The answer was about a stream that is gone.
    if (this.stream_id !== stream_id) return this.admit(tab);
    if (status === null) return void setTimeout(() => this.tabs.has(tab) && void this.admit(tab), ask_again_in_milliseconds);
    if (status === 204) {
      this.joined.add(tab);
      tab.tell({ say: "opened" });
      this.greet(tab);
    } else if (status === 409 || status === 200) {
      this.open();
      this.joined.add(tab);
    } else this.refuse(tab);
  }

  private admit_waiting(): void {
    const tabs = [...this.waiting];
    this.waiting.clear();
    for (const tab of tabs) void this.admit(tab);
  }

  // The answer's status, or null when the server did not answer.
  private async session_status(stream_id: string): Promise<number | null> {
    const address = new URL(this.url);
    address.searchParams.set("same_session_as", stream_id);
    try {
      const reply = await fetch(address, { cache: "no-store" });
      void reply.body?.cancel();
      return reply.status;
    } catch {
      return null;
    }
  }

  // EventSource's own open and error events carry no data; events the server sent by those names do.
  private on_event(name: string, data: string | undefined): void {
    if (data === undefined) {
      if (name === "open") for (const tab of this.joined) tab.tell({ say: "opened" });
      else {
        this.stream_id = "";
        // 2 is EventSource.CLOSED: the browser gave the stream up, while a dropped one it opens again by itself.
        if (this.source?.readyState !== 2) return;
        this.source = null;
        for (const tab of this.joined) this.refuse(tab);
        // The refusal was for another tab's session, so the first of these opens the stream anew.
        this.admit_waiting();
      }
    } else if (name === this.hello_event) {
      this.stream_id = data;
      for (const tab of this.joined) this.greet(tab);
      this.admit_waiting();
    } else if (name === except_tab_event) {
      const sent = JSON.parse(data) as SentExceptTab;
      this.pass_on(sent.event ?? "message", sent.data, sent.tab);
    } else this.pass_on(name, data);
  }

  private pass_on(name: string, data: string, except_tab?: string): void {
    for (const tab of this.joined) if (tab.id !== except_tab && tab.names.has(name)) tab.tell({ say: "event", name, data });
  }

  // Each tab gets a client id of its own on the one stream.
  private greet(tab: Tab): void {
    tab.tell({ say: "event", name: this.hello_event, data: `${this.stream_id}.${tab.id}` });
  }

  private refuse(tab: Tab): void {
    this.tabs.delete(tab);
    this.joined.delete(tab);
    tab.tell({ say: "refused" });
  }
}

// ── Host ─────────────────────────────────────────────────────────────────────

// Returns what takes each tab's port as it connects to the worker.
export function create_events_host(): (port: MessagePort) => void {
  const streams = new Map<string, SharedStream>();
  let tab_count = 0;

  return (port) => {
    const tab: Tab = { id: String(++tab_count), names: new Set(), tell: (message) => port.postMessage(message) };
    let url = "";
    const leave = (): void => {
      const stream = streams.get(url);
      stream?.leave(tab);
      if (stream?.is_empty) streams.delete(url);
    };
    port.onmessage = ({ data: message }: MessageEvent<TabMessage>) => {
      if (message.ask === "ping") tab.tell({ say: "here" });
      else if (message.ask === "leave") leave();
      else if (message.ask === "listen") {
        tab.names.add(message.name);
        streams.get(url)?.hear(message.name);
      } else {
        url = message.url;
        for (const name of message.names) tab.names.add(name);
        let stream = streams.get(url);
        if (!stream) streams.set(url, (stream = new SharedStream(url, message.hello_event)));
        stream.join(tab);
      }
    };
    // A crashed tab says no goodbye; browsers that know this event tell of it.
    port.addEventListener("close", leave);
  };
}
