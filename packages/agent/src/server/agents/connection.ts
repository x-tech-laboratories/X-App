// One connected agent, as the server sees it: sends it requests and matches each reply by id, and turns its streamed
// output back into a readable stream, granting the agent more credit only as the reader takes what has come. For an agent
// that asked for signed messages, it wraps each message it sends with a counter and the server key's signature.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { KeyObject } from "node:crypto";
import { Readable } from "node:stream";

import { server_message_text, sign_text } from "../../keys.ts";
import {
  clip_text, decode_chunk, encode_message, encode_signed_message, is_agent_message, most_runs_in_reply, parse_agent_message, parse_long_run, parse_long_run_poll, parse_long_runs,
  parse_run_result, type AgentApp, type AgentMessage, type AppMessage, type LongRun, type LongRunPoll, type RequestType, type Requests, type RunResult, type ServerMessage,
} from "../../protocol.ts";
import { AgentError, type Agent, type AgentRunOptions, type AgentStreamOptions, type CommandStream } from "./agent.ts";

// ── Settings ─────────────────────────────────────────────────────────────────

// The server end of an agent's WebSocket, as the ws library hands it over.
export interface ServerSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "message", listener: (data: Buffer | ArrayBuffer | Buffer[], is_binary: boolean) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface ConnectionOptions {
  // How far a stream's output may run ahead of its reader.
  window_in_bytes: number;
  // How long a request other than a run waits for its reply.
  request_timeout_in_milliseconds: number;
  heartbeat_in_milliseconds: number;
}

export type Hello = Omit<Extract<AgentMessage, { type: "hello" }>, "signature" | "agent_nonce">;

// What the server signs each message to one agent with: its own key and this connection's two nonces.
export interface MessageSigning {
  server_key: KeyObject;
  server_nonce: string;
  agent_nonce: string;
}

const socket_open = 1;

// A run's reply may come this long after its own timeout, which the agent enforces, before the server gives up.
const run_reply_slack_in_milliseconds = 30_000;

// The error an agent gives for a failed request is cut to this many characters.
const most_error_length = 16 * 1024;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

// ── Incoming streams ─────────────────────────────────────────────────────────

// A stream's output arriving from the agent, readable as it comes.
class IncomingStream {
  readonly stdout: Readable;
  readonly done: Promise<{ exit_code: number; stderr: string }>;
  private readonly id: string;
  private readonly connection: AgentConnection<unknown>;
  private readonly window: number;
  // Credit the agent still holds: bytes it may send before it hears from us again.
  private outstanding: number;
  private reader_full = false;
  private result: { exit_code: number; stderr: string } | null = null;
  private stdout_closed = false;
  private settle!: (result: { exit_code: number; stderr: string }) => void;

  constructor(id: string, connection: AgentConnection<unknown>, window: number) {
    this.id = id;
    this.connection = connection;
    this.window = window;
    this.outstanding = window;
    this.done = new Promise((resolve) => (this.settle = resolve));
    this.stdout = new Readable({
      read: () => {
        this.reader_full = false;
        this.grant();
      },
      destroy: (error, callback) => {
        if (this.result === null) this.connection.send({ type: "cancel", id: this.id });
        callback(error);
      },
    });
    this.stdout.on("close", () => {
      this.stdout_closed = true;
      this.settle_when_done();
    });
  }

  receive(data: Buffer): void {
    this.outstanding -= data.length;
    if (this.result !== null || this.stdout.destroyed) return;
    if (!this.stdout.push(data)) this.reader_full = true;
    this.grant();
  }

  end(result: { exit_code: number; stderr: string }): void {
    if (this.result !== null) return;
    this.result = result;
    if (!this.stdout.destroyed) this.stdout.push(null);
    this.settle_when_done();
  }

  stop(): void {
    this.stdout.destroy();
  }

  // Tops the agent's credit back up once half of it has been read.
  private grant(): void {
    if (this.reader_full || this.result !== null || this.outstanding > this.window / 2) return;
    this.connection.send({ type: "credit", id: this.id, bytes: this.window - this.outstanding });
    this.outstanding = this.window;
  }

  private settle_when_done(): void {
    if (this.result !== null && this.stdout_closed) this.settle(this.result);
  }
}

// ── Connection ───────────────────────────────────────────────────────────────

export class AgentConnection<Task> implements Agent<Task> {
  readonly host: string;
  readonly hello: Hello;
  readonly connected_epoch = Math.floor(Date.now() / 1000);
  // Takes the app's own messages from the agent that are not replies.
  on_message: ((message: AppMessage) => void) | null = null;
  private readonly socket: ServerSocket;
  private readonly app: AgentApp<Task>;
  private readonly options: ConnectionOptions;
  private readonly pending = new Map<string, Pending>();
  private readonly streams = new Map<string, IncomingStream>();
  private next_id = 1;
  private last_heard = Date.now();
  private readonly heartbeat: NodeJS.Timeout;
  private closed_reason: string | null = null;
  private readonly signing: MessageSigning | null;
  // The counter of the last signed message sent.
  private counter = 0;

  constructor(socket: ServerSocket, app: AgentApp<Task>, host: string, hello: Hello, options: ConnectionOptions, signing: MessageSigning | null = null) {
    this.socket = socket;
    this.signing = signing;
    this.app = app;
    this.host = host;
    this.hello = hello;
    this.options = options;
    this.heartbeat = setInterval(() => this.beat(), options.heartbeat_in_milliseconds);
    this.heartbeat.unref();
  }

  get is_open(): boolean {
    return this.closed_reason === null;
  }

  // Whether every message to this agent goes signed with the server's key.
  get signs_messages(): boolean {
    return this.signing !== null;
  }

  // ── Agent ────────────────────────────────────────────────────────────────

  async run(task: Task, options: AgentRunOptions): Promise<RunResult> {
    try {
      const timeout = options.timeout_in_seconds * 1000 + run_reply_slack_in_milliseconds;
      const reply = await this.send_request("run", { task, stdin: options.stdin ?? null, timeout_in_seconds: options.timeout_in_seconds }, timeout);
      return parse_run_result(reply) ?? { exit_code: -1, stdout: "", stderr: this.malformed("run").message };
    } catch (error) {
      return { exit_code: -1, stdout: "", stderr: (error as Error).message };
    }
  }

  stream(task: Task, options: AgentStreamOptions = {}): CommandStream {
    return this.open_stream((id, window) => ({ type: "stream", id, task, stdin: options.stdin ?? null, window }));
  }

  async start(run_id: string, task: Task, options: AgentStreamOptions = {}): Promise<LongRun> {
    return parse_long_run(await this.send_request("start", { run_id, task, stdin: options.stdin ?? null })) ?? this.reject_malformed("start");
  }

  async poll(run_id: string, offset: number): Promise<LongRunPoll> {
    return parse_long_run_poll(await this.send_request("poll", { run_id, offset })) ?? this.reject_malformed("poll");
  }

  attach(run_id: string, offset: number): CommandStream {
    return this.open_stream((id, window) => ({ type: "attach", id, run_id, offset, window }));
  }

  async stop(run_id: string): Promise<LongRun> {
    return parse_long_run(await this.send_request("stop", { run_id })) ?? this.reject_malformed("stop");
  }

  async forget(run_id: string): Promise<void> {
    await this.send_request("forget", { run_id });
  }

  async runs(): Promise<LongRun[]> {
    return parse_long_runs(await this.send_request("runs", {}), most_runs_in_reply) ?? this.reject_malformed("runs");
  }

  request(type: string, body: Record<string, unknown> = {}): Promise<unknown> {
    return this.send_request(type as RequestType, body as never);
  }

  // ── Socket ───────────────────────────────────────────────────────────────

  send(message: ServerMessage<Task> | AppMessage): void {
    if (!this.is_open || this.socket.readyState !== socket_open) return;
    const text = encode_message(message, this.app);
    this.socket.send(this.signing === null ? text : this.seal(this.signing, text));
  }

  // The message's exact text wrapped with the next counter and the server's signature over this connection, the counter and that text.
  private seal(signing: MessageSigning, text: string): string {
    this.counter++;
    const signed_text = server_message_text(this.app.name, this.host, signing.server_nonce, signing.agent_nonce, this.counter, text);
    return encode_signed_message(text, this.counter, sign_text(signing.server_key, signed_text));
  }

  // Handles one frame from the agent after its hello.
  receive(data: Buffer, is_binary: boolean): void {
    this.last_heard = Date.now();
    if (is_binary) {
      const chunk = decode_chunk(data);
      if (chunk !== null) this.streams.get(chunk.id)?.receive(chunk.data);
      return;
    }
    const message = parse_agent_message(data.toString("utf8"), this.app as AgentApp<unknown>);
    if (message === null) return;
    if (!is_agent_message(message)) {
      this.on_message?.(message);
      return;
    }
    switch (message.type) {
      case "ping":
        this.send({ type: "pong", epoch_ms: message.epoch_ms });
        return;
      case "reply":
      case "failed": {
        const pending = this.pending.get(message.id);
        if (pending === undefined) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        // The agent answered that the request failed, which is not the host being out of reach.
        if (message.type === "reply") pending.resolve(message.value);
        else pending.reject(new AgentError(clip_text(message.error, most_error_length)));
        return;
      }
      case "stream_end":
        this.streams.get(message.id)?.end({ exit_code: message.exit_code, stderr: message.stderr });
        this.streams.delete(message.id);
        return;
      default:
        return;
    }
  }

  // Fails what was waiting and ends each stream; the agent's long runs carry on.
  closed(reason: string): void {
    if (this.closed_reason !== null) return;
    this.closed_reason = reason;
    clearInterval(this.heartbeat);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new AgentError(reason, true));
    }
    this.pending.clear();
    for (const stream of this.streams.values()) stream.end({ exit_code: -1, stderr: reason });
    this.streams.clear();
  }

  close(code: number, reason: string): void {
    this.socket.close(code, reason);
    this.closed(reason);
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  // The error for a reply that is not the shape its request promises, which the caller may try again later.
  private malformed(type: RequestType): AgentError {
    return new AgentError(`The agent on ${this.host} answered a ${type} request with a malformed reply.`, true);
  }

  private reject_malformed(type: RequestType): never {
    throw this.malformed(type);
  }

  private send_request<K extends RequestType>(type: K, body: Requests<Task>[K]["body"], timeout = this.options.request_timeout_in_milliseconds): Promise<Requests<Task>[K]["reply"]> {
    if (!this.is_open) return Promise.reject(new AgentError(this.closed_reason!, true));
    const id = `r${this.next_id++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AgentError(`The agent on ${this.host} did not answer within ${Math.round(timeout / 1000)}s.`, true));
      }, timeout);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.send({ ...body, type, id } as ServerMessage<Task>);
    });
  }

  private open_stream(message: (id: string, window: number) => ServerMessage<Task>): CommandStream {
    const id = `s${this.next_id++}`;
    const stream = new IncomingStream(id, this as AgentConnection<unknown>, this.options.window_in_bytes);
    if (!this.is_open) {
      stream.end({ exit_code: -1, stderr: this.closed_reason! });
    } else {
      this.streams.set(id, stream);
      this.send(message(id, this.options.window_in_bytes));
    }
    return { stdout: stream.stdout, done: stream.done, stop: () => stream.stop() };
  }

  // Pings the agent, or drops one that has been silent for three beats.
  private beat(): void {
    if (Date.now() - this.last_heard > 3 * this.options.heartbeat_in_milliseconds) {
      this.close(4008, `The agent on ${this.host} stopped answering.`);
      return;
    }
    this.send({ type: "ping", epoch_ms: Date.now() });
  }
}
