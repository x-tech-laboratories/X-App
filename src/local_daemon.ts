// A desktop app's daemon and the windows that talk to it, as the Application Standard sets out: the daemon serves the
// app's calls over HTTP on a Unix socket only its user can open, one daemon per user and data file, and a window starts
// it when none is answering. The window forwards its page's calls with `call_daemon` and hears the daemon's change
// events with `follow_daemon_events`, which reconnects when the daemon restarts. Nothing here imports Electron: in an
// Electron process `start_daemon` runs Electron's own binary as Node, so the app ships no second runtime.

// ── Imports ──────────────────────────────────────────────────────────────────

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";

// ── Paths ────────────────────────────────────────────────────────────────────

export interface SocketPathOptions {
  // The app's name in lower case, such as "x-tasks".
  app: string;
  // Set for a run on a data file other than the user's own, such as a test database, which then gets a socket of its
  // own; null or unset for the user's own data.
  data_file?: string | null;
  // The runtime folder; $XDG_RUNTIME_DIR unless set, and a per-user folder in the temporary folder without one.
  runtime_dir?: string;
}

// `<runtime>/<app>/daemon.sock` for the user's own data, `<runtime>/<app>/daemon-<hash>.sock` for any other file, so a
// test run never reaches the user's daemon. The hash keeps the path short, since a socket's path is limited to 107 bytes.
export function daemon_socket_path({ app, data_file = null, runtime_dir }: SocketPathOptions): string {
  const runtime = runtime_dir ?? process.env.XDG_RUNTIME_DIR ?? join(tmpdir(), `${app}-${userInfo().uid}`);
  const name = data_file ? `daemon-${createHash("sha256").update(data_file).digest("hex").slice(0, 12)}.sock` : "daemon.sock";
  return join(runtime, app, name);
}

// `~/.local/state/<app>/daemon.log`, or under $XDG_STATE_HOME when it is set.
export function daemon_log_path(app: string, state_dir = process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state")): string {
  return join(state_dir, app, "daemon.log");
}

// ── Daemon side ──────────────────────────────────────────────────────────────

export class DaemonRunningError extends Error {
  constructor(socket_path: string) {
    super(`a daemon is already answering on ${socket_path}`);
    this.name = "DaemonRunningError";
  }
}

// Whether something accepts connections on the socket within the time given.
export function is_answering(socket_path: string, timeout_ms = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    if (!existsSync(socket_path)) return resolve(false);
    const socket = connect(socket_path);
    const timer = setTimeout(() => finish(false), timeout_ms);
    function finish(answered: boolean): void {
      clearTimeout(timer);
      socket.destroy();
      resolve(answered);
    }
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

// ── Builds ───────────────────────────────────────────────────────────────────

// Which build of a daemon is answering on a socket: its process and a hash of its entry file's contents, kept beside the
// socket. A hash rather than the file's path, since an AppImage mounts the same build at a new path on every launch.
export interface DaemonBuild {
  pid: number;
  build: string;
}

export function daemon_build_path(socket_path: string): string {
  return `${socket_path}.build.json`;
}

// The build an entry file is, or null when it cannot be read.
export function daemon_build_id(script: string): string | null {
  try {
    return createHash("sha256").update(readFileSync(script)).digest("hex").slice(0, 16);
  } catch {
    return null;
  }
}

// What the daemon answering on the socket recorded of itself, or null when nothing readable was recorded.
export function read_daemon_build(socket_path: string): DaemonBuild | null {
  try {
    const parsed = JSON.parse(readFileSync(daemon_build_path(socket_path), "utf8")) as Partial<DaemonBuild>;
    return typeof parsed.pid === "number" && typeof parsed.build === "string" ? { pid: parsed.pid, build: parsed.build } : null;
  } catch {
    return null;
  }
}

function record_daemon_build(socket_path: string, script: string | undefined): void {
  const build = script ? daemon_build_id(script) : null;
  const file = daemon_build_path(socket_path);
  if (!build) return rmSync(file, { force: true });
  writeFileSync(`${file}.tmp`, JSON.stringify({ pid: process.pid, build } satisfies DaemonBuild), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

// Listens on the socket through the server's own listen, such as Fastify's `(path) => app.listen({ path })`: its folder
// is made for this user alone, a socket left by a daemon that died is removed, and one still answering refuses with
// DaemonRunningError, so a second daemon exits. The socket itself is then made readable by its user alone, and the
// daemon's build is recorded beside it, from its entry file, the script Node was started with unless given.
export async function listen_on_socket(socket_path: string, listen: (path: string) => Promise<unknown>, script: string | undefined = process.argv[1]): Promise<void> {
  const folder = dirname(socket_path);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  if (await is_answering(socket_path)) throw new DaemonRunningError(socket_path);
  rmSync(socket_path, { force: true });
  await listen(socket_path);
  chmodSync(socket_path, 0o600);
  record_daemon_build(socket_path, script);
}

// ── Window side ──────────────────────────────────────────────────────────────

export interface StartDaemonOptions {
  socket_path: string;
  // The daemon's built entry file.
  script: string;
  args?: string[];
  // Added to this process's environment.
  env?: Record<string, string>;
  // Where the daemon's output goes; daemon_log_path's file is usual.
  log_file: string;
  // How long to wait for the socket to answer; 15 seconds unless set.
  timeout_ms?: number;
  // Stop a daemon of another build that is answering, such as one left running across an upgrade, and start this one.
  // Meant for a window's first start only: two windows of different builds both reconnecting with it would take turns
  // stopping each other's daemon.
  replace_other_build?: boolean;
}

const POLL_MS = 100;

// Starts the daemon unless one is answering already, and waits until it answers. It is started apart from this
// process, so closing the window leaves it running. Resolves to whether it had to be started, or replaced one of
// another build.
export async function start_daemon(options: StartDaemonOptions): Promise<"running" | "started" | "replaced"> {
  const { socket_path, script, args = [], env = {}, log_file, timeout_ms = 15_000, replace_other_build = false } = options;
  const runner = process.env[DAEMON_RUNNER_VARIABLE];
  if (runner) {
    const reply = await ask_daemon_runner(runner, { v: 1, script, args, env, socket_path, log_file, replace_other_build });
    if (reply && "error" in reply) throw new Error(`the desktop did not run the daemon: ${reply.error}`);
    if (reply && "running" in reply) return "running";
    if (reply && ("started" in reply || "replaced" in reply)) {
      await wait_until_answering(socket_path, timeout_ms, log_file, () => null);
      return "replaced" in reply ? "replaced" : "started";
    }
    // A runner that leaves the daemon to the app, or none answering, and the window starts it as anywhere else.
  }
  let replaced = false;
  if (await is_answering(socket_path)) {
    if (!replace_other_build || !(await stop_other_build(socket_path, script, timeout_ms))) return "running";
    replaced = true;
  }

  mkdirSync(dirname(log_file), { recursive: true });
  const log = openSync(log_file, "a");
  const child_env: NodeJS.ProcessEnv = { ...process.env, ...env };
  // Electron's binary runs the script as plain Node with this set.
  if (process.versions.electron) child_env.ELECTRON_RUN_AS_NODE = "1";
  else delete child_env.ELECTRON_RUN_AS_NODE;
  const nothing = openSync("/dev/null", "r");
  const child = spawn(process.execPath, [script, ...args], { env: child_env, detached: true, stdio: ["ignore", log, log, ...covered_descriptors(nothing)] });
  closeSync(log);
  closeSync(nothing);
  let exit_code: number | null = null;
  child.once("exit", (code) => (exit_code = code ?? -1));
  child.unref();

  await wait_until_answering(socket_path, timeout_ms, log_file, () => exit_code);
  return replaced ? "replaced" : "started";
}

// Waits until the daemon answers, failing with the last line of its log when it exited first or took too long.
async function wait_until_answering(socket_path: string, timeout_ms: number, log_file: string, exit_code: () => number | null): Promise<void> {
  const deadline = Date.now() + timeout_ms;
  while (Date.now() < deadline) {
    if (await is_answering(socket_path)) return;
    // A second daemon started at the same moment exits once the first answers, so its exit is only a failure if none answers.
    const code = exit_code();
    if (code !== null && !(await is_answering(socket_path))) throw new Error(`the daemon exited with ${code}: ${last_line(log_file)}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`the daemon did not answer on ${socket_path} within ${timeout_ms / 1000} seconds: ${last_line(log_file)}`);
}

// ── A desktop's daemon runner ────────────────────────────────────────────────

// A desktop that runs apps its own way, such as X-DE running the apps it trusts as worker threads of one process, can
// run their daemons the same way: it names a socket in this variable for the app, and start_daemon asks it first. The
// request is one JSON line; the runner answers with one: started or replaced (the window then waits for the daemon to
// answer as usual), running, standalone (the window starts the daemon itself, as with no runner), or an error. A
// runner that does not answer is no runner.
export const DAEMON_RUNNER_VARIABLE = "X_APP_DAEMON_RUNNER";

export interface DaemonRunRequest {
  v: 1;
  script: string;
  args: string[];
  // Added to the daemon's environment, as start_daemon adds them to the window's.
  env: Record<string, string>;
  socket_path: string;
  log_file: string;
  replace_other_build: boolean;
}

export type DaemonRunReply = { started: true } | { replaced: true } | { running: true } | { standalone: true } | { error: string };

// Asks the runner at the socket to run the daemon, answering with its reply, or null when nothing answers there, it
// closes without a reply, or replies with something unknown.
export function ask_daemon_runner(runner_path: string, request: DaemonRunRequest, timeout_ms = 5000): Promise<DaemonRunReply | null> {
  return new Promise((resolve) => {
    const socket = connect(runner_path);
    let buffer = "";
    let settled = false;
    const settle = (reply: DaemonRunReply | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(reply);
    };
    const timer = setTimeout(() => settle(null), timeout_ms);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      settle(read_runner_reply(buffer.slice(0, newline)));
    });
    socket.on("error", () => settle(null));
    socket.on("close", () => settle(null));
  });
}

function read_runner_reply(line: string): DaemonRunReply | null {
  let reply: unknown;
  try {
    reply = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof reply !== "object" || reply === null) return null;
  const known = reply as Record<string, unknown>;
  if (typeof known.error === "string") return { error: known.error };
  for (const key of ["started", "replaced", "running", "standalone"] as const) if (known[key] === true) return { [key]: true } as DaemonRunReply;
  return null;
}

// Stops the daemon answering on the socket when it recorded a build other than the script's, and waits until it has
// gone. Answers whether it stopped one; a daemon that recorded nothing, or this build, is left running.
async function stop_other_build(socket_path: string, script: string, timeout_ms: number): Promise<boolean> {
  const running = read_daemon_build(socket_path);
  const wanted = daemon_build_id(script);
  // A daemon running as a worker of this very process, as a desktop's runner runs one, is never stopped by signal: that
  // would end the whole process.
  if (!running || !wanted || running.build === wanted || running.pid === process.pid) return false;
  try {
    process.kill(running.pid, "SIGTERM");
  } catch {
    return false;
  }
  const deadline = Date.now() + timeout_ms;
  while (await is_answering(socket_path)) {
    if (Date.now() > deadline) throw new Error(`the daemon of another build, process ${running.pid}, did not stop within ${timeout_ms / 1000} seconds`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return true;
}

// Electron leaves many of its own descriptors open across a launch, such as its DevTools port, its single-instance socket
// and shared memory, which the daemon would otherwise hold for as long as it runs. Each slot up to this process's highest
// descriptor is given /dev/null in the child instead, which closes what was there. Where /proc is missing, none are.
export function covered_descriptors(nothing: number, fd_folder = "/proc/self/fd"): number[] {
  let highest = 2;
  try {
    for (const name of readdirSync(fd_folder)) highest = Math.max(highest, Number(name) || 0);
  } catch {
    return [];
  }
  return Array.from({ length: highest - 2 }, () => nothing);
}

function last_line(file: string): string {
  const lines = readFileSync(file, "utf8").trim().split("\n");
  return lines[lines.length - 1] || "no output";
}

export interface SocketReply {
  status: number;
  text: string;
}

// One HTTP request over the socket.
export function socket_request(socket_path: string, method: string, path: string, body?: string, headers: Record<string, string> = {}): Promise<SocketReply> {
  return new Promise((resolve, reject) => {
    const sent_headers = body === undefined ? headers : { "content-type": "application/json", ...headers };
    const outgoing = request({ socketPath: socket_path, method, path, headers: sent_headers }, (incoming) => {
      let text = "";
      incoming.setEncoding("utf8");
      incoming.on("data", (chunk: string) => (text += chunk));
      incoming.on("end", () => resolve({ status: incoming.statusCode ?? 0, text }));
      incoming.on("error", reject);
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

// Posts one call with its arguments as a JSON array, the way a server's bridge route takes them, and answers with what
// it returned: undefined for 204, the parsed JSON otherwise. A refusal throws with the daemon's own message.
export async function call_daemon(socket_path: string, path: string, args: unknown[] = [], headers: Record<string, string> = {}): Promise<unknown> {
  return daemon_answer(await socket_request(socket_path, "POST", path, JSON.stringify(args), headers));
}

// What a call's reply holds, read the same way whether it came over the socket or from a daemon on another host.
export function daemon_answer(reply: SocketReply): unknown {
  if (reply.status >= 400) throw new Error(daemon_error(reply));
  if (reply.status === 204 || reply.text === "") return undefined;
  return JSON.parse(reply.text);
}

// The message of a Fastify error reply, or the text as it came.
function daemon_error(reply: SocketReply): string {
  try {
    const parsed = JSON.parse(reply.text) as { message?: unknown; error?: unknown };
    if (typeof parsed.message === "string") return parsed.message;
    if (typeof parsed.error === "string") return parsed.error;
  } catch {
    // Plain text.
  }
  return reply.text || `the daemon answered ${reply.status}`;
}

export interface FollowOptions {
  // Runs on every connection, the first and each one after the daemon came back, when changes may have been missed.
  on_connect?: () => void;
  on_disconnect?: () => void;
  // How long to wait before trying again; one second unless set.
  retry_ms?: number;
}

// Follows the daemon's server-sent events, such as the change events of `server/events`, handing each its name and
// data; reconnects whenever the stream ends or the daemon is not there. Returns how to stop.
export function follow_daemon_events(socket_path: string, path: string, on_event: (event: string, data: string) => void, options: FollowOptions = {}): () => void {
  const retry_ms = options.retry_ms ?? 1000;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let current: ReturnType<typeof request> | null = null;

  function again(was_connected: boolean): void {
    current = null;
    if (was_connected) options.on_disconnect?.();
    if (!stopped) retry = setTimeout(open, retry_ms);
  }

  function open(): void {
    let connected = false;
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      again(connected);
    };
    current = request({ socketPath: socket_path, method: "GET", path, headers: { accept: "text/event-stream" } }, (incoming) => {
      if ((incoming.statusCode ?? 0) >= 400) {
        incoming.resume();
        incoming.on("end", end);
        return;
      }
      connected = true;
      options.on_connect?.();
      let buffer = "";
      incoming.setEncoding("utf8");
      incoming.on("data", (chunk: string) => {
        buffer += chunk.replace(/\r\n/g, "\n");
        let cut: number;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const parsed = parse_event(block);
          if (parsed) on_event(parsed.event, parsed.data);
        }
      });
      incoming.on("end", end);
      incoming.on("error", end);
      incoming.on("close", end);
    });
    current.on("error", end);
    current.end();
  }

  open();
  return () => {
    stopped = true;
    clearTimeout(retry);
    current?.destroy();
  };
}

// One event block: its name, "message" when it has none, and its data lines joined; null for a comment alone.
export function parse_event(block: string): { event: string; data: string } | null {
  let event = "message";
  const data: string[] = [];
  let has_field = false;
  for (const line of block.split("\n")) {
    if (line === "" || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
    else continue;
    has_field = true;
  }
  return has_field ? { event, data: data.join("\n") } : null;
}
