// The one screen an Android app whose daemon runs on the phone shows when the X-Tech Node runtime is missing or older
// than it needs: Install or Update, and nothing else. Install downloads the runtime's release and hands it to Android's
// installer; when the user has not let the app install apps, it opens that setting first. The runtime is asked again
// each time the app comes back to the front, and the app goes on once it is usable. When the daemon then does not
// answer, DaemonFailedScreen says so with the reason and the end of the daemon's log, and offers Try again.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { check_phone_daemon, phone_daemon_plugin, runtime_action, type ConnectOptions, type NodeRuntimeState, type PhoneDaemonCheck, type PhoneDaemonPlugin, type RuntimeInstallEvent } from "../../phone_daemon.ts";
import { reason_of, StartFailedScreen } from "./start_failed_screen.tsx";

// ── Text ─────────────────────────────────────────────────────────────────────

export const runtime_text = {
  install_title: "Install the X-Tech Node runtime",
  update_title: "Update the X-Tech Node runtime",
  line: (name: string) => `${name} runs on it. ${name} also works as its server's own page in a browser.`,
  install: "Install",
  update: "Update",
  downloading: (percent: number | null) => (percent === null ? "Downloading…" : `Downloading… ${percent}%`),
  confirming: "Confirm the install…",
  allow: (name: string) => `Allow ${name} to install apps, then come back.`,
  failed: (message: string) => `The install did not finish: ${message}`,
};

export const daemon_failed_text = {
  title: (name: string) => `${name}'s daemon did not start`,
  running: "Android reports the daemon running.",
  log: "The end of its log when it last ended:",
  runtime_unusable: (state: string, detail: string) => `The X-Tech Node runtime cannot be used (${state})${detail ? `: ${detail}` : ""}. Open the app again to install it.`,
};

// ── Screen ───────────────────────────────────────────────────────────────────

// Comes back to the front, such as from Android's installer or its settings.
export interface Foreground {
  addListener(event: "resume", listener: () => void): unknown;
}

export interface RuntimeScreenProps {
  name: string;
  state: NodeRuntimeState;
  plugin: PhoneDaemonPlugin;
  foreground: Foreground;
  // Once the runtime is usable.
  on_ready: () => void;
}

type Progress = { kind: "idle" } | { kind: "downloading"; percent: number | null } | { kind: "confirming" } | { kind: "allow" } | { kind: "failed"; message: string };

export function RuntimeScreen({ name, state: first, plugin, foreground, on_ready }: RuntimeScreenProps) {
  const [state, set_state] = useState(first);
  const [progress, set_progress] = useState<Progress>({ kind: "idle" });
  const done = useRef(false);

  useEffect(() => {
    let live = true;
    const ask = () => void plugin.runtime_state().then((next) => {
      if (!live) return;
      set_state(next);
      if (next.state === "ok" && !done.current) {
        done.current = true;
        on_ready();
      }
    }, () => undefined);
    foreground.addListener("resume", () => {
      ask();
      set_progress((now) => (now.kind === "allow" || now.kind === "confirming" ? { kind: "idle" } : now));
    });
    const listening = plugin.addListener("install", (event: RuntimeInstallEvent) => {
      if (!live) return;
      if (event.status === "downloading") set_progress({ kind: "downloading", percent: event.total > 0 ? Math.floor((event.received / event.total) * 100) : null });
      else if (event.status === "failed") set_progress({ kind: "failed", message: event.message ?? "" });
      else ask();
    });
    return () => {
      live = false;
      void listening.then((handle) => handle.remove());
    };
  }, [plugin, foreground, on_ready]);

  const action = runtime_action(state.state) ?? "install";
  const busy = progress.kind === "downloading" || progress.kind === "confirming";
  const install = (): void => {
    set_progress({ kind: "downloading", percent: null });
    void plugin.install_runtime().then(
      ({ result }) => set_progress(result === "needs_permission" ? { kind: "allow" } : { kind: "confirming" }),
      (error: unknown) => set_progress({ kind: "failed", message: error instanceof Error ? error.message : String(error) }),
    );
  };
  const label = progress.kind === "downloading" ? runtime_text.downloading(progress.percent) : progress.kind === "confirming" ? runtime_text.confirming : action === "update" ? runtime_text.update : runtime_text.install;

  return (
    <div className="no-daemon" role="alert" style={{ maxWidth: "34rem", margin: "48px auto", padding: "0 var(--space-5)", display: "grid", gap: "var(--space-3)" }}>
      <h2 style={{ margin: 0, fontSize: "1.3rem", color: "var(--text-heading)" }}>{action === "update" ? runtime_text.update_title : runtime_text.install_title}</h2>
      <p style={{ margin: 0 }}>{runtime_text.line(name)}</p>
      {progress.kind === "allow" && <p className="setting-hint" style={{ margin: 0 }}>{runtime_text.allow(name)}</p>}
      {progress.kind === "failed" && <p className="tone-bad small" style={{ margin: 0 }}>{runtime_text.failed(progress.message)}</p>}
      <div className="inline-row" style={{ marginTop: "var(--space-4)" }}>
        <button type="button" className="accent solid" disabled={busy} onClick={install}>{label}</button>
      </div>
    </div>
  );
}

type DaemonState = Awaited<ReturnType<PhoneDaemonPlugin["get_state"]>>;

export interface DaemonFailedScreenProps {
  name: string;
  error: string;
  plugin: PhoneDaemonPlugin;
  // Starts the daemon again and asks it how it is.
  retry: () => Promise<PhoneDaemonCheck>;
  // Once the daemon answered.
  on_ready: (check: PhoneDaemonCheck) => void;
}

export function DaemonFailedScreen({ name, error: first, plugin, retry, on_ready }: DaemonFailedScreenProps) {
  const [error, set_error] = useState(first);
  const [busy, set_busy] = useState(false);
  const [state, set_state] = useState<DaemonState | null>(null);
  const [asked, set_asked] = useState(0);

  useEffect(() => {
    let live = true;
    void plugin.get_state().then((next) => live && set_state(next), (failure: unknown) => console.error(`${name}'s daemon state could not be read`, failure));
    return () => {
      live = false;
    };
  }, [plugin, name, asked]);

  const try_again = async (): Promise<void> => {
    set_busy(true);
    const check = await retry().catch((failure: unknown): PhoneDaemonCheck => ({ answered: false, error: reason_of(failure) }));
    if (check.answered) return on_ready(check);
    console.error(`${name}'s daemon did not answer: ${check.error}`);
    set_error(check.error);
    set_busy(false);
    set_asked((count) => count + 1);
  };

  // The reason already names how the daemon last ended; its log's last lines say why.
  const log = state?.running ? "" : (state?.last_exit?.log ?? "").trim().split("\n").slice(-12).join("\n");
  const details = (
    <>
      {state?.running && <p className="setting-hint" style={{ margin: 0 }}>{daemon_failed_text.running}</p>}
      {log && <p className="setting-hint" style={{ margin: 0 }}>{daemon_failed_text.log}</p>}
      {log && <pre className="output" style={{ margin: 0, overflowX: "auto" }}>{log}</pre>}
    </>
  );
  return <StartFailedScreen title={daemon_failed_text.title(name)} reason={error} details={details} busy={busy} on_try_again={() => void try_again()} />;
}

// ── Start ────────────────────────────────────────────────────────────────────

export interface PreparePhoneDaemon extends ConnectOptions {
  name: string;
  root: HTMLElement;
  foreground: Foreground;
}

const undeclared_error = "the app's Android project declares no daemon service: set plugins.XLibsPhoneDaemon.enabled in capacitor.config.json and run x-app-android";

// Before anything else on the phone: shows the runtime screen until the runtime is usable, then starts the daemon and asks it how it is. A manifest without the daemon's service, as before x-app-android added it, skips both.
export async function prepare_phone_daemon({ name, root, foreground, plugin = phone_daemon_plugin, ...connect }: PreparePhoneDaemon): Promise<PhoneDaemonCheck> {
  const state = await plugin.runtime_state();
  if (!state.declared) return { answered: false, error: undeclared_error };
  if (state.state !== "ok") {
    const screen = createRoot(root);
    await new Promise<void>((ready) => screen.render(<RuntimeScreen name={name} state={state} plugin={plugin} foreground={foreground} on_ready={ready} />));
    screen.unmount();
  }
  return check_phone_daemon({ plugin, title: name, ...connect });
}

// As prepare_phone_daemon, but any failure shows DaemonFailedScreen until Try again finds the daemon answering, so the check it returns has always answered.
export async function start_phone_daemon_answered(options: PreparePhoneDaemon): Promise<PhoneDaemonCheck> {
  const { name, root, plugin = phone_daemon_plugin } = options;
  // A try asks the runtime again, then starts the daemon and asks it, drawing nothing of its own.
  const retry = async (): Promise<PhoneDaemonCheck> => {
    const state = await plugin.runtime_state();
    if (!state.declared) return { answered: false, error: undeclared_error };
    if (state.state !== "ok") return { answered: false, error: daemon_failed_text.runtime_unusable(state.state, state.detail) };
    return check_phone_daemon({ title: name, ...options, plugin });
  };
  const first = await prepare_phone_daemon(options).catch((error: unknown): PhoneDaemonCheck => ({ answered: false, error: reason_of(error) }));
  if (first.answered) return first;
  console.error(`${name}'s daemon did not answer: ${first.error}`);
  const screen = createRoot(root);
  const check = await new Promise<PhoneDaemonCheck>((ready) => screen.render(<DaemonFailedScreen name={name} error={first.error} plugin={plugin} retry={retry} on_ready={ready} />));
  screen.unmount();
  return check;
}
