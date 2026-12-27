// A live two-way stream one device opens to a command on another: ordered JSON messages and raw bytes, each sealed under
// a key made for that stream alone, with credit so a slow reader stops the sender. The opening is sealed with the two
// devices' own keys as every peer call is, and the device asked checks its own list before anything runs. Nothing is
// stored or queued: a device that cannot be reached now is an error. See docs/permissions.md.

// ── Imports ──────────────────────────────────────────────────────────────────

import nacl from "tweetnacl";

import { DeviceStreamError, longest_stream_message, type DeviceStreamBase, type StreamEnd, type StreamOpened, type StreamPart, type StreamRead } from "./sync_protocol.ts";
import { from_base64, open_sealed, seal, to_base64 } from "./sync_seal.ts";

export { DeviceStreamError, longest_stream_message } from "./sync_protocol.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface DeviceStream extends DeviceStreamBase {
  // Aborts once the stream is over, however it ended.
  signal: AbortSignal;
}

// Whole frames each way between two devices, as peer_wire gives them over libp2p or a test does in memory.
export interface StreamWire {
  // Rejects once the other end has closed or the connection dropped.
  read: () => Promise<Uint8Array>;
  // Resolves once the transport takes more.
  write: (frame: Uint8Array) => Promise<void>;
  // Lets what was written go out, then closes this end.
  close: () => Promise<void>;
  abort: (reason: Error) => void;
}

// Opens a wire to a device at an address, or rejects when it cannot.
export type OpenWire = (address: string, signal: AbortSignal) => Promise<StreamWire>;

export interface StreamTimes {
  // How often a quiet end says it is still there, and how long without a word before the connection counts as dropped.
  ping_ms?: number;
  silent_ms?: number;
}

// ── Settings ─────────────────────────────────────────────────────────────────

// How far a sender may run ahead of the reader, and what each message costs beside its bytes, so empty ones are bounded too.
export const stream_window = 1024 * 1024;
const message_cost = 64;
// The largest frame on the wire: a message, its kind and its seal; an opening carries its arguments within the same size.
export const longest_stream_frame = longest_stream_message + 4096;
const default_ping_ms = 15_000;
const default_silent_ms = 45_000;
// How long the other end has to answer an opening, and to close after the stream is over.
export const stream_open_ms = 10_000;
const closing_ms = 5000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ── Channel ──────────────────────────────────────────────────────────────────

const kind_json = 0;
const kind_bytes = 1;
const kind_control = 2;

type Control =
  // The opener's first frame, which shows it made the opening just now, so a recorded one replayed runs nothing.
  | { t: "go" }
  | { t: "credit"; bytes: number }
  // Nothing more from this end.
  | { t: "end" }
  // The command finished, so the stream is over.
  | { t: "done" }
  | { t: "fail"; reason: string }
  | { t: "cancel"; reason: string }
  | { t: "ping" };

// One end of an open stream, with what only the end that answers may say.
export interface Channel extends DeviceStream {
  // The command finished: what it sent goes out, then the stream is over.
  done: () => Promise<void>;
  // The command failed, in words the other end is told.
  fail: (reason: string) => void;
  // Resolves once the opener's first frame arrived.
  gone: Promise<void>;
}

interface ChannelOptions extends StreamTimes {
  // The shared key of the two one-time keys made for this stream.
  key: Uint8Array;
  role: "opener" | "answerer";
}

// Each direction counts its own frames in the nonce, so one lost, repeated, reordered or sent back does not open.
function nonce_of(role: "opener" | "answerer", count: number): Uint8Array {
  const nonce = new Uint8Array(nacl.secretbox.nonceLength);
  nonce[0] = role === "opener" ? 1 : 2;
  new DataView(nonce.buffer).setBigUint64(16, BigInt(count));
  return nonce;
}

function words_of(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stream_channel(wire: StreamWire, options: ChannelOptions): Channel {
  const { key, role } = options;
  const other_role = role === "opener" ? "answerer" : "opener";
  const ping_ms = options.ping_ms ?? default_ping_ms;
  const silent_ms = options.silent_ms ?? default_silent_ms;

  const inbox: { value: unknown; cost: number }[] = [];
  let sent_frames = 0;
  let read_frames = 0;
  // What this end may still send, and what the other sent that this end has not granted back yet.
  let credit = stream_window;
  let ungranted = 0;
  let consumed = 0;
  let my_end = false;
  let their_end = false;
  let over: { failure: DeviceStreamError | null } | null = null;
  let last_heard = Date.now();
  let last_wrote = Date.now();
  let waiters: (() => void)[] = [];
  const stopped = new AbortController();
  const closed = Promise.withResolvers<void>();
  const gone = Promise.withResolvers<void>();
  // Both may end with no one looking at them.
  closed.promise.catch(() => {});
  gone.promise.catch(() => {});

  // Wakes everything waiting for a message, for credit or for the end; each looks again at what it waits for.
  function wake(): void {
    const woken = waiters;
    waiters = [];
    for (const each of woken) each();
  }
  const changed = (): Promise<void> => new Promise((resolve) => void waiters.push(resolve));

  // ── Writing ──────────────────────────────────────────────────────────────

  let writing: Promise<void> = Promise.resolve();
  // Sealed only as it goes out, so the count in the nonce is the order on the wire.
  function write(kind: number, payload: Uint8Array): Promise<void> {
    const written = writing.then(async () => {
      const plain = new Uint8Array(1 + payload.length);
      plain[0] = kind;
      plain.set(payload, 1);
      last_wrote = Date.now();
      await wire.write(nacl.secretbox(plain, nonce_of(role, sent_frames++), key));
    });
    writing = written.catch((error: unknown) => finish(new DeviceStreamError("lost", `The connection dropped: ${words_of(error)}`)));
    return written;
  }
  const tell = (control: Control): void => void write(kind_control, encoder.encode(JSON.stringify(control))).catch(() => {});

  // ── Ending ───────────────────────────────────────────────────────────────

  // Ends the stream once, telling the other end why when there is something to tell and a connection to tell it over.
  function finish(failure: DeviceStreamError | null, farewell?: Control): void {
    if (over) return;
    over = { failure };
    clearInterval(pinging);
    if (failure?.state === "cancelled") inbox.length = 0;
    if (farewell) tell(farewell);
    void writing.then(() => wire.close()).catch(() => {});
    // Data the other end still has on the way is read and dropped until it closes too, for a short while.
    leaving = setTimeout(() => wire.abort(new Error("the stream is over")), closing_ms);
    if (failure) {
      closed.reject(failure);
      gone.reject(failure);
    } else closed.resolve();
    stopped.abort(failure ?? new DeviceStreamError("closed", "The stream is over."));
    wake();
  }
  let leaving: ReturnType<typeof setTimeout> | undefined;

  // A dead connection may never say so, so each end speaks up while quiet and listens for the other.
  const pinging = setInterval(() => {
    const now = Date.now();
    if (now - last_heard > silent_ms) {
      finish(new DeviceStreamError("lost", "The connection dropped: the other device went quiet."));
      wire.abort(new Error("the other device went quiet"));
    } else if (now - last_wrote >= ping_ms) tell({ t: "ping" });
  }, Math.min(ping_ms, silent_ms));

  // ── Reading ──────────────────────────────────────────────────────────────

  function take_control(control: Control): void {
    if (control.t === "go") gone.resolve();
    else if (control.t === "credit" && Number.isInteger(control.bytes) && control.bytes > 0) credit = Math.min(stream_window, credit + control.bytes);
    else if (control.t === "end") their_end = true;
    else if (control.t === "done" && role === "opener") finish(null);
    else if (control.t === "fail" && role === "opener") finish(new DeviceStreamError("failed", String(control.reason)));
    else if (control.t === "cancel") finish(new DeviceStreamError("cancelled", String(control.reason)));
  }

  function take(frame: Uint8Array): void {
    const plain = nacl.secretbox.open(frame, nonce_of(other_role, read_frames++), key);
    if (!plain || plain.length === 0) throw new Error("a message was not sealed by the other device for this stream");
    last_heard = Date.now();
    const payload = plain.subarray(1);
    if (plain[0] === kind_control) take_control(JSON.parse(decoder.decode(payload)) as Control);
    else if (plain[0] === kind_json || plain[0] === kind_bytes) {
      const cost = payload.length + message_cost;
      if (their_end || ungranted >= stream_window) throw new Error("the other device sent more than it was let");
      ungranted += cost;
      inbox.push({ value: plain[0] === kind_bytes ? payload : (JSON.parse(decoder.decode(payload)) as unknown), cost });
    }
    wake();
  }

  async function keep_reading(): Promise<void> {
    try {
      for (;;) {
        const frame = await wire.read();
        if (!over) take(frame);
      }
    } catch (error) {
      if (!over) {
        finish(new DeviceStreamError("lost", `The connection dropped: ${words_of(error)}`));
        wire.abort(error instanceof Error ? error : new Error(words_of(error)));
      }
      clearTimeout(leaving);
    }
  }

  // What was read lets the other end send as much again, told a quarter of the window at a time.
  function grant(cost: number): void {
    consumed += cost;
    if (consumed < stream_window / 4 || over || their_end) return;
    ungranted -= consumed;
    tell({ t: "credit", bytes: consumed });
    consumed = 0;
  }

  async function receive(): Promise<unknown> {
    for (;;) {
      const next = inbox.shift();
      if (next) {
        grant(next.cost);
        return next.value;
      }
      if (over?.failure) throw over.failure;
      if (over || their_end) return undefined;
      await changed();
    }
  }

  // ── Sending ──────────────────────────────────────────────────────────────

  let sending: Promise<void> = Promise.resolve();
  function in_turn(work: () => Promise<void>): Promise<void> {
    const turn = sending.then(work);
    sending = turn.catch(() => {});
    return turn;
  }
  const ended_error = (): DeviceStreamError => over?.failure ?? new DeviceStreamError("closed", "The stream is over.");

  async function send(message: unknown): Promise<void> {
    if (my_end) throw new DeviceStreamError("closed", "This end of the stream is closed.");
    const is_raw = message instanceof Uint8Array;
    const text = is_raw ? undefined : JSON.stringify(message);
    if (!is_raw && text === undefined) throw new Error("A stream carries JSON or bytes; undefined is neither.");
    // Copied, so the caller may use its own array again at once.
    const payload = is_raw ? message.slice() : encoder.encode(text);
    if (payload.length > longest_stream_message) throw new Error(`A message on a stream is at most ${longest_stream_message / 1024} KiB; send more as several.`);
    return in_turn(async () => {
      while (!over && credit <= 0) await changed();
      if (over) throw ended_error();
      credit -= payload.length + message_cost;
      await write(is_raw ? kind_bytes : kind_json, payload).catch(() => {
        throw ended_error();
      });
    });
  }

  function close(): Promise<void> {
    if (my_end) return sending;
    my_end = true;
    return in_turn(async () => {
      if (!over) tell({ t: "end" });
    });
  }

  function cancel(reason = "It was cancelled."): void {
    finish(new DeviceStreamError("cancelled", reason), { t: "cancel", reason });
  }

  void keep_reading();
  if (role === "opener") tell({ t: "go" });

  return {
    send, receive, close, cancel,
    get waiting() {
      return inbox.length;
    },
    signal: stopped.signal,
    closed: closed.promise,
    gone: gone.promise,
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
        // Left early, as by a break: nobody reads the rest, so the other end is told to stop.
        if (!finished) cancel("The reader stopped.");
      }
    },
    done: () => {
      my_end = true;
      return in_turn(async () => finish(null, { t: "done" }));
    },
    fail: (reason) => finish(new DeviceStreamError("failed", reason), { t: "fail", reason }),
  };
}

// ── Opening ──────────────────────────────────────────────────────────────────

// This device and the other, with the keys the opening and its answer are sealed with.
export interface StreamKeys {
  me: string;
  secret_key: string;
}

// The first byte of an answer: words anyone could have sent, or a sealed answer.
const answer_plain = 0;
const answer_sealed = 1;

interface Opening {
  kind: "stream";
  from: string;
  to: string;
  at: number;
  command: string;
  args: unknown;
  // The opener's one-time public key for this stream.
  key: string;
}

interface OpeningAnswer {
  kind: "stream_answer";
  from: string;
  reply_to: string;
  key?: string;
  refused?: string;
}

// Rejects when the wait is over first, aborting the wire so nothing stays half open.
async function within<Result>(wire: StreamWire, signal: AbortSignal, work: Promise<Result>): Promise<Result> {
  if (signal.aborted) wire.abort(new Error("stopped waiting"));
  const stop = () => wire.abort(signal.reason instanceof Error ? signal.reason : new Error("stopped waiting"));
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await work;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

// Opens a stream to a command over a wire that reached the device; rejects with its reason when it refuses.
export async function open_over(wire: StreamWire, keys: StreamKeys, other: { device: string; public_key: string; name: string }, command: string, args: unknown, signal: AbortSignal, times: StreamTimes = {}): Promise<Channel> {
  const one_time = nacl.box.keyPair();
  const opening: Opening = { kind: "stream", from: keys.me, to: other.device, at: Date.now(), command, args: args ?? null, key: to_base64(one_time.publicKey) };
  const sealed = seal(opening, undefined, other.public_key, keys.secret_key);
  if (sealed.body.length > longest_stream_frame) {
    wire.abort(new Error("the arguments are too long"));
    throw new Error("The arguments are too long to open a stream with; send them on it.");
  }
  const answer = await within(wire, signal, (async () => {
    await wire.write(encoder.encode(JSON.stringify({ device: keys.me })));
    await wire.write(sealed.body);
    return wire.read();
  })());
  const refused = (reason: string): DeviceStreamError => {
    void wire.close().catch(() => {});
    return new DeviceStreamError("refused", reason);
  };
  if (answer[0] !== answer_sealed) throw refused(`${other.name} answered: ${decoder.decode(answer.subarray(1))}`);
  const said = open_sealed(answer.subarray(1), other.public_key, keys.secret_key)?.json as OpeningAnswer | undefined;
  if (!said || said.kind !== "stream_answer" || said.from !== other.device || said.reply_to !== sealed.nonce) throw refused(`The answer was not sealed by ${other.name}.`);
  if (typeof said.key !== "string") throw refused(said.refused ?? "Not allowed on this device.");
  return stream_channel(wire, { key: nacl.box.before(from_base64(said.key), one_time.secretKey), role: "opener", ...times });
}

// ── Answering ────────────────────────────────────────────────────────────────

// What the device asked knows and does, for each stream opened to it.
export interface StreamAnswerer {
  keys: StreamKeys;
  public_key_of: (device: string) => string | undefined;
  // Why an opening made at that time under that nonce is not taken, such as one seen before; null for one that is.
  stale: (nonce: string, at: number) => string | null;
  // Why the device may not open the command now, by this device's own list; null when it may.
  refusal: (command: string, from: string) => string | null;
  // Runs the command with the stream; the stream is over once it is.
  run: (command: string, stream: DeviceStream, args: unknown, from: string) => Promise<unknown>;
  // Told of each stream refused, started and over, for this device's record.
  record?: (id: string, from: string, command: string, state: "refused" | "failed" | "done", reason: string) => void;
  // How often an open stream's grant is looked at again, a second unless set.
  recheck_ms?: number;
}

// Answers one wire another device opened, to its end.
export async function answer_wire(wire: StreamWire, answerer: StreamAnswerer, times: StreamTimes = {}): Promise<void> {
  const { keys } = answerer;
  const opening_time = AbortSignal.timeout(stream_open_ms);
  const plainly = async (words: string): Promise<void> => {
    await wire.write(join_byte(answer_plain, encoder.encode(words)));
    await wire.close();
  };
  const [head, body] = await within(wire, opening_time, (async () => [await wire.read(), await wire.read()] as const)());
  const from = (JSON.parse(decoder.decode(head)) as { device?: unknown } | null)?.device;
  const key = typeof from === "string" ? answerer.public_key_of(from) : undefined;
  if (typeof from !== "string" || !key) return plainly("this device is not paired with that one");
  const opened = open_sealed(body, key, keys.secret_key);
  const opening = opened?.json as Opening | undefined;
  if (!opened || opening?.kind !== "stream" || opening.from !== from || typeof opening.command !== "string" || typeof opening.key !== "string") return plainly("the call was not sealed for this device");
  const stale = opening.to === keys.me ? answerer.stale(opened.nonce, Number(opening.at)) : "the call was meant for another device";
  if (stale !== null) return plainly(stale);

  const say = (answer: Pick<OpeningAnswer, "key" | "refused">): Promise<void> => {
    const said: OpeningAnswer = { kind: "stream_answer", from: keys.me, reply_to: opened.nonce, ...answer };
    return wire.write(join_byte(answer_sealed, seal(said, undefined, key, keys.secret_key).body));
  };
  const { command } = opening;
  // An id of this device's own, so the other cannot name a request waiting here.
  const id = crypto.randomUUID();
  const refusal = answerer.refusal(command, from);
  if (refusal !== null) {
    answerer.record?.(id, from, command, "refused", refusal);
    await say({ refused: refusal });
    return wire.close();
  }

  const one_time = nacl.box.keyPair();
  const their_key = from_base64(opening.key);
  if (their_key.length !== nacl.box.publicKeyLength) return plainly("the call was not sealed for this device");
  await say({ key: to_base64(one_time.publicKey) });
  const channel = stream_channel(wire, { key: nacl.box.before(their_key, one_time.secretKey), role: "answerer", ...times });
  await within(wire, opening_time, channel.gone);

  // A grant lowered, run out or taken away ends the streams it opened.
  const checking = setInterval(() => {
    try {
      const now = answerer.refusal(command, from);
      if (now !== null) channel.cancel(now);
    } catch {
      // The list cannot be read this moment, as while a restore swaps the database; the next look is a second away.
    }
  }, answerer.recheck_ms ?? 1000);
  channel.signal.addEventListener("abort", () => clearInterval(checking), { once: true });
  answerer.record?.(id, from, command, "failed", "It stopped while it ran.");
  try {
    await answerer.run(command, channel, opening.args, from);
    await channel.done();
  } catch (error) {
    channel.fail(words_of(error));
  }
  // However the command took it, a stream the connection or a cancel ended says so in the record.
  const ended = await channel.closed.then(() => null, (error: DeviceStreamError) => error);
  if (ended?.state === "cancelled") answerer.record?.(id, from, command, "done", ended.message);
  else answerer.record?.(id, from, command, ended ? "failed" : "done", ended?.message ?? "");
}

function join_byte(first: number, rest: Uint8Array): Uint8Array {
  const joined = new Uint8Array(1 + rest.length);
  joined[0] = first;
  joined.set(rest, 1);
  return joined;
}

// ── Echo ─────────────────────────────────────────────────────────────────────

// Sends back every message as it came, until the other end closes.
export async function echo_stream(stream: DeviceStream): Promise<void> {
  for await (const message of stream) await stream.send(message);
}

// ── A page's streams ─────────────────────────────────────────────────────────

// How long the daemon holds a page's read open, and how long after the page's last word its stream is let go.
const page_wait_ms = 20_000;
const page_gone_ms = 60_000;
const page_read_bytes = 512 * 1024;
const most_page_parts = 256;

export interface PageStreamMethods {
  open_stream: (device: string, command: string, args?: unknown) => Promise<StreamOpened>;
  send_to_stream: (id: string, parts: StreamPart[]) => Promise<void>;
  receive_from_stream: (id: string, most?: number) => Promise<StreamRead>;
  close_stream: (id: string) => Promise<void>;
  cancel_stream: (id: string, reason?: string) => void;
}

export function stream_end_of(error: unknown): StreamEnd {
  return error instanceof DeviceStreamError ? { state: error.state, reason: error.message } : { state: "failed", reason: words_of(error) };
}

// The streams a page opened through its own daemon, each held here under an id the page reads and sends by.
export function page_streams(open: (device: string, command: string, args?: unknown) => Promise<DeviceStream>, times: { wait_ms?: number; gone_ms?: number } = {}): PageStreamMethods {
  const wait_ms = times.wait_ms ?? page_wait_ms;
  const gone_ms = times.gone_ms ?? page_gone_ms;
  interface Held {
    stream: DeviceStream;
    // A read that outlasted one call, taken up by the next, so no message falls between two.
    reading: Promise<unknown> | null;
    no_more: boolean;
    going: ReturnType<typeof setTimeout> | undefined;
  }
  const held = new Map<string, Held>();

  function let_go(id: string): void {
    clearTimeout(held.get(id)?.going);
    held.delete(id);
  }

  function heard_from(id: string): Held {
    const entry = held.get(id);
    if (!entry) throw new Error("That stream is no longer open.");
    clearTimeout(entry.going);
    entry.going = setTimeout(() => {
      let_go(id);
      entry.stream.cancel("The page that opened it went away.");
    }, gone_ms);
    return entry;
  }

  // What the promise gave, or undefined once the wait is over.
  async function wait_for<Result>(promise: Promise<Result>): Promise<{ value: Result } | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<undefined>((resolve) => (timer = setTimeout(resolve, wait_ms, undefined)));
    try {
      return await Promise.race([promise.then((value) => ({ value })), waited]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    open_stream: async (device, command, args) => {
      let stream: DeviceStream;
      try {
        stream = await open(device, command, args);
      } catch (error) {
        if (error instanceof DeviceStreamError) return { end: stream_end_of(error) };
        throw error;
      }
      const id = crypto.randomUUID();
      held.set(id, { stream, reading: null, no_more: false, going: undefined });
      heard_from(id);
      return { id };
    },

    send_to_stream: async (id, parts) => {
      const { stream } = heard_from(id);
      if (!Array.isArray(parts)) throw new Error("send a list of messages");
      for (const part of parts) await stream.send("bytes" in part ? from_base64(part.bytes) : part.json);
    },

    receive_from_stream: async (id, most = most_page_parts) => {
      const entry = heard_from(id);
      const parts: StreamPart[] = [];
      if (most <= 0) return { parts };
      let size = 0;
      try {
        // Once there is nothing more to read, only the end is left to wait for.
        while (!entry.no_more && (parts.length === 0 || (entry.stream.waiting > 0 && size < page_read_bytes && parts.length < most))) {
          entry.reading ??= entry.stream.receive();
          entry.reading.catch(() => {});
          const read = await wait_for(entry.reading);
          if (!read) return { parts };
          entry.reading = null;
          if (read.value === undefined) entry.no_more = true;
          else if (read.value instanceof Uint8Array) parts.push({ bytes: to_base64(read.value) });
          else parts.push({ json: read.value });
          size += read.value instanceof Uint8Array ? read.value.length : JSON.stringify(read.value ?? null).length;
          if (entry.no_more) return { parts, no_more: true };
        }
        if (!entry.no_more) return { parts };
        if (!(await wait_for(entry.stream.closed))) return { parts, no_more: true };
        let_go(id);
        return { parts, no_more: true, end: { state: "closed", reason: "" } };
      } catch (error) {
        let_go(id);
        return { parts, end: stream_end_of(error) };
      }
    },

    close_stream: async (id) => heard_from(id).stream.close(),

    cancel_stream: (id, reason) => {
      const stream = held.get(id)?.stream;
      let_go(id);
      stream?.cancel(reason);
    },
  };
}
