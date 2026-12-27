// A page's live stream to a command on another device, opened and held by its own daemon: the same DeviceStream the
// daemon's services get, each message crossing to the daemon in the page's ordinary calls and back in reads it holds open.

import { DeviceStreamError, longest_stream_message, type DeviceStreamBase, type StreamPart, type SyncDeviceClient } from "../sync_protocol.ts";

export { DeviceStreamError } from "../sync_protocol.ts";

export interface DeviceStream extends DeviceStreamBase {
  // Aborts once the stream is over, however it ended.
  signal: AbortSignal;
}

export type StreamClient = Pick<SyncDeviceClient, "open_stream" | "send_to_stream" | "receive_from_stream" | "close_stream" | "cancel_stream">;

// How often a page that is slow to receive says it is still there, and how much goes to the daemon in one call.
const still_here_ms = 20_000;
const most_in_a_call = 512 * 1024;

function checked_size(size: number): number {
  if (size > longest_stream_message) throw new Error(`A message on a stream is at most ${longest_stream_message / 1024} KiB; send more as several.`);
  return size;
}

function to_part(message: unknown): { part: StreamPart; size: number } {
  if (!(message instanceof Uint8Array)) {
    const text = JSON.stringify(message);
    if (text === undefined) throw new Error("A stream carries JSON or bytes; undefined is neither.");
    // Taken as it is now, whatever the caller does to it next.
    return { part: { json: JSON.parse(text) as unknown }, size: checked_size(new TextEncoder().encode(text).length) };
  }
  checked_size(message.length);
  let text = "";
  for (let at = 0; at < message.length; at += 0x8000) text += String.fromCharCode(...message.subarray(at, at + 0x8000));
  const bytes = btoa(text);
  return { part: { bytes }, size: bytes.length };
}

function from_part(part: StreamPart): unknown {
  return "bytes" in part ? Uint8Array.from(atob(part.bytes), (letter) => letter.charCodeAt(0)) : part.json;
}

// Opens the stream through the page's own daemon, such as open_device_stream(page().device!, id, "logs").
export async function open_device_stream(client: StreamClient, device: string, command: string, args?: unknown): Promise<DeviceStream> {
  const opened = await client.open_stream(device, command, args ?? null);
  if (opened.end) throw new DeviceStreamError(opened.end.state, opened.end.reason);
  const { id } = opened;

  const inbox: unknown[] = [];
  let no_more = false;
  let my_end = false;
  let over: { failure: DeviceStreamError | null } | null = null;
  let waiters: (() => void)[] = [];
  const stopped = new AbortController();
  let settle: { resolve: () => void; reject: (failure: Error) => void } = { resolve: () => {}, reject: () => {} };
  const closed = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
  closed.catch(() => {});

  function wake(): void {
    const woken = waiters;
    waiters = [];
    for (const each of woken) each();
  }
  const changed = (): Promise<void> => new Promise((resolve) => void waiters.push(resolve));

  function finish(failure: DeviceStreamError | null): void {
    if (over) return;
    over = { failure };
    if (failure) settle.reject(failure);
    else settle.resolve();
    stopped.abort(failure ?? new DeviceStreamError("closed", "The stream is over."));
    wake();
  }

  // Reads ahead only once the page took what came, so a slow page slows the other device and not its own memory.
  async function keep_reading(): Promise<void> {
    try {
      while (!over) {
        if (inbox.length > 0) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([changed(), new Promise((resolve) => (timer = setTimeout(resolve, still_here_ms)))]);
          clearTimeout(timer);
          if (inbox.length > 0 && !over) await client.receive_from_stream(id, 0);
          continue;
        }
        const read = await client.receive_from_stream(id);
        if (over) return;
        inbox.push(...read.parts.map(from_part));
        if (read.no_more) no_more = true;
        if (read.end) finish(read.end.state === "closed" ? null : new DeviceStreamError(read.end.state, read.end.reason));
        wake();
      }
    } catch (error) {
      finish(new DeviceStreamError("lost", error instanceof Error ? error.message : String(error)));
    }
  }

  async function receive(): Promise<unknown> {
    for (;;) {
      if (inbox.length > 0) {
        const message = inbox.shift();
        if (inbox.length === 0) wake();
        return message;
      }
      if (over?.failure) throw over.failure;
      if (over || no_more) return undefined;
      await changed();
    }
  }

  // Messages sent while a call is on its way go together in the next, in order.
  const outbox: { part: StreamPart; size: number; resolve: () => void; reject: (failure: unknown) => void }[] = [];
  let flushing: Promise<void> | null = null;
  async function flush(): Promise<void> {
    await Promise.resolve();
    while (outbox.length > 0) {
      const batch = [outbox.shift()!];
      let size = batch[0]!.size;
      while (outbox.length > 0 && size + outbox[0]!.size <= most_in_a_call) {
        size += outbox[0]!.size;
        batch.push(outbox.shift()!);
      }
      try {
        if (over) throw over.failure ?? new DeviceStreamError("closed", "The stream is over.");
        await client.send_to_stream(id, batch.map(({ part }) => part));
        for (const { resolve } of batch) resolve();
      } catch (error) {
        for (const { reject } of batch) reject(over?.failure ?? error);
      }
    }
    flushing = null;
  }

  async function send(message: unknown): Promise<void> {
    if (over) throw over.failure ?? new DeviceStreamError("closed", "The stream is over.");
    if (my_end) throw new DeviceStreamError("closed", "This end of the stream is closed.");
    const sized = to_part(message);
    return new Promise((resolve, reject) => {
      outbox.push({ ...sized, resolve, reject });
      flushing ??= flush();
    });
  }

  async function close(): Promise<void> {
    if (my_end) return;
    my_end = true;
    await flushing;
    if (!over) await client.close_stream(id);
  }

  function cancel(reason = "It was cancelled."): void {
    if (over) return;
    inbox.length = 0;
    finish(new DeviceStreamError("cancelled", reason));
    void client.cancel_stream(id, reason).catch(() => {});
  }

  void keep_reading();
  return {
    send, receive, close, cancel,
    get waiting() {
      return inbox.length;
    },
    signal: stopped.signal,
    closed,
    async *[Symbol.asyncIterator]() {
      let finished = false;
      try {
        for (;;) {
          const message = await receive();
          if (message === undefined) break;
          yield message;
        }
        finished = true;
      } finally {
        if (!finished) cancel("The reader stopped.");
      }
    },
  };
}
