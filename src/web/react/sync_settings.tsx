// The Sync section every app that syncs shows in its settings, as Syncthing's GUI shows its devices: whether this device
// is synced, its name (which the user may change) and device ID, requests from devices asking to link with the codes to
// compare, the other devices of the group with what sort each is, how it is reached and when it last synced, and a
// button that links a device found on the network or at an address. The switches that let other devices connect and
// find devices on the network, and the port, sit under Advanced. Linked copies merge value by value, the newest write winning, so nothing asks which copy to
// keep. It pairs with sync_peer, which runs wherever the app keeps its database: a desktop daemon, a headless daemon or
// a phone's page. SyncButton is the same status as a sidebar row that syncs on a click.

import { useEffect, useId, useState, type MouseEvent, type ReactNode } from "react";
import type { CertificateClient } from "../../certificate_protocol.ts";
import { device_link, format_device_id, is_multiaddr, is_relayed_address, peer_id_of, plain_address, plain_addresses, plain_words, read_typed_address, server_address, typed_address_text, sync_port_range, type DeviceKind, type FoundDevice, type InviteView, type LinkView, type PeerListening, type PeerListeningClient, type PeerStatus, type SyncDeviceClient, type SyncStatus } from "../../sync_protocol.ts";
import { describe_call_error } from "../errors.ts";
import { Badge, StatusPill } from "./badges.tsx";
import { offer_certificate_trust } from "./certificates.tsx";
import { Switch } from "./controls.tsx";
import { CopyButton } from "./copy_button.tsx";
import { AccessDialog, access_label, AccessSections, type DevicePermissionsOptions } from "./device_permissions.tsx";
import type { DevicePermissions } from "../../permissions.ts";
import { confirm_dialog, Dialog, open_dialog } from "./dialog.tsx";
import { FormGroup, FormRow, RowActions, SettingRow } from "./layout.tsx";
import { MenuButton } from "./menu_button.tsx";
import { use_media_query } from "./phone.ts";
import { QrCode } from "./qr_code.tsx";
import { toast } from "./toasts.tsx";

export interface SyncSettingsProps {
  // The device's side as the page reaches it, such as through Electron's preload or a phone's bridge.
  device: SyncDeviceClient;
  // Reads the status again whenever it calls back, such as after a sync changed the data; returns how to stop.
  subscribe?: (listener: () => void) => () => void;
  // What the data is called, such as "tasks"; "data" unless set.
  data_name?: string;
  // More rows under Advanced, such as the switch that lets other devices connect and the port.
  extra?: ReactNode;
  // Asks to review and trust a device's self-signed certificate when linking at an https address fails over it.
  certificates?: CertificateClient;
  // The app's link scheme, such as "x-tasks", for the code a phone scans to link with this computer; no code unless set.
  link_scheme?: string;
  // What this device allows each other device: a word on its row, and its Access dialog; neither shows unless set.
  permissions?: DevicePermissionsOptions;
}

const tones = { off: "none", idle: "good", syncing: "info", offline: "warn", failed: "bad" } as const;
const state_text = { off: "Only on this device", idle: "Synced", syncing: "Syncing", offline: "Offline", failed: "Failed" } as const;
const kind_text: Record<DeviceKind, string> = { computer: "Computer", phone: "Phone", always_on: "Always on" };

// Strips what Electron adds in front of an error that crossed from the main process, and puts any multiaddr in it as
// its IP address and port.
function error_text(error: unknown): string {
  return plain_words(describe_call_error(error));
}

// When something last synced, in words: "just now", "5 minutes ago", "today at 14:05", "yesterday at 18:20", or the
// day for anything older.
export function synced_ago(iso_time: string, now = new Date()): string {
  if (iso_time === "") return "never";
  const time = new Date(iso_time);
  const minutes = Math.floor((now.getTime() - time.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 2) return "a minute ago";
  if (minutes < 60) return `${minutes} minutes ago`;
  const clock = time.toLocaleTimeString(undefined, { timeStyle: "short" });
  if (time.toDateString() === now.toDateString()) return `today at ${clock}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (time.toDateString() === yesterday.toDateString()) return `yesterday at ${clock}`;
  return time.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

// How a device is reached, in words: the IP address or name and port of its first direct address, or the device whose relay it is reached
// through, such as "Through Home server"; empty when it gave no address, as a device that only reaches out.
export function reached_text(peer: Pick<PeerStatus, "addresses">, peers: Pick<PeerStatus, "name" | "addresses">[]): string {
  const direct = peer.addresses.find((address) => !is_relayed_address(address));
  if (direct) return plain_address(direct);
  const relayed = peer.addresses.find(is_relayed_address);
  if (!relayed) return "";
  const relay_id = peer_id_of(relayed.split("/p2p-circuit")[0]!);
  const relay = peers.find((other) => other.addresses.some((address) => !is_relayed_address(address) && peer_id_of(address) === relay_id));
  return relay ? `Through ${relay.name}` : "Through another device";
}

// A row's controls together at its end, or under its text on a narrow screen, where Halon stacks a row.
function Controls({ children }: { children: ReactNode }) {
  const narrow = use_media_query("(max-width: 700px)");
  return <span className="inline-row" style={{ justifyContent: narrow ? "flex-start" : "flex-end" }}>{children}</span>;
}

function KindBadge({ kind }: { kind: DeviceKind | undefined }) {
  if (!kind) return null;
  return <Badge {...(kind === "always_on" ? { tone: "info" as const } : {})}>{kind_text[kind]}</Badge>;
}

const ordinals = ["1st", "2nd", "3rd"];

// "1st", "2nd", "3rd", "4th" … for a place in a list counted from 1.
export function ordinal(place: number): string {
  return ordinals[place - 1] ?? `${place}th`;
}

// Which address reached a device, in words: its host and its place in the user's list, or "found automatically"; or,
// while none of the user's addresses answers, how many were tried.
export function reached_detail(peer: PeerStatus, peers: PeerStatus[]): string {
  const list = peer.address_list ?? [];
  if ((peer.state === "offline" || peer.state === "failed") && list.length > 0) {
    return list.length === 1 ? "Couldn't reach its address" : `Couldn't reach any of its ${list.length} addresses`;
  }
  if (!peer.reached) return reached_text(peer, peers);
  const where = is_relayed_address(peer.reached.address) ? reached_text({ addresses: [peer.reached.address] }, peers) : plain_address(peer.reached.address);
  return `${where} · ${peer.reached.rank === null ? "found automatically" : `${ordinal(peer.reached.rank + 1)} address`}`;
}

// What this device allows a device: the word its row shows, whether it is followed, and how to open its Access dialog.
interface RowAccess {
  label: string;
  followed: boolean;
  open: () => void;
}

const followed_text = "Followed";

function PeerRow({ peer, peers, on_edit, on_remove, access }: { peer: PeerStatus; peers: PeerStatus[]; on_edit: () => void; on_remove: () => void; access?: RowAccess }) {
  const reached = reached_detail(peer, peers);
  const synced = peer.last_synced_at ? `last synced ${synced_ago(peer.last_synced_at)}` : "not synced yet";
  const detail = [reached, synced, plain_words(peer.error)].filter(Boolean).join(" · ");
  const label = <span className="inline-row">{peer.name}<KindBadge kind={peer.kind} />{access?.followed && <Badge title="This device adds the devices it knows">{followed_text}</Badge>}</span>;
  const hint = reached ? detail : detail.charAt(0).toUpperCase() + detail.slice(1);
  const menu = [...(access ? [{ label: "Access…", run: access.open }] : []), { label: "Edit…", run: on_edit }, { label: "Remove", danger: true, run: on_remove }];
  const controls = (
    <Controls>
      {access && <span className="setting-hint" title="What it may do on this device">{access.label}</span>}
      <StatusPill tone={tones[peer.state]} busy={peer.state === "syncing"} label={state_text[peer.state]} />
      <MenuButton label={`More for ${peer.name}`} glyph="⋯" items={menu} />
    </Controls>
  );
  if (!access) return <SettingRow label={label} hint={hint}>{controls}</SettingRow>;
  // A click anywhere on the row but its buttons opens the device's Access dialog, which the menu also opens.
  const click = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target as Element).closest("button, a, input, select, [role='menu']")) access.open();
  };
  return (
    <div className="setting-row" style={{ cursor: "pointer" }} onClick={click}>
      <span className="setting-text">
        <span className="setting-label">{label}</span>
        <span className="setting-hint" title={hint}>{hint}</span>
      </span>
      {controls}
    </div>
  );
}

export function SyncSettings({ device, subscribe, data_name = "data", extra, certificates, link_scheme, permissions }: SyncSettingsProps) {
  const [status, set_status] = useState<SyncStatus | null>(null);
  const [allowed, set_allowed] = useState<DevicePermissions[]>([]);

  // Read again on every change of the data, and every two seconds besides, since a link request answered on another
  // device or a sync finishing changes the status without changing the data.
  useEffect(() => {
    const read = () => {
      void device.get_sync_status().then(set_status, () => {});
      // A host whose calls lack the list, such as one older than it, shows the rows as if every device had no access.
      if (permissions) void Promise.resolve().then(() => permissions.client.list_device_permissions()).then(set_allowed, () => {});
    };
    read();
    const timer = setInterval(read, SYNC_STATUS_POLL_MS);
    const unsubscribe = subscribe?.(read);
    return () => {
      clearInterval(timer);
      unsubscribe?.();
    };
  }, [device, subscribe, permissions]);

  // One device's entry, as a change answered it, in place of the one read before.
  const keep_entry = (entry: DevicePermissions) => set_allowed((entries) => [...entries.filter((each) => each.device !== entry.device), entry]);

  // A device's name as sync knows it, for who set an entry.
  const name_of = (id: string) => status?.peers.find((peer) => peer.device === id)?.name;

  function open_access(peer: Pick<PeerStatus, "device" | "name">): void {
    if (!permissions) return;
    open_dialog((close) => <AccessDialog name={peer.name} device={peer.device} options={permissions} data_name={data_name} on_change={keep_entry} name_of={name_of} on_close={close} requests={device} />);
  }

  function access_of(peer: PeerStatus): RowAccess | undefined {
    if (!permissions) return undefined;
    const entry = allowed.find((each) => each.device === peer.device);
    return { label: access_label(entry), followed: entry?.followed === true, open: () => open_access(peer) };
  }

  function remove(peer: PeerStatus): void {
    confirm_dialog({
      title: `Remove ${peer.name}?`,
      message: `${peer.name} stops syncing with this device and your other devices. The ${data_name} on it stay as they are.`,
      confirm_label: "Remove",
      danger: true,
      run: async () => set_status(await device.remove_device(peer.device)),
    });
  }

  if (!status) return null;
  const links = status.links ?? [];
  const has_peers = status.peers.length > 0;
  const pending = status.pending_changes > 0 ? `${status.pending_changes} ${status.pending_changes === 1 ? "change" : "changes"} waiting` : "";
  const status_hint = has_peers
    ? [`Last synced ${synced_ago(status.last_synced_at)}`, pending, plain_words(status.error)].filter(Boolean).join(" · ")
    : `Link another device to keep your ${data_name} the same on both.`;
  // A phone cannot draw a code a phone could use, as it is reached only through a relay; a computer or server can.
  const phone_code = link_scheme && status.kind !== "phone" ? { scheme: link_scheme, addresses: status.addresses } : null;
  // A phone's page dials no typed address; a phone running the app's daemon links by address as a computer does.
  const on_phone_page = status.kind === "phone" && status.addresses.every(is_relayed_address);
  // The whole of linking happens in one dialog, from picking the device to what it may do here.
  const open_link_flow = (start?: { tracked: LinkTracked; known: string[] }) => open_dialog((close) => (
    <LinkFlowDialog device={device} in_group={has_peers} on_phone={on_phone_page} quiet_hint={status.quiet ? quiet_hint_for(status.kind, on_phone_page) : null} phone_code={phone_code} certificates={certificates} data_name={data_name} on_close={close} on_status={set_status}
      {...(permissions ? { permissions, on_access_change: keep_entry } : {})} {...(start ? { start } : {})} />
  ));
  const link_a_device = () => open_link_flow();
  const set_announce_on_network = (on: boolean) => void device.set_announce_on_network(on).then(set_status, (error: unknown) => toast(error_text(error), { tone: "bad" }));
  const own_addresses = plain_addresses(status.addresses);

  return (
    <>
      <SettingRow label="Status" hint={status_hint}>
        <Controls>
          <StatusPill tone={tones[status.state]} busy={status.state === "syncing"} label={state_text[status.state]} />
          {has_peers && <button type="button" onClick={() => void device.sync_now().then(set_status, (error: unknown) => toast(error_text(error), { tone: "bad" }))}>Sync now</button>}
        </Controls>
      </SettingRow>
      <SettingRow label="This device" hint={`Device ID ${format_device_id(status.device)}.`}>
        <Controls>
          <strong>{status.name}</strong>
          <button type="button" onClick={() => open_dialog((close) => <RenameDialog device={device} name={status.name} on_close={close} on_status={set_status} />)}>Rename</button>
        </Controls>
      </SettingRow>
      {(status.invites ?? []).filter((invite) => invite.role === "received").map((invite) => <IncomingInviteRow key={invite.id} invite={invite} device={device} on_status={set_status} on_follow={open_link_flow} />)}
      {links.filter((link) => link.role === "linked" && link.state === "waiting").map((link) => <IncomingLinkRow key={link.id} link={link} device={device} on_status={set_status} on_follow={open_link_flow} />)}
      <SettingRow label={<strong>Devices</strong>} hint={has_peers ? undefined : "No other devices yet."}>
        <button type="button" className="accent" onClick={link_a_device}>Link a device</button>
      </SettingRow>
      {status.peers.map((peer) => <PeerRow key={peer.device} peer={peer} peers={status.peers} on_edit={() => open_dialog((close) => <DeviceDialog device={device} peer={peer} quiet_host={status.quiet ? quiet_host_name(status.kind) : null} on_close={close} on_status={set_status} />)} on_remove={() => remove(peer)} {...(permissions ? { access: access_of(peer)! } : {})} />)}
      <FormGroup summary="Advanced">
        {extra}
        {status.quiet_can_change && (
          <SettingRow label="Find devices on this network" hint={find_devices_hint(status.kind, on_phone_page)} as_label>
            <Switch label="Find devices on this network" checked={!status.quiet} on_change={set_announce_on_network} />
          </SettingRow>
        )}
        <SettingRow label="Device ID" hint={format_device_id(status.device)}>
          <CopyButton text={status.device} label="Copy device ID" />
        </SettingRow>
        {own_addresses.length > 0 && <h3 className="settings-heading">This device's addresses</h3>}
        {own_addresses.map((address) => (
          <SettingRow key={address} label={<span style={{ fontFamily: "var(--font-family-monospace)" }}>{address}</span>}>
            <CopyButton text={address} title={`Copy ${address}`} />
          </SettingRow>
        ))}
      </FormGroup>
    </>
  );
}

// ── Quiet on the network ─────────────────────────────────────────────────────

const quiet_host_name = (kind: DeviceKind | undefined): string => (kind === "always_on" ? "this server" : "this app");

// What the switch does, and how to link and stay linked with it off, in what this kind of device can do.
function find_devices_hint(kind: DeviceKind | undefined, on_phone_page: boolean): string {
  const link_by = on_phone_page
    ? "To link, scan the code a computer or server shows."
    : kind === "phone" ? "To link, enter the other device's IP address or name." : "To link, enter the other device's IP address or name, or let a phone scan this computer's code.";
  const restarts = kind === "phone" ? "" : " A change starts the app's background part again.";
  return `Your devices find each other here by themselves. Off, this app neither looks for devices and servers nor shows itself on the network. ${link_by} Linked devices are still reached at the addresses known or through a relay; if one's address changes, enter the new one under Edit… in its row.${restarts}`;
}

// What the link dialog says in place of the devices found, as none are looked for.
function quiet_hint_for(kind: DeviceKind | undefined, on_phone_page: boolean): string {
  const host = kind === "always_on" ? "This server" : "This app";
  const link_by = on_phone_page
    ? "Scan the code a computer or server shows under Link a device."
    : `Enter the other device's address below, or ${kind === "always_on" ? "this server's" : "this device's"} address on that device.`;
  return `${host} is set to stay quiet on the network, so it looks for no devices. ${link_by}`;
}

// ── Another device's addresses ───────────────────────────────────────────────

// An address may break after a colon or a slash on a narrow screen, and nowhere else.
function breakable(text: string): ReactNode {
  return text.split(/(?<=[:/])/).map((part, index) => <span key={index}>{index > 0 && <wbr />}{part}</span>);
}

const rank_style = { display: "inline-grid", placeItems: "center", flex: "none", width: "1.5em", height: "1.5em", borderRadius: "50%", background: "var(--surface-secondary)", color: "var(--text-secondary)", fontSize: "var(--text-caption)", fontWeight: 600 } as const;
const two_columns = { gridTemplateColumns: "minmax(0, 1fr) auto" } as const;

// A device's addresses, tried in order from the top, and whether it is also found automatically, as Syncthing lets a
// device be given; they stay on this device.
function DeviceDialog({ device, peer, quiet_host, on_close, on_status }: { device: SyncDeviceClient; peer: PeerStatus; quiet_host: string | null; on_close: () => void; on_status: (status: SyncStatus) => void }) {
  // Set, such as "this server", where it stays quiet on the network.
  const quiet = quiet_host !== null;
  const [addresses, set_addresses] = useState(peer.address_list ?? []);
  const [automatic, set_automatic] = useState(peer.find_automatically !== false);
  const [typed, set_typed] = useState("");
  const [problem, set_problem] = useState("");
  const [busy, set_busy] = useState(false);
  const id = useId();
  const reached_rank = peer.reached?.rank ?? null;

  function add(): void {
    try {
      read_typed_address(typed);
      const text = typed.trim();
      if (addresses.includes(text)) throw new Error(`${plain_address(text)} is in the list already.`);
      set_addresses([...addresses, text]);
      set_typed("");
      set_problem("");
    } catch (error) {
      set_problem(error_text(error));
    }
  }

  function move(from: number, to: number): void {
    const next = [...addresses];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    set_addresses(next);
  }

  async function save(): Promise<void> {
    set_busy(true);
    try {
      on_status(await device.set_device_addresses(peer.device, addresses, automatic));
      on_close();
    } catch (error) {
      toast(error_text(error), { tone: "bad" });
    } finally {
      set_busy(false);
    }
  }

  const subtitle = [peer.kind ? kind_text[peer.kind] : "", `Device ID ${format_device_id(peer.device)}`].filter(Boolean).join(" · ");
  const automatic_label = addresses.length === 0 ? "Find it automatically" : "Also find it automatically";
  // A quiet device shows the switch off but saves the earlier choice, which also covers addresses other devices pass on.
  const automatic_hint = quiet
    ? `Off, as ${quiet_host} is set to stay quiet on the network.${automatic ? " Addresses your other devices know are still tried." : ""}`
    : addresses.length === 0 ? "Looks for it on this network, and asks your other devices where they last reached it." : "Tried after the addresses above: looks for it on this network, and asks your other devices.";
  return (
    <Dialog title={peer.name} subtitle={subtitle} on_close={on_close} form={{ on_submit: () => void save(), submit_label: "Save", submit_disabled: busy }} buttons={<button type="button" onClick={on_close}>Cancel</button>}>
      <h3 className="settings-heading">Addresses</h3>
      <p className="setting-hint">Tried in order, from the top. The arrows change the order.</p>
      {addresses.length === 0
        ? <p className="setting-hint">No addresses set.{quiet ? "" : " It's found automatically, below."}</p>
        : (
          <ol style={{ listStyle: "none", margin: "var(--space-3) 0 0", padding: 0, borderTop: "var(--border-width) solid var(--border-default)" }}>
            {addresses.map((address, index) => {
              let kind = "";
              try {
                kind = typed_address_text[read_typed_address(address).kind];
              } catch {
                kind = "Not an address";
              }
              return (
                <li key={address} className="setting-row" style={two_columns}>
                  <span className="setting-text">
                    <span className="setting-label" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-3)" }}>
                      <span style={rank_style} aria-label={`${ordinal(index + 1)} address`}>{index + 1}</span>
                      <span className="path" style={{ fontFamily: "var(--font-family-monospace)", overflowWrap: "normal" }}>{breakable(is_multiaddr(address) ? plain_address(address) : address)}</span>
                      {reached_rank === index && peer.address_list?.[index] === address && <Badge tone="good">Reached last</Badge>}
                    </span>
                    <span className="setting-hint">{kind}</span>
                  </span>
                  <RowActions index={index} count={addresses.length} on_move={move} on_remove={() => set_addresses(addresses.filter((each) => each !== address))} remove_label={`Remove ${is_multiaddr(address) ? plain_address(address) : address}`} />
                </li>
              );
            })}
          </ol>
        )}
      <div className="setting-row" style={{ gridTemplateColumns: "minmax(0, 1fr)", alignItems: "start" }}>
        <span className="setting-text">
          <label className="setting-label" htmlFor={id}>Add an address</label>
          <span className="setting-hint">An IP address or a name, such as 192.168.1.20 or host.example.org:23928. Without a port, this app's sync port is used.</span>
        </span>
        <span style={{ display: "grid", gap: "var(--space-2)" }}>
          <span style={{ display: "flex", gap: "var(--space-3)", minWidth: 0 }}>
            <input id={id} type="text" spellCheck={false} autoCapitalize="none" placeholder="192.168.1.20" value={typed} aria-invalid={problem ? true : undefined}
              style={{ flex: "1 1 auto", minWidth: 0, ...(problem ? { borderColor: "var(--status-danger)", boxShadow: "0 0 0 1px var(--status-danger)" } : {}) }}
              onChange={(event) => (set_typed(event.currentTarget.value), set_problem(""))}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
            <button type="button" style={{ flex: "none" }} disabled={typed.trim() === ""} onClick={add}>Add</button>
          </span>
          {problem && <span className="field-error tone-bad small" role="alert">{problem}</span>}
        </span>
      </div>
      <label className="setting-row" style={two_columns}>
        <span className="setting-text">
          <span className="setting-label">{automatic_label}</span>
          <span className="setting-hint">{automatic_hint}</span>
        </span>
        <Switch label={automatic_label} checked={automatic && !quiet} disabled={quiet} on_change={set_automatic} />
      </label>
    </Dialog>
  );
}

// ── This device ──────────────────────────────────────────────────────────────

function RenameDialog({ device, name, on_close, on_status }: { device: SyncDeviceClient; name: string; on_close: () => void; on_status: (status: SyncStatus) => void }) {
  const [typed, set_typed] = useState(name);
  const [busy, set_busy] = useState(false);
  const id = useId();

  async function submit(): Promise<void> {
    set_busy(true);
    try {
      on_status(await device.rename_device(typed));
      on_close();
    } catch (error) {
      toast(error_text(error), { tone: "bad" });
    } finally {
      set_busy(false);
    }
  }

  return (
    <Dialog title="Rename this device" subtitle="Your other devices list it by this name." on_close={on_close} form={{ on_submit: () => void submit(), submit_label: "Rename", submit_disabled: busy || typed.trim() === "" }} buttons={<button type="button" onClick={on_close}>Cancel</button>}>
      <div className="form-rows">
        <FormRow label="Name" id={id}>
          <input id={id} type="text" maxLength={64} autoFocus value={typed} onChange={(event) => set_typed(event.currentTarget.value)} />
        </FormRow>
      </div>
    </Dialog>
  );
}

// ── Linking ──────────────────────────────────────────────────────────────────

function LinkCodeShown({ code }: { code: NonNullable<LinkView["code"]> }) {
  return (
    <span className="link-code" aria-label={`Code: ${code.numbers.join(" ")}`} style={{ display: "inline-flex", flexDirection: "column", gap: "var(--space-1)" }}>
      <span className="link-code-emoji" aria-hidden="true" style={{ fontSize: "1.4rem", letterSpacing: "0.15em", whiteSpace: "nowrap" }}>{code.emoji.join(" ")}</span>
      <span className="muted">{code.numbers.join(" ")}</span>
    </span>
  );
}

// The words of linking's buttons and steps, in one place.
const link_text = {
  decline: "Decline", compare: "Compare codes", ignore: "Ignore", link: "Link", done: "Done", close: "Close", again: "Start again",
  no_match: "They don't match", match: "They match", cancel: "Cancel",
  check_id: "Check device ID", not_it: "Not this device", confirm: "Confirm",
};

// The rows a request from another device draws in the card, the one part of linking that is not in the link dialog.
const incoming_style = { paddingInline: "var(--space-4)", marginBlock: "var(--space-2)", borderRadius: "var(--radius-default)" } as const;

type FollowStart = (start: { tracked: LinkTracked; known: string[] }) => void;

// A device asking to link through this one: Compare codes opens the link dialog at the compare step.
function IncomingLinkRow({ link, device, on_status, on_follow }: { link: LinkView; device: SyncDeviceClient; on_status: (status: SyncStatus) => void; on_follow: FollowStart }) {
  const [busy, set_busy] = useState(false);
  const run = (call: Promise<SyncStatus>, then?: (status: SyncStatus) => void) => {
    set_busy(true);
    void call.then((status) => (on_status(status), then?.(status)), (error: unknown) => toast(error_text(error), { tone: "bad" })).finally(() => set_busy(false));
  };
  return (
    <div className="picked" style={incoming_style}>
      <SettingRow label={`${link.name} wants to link`} hint={link.configured ? "It takes this device from its configuration. Only accept if it is yours." : "It asked to join your devices. Only accept if it is yours."}>
        <Controls>
          <button type="button" disabled={busy} onClick={() => run(device.cancel_link(link.id))}>{link_text.decline}</button>
          <button type="button" className="accent" disabled={busy} onClick={() => run(device.answer_link(link.id), (status) => on_follow({ tracked: tracked_link(link), known: status.peers.map((peer) => peer.device) }))}>{link.configured ? link_text.check_id : link_text.compare}</button>
        </Controls>
      </SettingRow>
    </div>
  );
}

// An invite another device sent: Link asks to link back, and the link dialog follows it from there.
function IncomingInviteRow({ invite, device, on_status, on_follow }: { invite: InviteView; device: SyncDeviceClient; on_status: (status: SyncStatus) => void; on_follow: FollowStart }) {
  const [busy, set_busy] = useState(false);
  const run = (accept: boolean) => {
    set_busy(true);
    void device.answer_invite(invite.id, accept).then((status) => {
      on_status(status);
      const asked = (status.links ?? []).find((link) => link.role === "new");
      if (accept && asked) on_follow({ tracked: tracked_link(asked), known: status.peers.map((peer) => peer.device) });
    }, (error: unknown) => toast(error_text(error), { tone: "bad" })).finally(() => set_busy(false));
  };
  return (
    <div className="picked" style={incoming_style}>
      <SettingRow label={`${invite.name} asks you to link with it`} hint="Link asks to join its devices, and both then show a code to compare. Only link if it is yours.">
        <Controls>
          <button type="button" disabled={busy} onClick={() => run(false)}>{link_text.ignore}</button>
          <button type="button" className="accent" disabled={busy} onClick={() => run(true)}>{link_text.link}</button>
        </Controls>
      </SettingRow>
    </div>
  );
}

// What the link dialog follows: an invite sent or a link request, by its id, with the other device's id to match it by.
export interface LinkTracked {
  kind: "invite" | "link";
  id: string;
  device: string;
  name: string;
}

function tracked_link(link: LinkView): LinkTracked {
  return { kind: "link", id: link.id, device: link.device, name: link.name };
}

// Where a followed link stands now: going on (with a request to answer once an invite came back), linked, or failed.
export type LinkProgress = { tracked: LinkTracked; answer?: string } | { linked: { device: string; name: string } } | { failed: string };

export function follow_link(tracked: LinkTracked, known: readonly string[], status: SyncStatus): LinkProgress {
  const joined = status.peers.find((peer) => !known.includes(peer.device) && peer.device === tracked.device);
  if (tracked.kind === "invite") {
    // A request from the device invited goes first, as a host with a configuration may ask before the invite is shown as sent.
    const asked = (status.links ?? []).find((link) => link.role === "linked" && link.device === tracked.device && link.state === "waiting");
    if (asked) return { tracked: tracked_link(asked), answer: asked.id };
    if ((status.invites ?? []).some((invite) => invite.id === tracked.id)) return { tracked };
    if (joined) return { linked: { device: joined.device, name: joined.name } };
    return { failed: `${tracked.name} didn't answer the invite, or it ran out.` };
  }
  const link = (status.links ?? []).find((each) => each.id === tracked.id);
  if (link && (link.state === "failed" || link.error)) return { failed: `Linking failed. ${plain_words(link.error)}`.trim() };
  if (link && link.state !== "linked") return { tracked: tracked_link(link) };
  if (joined) return { linked: { device: joined.device, name: joined.name } };
  return { failed: "The link was cancelled on the other device, or it ran out after 10 minutes." };
}

type LinkStep = { step: "choose" } | { step: "follow"; tracked: LinkTracked; known: string[] } | { step: "linked"; device: string; name: string } | { step: "failed"; error: string };

const FOUND_DEVICES_POLL_MS = 1500;

// A device ID or libp2p peer ID as typed, without the dashes and spaces it is shown with.
const bare_id = (typed: string) => typed.replace(/[\s-]+/g, "").toUpperCase();

// The most addresses a phone's code holds, so it stays easy for a camera to read.
const most_code_addresses = 4;

// The addresses a phone reaches this computer at: its WebRTC-Direct ones, which carry the certificate hash a phone's
// page checks it by, IPv4 first. A phone cannot reach a computer by its IP address alone, so they travel in a code.
export function phone_addresses(addresses: readonly string[]): string[] {
  return addresses
    .filter((address) => address.includes("/webrtc-direct/") && address.includes("/certhash/") && !is_relayed_address(address) && peer_id_of(address) !== null)
    .sort((a, b) => Number(a.startsWith("/ip6/")) - Number(b.startsWith("/ip6/")))
    .slice(0, most_code_addresses);
}

interface PhoneCode {
  scheme: string;
  addresses: string[];
}

const LINK_POLL_MS = 1000;

interface LinkFlowProps {
  device: SyncDeviceClient;
  in_group: boolean;
  on_phone: boolean;
  // How to link where the host looks for no devices on the network; null where it looks.
  quiet_hint: string | null;
  phone_code: PhoneCode | null;
  certificates: CertificateClient | undefined;
  data_name: string;
  // What the device may do here once linked, shown in the last step; that step only says it is linked unless set.
  permissions?: DevicePermissionsOptions;
  on_access_change?: (entry: DevicePermissions) => void;
  // A link to follow from the start, such as a request from another device answered in the card.
  start?: { tracked: LinkTracked; known: string[] };
  on_close: () => void;
  on_status: (status: SyncStatus) => void;
}

// Linking in one dialog, each step in place of the last: pick or type the device, wait, compare, then its access.
function LinkFlowDialog({ device, in_group, on_phone, quiet_hint, phone_code, certificates, data_name, permissions, on_access_change, start, on_close, on_status }: LinkFlowProps) {
  const [step, set_step] = useState<LinkStep>(start ? { step: "follow", ...start } : { step: "choose" });
  const [status, set_status] = useState<SyncStatus | null>(null);
  const [address, set_address] = useState("");
  // The bottom button sends a typed address, so it shows only while the address field is open; a found device has its own.
  const [typing, set_typing] = useState(false);
  const [problem, set_problem] = useState("");
  const [busy, set_busy] = useState(false);
  const [found, set_found] = useState<FoundDevice[]>([]);
  const id = useId();

  useEffect(() => {
    if (step.step !== "choose") return;
    const read = () => void device.list_found_devices().then(set_found, () => {});
    read();
    const timer = setInterval(read, FOUND_DEVICES_POLL_MS);
    return () => clearInterval(timer);
  }, [device, step.step]);

  // While a link is followed, the status is read every second, here and for the card behind, and the step moves on.
  useEffect(() => {
    if (step.step !== "follow") return;
    let stopped = false;
    const read = () => void device.get_sync_status().then((read_status) => {
      if (stopped) return;
      set_status(read_status);
      on_status(read_status);
      const next = follow_link(step.tracked, step.known, read_status);
      if ("linked" in next) set_step({ step: "linked", ...next.linked });
      else if ("failed" in next) set_step({ step: "failed", error: next.failed });
      else if (next.tracked.kind !== step.tracked.kind || next.tracked.id !== step.tracked.id || next.tracked.device !== step.tracked.device || next.tracked.name !== step.tracked.name) {
        set_step({ ...step, tracked: next.tracked });
        if (next.answer) void device.answer_link(next.answer).then(on_status, (error: unknown) => set_step({ step: "failed", error: error_text(error) }));
      }
    }, () => {});
    read();
    const timer = setInterval(read, LINK_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [device, step, on_status]);

  // Following begins from the status the first call answered, so the devices known then are not taken for the new one.
  function follow(tracked: LinkTracked | undefined, answered: SyncStatus): void {
    on_status(answered);
    set_status(answered);
    if (!tracked) return set_step({ step: "failed", error: "The other device didn't take the request; start again." });
    set_step({ step: "follow", tracked, known: answered.peers.map((peer) => peer.device) });
  }

  // What to ask at for what was typed: a found device's address for its Device ID, an https address as it is, and
  // otherwise the address, checked first, so a mistake is said here in plain words.
  function target_of(typed: string): string {
    const wanted = bare_id(typed);
    const match = found.find((each) => bare_id(each.device) === wanted || bare_id(peer_id_of(each.address) ?? "") === wanted);
    if (match) return match.address;
    const text = typed.trim();
    if (/^https?:\/\//i.test(text)) return text;
    read_typed_address(text);
    return text;
  }

  // A device answering over https with its own certificate is reviewed and trusted before asking again.
  async function trusted_after_review(target: string): Promise<boolean> {
    if (!certificates || is_multiaddr(target) || !/^https?:\/\//i.test(target)) return false;
    try {
      return await offer_certificate_trust(server_address(target), certificates);
    } catch {
      return false;
    }
  }

  async function ask(target: string, typed: boolean, is_retry = false): Promise<void> {
    set_busy(true);
    try {
      if (in_group) {
        const answered = await device.invite_device(target);
        const sent = (answered.invites ?? []).filter((invite) => invite.role === "sent").at(-1);
        follow(sent && { kind: "invite", id: sent.id, device: sent.device, name: sent.name }, answered);
      } else {
        const answered = await device.start_linking(target);
        const asked = (answered.links ?? []).find((link) => link.role === "new");
        follow(asked && tracked_link(asked), answered);
      }
    } catch (error) {
      if (!is_retry && (await trusted_after_review(target))) return void (await ask(target, typed, true));
      if (typed) set_problem(error_text(error));
      else toast(error_text(error), { tone: "bad" });
    } finally {
      set_busy(false);
    }
  }

  function submit(): void {
    try {
      void ask(target_of(address), true);
    } catch (error) {
      set_problem(error_text(error));
    }
  }

  function show_code(code: PhoneCode): void {
    on_close();
    open_dialog((close) => <PhoneCodeDialog code={code} on_close={close} />);
  }

  // Taking back what is under way, so closing the dialog never leaves a link half made.
  function cancel(): void {
    if (step.step !== "follow") return;
    const { tracked } = step;
    void (tracked.kind === "invite" ? device.answer_invite(tracked.id, false) : device.cancel_link(tracked.id)).then(on_status, () => {});
  }

  function close(): void {
    cancel();
    on_close();
  }

  function run(call: Promise<SyncStatus>): void {
    set_busy(true);
    void call.then((answered) => (set_status(answered), on_status(answered)), (error: unknown) => set_step({ step: "failed", error: error_text(error) })).finally(() => set_busy(false));
  }

  const close_button = (text: string) => <button type="button" onClick={close}>{text}</button>;

  if (step.step === "linked") {
    return (
      <Dialog title={step.name} subtitle={permissions ? "Linked. Choose what it may do on this device." : "Linked."} on_close={on_close} buttons={<button type="button" className="accent" onClick={on_close}>{link_text.done}</button>}>
        {permissions && <AccessSections name={step.name} device={step.device} options={permissions} data_name={data_name} {...(on_access_change ? { on_change: on_access_change } : {})} />}
      </Dialog>
    );
  }

  if (step.step === "failed") {
    return (
      <Dialog title="Link a device" on_close={on_close} buttons={<><button type="button" onClick={on_close}>{link_text.close}</button><button type="button" className="accent" onClick={() => (set_problem(""), set_status(null), set_typing(false), set_step({ step: "choose" }))}>{link_text.again}</button></>}>
        <p className="tone-bad" role="alert">{step.error}</p>
      </Dialog>
    );
  }

  if (step.step === "follow") {
    const { tracked } = step;
    const link = tracked.kind === "link" ? (status?.links ?? []).find((each) => each.id === tracked.id) : undefined;
    const name = tracked.name;
    // A host that takes this device from its configuration has no one to compare codes with: its device ID is checked here instead.
    if (link?.configured && link.code && (link.state === "comparing" || link.state === "accepted")) {
      const checking = link.state === "comparing";
      const buttons = checking
        ? <><button type="button" disabled={busy} onClick={() => (cancel(), set_step({ step: "failed", error: `You said it isn't ${name}, so nothing was linked.` }))}>{link_text.not_it}</button><button type="button" className="accent solid" disabled={busy} onClick={() => run(device.accept_link(link.id))}>{link_text.confirm}</button></>
        : close_button(link_text.cancel);
      const subtitle = checking
        ? `${name} links with this device because its configuration names it. Check that this is the device ID ${name} prints when it starts, then press Confirm. It is listed as Execute only.`
        : `Waiting for ${name} to finish linking.`;
      return (
        <Dialog title={`Check ${name}`} subtitle={subtitle} on_close={close} buttons={buttons}>
          <div style={{ display: "grid", justifyItems: "center", gap: "var(--space-3)", paddingBlock: "var(--space-4)" }}>
            <span className="link-device-id" style={{ fontFamily: "var(--font-family-monospace)", fontSize: "1.1rem", letterSpacing: "0.05em", textAlign: "center", overflowWrap: "anywhere" }}>{format_device_id(link.device)}</span>
            <CopyButton text={link.device} label="Copy device ID" />
          </div>
        </Dialog>
      );
    }
    if (link?.code && (link.state === "comparing" || link.state === "accepted")) {
      const comparing = link.state === "comparing";
      const buttons = comparing
        ? <><button type="button" disabled={busy} onClick={() => (cancel(), set_step({ step: "failed", error: "You said the codes don't match, so nothing was linked." }))}>{link_text.no_match}</button><button type="button" className="accent solid" disabled={busy} onClick={() => run(device.accept_link(link.id))}>{link_text.match}</button></>
        : close_button(link_text.cancel);
      return (
        <Dialog title={`Compare with ${name}`} subtitle={comparing ? `Check that ${name} shows the same emoji in the same order, then press They match on both.` : `Waiting for ${name} to accept too.`} on_close={close} buttons={buttons}>
          <div style={{ display: "grid", justifyItems: "center", paddingBlock: "var(--space-4)" }}>
            <LinkCodeShown code={link.code} />
          </div>
        </Dialog>
      );
    }
    const waiting = tracked.kind === "invite"
      ? `Waiting for ${name} to answer. It shows your invite under Sync; once it answers, both show a code to compare. The invite lasts 10 minutes.`
      : link?.role === "new"
        ? `Asking ${name}. Open Sync on ${name}, or on any device linked to it, and press Compare codes. The request lasts 10 minutes.`
        : `Getting the code to compare with ${name}…`;
    return (
      <Dialog title="Link a device" on_close={close} buttons={close_button(link_text.cancel)}>
        <p className="setting-hint" role="status">{waiting}</p>
      </Dialog>
    );
  }

  const hint = on_phone
    ? "The other device's IP address or name. A computer is easier linked from its own code: open Link a device on it."
    : "The other device's IP address or name. Add the port after a colon if it isn't this app's sync port.";
  return (
    <Dialog title="Link a device" subtitle={in_group ? "Pick the device to invite. It then asks to join your devices, and both show a code to compare." : "Pick one of your devices. Both then show a code to compare."} on_close={on_close} form={{ on_submit: submit, ...(typing ? { submit_label: in_group ? "Invite" : "Ask to link" } : {}), submit_disabled: busy || address.trim() === "" }} buttons={<button type="button" onClick={on_close}>Cancel</button>}>
      <h3 className="settings-heading">Found on this network</h3>
      {found.length === 0
        ? <p className="muted">{quiet_hint ?? "Looking for devices… A device shows here once it runs this app on the same network and lets other devices connect."}</p>
        : (
          <ul className="result-list" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--space-3)" }}>
            {found.map((each) => (
              <li key={each.device}>
                <button type="button" className="result-row" disabled={busy} onClick={() => void ask(each.address, false)}>
                  <span className="setting-text">
                    <span className="setting-label">{each.name}</span>
                    <span className="setting-hint">{[each.kind ? kind_text[each.kind] : "", is_relayed_address(each.address) ? "" : plain_address(each.address)].filter(Boolean).join(" · ")}</span>
                  </span>
                  {in_group && <span className="tone-info">Invite</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      {phone_code && (
        <div className="setting-row">
          <span className="setting-text">
            <span className="setting-label">Linking a phone?</span>
            <span className="setting-hint">Scan a code with the phone's camera. A phone can't reach a computer by its address alone.</span>
          </span>
          <button type="button" onClick={() => show_code(phone_code)}>Show a code for a phone</button>
        </div>
      )}
      <FormGroup summary="Enter an address instead" on_toggle={set_typing}>
        <div className="form-rows">
          <FormRow label="Address" id={id} hint={hint}>
            <input id={id} type="text" autoCapitalize="none" spellCheck={false} placeholder="192.168.1.5 or host.example.org:23928" value={address} aria-invalid={problem ? true : undefined}
              onChange={(event) => (set_address(event.currentTarget.value), set_problem(""))} />
          </FormRow>
          {problem && <span className="field-error tone-bad small" role="alert">{problem}</span>}
        </div>
      </FormGroup>
    </Dialog>
  );
}

// A code a phone's camera scans to link with this computer: a link in the app's scheme holding the computer's
// WebRTC-Direct addresses, which the app on the phone opens and asks to link at.
function PhoneCodeDialog({ code, on_close }: { code: PhoneCode; on_close: () => void }) {
  const addresses = phone_addresses(code.addresses);
  const reached = plain_addresses(addresses);
  return (
    <Dialog title="Scan with your phone" subtitle="Point the phone's camera at the code. The app opens on the phone and asks to link; then compare the codes on both." on_close={on_close} buttons={<button type="button" className="accent" onClick={on_close}>Done</button>}>
      {addresses.length === 0
        ? <p className="setting-hint">A phone can't reach this computer yet. Turn on Let other devices connect under Advanced, then show the code again.</p>
        : (
          <div style={{ display: "grid", justifyItems: "center", gap: "var(--space-4)", paddingBlock: "var(--space-3)" }}>
            <QrCode text={device_link(code.scheme, addresses)} label="Code to link a phone" />
            <p className="setting-hint" style={{ textAlign: "center", margin: 0 }}>The phone must be on the same network, at {reached.join(" or ")}.</p>
          </div>
        )}
    </Dialog>
  );
}


// ── Listening ────────────────────────────────────────────────────────────────

const RESTART_POLL_MS = 1000;
const RESTART_POLLS = 20;

// The setting as the daemon reads it once it has started again on the change, or as it was answered if it never does.
async function read_after_restart(listening: PeerListeningClient, answered: PeerListening): Promise<PeerListening> {
  for (let poll = 0; poll < RESTART_POLLS; poll++) {
    await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS));
    const read = await listening.get_peer_listening().catch(() => null);
    if (read && !read.restarting && (read.addresses.length > 0 || read.error || !read.on)) return read;
  }
  return answered;
}

// A daemon's "Let other devices connect" switch and its port, for the rows under the Sync section's Advanced.
export function PeerListeningSettings({ listening }: { listening: PeerListeningClient }) {
  const [state, set_state] = useState<PeerListening | null>(null);
  const [port, set_port] = useState("");

  useEffect(() => void listening.get_peer_listening().then((read) => (set_state(read), set_port(String(read.port)))), [listening]);

  async function change(on: boolean, typed = port): Promise<void> {
    try {
      let next = await listening.set_peer_listening(on, Number(typed));
      set_state(next);
      if (next.restarting) next = await read_after_restart(listening, next);
      set_state(next);
      if (next.error) toast(`Other devices cannot connect: ${next.error}`, { tone: "bad" });
    } catch (error) {
      toast(error_text(error), { tone: "bad" });
    }
  }

  if (!state) return null;
  const hint = "Lets your other devices reach this one directly, so they sync without a server between them. Its addresses are below.";
  // A firewall that drops connections from the network is the usual reason a phone finds this computer yet cannot link.
  const port_hint = state.port_fixed
    ? `Other devices connect on TCP and UDP ${state.port}. Set by the system, such as this computer's NixOS configuration, which also opens it in the firewall.`
    : `Other devices connect on TCP and UDP ${state.port}; a firewall on this computer must let both in. Pick a port from ${sync_port_range.lowest} to ${sync_port_range.highest}.`;
  return (
    <>
      <SettingRow label="Let other devices connect" hint={state.error ? `The port could not be opened: ${state.error}` : hint} as_label>
        <Switch label="Let other devices connect" checked={state.on} on_change={(on) => change(on)} />
      </SettingRow>
      <SettingRow label="Port" hint={port_hint} as_label>
        <input type="number" min={1024} max={65535} value={port} disabled={state.port_fixed === true} onChange={(event) => set_port(event.currentTarget.value)} onBlur={() => state.on && Number(port) !== state.port && void change(true)} />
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
