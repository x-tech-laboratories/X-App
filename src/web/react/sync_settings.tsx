// The Sync section every app that syncs shows in its settings, as Syncthing's GUI shows its devices: whether this device
// is synced, its name (which the user may change) and device ID, requests from devices asking to link with the codes to
// compare, the other devices of the group with what sort each is, how it is reached and when it last synced, and a
// button that links a device found on the network or at an address. The switch that lets other devices connect and the
// port sit under Advanced. Linked copies merge value by value, the newest write winning, so nothing asks which copy to
// keep. It pairs with sync_peer, which runs wherever the app keeps its database: a desktop daemon, a headless daemon or
// a phone's page. SyncButton is the same status as a sidebar row that syncs on a click.

import { useEffect, useId, useState, type ReactNode } from "react";
import type { CertificateClient } from "../../certificate_protocol.ts";
import { device_link, format_device_id, is_multiaddr, is_relayed_address, peer_id_of, plain_address, plain_addresses, plain_words, read_typed_address, server_address, typed_address_text, sync_port_range, type DeviceKind, type FoundDevice, type InviteView, type LinkView, type PeerListening, type PeerListeningClient, type PeerStatus, type SyncDeviceClient, type SyncStatus } from "../../sync_protocol.ts";
import { describe_call_error } from "../errors.ts";
import { Badge, StatusPill } from "./badges.tsx";
import { offer_certificate_trust } from "./certificates.tsx";
import { Switch } from "./controls.tsx";
import { CopyButton } from "./copy_button.tsx";
import { AllowSelect, allows_text, choice_description, choice_of, CustomDialog, LinkAllowSelect, type DevicePermissionsOptions } from "./device_permissions.tsx";
import type { DevicePermissions, PermissionTemplate } from "../../permissions.ts";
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
  // What this device allows each other device, shown and changed on its row; the rows show no such select unless set.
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

// What this device allows a device, on its row: the select, and what to do on a template or on Custom.
interface RowAllow {
  entry: DevicePermissions | undefined;
  data_name: string;
  on_template: (template: PermissionTemplate | "nothing") => void;
  on_custom: () => void;
}

function PeerRow({ peer, peers, on_edit, on_remove, allow }: { peer: PeerStatus; peers: PeerStatus[]; on_edit: () => void; on_remove: () => void; allow?: RowAllow }) {
  const narrow = use_media_query("(max-width: 700px)");
  const reached = reached_detail(peer, peers);
  const synced = peer.last_synced_at ? `last synced ${synced_ago(peer.last_synced_at)}` : "not synced yet";
  const detail = [reached, synced, plain_words(peer.error)].filter(Boolean).join(" · ");
  const label = <span className="inline-row">{peer.name}<KindBadge kind={peer.kind} /></span>;
  const hint = reached ? detail : detail.charAt(0).toUpperCase() + detail.slice(1);
  const menu = [{ label: "Edit…", run: on_edit }, ...(allow ? [{ label: "Custom…", run: allow.on_custom }] : []), { label: "Remove", danger: true, run: on_remove }];
  const pill = <StatusPill tone={tones[peer.state]} busy={peer.state === "syncing"} label={state_text[peer.state]} />;
  const more = <MenuButton label={`More for ${peer.name}`} glyph="⋯" items={menu} />;
  if (!allow) return <SettingRow label={label} hint={hint}><Controls>{pill}{more}</Controls></SettingRow>;
  // The select, the state and the menu stay on one line, so the row keeps its shape at any width.
  const controls = <span style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "nowrap" }}><AllowSelect name={peer.name} entry={allow.entry} on_template={allow.on_template} on_custom={allow.on_custom} />{pill}{more}</span>;
  const described = choice_description(choice_of(allow.entry), allow.data_name);
  // The other half of the link sits under the row's own line, so neither is cut.
  return (
    <div className="setting-row">
      <span className="setting-text">
        <span className="setting-label">{label}</span>
        <span className="setting-hint" title={hint}>{hint}</span>
        <span className="setting-hint">{allows_text(allow.entry)}</span>
      </span>
      <span className="allow-controls" style={{ display: "grid", gap: "var(--space-1)", justifyItems: narrow ? "start" : "end" }}>
        {controls}
        <span className="setting-hint" style={{ maxWidth: "22rem", textAlign: narrow ? "start" : "end" }}>{described}</span>
      </span>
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
      // A host whose calls lack the list, such as one older than it, shows the rows without the select's choice.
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

  function allow_of(peer: PeerStatus): RowAllow | undefined {
    if (!permissions) return undefined;
    const entry = allowed.find((each) => each.device === peer.device);
    const custom = () => open_dialog((close) => <CustomDialog name={peer.name} entry={entry ?? { device: peer.device, listed: false, template: null, grants: [], allows_this_device: null }} options={permissions} data_name={data_name} on_change={keep_entry} on_close={close} />);
    const template = (picked: PermissionTemplate | "nothing") => void (picked === "nothing" ? permissions.client.unlist_device(peer.device) : permissions.client.set_device_template(peer.device, picked)).then(keep_entry, (error: unknown) => toast(error_text(error), { tone: "bad" }));
    return { entry, data_name, on_template: template, on_custom: custom };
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
  const link_a_device = () => open_dialog((close) => <LinkDialog device={device} in_group={has_peers} on_phone={status.kind === "phone"} phone_code={phone_code} certificates={certificates} on_close={close} on_status={set_status} />);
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
      {(status.invites ?? []).map((invite) => <InviteRow key={invite.id} invite={invite} device={device} on_status={set_status} />)}
      {links.map((link) => <LinkRow key={link.id} link={link} device={device} on_status={set_status} />)}
      <SettingRow label={<strong>Devices</strong>} hint={has_peers ? undefined : "No other devices yet."}>
        <button type="button" className="accent" onClick={link_a_device}>Link a device</button>
      </SettingRow>
      {status.peers.map((peer) => <PeerRow key={peer.device} peer={peer} peers={status.peers} on_edit={() => open_dialog((close) => <DeviceDialog device={device} peer={peer} on_close={close} on_status={set_status} />)} on_remove={() => remove(peer)} {...(permissions ? { allow: allow_of(peer)! } : {})} />)}
      <FormGroup summary="Advanced">
        {extra}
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

// ── Another device's addresses ───────────────────────────────────────────────

// An address may break after a colon or a slash on a narrow screen, and nowhere else.
function breakable(text: string): ReactNode {
  return text.split(/(?<=[:/])/).map((part, index) => <span key={index}>{index > 0 && <wbr />}{part}</span>);
}

const rank_style = { display: "inline-grid", placeItems: "center", flex: "none", width: "1.5em", height: "1.5em", borderRadius: "50%", background: "var(--surface-secondary)", color: "var(--text-secondary)", fontSize: "var(--text-caption)", fontWeight: 600 } as const;
const two_columns = { gridTemplateColumns: "minmax(0, 1fr) auto" } as const;

// A device's addresses, tried in order from the top, and whether it is also found automatically, as Syncthing lets a
// device be given; they stay on this device.
function DeviceDialog({ device, peer, on_close, on_status }: { device: SyncDeviceClient; peer: PeerStatus; on_close: () => void; on_status: (status: SyncStatus) => void }) {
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
  return (
    <Dialog title={peer.name} subtitle={subtitle} on_close={on_close} form={{ on_submit: () => void save(), submit_label: "Save", submit_disabled: busy }} buttons={<button type="button" onClick={on_close}>Cancel</button>}>
      <h3 className="settings-heading">Addresses</h3>
      <p className="setting-hint">Tried in order, from the top. The arrows change the order.</p>
      {addresses.length === 0
        ? <p className="setting-hint">No addresses set. It's found automatically, below.</p>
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
          <span className="setting-hint">{addresses.length === 0 ? "Looks for it on this network, and asks your other devices where they last reached it." : "Tried after the addresses above: looks for it on this network, and asks your other devices."}</span>
        </span>
        <Switch label={automatic_label} checked={automatic} on_change={set_automatic} />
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

// What a link in progress says, on the device asking ("new") and on a device of the group ("linked").
function link_words(link: LinkView): { label: string; hint: string } {
  const { name } = link;
  if (link.state === "failed" || link.error) return { label: link.role === "new" ? `Linking to ${name}` : `${name} wanted to link`, hint: `Linking failed. ${plain_words(link.error)}`.trim() };
  if (link.state === "comparing") return { label: `Compare with ${name}`, hint: `Check that ${name} shows the same emoji in the same order, then press They match on both.` };
  if (link.state === "accepted") return { label: `Compare with ${name}`, hint: `Waiting for ${name} to accept too.` };
  if (link.state === "linked") return { label: `Linked with ${name}`, hint: "Linked." };
  return link.role === "new"
    ? { label: `Asking ${name}`, hint: `Open Sync on ${name}, or on any device linked to it, and press Compare codes. The request lasts 10 minutes.` }
    : { label: `${name} wants to link`, hint: "It asked to join your devices. Only accept if it is yours." };
}

// A request to link, drawn above the device list and marked so it is not missed.
function LinkRow({ link, device, on_status }: { link: LinkView; device: SyncDeviceClient; on_status: (status: SyncStatus) => void }) {
  const [template, set_template] = useState<PermissionTemplate>("portable");
  const run = (call: Promise<SyncStatus>) => void call.then(on_status, (error: unknown) => toast(error_text(error), { tone: "bad" }));
  const { label, hint } = link_words(link);
  const waiting_here = link.role === "linked" && link.state === "waiting";
  const cancel_text = link.state === "failed" ? "Close" : link.state === "comparing" ? "They don't match" : waiting_here ? "Decline" : "Cancel";
  return (
    <div className="picked" style={{ paddingInline: "var(--space-4)", marginBlock: "var(--space-2)", borderRadius: "var(--radius-default)" }}>
      <SettingRow label={label} hint={hint}>
        <span style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          {link.code && link.state !== "failed" && <LinkCodeShown code={link.code} />}
          {link.state === "comparing" && <LinkAllowSelect name={link.name} value={template} on_change={set_template} />}
          <Controls>
            {waiting_here && <button type="button" className="accent" onClick={() => run(device.answer_link(link.id))}>Compare codes</button>}
            <button type="button" onClick={() => run(device.cancel_link(link.id))}>{cancel_text}</button>
            {link.state === "comparing" && <button type="button" className="accent solid" onClick={() => run(device.accept_link(link.id, template))}>They match</button>}
          </Controls>
        </span>
      </SettingRow>
    </div>
  );
}

// An invite sent to a device outside the group, waiting for it to ask back, or one received, to Link or Ignore.
function InviteRow({ invite, device, on_status }: { invite: InviteView; device: SyncDeviceClient; on_status: (status: SyncStatus) => void }) {
  const [busy, set_busy] = useState(false);
  const run = (accept: boolean) => {
    set_busy(true);
    void device.answer_invite(invite.id, accept).then(on_status, (error: unknown) => toast(error_text(error), { tone: "bad" })).finally(() => set_busy(false));
  };
  const received = invite.role === "received";
  return (
    <div className="picked" style={{ paddingInline: "var(--space-4)", marginBlock: "var(--space-2)", borderRadius: "var(--radius-default)" }}>
      <SettingRow
        label={received ? `${invite.name} asks you to link with it` : `Waiting for ${invite.name} to answer`}
        hint={received
          ? "Link asks to join its devices, and both then show a code to compare. Only link if it is yours."
          : `${invite.name} shows your invite under Sync. Once it answers, both show a code to compare. The invite lasts 10 minutes.`}
      >
        <Controls>
          {received && <button type="button" className="accent" disabled={busy} onClick={() => run(true)}>Link</button>}
          <button type="button" disabled={busy} onClick={() => run(false)}>{received ? "Ignore" : "Cancel"}</button>
        </Controls>
      </SettingRow>
    </div>
  );
}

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

// The devices found on this network that are not linked yet, each asked to link with a click, and a field for an
// address: an IP address or name, and a port when it isn't the app's sync port. A Device ID of a device found, or an
// address pasted whole, is taken too, though nothing suggests either. A device already in a group invites the one picked
// instead, which then asks to link back; the invite grants nothing. A computer also offers a code a phone scans.
function LinkDialog({ device, in_group, on_phone, phone_code, certificates, on_close, on_status }: { device: SyncDeviceClient; in_group: boolean; on_phone: boolean; phone_code: PhoneCode | null; certificates: CertificateClient | undefined; on_close: () => void; on_status: (status: SyncStatus) => void }) {
  const [address, set_address] = useState("");
  const [problem, set_problem] = useState("");
  const [busy, set_busy] = useState(false);
  const [found, set_found] = useState<FoundDevice[]>([]);
  const id = useId();

  useEffect(() => {
    const read = () => void device.list_found_devices().then(set_found, () => {});
    read();
    const timer = setInterval(read, FOUND_DEVICES_POLL_MS);
    return () => clearInterval(timer);
  }, [device]);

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
      on_status(await (in_group ? device.invite_device(target) : device.start_linking(target)));
      on_close();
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

  const hint = on_phone
    ? "The other device's IP address or name. A computer is easier linked from its own code: open Link a device on it."
    : "The other device's IP address or name. Add the port after a colon if it isn't this app's sync port.";
  return (
    <Dialog title="Link a device" subtitle={in_group ? "Pick the device to invite. It then asks to join your devices, and both show a code to compare." : "Pick one of your devices. Both then show a code to compare."} on_close={on_close} form={{ on_submit: submit, submit_label: in_group ? "Invite" : "Ask to link", submit_disabled: busy || address.trim() === "" }} buttons={<button type="button" onClick={on_close}>Cancel</button>}>
      <h3 className="settings-heading">Found on this network</h3>
      {found.length === 0
        ? <p className="muted">Looking for devices… A device shows here once it runs this app on the same network and lets other devices connect.</p>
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
      <FormGroup summary="Enter an address instead">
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
