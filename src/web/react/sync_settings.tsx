// The Sync section every app that syncs shows in its settings: this device and whether it is synced, each paired
// device with how it was last reached and a button to remove it, a pairing code to show to another device, and a field
// to enter one from another device. Paired copies merge value by value, the newest write winning, so nothing asks
// which copy to keep. It pairs with sync_peer, which runs wherever the app keeps its database.
// SyncButton is the same status as a sidebar row that syncs on a click.

import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import type { CertificateClient } from "../../certificate_protocol.ts";
import { asks_for_code, format_device_id, server_address, sync_port_range, type FoundServer, type LinkView, type PeerListening, type ServerSignIn, type PeerListeningClient, type PeerStatus, type SyncDeviceClient, type SyncStatus } from "../../sync_protocol.ts";
import { describe_error } from "../errors.ts";
import { StatusPill } from "./badges.tsx";
import { offer_certificate_trust } from "./certificates.tsx";
import { Switch } from "./controls.tsx";
import { confirm_dialog, Dialog, open_dialog, text_dialog } from "./dialog.tsx";
import { FormRow, SettingRow } from "./layout.tsx";
import { toast } from "./toasts.tsx";

export interface SyncSettingsProps {
  // The device's side as the page reaches it, such as through Electron's preload or a phone's bridge.
  device: SyncDeviceClient;
  // Reads the status again whenever it calls back, such as after a sync changed the data; returns how to stop.
  subscribe?: (listener: () => void) => () => void;
  // What the data is called, such as "tasks"; "data" unless set.
  data_name?: string;
  // More rows after the section, such as the switch that lets other devices connect.
  extra?: ReactNode;
  // Asks to review and trust the other device's self-signed certificate when pairing fails over it, then pairs again.
  certificates?: CertificateClient;
  // Opens the server's page for a sign-in in the browser; a new window unless set.
  open_link?: (url: string) => void;
}

const tones = { off: "none", idle: "good", syncing: "info", offline: "warn", failed: "bad" } as const;
const state_text = { off: "Not paired with another device", idle: "Synced", syncing: "Syncing", offline: "Offline", failed: "Failed" } as const;

// The addresses a pairing code says its device answers at, or none when it is not a whole code; it checks nothing else.
function addresses_in_pairing_code(code: string): string[] {
  try {
    const text = code.replace(/\s+/g, "").replace(/^x-sync:/, "").replaceAll("-", "+").replaceAll("_", "/");
    const offer = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text.padEnd(Math.ceil(text.length / 4) * 4, "=")), (letter: string) => letter.charCodeAt(0)))) as { addresses?: unknown };
    return Array.isArray(offer.addresses) ? offer.addresses.filter((address): address is string => typeof address === "string") : [];
  } catch {
    return [];
  }
}

// Strips what Electron adds in front of an error that crossed from the main process.
function error_text(error: unknown): string {
  return describe_error(error).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

function when_text(iso_time: string): string {
  return iso_time ? new Date(iso_time).toLocaleString() : "never";
}

function PeerRow({ peer, is_server, on_remove }: { peer: PeerStatus; is_server: boolean; on_remove: () => void }) {
  const reached = peer.addresses.length > 0 ? peer.addresses.join(", ") : "reaches this device";
  const hint = `${is_server ? "Server · " : ""}${format_device_id(peer.device)} · ${reached} · last synced ${when_text(peer.last_synced_at)}${peer.error ? ` · ${peer.error}` : ""}`;
  return (
    <SettingRow label={peer.name} hint={hint}>
      <StatusPill tone={tones[peer.state]} busy={peer.state === "syncing"} label={state_text[peer.state]} />
      <button type="button" onClick={on_remove}>Remove</button>
    </SettingRow>
  );
}

const open_in_browser = (url: string) => void window.open(url, "_blank", "noopener");

export function SyncSettings({ device, subscribe, data_name = "data", extra, certificates, open_link = open_in_browser }: SyncSettingsProps) {
  const [status, set_status] = useState<SyncStatus | null>(null);
  const [code, set_code] = useState("");
  const [busy, set_busy] = useState(false);

  // Read again on every change of the data, and every two seconds besides, since a link request answered on another
  // device or a sync finishing changes the status without changing the data.
  useEffect(() => {
    const read = () => void device.get_sync_status().then(set_status, () => {});
    read();
    const timer = setInterval(read, SYNC_STATUS_POLL_MS);
    const unsubscribe = subscribe?.(read);
    return () => {
      clearInterval(timer);
      unsubscribe?.();
    };
  }, [device, subscribe]);

  async function show_code(): Promise<void> {
    try {
      const made = await device.create_pairing_code();
      text_dialog("Pairing code", `Enter this code on the other device before ${new Date(made.expires_at).toLocaleTimeString()}. It works once.\n\n${made.code}`);
    } catch (error) {
      toast(error_text(error), { tone: "bad" });
    }
  }

  // The first https address whose certificate the user trusts after reviewing it, if any.
  async function trusted_after_review(): Promise<boolean> {
    if (!certificates) return false;
    for (const address of addresses_in_pairing_code(code).filter((each) => each.startsWith("https:"))) {
      if (await offer_certificate_trust(address, certificates)) return true;
    }
    return false;
  }

  async function pair(event: FormEvent | null, is_retry = false): Promise<void> {
    event?.preventDefault();
    set_busy(true);
    try {
      set_status(await device.pair_device(code));
      set_code("");
      toast(`Paired. The ${data_name} on both devices are merged, the newest change to each winning.`, { tone: "good" });
    } catch (error) {
      if (!is_retry && (await trusted_after_review())) return void (await pair(null, true));
      toast(error_text(error), { tone: "bad" });
    } finally {
      set_busy(false);
    }
  }

  function sign_in(): void {
    open_dialog((close) => <ServerSignInDialog device={device} certificates={certificates} data_name={data_name} on_close={close} on_signed_in={set_status} on_browser_sign_in={(started) => {
      open_link(started.link);
      void device.get_sync_status().then(set_status);
    }} />);
  }

  function sign_out(): void {
    const server = status?.server;
    if (!server) return;
    confirm_dialog({
      title: `Sign out of ${new URL(server.address).host}?`,
      message: `This device stops syncing with the server and the devices linked through it, and gives back its sign-in. The ${data_name} on this device stay as they are.`,
      confirm_label: "Sign out",
      danger: true,
      run: async () => set_status(await device.sign_out_of_server()),
    });
  }

  function remove(peer: PeerStatus): void {
    confirm_dialog({
      title: `Remove ${peer.name}?`,
      message: `${peer.name} stops syncing with this device and the others it is paired with. The ${data_name} on it stay as they are.`,
      confirm_label: "Remove",
      danger: true,
      run: async () => set_status(await device.remove_device(peer.device)),
    });
  }

  if (!status) return null;
  const label = `${state_text[status.state]}${status.error ? `: ${status.error}` : ""}`;

  return (
    <>
      <SettingRow label="Status" hint={`${status.pending_changes} changes waiting · last synced ${when_text(status.last_synced_at)}`}>
        <StatusPill tone={tones[status.state]} busy={status.state === "syncing"} label={label} />
        {status.peers.length > 0 && <button type="button" onClick={() => void device.sync_now().then(set_status)}>Sync now</button>}
      </SettingRow>
      <SettingRow label={`This device: ${status.name}`} hint={`${format_device_id(status.device)} · ${status.addresses.length > 0 ? status.addresses.join(", ") : "other devices cannot reach it; it reaches them"}`}>
        {status.addresses.length > 0 && <button type="button" onClick={() => void show_code()}>Show pairing code</button>}
      </SettingRow>
      {status.server_sign_in ? (
        <SettingRow label="Server" hint={status.server_sign_in.error
          ? `Signing in to ${status.server_sign_in.address} failed: ${status.server_sign_in.error}`
          : `Approve this device on ${status.server_sign_in.address} in your browser. The page shows the code ${status.server_sign_in.code}.`}>
          {!status.server_sign_in.error && <button type="button" onClick={() => open_link(status.server_sign_in!.link)}>Open the page again</button>}
          <button type="button" onClick={() => void device.cancel_server_sign_in().then(set_status)}>{status.server_sign_in.error ? "Close" : "Cancel"}</button>
        </SettingRow>
      ) : (
        <SettingRow label="Server" hint={status.server ? `Signed in to ${status.server.address}${status.server.user ? ` as ${status.server.user}` : ""}.` : `Sign in to your server to keep the ${data_name} alike with it and every device signed in to it.`}>
          {status.server
            ? <button type="button" onClick={sign_out}>Sign out</button>
            : <button type="button" onClick={sign_in}>Sign in to a server</button>}
        </SettingRow>
      )}
      {(status.links ?? []).map((link) => <LinkRow key={link.id} link={link} device={device} on_status={set_status} />)}
      {status.peers.length === 0 && !(status.links ?? []).some((link) => link.role === "new") && (
        <SettingRow label="Link to your other devices" hint={`Joins the group your other devices are in, so the ${data_name} are kept alike. One of them must be on this network or reachable at an address.`}>
          <button type="button" onClick={() => open_dialog((close) => <StartLinkDialog device={device} certificates={certificates} on_close={close} on_status={set_status} />)}>Link to your devices</button>
        </SettingRow>
      )}
      {status.peers.map((peer) => <PeerRow key={peer.device} peer={peer} is_server={peer.device === status.server?.device} on_remove={() => remove(peer)} />)}
      <form onSubmit={(event) => void pair(event)}>
        <SettingRow label="Pair with a device" hint="Enter the pairing code the other device shows under Sync." as_label>
          <input type="text" autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="x-sync:…" value={code} onChange={(event) => set_code(event.currentTarget.value)} />
          <button type="submit" disabled={busy || code.trim() === ""}>Pair</button>
        </SettingRow>
      </form>
      {extra}
    </>
  );
}

// ── Linking ──────────────────────────────────────────────────────────────────

function LinkCodeShown({ code }: { code: NonNullable<LinkView["code"]> }) {
  return (
    <span className="link-code" aria-label={`Code: ${code.numbers.join(" ")}`}>
      <span className="link-code-emoji" aria-hidden="true">{code.emoji.join(" ")}</span>{" "}
      <span className="muted">{code.numbers.join(" ")}</span>
    </span>
  );
}

const link_hints: Record<LinkView["role"], Record<LinkView["state"], (name: string) => string>> = {
  new: {
    waiting: (name) => `Asked to join through ${name}. Open Sync on one of your devices to answer.`,
    comparing: (name) => `Check that ${name} shows the same code, then press They match on both.`,
    accepted: (name) => `Waiting for ${name} to accept too.`,
    linked: () => "Linked.",
    failed: () => "Linking failed.",
  },
  linked: {
    waiting: (name) => `${name} wants to join your devices.`,
    comparing: (name) => `Check that ${name} shows the same code, then press They match on both.`,
    accepted: (name) => `Waiting for ${name} to accept too.`,
    linked: () => "Linked.",
    failed: () => "Linking failed.",
  },
};

function LinkRow({ link, device, on_status }: { link: LinkView; device: SyncDeviceClient; on_status: (status: SyncStatus) => void }) {
  const run = (call: Promise<SyncStatus>) => void call.then(on_status, (error: unknown) => toast(error_text(error), { tone: "bad" }));
  const hint = link.error ? `${link_hints[link.role].failed(link.name)} ${link.error}` : link_hints[link.role][link.state](link.name);
  return (
    <SettingRow label={link.role === "new" ? `Linking to ${link.name}` : `${link.name} wants to link`} hint={hint}>
      {link.code && link.state !== "failed" && <LinkCodeShown code={link.code} />}
      {link.role === "linked" && link.state === "waiting" && <button type="button" onClick={() => run(device.answer_link(link.id))}>Compare codes</button>}
      {link.state === "comparing" && <button type="button" onClick={() => run(device.accept_link(link.id))}>They match</button>}
      <button type="button" onClick={() => run(device.cancel_link(link.id))}>
        {link.state === "failed" ? "Close" : link.state === "comparing" ? "They don't match" : "Cancel"}
      </button>
    </SettingRow>
  );
}

// The address of a device already linked, or one of the servers found on this network.
function StartLinkDialog({ device, certificates, on_close, on_status }: { device: SyncDeviceClient; certificates: CertificateClient | undefined; on_close: () => void; on_status: (status: SyncStatus) => void }) {
  const [address, set_address] = useState("");
  const [busy, set_busy] = useState(false);
  const [found, set_found] = useState<FoundServer[]>([]);
  const id = useId();

  useEffect(() => {
    const read = () => void device.list_found_servers().then(set_found, () => {});
    read();
    const timer = setInterval(read, FOUND_SERVERS_POLL_MS);
    return () => clearInterval(timer);
  }, [device]);

  // A desktop's own certificate signs itself, so the first time it is reviewed and trusted before asking again.
  async function trusted_after_review(): Promise<boolean> {
    if (!certificates) return false;
    try {
      return await offer_certificate_trust(server_address(address), certificates);
    } catch {
      return false;
    }
  }

  async function submit(is_retry = false): Promise<void> {
    set_busy(true);
    try {
      on_status(await device.start_linking(address));
      on_close();
    } catch (error) {
      if (!is_retry && (await trusted_after_review())) return void (await submit(true));
      toast(error_text(error), { tone: "bad" });
    } finally {
      set_busy(false);
    }
  }

  return (
    <Dialog title="Link to your devices" subtitle="Enter the address one of your devices shows under Sync, or pick your server. Your devices then show a request with a code to compare." on_close={on_close} form={{ on_submit: () => void submit(), submit_label: "Ask to link", submit_disabled: busy || address.trim() === "" }} buttons={<button type="button" onClick={on_close}>Cancel</button>}>
      <div className="form-rows">
        <FormRow label="Device or server address" id={id} hint={found.length > 0 ? `Found on this network: ${found.map((server) => server.name).join(", ")}.` : undefined}>
          <input id={id} type="text" inputMode="url" autoCapitalize="none" spellCheck={false} autoFocus placeholder="192.168.1.5:3920 or tasks.example.org" list={`${id}-found`} value={address} onChange={(event) => set_address(event.currentTarget.value)} />
          <datalist id={`${id}-found`}>
            {found.map((server) => <option key={server.address} value={server.address}>{server.name}</option>)}
          </datalist>
        </FormRow>
      </div>
    </Dialog>
  );
}

// ── Server ───────────────────────────────────────────────────────────────────

interface ServerSignInDialogProps {
  device: SyncDeviceClient;
  certificates: CertificateClient | undefined;
  data_name: string;
  on_close: () => void;
  on_signed_in: (status: SyncStatus) => void;
  on_browser_sign_in: (started: ServerSignIn) => void;
}

const FOUND_SERVERS_POLL_MS = 1500;

// The server's address and the user's name and password, and the authenticator code once the server asks for it.
function ServerSignInDialog({ device, certificates, data_name, on_close, on_signed_in, on_browser_sign_in }: ServerSignInDialogProps) {
  const [address, set_address] = useState("");
  const [name, set_name] = useState("");
  const [password, set_password] = useState("");
  const [code, set_code] = useState("");
  const [asks_code, set_asks_code] = useState(false);
  const [busy, set_busy] = useState(false);
  const [found, set_found] = useState<FoundServer[]>([]);
  const ids = { address: useId(), name: useId(), password: useId(), code: useId() };

  // Servers announcing themselves on this network, read again every second or so while the dialog is open.
  useEffect(() => {
    const read = () => void device.list_found_servers().then(set_found, () => {});
    read();
    const timer = setInterval(read, FOUND_SERVERS_POLL_MS);
    return () => clearInterval(timer);
  }, [device]);

  // Offers to trust the server's certificate when it is one this device refuses; an address that does not parse has none.
  async function trusted_after_review(): Promise<boolean> {
    if (!certificates) return false;
    try {
      return await offer_certificate_trust(server_address(address), certificates);
    } catch {
      return false;
    }
  }

  async function submit(is_retry = false): Promise<void> {
    set_busy(true);
    try {
      on_signed_in(await device.sign_in_to_server(address, { name, password, ...(asks_code ? { code } : {}) }));
      toast(`Signed in. The ${data_name} on this device and the server are merged, the newest change to each winning.`, { tone: "good" });
      on_close();
    } catch (error) {
      if (asks_for_code(error) && !asks_code) set_asks_code(true);
      else if (!is_retry && (await trusted_after_review())) return void (await submit(true));
      else toast(error_text(error), { tone: "bad" });
    } finally {
      set_busy(false);
    }
  }

  // Signs in on the server's own page instead, which a server with single sign-on needs.
  async function in_browser(is_retry = false): Promise<void> {
    set_busy(true);
    try {
      on_browser_sign_in(await device.start_server_sign_in(address));
      on_close();
    } catch (error) {
      if (!is_retry && (await trusted_after_review())) return void (await in_browser(true));
      toast(error_text(error), { tone: "bad" });
    } finally {
      set_busy(false);
    }
  }

  const browser_button = <button type="button" disabled={busy || address.trim() === ""} onClick={() => void in_browser()}>Sign in on the server's page</button>;
  return (
    <Dialog title="Sign in to a server" subtitle="Type your name and password here, or sign in on the server's own page in your browser, which single sign-on needs." on_close={on_close} form={{ on_submit: () => void submit(), submit_label: "Sign in", submit_disabled: busy || address.trim() === "" || name.trim() === "" }} buttons={<>{browser_button}<button type="button" onClick={on_close}>Cancel</button></>}>
      <div className="form-rows">
        <FormRow label="Server address" id={ids.address} hint={found.length > 0 ? `Found on this network: ${found.map((server) => server.name).join(", ")}. Pick one from the list, or type another.` : undefined}>
          <input id={ids.address} type="text" inputMode="url" autoCapitalize="none" spellCheck={false} autoFocus placeholder="tasks.example.org" list={`${ids.address}-found`} value={address} onChange={(event) => set_address(event.currentTarget.value)} />
          <datalist id={`${ids.address}-found`}>
            {found.map((server) => <option key={server.address} value={server.address}>{server.name}</option>)}
          </datalist>
        </FormRow>
        <FormRow label="User name" id={ids.name}>
          <input id={ids.name} type="text" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={name} onChange={(event) => set_name(event.currentTarget.value)} />
        </FormRow>
        <FormRow label="Password" id={ids.password}>
          <input id={ids.password} type="password" name="password" autoComplete="current-password" value={password} onChange={(event) => set_password(event.currentTarget.value)} />
        </FormRow>
        {asks_code && (
          <FormRow label="Code from your authenticator app, or a recovery code" id={ids.code}>
            <input id={ids.code} type="text" name="one-time-code" autoComplete="one-time-code" inputMode="numeric" autoFocus value={code} onChange={(event) => set_code(event.currentTarget.value)} />
          </FormRow>
        )}
      </div>
    </Dialog>
  );
}

// ── Listening ────────────────────────────────────────────────────────────────

// A desktop's "Let other devices connect" switch and its port, for the Sync section's extra rows.
export function PeerListeningSettings({ listening }: { listening: PeerListeningClient }) {
  const [state, set_state] = useState<PeerListening | null>(null);
  const [port, set_port] = useState("");

  useEffect(() => void listening.get_peer_listening().then((read) => (set_state(read), set_port(String(read.port)))), [listening]);

  async function change(on: boolean, typed = port): Promise<void> {
    try {
      const next = await listening.set_peer_listening(on, Number(typed));
      set_state(next);
      if (next.error) toast(`Other devices cannot connect: ${next.error}`, { tone: "bad" });
    } catch (error) {
      toast(error_text(error), { tone: "bad" });
    }
  }

  if (!state) return null;
  const reached = state.on && state.addresses.length > 0 ? `Paired devices reach this one at ${state.addresses.join(", ")}.` : "Lets your other devices reach this one directly, so they sync without a server between them.";
  const hint = state.peer_id ? `${reached} Its device ID is ${state.peer_id}.` : reached;
  // A firewall that drops connections from the network is the usual reason a phone finds this computer yet cannot link.
  const port_hint = `Other devices connect on TCP and UDP ${state.port}; a firewall on this computer must let both in. Pick a port from ${sync_port_range.lowest} to ${sync_port_range.highest}.`;
  return (
    <>
      <SettingRow label="Let other devices connect" hint={state.error ? `The port could not be opened: ${state.error}` : hint} as_label>
        <Switch label="Let other devices connect" checked={state.on} on_change={(on) => change(on)} />
      </SettingRow>
      <SettingRow label="Port" hint={port_hint} as_label>
        <input type="number" min={1024} max={65535} value={port} onChange={(event) => set_port(event.currentTarget.value)} onBlur={() => state.on && Number(port) !== state.port && void change(true)} />
      </SettingRow>
    </>
  );
}

// ── Sidebar button ───────────────────────────────────────────────────────────

const SYNC_STATUS_POLL_MS = 2000;

export interface SyncButtonProps {
  device: SyncDeviceClient;
  // Reads the status again whenever it calls back, besides every two seconds; returns how to stop.
  subscribe?: (listener: () => void) => () => void;
  // Opens the Sync settings, which a click does when sync failed or no device is paired.
  on_open_settings: () => void;
}

const button_text = { off: "Sync not set up", idle: "Synced", syncing: "Syncing…", offline: "Offline", failed: "Sync failed" } as const;

// Today's syncs show only the time; older ones show the day too.
function synced_at_text(iso_time: string): string {
  if (iso_time === "") return "Not synced yet";
  const time = new Date(iso_time);
  const is_today = time.toDateString() === new Date().toDateString();
  return `Last synced ${is_today ? time.toLocaleTimeString(undefined, { timeStyle: "short" }) : time.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}`;
}

function SyncIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg className={spinning ? "line-icon spinning" : "line-icon"} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M21 12a9 9 0 0 1-15.36 6.36L3 16" />
      <path d="M3 21v-5h5" />
      <path d="M3 12a9 9 0 0 1 15.36-6.36L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

// A sidebar row showing whether this device is synced and how many changes wait to go out; a click syncs now, or opens
// the settings when sync failed or no device is paired yet.
export function SyncButton({ device, subscribe, on_open_settings }: SyncButtonProps) {
  const [status, set_status] = useState<SyncStatus | null>(null);
  // Set while a sync asked for here runs, so the button spins before the next status arrives.
  const [syncing, set_syncing] = useState(false);

  useEffect(() => {
    const read = () => void device.get_sync_status().then(set_status, () => {});
    read();
    const timer = setInterval(read, SYNC_STATUS_POLL_MS);
    const stop = subscribe?.(read);
    return () => {
      clearInterval(timer);
      stop?.();
    };
  }, [device, subscribe]);

  if (!status) return null;
  const state = syncing ? "syncing" : status.state;
  const needs_user = state === "off" || state === "failed";

  function click(): void {
    if (needs_user) return on_open_settings();
    set_syncing(true);
    void device.sync_now().then(set_status, () => {}).finally(() => set_syncing(false));
  }

  const with_whom = status.peers.map((peer) => peer.name).join(", ");
  const title = state === "off" ? "Open the sync settings" : [synced_at_text(status.last_synced_at), status.error || `with ${with_whom}`].join("\n");
  return (
    <button type="button" className={needs_user ? "tree-row tone-bad" : "tree-row"} title={title} disabled={state === "syncing"} onClick={click}>
      <span className="tree-label">
        <SyncIcon spinning={state === "syncing"} />
        <span>{button_text[state]}</span>
      </span>
      {status.pending_changes > 0 && <span className="tree-extra">{status.pending_changes} pending</span>}
    </button>
  );
}
