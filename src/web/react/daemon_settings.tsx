// Daemon settings: how this window or app reaches its daemon, folded at the end of Settings since most people never
// need it. Which daemon it talks to (this computer's own at its socket, or another one at its https address), Use
// another daemon… and Use this computer's own, and whether other web UIs may reach this daemon. Also the screen a window
// or a page shows by itself when its daemon does not answer, and the notice at the top of Settings while another
// daemon's data is shown. All of it is about a web UI and its daemon; sync between daemons is the Sync section's.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useState, type ReactNode } from "react";

import type { CertificateClient } from "../../certificate_protocol.ts";
import type { ConnectionClient, ConnectionsView } from "../../connection_protocol.ts";
import type { RemoteAccessClient } from "../../remote_access_protocol.ts";
import { StatusPill } from "./badges.tsx";
import { TrustedCertificates } from "./certificates.tsx";
import { AddDaemonDialog, ConnectionSettings, use_own_daemon } from "./connections.tsx";
import { open_dialog } from "./dialog.tsx";
import { SettingRow, SettingsGroup } from "./layout.tsx";
import { RemoteAccessSettings } from "./remote_access_settings.tsx";
import { toast } from "./toasts.tsx";

// The daemon a window talks to, as the desktop app says (DaemonStatus in app/protocol), or as the page works it out.
export interface DaemonState {
  kind: "local" | "remote" | "none";
  name: string;
  where: string;
  answering: boolean;
  error: string;
}

export interface DaemonSettingsProps {
  // Where the page runs: the desktop app's window, or the phone app.
  host: "desktop" | "android";
  app_name: string;
  data_name: string;
  // The desktop app's own answer; on a phone it is worked out from the connections.
  read_status?: () => Promise<DaemonState>;
  connections?: ConnectionClient;
  remote_access?: RemoteAccessClient;
  certificates?: CertificateClient;
  // Whether the app runs a daemon of its own here; false for a phone or desktop app that keeps no data.
  has_own: boolean;
  // Example address of another daemon.
  placeholder?: string;
  // What other web UIs can do once signed in, added to the group's words.
  reach?: string;
}

const controls = { justifyContent: "flex-end" } as const;

// The daemon this window talks to, read from the desktop app or from the connections chosen.
export function use_daemon_state(read_status: (() => Promise<DaemonState>) | undefined, connections: ConnectionClient | undefined, has_own: boolean): DaemonState | null {
  const [state, set_state] = useState<DaemonState | null>(null);
  useEffect(() => {
    let live = true;
    const read = async (): Promise<DaemonState> => {
      if (read_status) return read_status();
      const view = connections ? await connections.list_connections() : null;
      const current = view?.connections.find((each) => each.id === view.current);
      if (current?.kind === "remote") return { kind: "remote", name: current.name, where: current.address, answering: true, error: "" };
      return has_own ? { kind: "local", name: "", where: "", answering: true, error: "" } : { kind: "none", name: "", where: "", answering: false, error: "" };
    };
    void read().then((found) => live && set_state(found), () => live && set_state({ kind: "none", name: "", where: "", answering: false, error: "" }));
    return () => {
      live = false;
    };
  }, [read_status, connections, has_own]);
  return state;
}

export function DaemonSettings({ host, app_name, data_name, read_status, connections, remote_access, certificates, has_own, placeholder, reach }: DaemonSettingsProps) {
  const state = use_daemon_state(read_status, connections, has_own);
  if (!state) return null;
  const here = host === "android" ? "app" : "window";
  const other = state.kind === "remote";

  let talks_to: { hint: string; pill: ReactNode };
  if (other) {
    talks_to = { hint: `${state.name}'s daemon, at ${state.where}. This ${here} shows its ${data_name}, not this ${host === "android" ? "phone" : "computer"}'s.`, pill: <StatusPill tone="good" label="Connected" /> };
  } else if (state.kind === "none") {
    talks_to = { hint: `No daemon yet. Use another daemon to show its ${data_name} here.`, pill: <StatusPill tone="warn" label="None" /> };
  } else if (host === "android") {
    talks_to = { hint: `Its own daemon, which runs inside the app and keeps your ${data_name} on this phone.`, pill: <StatusPill tone="good" label="Running" /> };
  } else {
    talks_to = {
      hint: `${app_name}'s daemon on this computer, at ${state.where}. It starts with the app.`,
      pill: state.answering ? <StatusPill tone="good" label="Running" /> : <StatusPill tone="bad" label="Not running" />,
    };
  }

  function back_to_own(): void {
    if (!connections) return;
    void use_own_daemon(connections).then(() => toast(`Back to this ${host === "android" ? "phone" : "computer"}'s own daemon.`, { tone: "good" }), (error: unknown) => toast(String(error), { tone: "bad" }));
  }

  return (
    <>
      <SettingsGroup heading={host === "android" ? "This app" : "This window"}>
        <SettingRow label={`This ${here} talks to`} hint={talks_to.hint}>
          <span className="inline-row" style={controls}>{talks_to.pill}</span>
        </SettingRow>
        {other && has_own && connections && (
          <SettingRow label={`Use this ${host === "android" ? "phone" : "computer"}'s own daemon`} hint={`Show this ${host === "android" ? "phone" : "computer"}'s ${data_name} again.`}>
            <button type="button" className="accent" onClick={back_to_own}>Use this {host === "android" ? "phone" : "computer"}'s own</button>
          </SettingRow>
        )}
        {connections && <ConnectionSettings client={connections} data_name={data_name} here={here} {...(certificates ? { certificates } : {})} {...(placeholder ? { placeholder } : {})} />}
        {!has_own && certificates && <TrustedCertificates certificates={certificates} />}
      </SettingsGroup>
      {remote_access && !other && (
        <SettingsGroup heading="Let other web UIs reach this daemon" hint={`Open ${app_name} in a browser or the phone app on another device, signed in with the owner password. It has its own address and password; sync between devices doesn't use them.${reach ? ` ${reach}` : ""}`}>
          <RemoteAccessSettings remote={remote_access} />
        </SettingsGroup>
      )}
    </>
  );
}

// ── Another daemon ───────────────────────────────────────────────────────────

// At the top of Settings while the window shows another daemon's data, with the way back.
export function OtherDaemonNotice({ connections, has_own, here = "device" }: { connections: ConnectionClient; has_own: boolean; here?: string }) {
  const [view, set_view] = useState<ConnectionsView | null>(null);
  useEffect(() => void connections.list_connections().then(set_view, () => undefined), [connections]);
  const current = view?.connections.find((each) => each.id === view.current);
  if (current?.kind !== "remote") return null;
  return (
    <div className="banner" role="status" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3) var(--space-5)", marginBottom: "var(--space-6)" }}>
      <span>Showing <strong>{current.name}'s</strong> daemon at <span className="path" style={{ fontFamily: "var(--font-family-monospace)", overflowWrap: "anywhere" }}>{current.address}</span>.</span>
      {has_own && <button type="button" style={{ flex: "none" }} onClick={() => void use_own_daemon(connections).then(set_view)}>Use this {here}'s own</button>}
    </div>
  );
}

// ── No daemon ────────────────────────────────────────────────────────────────

export interface NoDaemonProps {
  title: string;
  text: string;
  // Where it was tried, such as the socket or the address.
  where: string;
  // What the daemon said when it failed to start, if anything.
  error?: string;
  buttons: ReactNode;
  // Offers "Connect to another daemon…" when set.
  connections?: ConnectionClient;
  certificates?: CertificateClient;
  data_name?: string;
}

// Daemon settings standing alone, which a window or a page shows when its daemon does not answer.
export function NoDaemon({ title, text, where, error, buttons, connections, certificates, data_name }: NoDaemonProps) {
  const another = connections && (() => open_dialog((close) => <AddDaemonDialog client={connections} {...(certificates ? { certificates } : {})} {...(data_name ? { data_name } : {})} on_close={close} />));
  return (
    <div className="no-daemon" role="alert" style={{ maxWidth: "34rem", margin: "48px auto", padding: "0 var(--space-5)", display: "grid", gap: "var(--space-3)" }}>
      <div className="settings-heading">Daemon settings</div>
      <h2 style={{ margin: 0, fontSize: "1.3rem", color: "var(--text-heading)" }}>{title}</h2>
      <p style={{ margin: 0 }}>{text}</p>
      <p className="setting-hint" style={{ margin: 0 }}>Tried <span className="path" style={{ fontFamily: "var(--font-family-monospace)", overflowWrap: "anywhere" }}>{where}</span> a few seconds ago.</p>
      {error && <p className="tone-bad small" style={{ margin: 0 }}>{error}</p>}
      <div className="inline-row" style={{ marginTop: "var(--space-4)" }}>{buttons}</div>
      {another && (
        <div style={{ borderTop: "var(--border-width) solid var(--border-default)", paddingTop: "var(--space-4)", marginTop: "var(--space-4)" }}>
          <button type="button" className="link" onClick={another}>Connect to another daemon…</button>
        </div>
      )}
    </div>
  );
}

// Whether a page's daemon still answers, asked every so often once a call failed; a page served by the daemon itself
// keeps running in the browser after the daemon stops.
export function use_daemon_answering(ping: () => Promise<boolean>, every_ms = 10_000): { answering: boolean; retry: () => void } {
  const [answering, set_answering] = useState(true);
  const [tries, set_tries] = useState(0);
  useEffect(() => {
    let live = true;
    const check = () => void ping().then((ok) => live && set_answering(ok), () => live && set_answering(false));
    check();
    const timer = setInterval(check, every_ms);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [ping, every_ms, tries]);
  return { answering, retry: () => set_tries((count) => count + 1) };
}
