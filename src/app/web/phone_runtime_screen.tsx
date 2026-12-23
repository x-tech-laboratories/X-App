// The one screen an Android app whose daemon runs on the phone shows when the X-Tech Node runtime is missing or older
// than it needs: Install or Update, and nothing else. Install downloads the runtime's release and hands it to Android's
// installer; when the user has not let the app install apps, it opens that setting first. The runtime is asked again
// each time the app comes back to the front, and the app goes on once it is usable.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { check_phone_daemon, phone_daemon_plugin, runtime_action, type ConnectOptions, type NodeRuntimeState, type PhoneDaemonCheck, type PhoneDaemonPlugin, type RuntimeInstallEvent } from "../../phone_daemon.ts";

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

// ── Start ────────────────────────────────────────────────────────────────────

export interface PreparePhoneDaemon extends ConnectOptions {
  name: string;
  root: HTMLElement;
  foreground: Foreground;
}

// Before anything else on the phone: shows the runtime screen until the runtime is usable, then starts the daemon and asks it how it is. A manifest without the daemon's service, as before x-app-android added it, skips both.
export async function prepare_phone_daemon({ name, root, foreground, plugin = phone_daemon_plugin, ...connect }: PreparePhoneDaemon): Promise<PhoneDaemonCheck> {
  const state = await plugin.runtime_state();
  if (!state.declared) return { answered: false, error: "the app's Android project declares no daemon service: set plugins.XLibsPhoneDaemon.enabled in capacitor.config.json and run x-app-android" };
  if (state.state !== "ok") {
    const screen = createRoot(root);
    await new Promise<void>((ready) => screen.render(<RuntimeScreen name={name} state={state} plugin={plugin} foreground={foreground} on_ready={ready} />));
    screen.unmount();
  }
  return check_phone_daemon({ plugin, title: name, ...connect });
}
