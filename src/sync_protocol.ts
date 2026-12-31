// What paired devices send each other to keep one app's SQLite data alike on all of them, with no server: every value
// of every synced row travels on its own with the version that decides which device's write wins, each device passes
// on what it took from the others, and every call between two devices is sealed with both devices' keys.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { PermissionTemplate } from "./permissions.ts";

// ── Changes ──────────────────────────────────────────────────────────────────

// One value of one row; the later time wins, then the larger site id.
export interface SyncChange {
  table: string;
  key: string;
  column: string;
  value: unknown;
  ts: number;
  site: string;
}

// A row one device no longer shows another, which that one removes without passing the removal on.
export interface WithdrawnRow {
  table: string;
  key: string;
  // The sender's version of each of the row's columns, so the receiver keeps a row only for a change the sender lacks.
  cells?: { column: string; ts: number; site: string }[];
}

export function is_withdrawn_list(value: unknown): value is WithdrawnRow[] {
  const is_cell = (cell: unknown) => typeof cell === "object" && cell !== null && typeof (cell as { column: unknown }).column === "string" && typeof (cell as { ts: unknown }).ts === "number" && typeof (cell as { site: unknown }).site === "string";
  return Array.isArray(value) && value.every((row) => typeof row === "object" && row !== null && typeof (row as WithdrawnRow).table === "string" && typeof (row as WithdrawnRow).key === "string" && ((row as WithdrawnRow).cells === undefined || (Array.isArray((row as WithdrawnRow).cells) && (row as WithdrawnRow).cells!.every(is_cell))));
}

export function is_change_list(value: unknown): value is SyncChange[] {
  return Array.isArray(value) && value.every((change) => typeof change === "object" && change !== null && "table" in change && "key" in change);
}

// ── Devices ──────────────────────────────────────────────────────────────────

// This device's keys, made once and kept outside the synced data.
export interface PeerIdentity {
  device: string;
  public_key: string;
  secret_key: string;
}

// A device's id in groups of eight letters, as the settings show it.
export function format_device_id(device: string): string {
  return device.match(/.{1,8}/g)?.join("-") ?? device;
}

// What sort of device it is, for the badge beside its name: a computer with a window, a phone, or a headless daemon that
// is always on, such as a NixOS service on a home server.
export type DeviceKind = "computer" | "phone" | "always_on";

export const device_kinds: readonly DeviceKind[] = ["computer", "phone", "always_on"];

// The kind a device said it is, or undefined for anything else, such as from a device older than kinds.
export function kind_of(value: unknown): DeviceKind | undefined {
  return device_kinds.includes(value as DeviceKind) ? (value as DeviceKind) : undefined;
}

// A device of the group as every member knows it; the newer entry wins when two devices' copies differ.
export interface PeerRecord {
  device: string;
  public_key: string;
  // What the device calls itself, such as "X-Tasks on laptop", or the name its user gave it.
  name: string;
  // Absent from a device older than kinds.
  kind?: DeviceKind;
  // Where the device answers other devices, such as "https://192.168.1.5:3920/"; empty when it only reaches out.
  addresses: string[];
  updated_at: number;
  // Removed from the group, kept so the removal reaches every device.
  removed: boolean;
}

// The addresses the user gave another device, tried in order before it is found automatically, as Syncthing allows.
// They are this device's own choice, kept on it and never passed on to the group.
export interface DeviceAddresses {
  // As typed: an IP address, IP:port, name:port or a libp2p multiaddr.
  addresses: string[];
  // Whether to look for it on the network and at the addresses the group passed on too, after these; true by default.
  find_automatically: boolean;
}

// Where each platform keeps this device's keys and the group, and how it saves a copy before another copy replaces the data.
export interface PeerStorage {
  read_identity: () => PeerIdentity | null;
  write_identity: (identity: PeerIdentity) => void;
  read_peers: () => PeerRecord[];
  write_peers: (peers: PeerRecord[]) => void;
  back_up_before_replace: () => void | Promise<void>;
  // The name the user gave this device, kept here; a storage without these keeps it only while the app runs.
  read_name?: () => string | null;
  write_name?: (name: string) => void;
  // The addresses the user gave each device, by device id; a storage without these keeps them only while the app runs.
  read_device_addresses?: () => Record<string, DeviceAddresses>;
  write_device_addresses?: (book: Record<string, DeviceAddresses>) => void;
  // The server this device signed in to, kept with its token; a storage without these keeps none.
  read_server?: () => SavedServer | null;
  write_server?: (server: SavedServer | null) => void;
}

// ── Servers ──────────────────────────────────────────────────────────────────

// What signing in to a server takes: the user's name and password, and the authenticator code when the server asks.
export interface ServerCredentials {
  name: string;
  password: string;
  code?: string;
}

// The server a device signed in to, as its storage keeps it, with the token the server gave this device.
export interface SavedServer {
  address: string;
  user: string;
  token: string;
  // The server's own sync device id, which is the peer it pairs this device with.
  device: string;
}

// A server found announcing itself on the local network, such as for the sign-in dialog to offer.
export interface FoundServer {
  name: string;
  // Where its sign-in is, such as "https://tasks.example.org".
  address: string;
}

// A sign-in this device started that waits for the user to approve it on the server's page, in a browser.
export interface ServerSignIn {
  address: string;
  // The code the server's page shows beside this device's name, such as "K7QM-4XPD".
  code: string;
  // The server's page where the user approves this device.
  link: string;
  expires_at: string;
  // Set once the sign-in failed, such as when it ran out.
  error: string;
}

// The server as the page sees it; the token stays with the device.
export interface ServerSummary {
  address: string;
  user: string;
  device: string;
}

// What a server says when the password was right and only the authenticator code is missing.
const code_needed_text = "Enter the code from your authenticator app.";

// Whether a refused sign-in asks for the authenticator code, even after crossing to the page as plain text.
export function asks_for_code(error: unknown): boolean {
  return String(error instanceof Error ? error.message : error).includes(code_needed_text);
}

// Devices and servers are reached over https only; plain http is let through to this computer's own loopback address
// alone, where nothing crosses a network, such as a test's server.
export function is_https_or_loopback(address: string): boolean {
  const parts = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)/i.exec(address.trim());
  if (!parts) return false;
  const scheme = parts[1]!.toLowerCase();
  if (scheme === "https") return true;
  const host = parts[2]!.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return scheme === "http" && (host === "localhost" || host === "::1" || host.startsWith("127."));
}

// A typed server address made whole: "tasks.example.org" becomes "https://tasks.example.org", with no trailing slash.
export function server_address(typed: string): string {
  const text = typed.trim();
  if (text === "") throw new Error("Enter the server's address.");
  const whole = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(whole)![1]!.toLowerCase();
  if (scheme !== "http" && scheme !== "https") throw new Error("The server's address must start with https://.");
  const parts = /^https?:\/\/([^/?#\s]+)([^?#\s]*)$/i.exec(whole);
  if (!parts) throw new Error(`"${text}" is not a server's address.`);
  const address = `${scheme}://${parts[1]!.toLowerCase()}${parts[2]!.replace(/\/+$/, "")}`;
  if (!is_https_or_loopback(address)) throw new Error("The server's address must start with https://.");
  return address;
}

// ── Calls between devices ────────────────────────────────────────────────────

// Under the address a device answers at.
// Whether an address is a peer's multiaddr, such as "/ip4/192.168.1.5/tcp/3920/p2p/12D3KooW…", rather than an https one.
export function is_peer_address(address: string): boolean {
  return address.startsWith("/") && address.includes("/p2p/");
}

// Whether an address is a libp2p multiaddr at all, with or without the peer ID at its end, such as
// "/ip4/192.168.1.5/tcp/23928", which a node dials and learns the peer's ID from during the handshake.
export function is_multiaddr(address: string): boolean {
  return /^\/(?:ip4|ip6|dns|dns4|dns6)\/[^/]+\//.test(address.trim());
}

// The answer to a call dialled at an address with no peer ID carries, under this header, the peer ID of the node that
// answered, learnt in the handshake.
export const wire_peer_header = "x-libp2p-peer";

// The peer ID a multiaddr ends with, or null when it names none.
export function peer_id_of(address: string): string | null {
  const match = /\/p2p\/([^/]+)\/?$/.exec(address);
  return match ? match[1]! : null;
}

// The ports a daemon's sync may listen on: the upper half of IANA's registered (user) ports, clear of the well-known
// and dynamic ranges and of the low registered ports other programs commonly take, as Syncthing's 22000 is.
export const sync_port_range = { lowest: 10000, highest: 32767 } as const;

export function is_sync_port(port: number): boolean {
  return Number.isInteger(port) && port >= sync_port_range.lowest && port <= sync_port_range.highest;
}

export const sync_peer_path = "sync/peer";
export const peer_device_header = "x-sync-device";
// Sent only while pairing, when the other device does not know this one's key yet.
export const peer_key_header = "x-sync-key";

// A device names the other's changes it has by the other's generation and counter.
export interface PeerCursor {
  generation: string;
  seq: number;
}

export interface PeerExchangeRequest {
  site: string;
  generation: string;
  // How far this device has taken the other's changes.
  cursor: PeerCursor;
  changes: SyncChange[];
  // This device's counter the changes were read at.
  up_to_seq: number;
  // Set when the changes are one page and more follow; absent from a device older than paging.
  more?: boolean;
  // The most changes the caller takes back in one answer, smaller after a call ran out of time; absent from older ones.
  page?: number;
  // Set when the changes make the other's data match this device's, as after a restore, so it keeps a copy first.
  replaces: boolean;
  peers: PeerRecord[];
  // The migration step each owner of this device's data has run, so devices keeping it in different layouts stop
  // before trading changes; absent from a device older than this check.
  schema?: Record<string, number>;
  // Devices waiting to be linked, passed on through the group; absent from a device older than linking.
  links?: LinkEntry[];
  // Rows the caller sent before and no longer lets the other see; absent from a device older than withdrawing.
  withdrawn?: WithdrawnRow[];
  // The rows the other's last answer withdrew that the caller took or refused for good, so it stops sending them.
  withdrawn_taken?: WithdrawnRow[];
  // The caller's own counter its changes start from, 0 when it sends everything again; absent from older ones.
  sent_from?: number;
  // Set by a device that takes secrets sealed, and those it sends, sealed to the other; absent from one older than secrets.
  takes_secrets?: boolean;
  secrets?: string;
}

export interface PeerExchangeResponse {
  site: string;
  generation: string;
  changes: SyncChange[];
  up_to_seq: number;
  more?: boolean;
  peers: PeerRecord[];
  schema?: Record<string, number>;
  links?: LinkEntry[];
  // Rows the answering device sent before and no longer lets the caller see.
  withdrawn?: WithdrawnRow[];
  // Rows of the caller's withdrawn kept for now, as they hold a change not yet sent back, so the caller offers them again.
  withdrawn_kept?: WithdrawnRow[];
  // Set when the answering device asks the caller for all its changes again, as after it applied withdrawals from another device.
  send_again?: boolean;
  takes_secrets?: boolean;
  secrets?: string;
}

export interface PeerSnapshot {
  site: string;
  generation: string;
  changes: SyncChange[];
  up_to_seq: number;
}

// Each call a device answers, with what it takes and gives.
export interface PeerCalls {
  pair: { args: { secret: string; me: PeerRecord }; result: { me: PeerRecord; peers: PeerRecord[] } };
  exchange: { args: PeerExchangeRequest; result: PeerExchangeResponse };
  snapshot: { args: Record<string, never>; result: PeerSnapshot };
  // Answers once the device has changes past the cursor, or after the wait.
  wait: { args: { cursor: PeerCursor; wait_ms: number }; result: { changed: boolean } };
  files_missing: { args: { names: string[] }; result: { missing: string[] } };
  file_get: { args: { name: string }; result: { found: boolean } };
  file_put: { args: { name: string }; result: { kept: boolean } };
  // From a device that is not in the group yet, sealed with the key it sends: a request to be linked, and its asking
  // after the request, which carries what it adds and answers what the group added.
  link_request: { args: { entry: LinkEntry }; result: { entry: LinkEntry } };
  link_poll: { args: { id: string; reveal?: LinkReveal; new_proof?: string; cancelled?: boolean }; result: { entry: LinkEntry | null } };
  // From a device of a group to one it found outside it: an invitation to ask to link, which grants nothing; the
  // device invited answers by sending an ordinary link request back. Either side ends an invite with `cancelled`.
  invite: { args: { id: string; from: InviteFrom; cancelled?: boolean }; result: { kept: boolean } };
  // The devices a device lists and the devices it follows, answered only to a device it lists; followers add and remove devices by it.
  permission_list: { args: Record<string, never>; result: { holders: unknown[]; follows: string[] } };
}

// Who sends an invite, and where the device invited reaches it to ask to link.
export interface InviteFrom extends PeerHello {
  addresses: string[];
}

// An invite as the page shows it: one this device sent and waits on, or one it received and may answer.
export interface InviteView {
  id: string;
  role: "sent" | "received";
  // The other device's name, and its id, which is the one to match it by.
  name: string;
  device: string;
  kind?: DeviceKind;
  expires_at: string;
}

// ── Linking ──────────────────────────────────────────────────────────────────

// Who a device is, answered to anyone without a seal, so a device not in the group yet can seal its first call.
export interface PeerHello {
  app: string;
  device: string;
  public_key: string;
  name: string;
  // Absent from a device older than kinds.
  kind?: DeviceKind;
}

// A device of this app found on the local network that is not in the group, which the page offers to link with.
export interface FoundDevice {
  device: string;
  name: string;
  kind?: DeviceKind;
  // Where it answers, such as "/ip4/192.168.1.5/tcp/23928/p2p/12D3KooW…", for start_linking.
  address: string;
}

// The host part of a device's address, as the page shows it: "192.168.1.5" for a multiaddr or an https address, and
// the address as it is when neither names a host.
export function address_host(address: string): string {
  const multi = /^\/(?:ip4|ip6|dns|dns4|dns6)\/([^/]+)/.exec(address);
  if (multi) return multi[1]!;
  const web = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)/i.exec(address);
  return web ? web[1]! : address;
}

// An address as the page shows it: an IP address or name and a port, such as "192.168.1.5:23928" or
// "[fd00::5]:23928", for a multiaddr or an https address; the address as it is when it names no host. A multiaddr never
// reaches the screen: it stays inside, between the nodes.
export function plain_address(address: string): string {
  const multi = /^\/(ip4|ip6|dns|dns4|dns6)\/([^/]+)(?:\/(?:tcp|udp)\/(\d+))?/.exec(address.trim());
  if (multi) {
    const host = multi[1] === "ip6" ? `[${multi[2]}]` : multi[2]!;
    return multi[3] ? `${host}:${multi[3]}` : host;
  }
  const web = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(?::(\d+))?/i.exec(address.trim());
  if (web) return web[2] ? `${web[1]}:${web[2]}` : web[1]!;
  return address;
}

// This device's own addresses as the page shows them, "IP:port" once each: direct ones only, since a relayed address is
// another device's.
export function plain_addresses(addresses: readonly string[]): string[] {
  return [...new Set(addresses.filter((address) => !is_relayed_address(address)).map(plain_address))];
}

// A message with every multiaddr in it put as its IP or name and port, and any peer ID left over taken out, so an error
// from the libp2p node reads in plain words.
export function plain_words(text: string): string {
  return text
    .replace(/\/(?:ip4|ip6|dns|dns4|dns6)\/[^\s/]+(?:\/[^\s/,;:)]+)*/g, (address) => plain_address(address))
    .replace(/\/p2p\/[1-9A-HJ-NP-Za-km-z]+/g, "");
}

// The link a computer's "Show a code for a phone" draws as a QR code, such as
// x-notes://link?a=%2Fip4%2F192.168.1.5%2Fudp%2F23928%2Fwebrtc-direct%2F…: the computer's WebRTC-Direct addresses with
// their certificate hash, which a phone needs and cannot be typed. The phone's camera opens the app on it.
export function device_link(scheme: string, addresses: readonly string[]): string {
  return `${scheme}://link?a=${encodeURIComponent(addresses.join(","))}`;
}

// The addresses a device link carries, or null when the text is not one of the app's device links. Only multiaddrs are
// kept, so a link can name nothing else to dial.
export function addresses_of_device_link(scheme: string, text: string): string[] | null {
  const prefix = `${scheme.toLowerCase()}://link?`;
  if (!text.toLowerCase().startsWith(prefix)) return null;
  const pair = text.slice(prefix.length).split("&").find((each) => each.startsWith("a="));
  let list = "";
  try {
    list = decodeURIComponent((pair ?? "a=").slice(2).replace(/\+/g, " "));
  } catch {
    return null;
  }
  const addresses = list.split(",").map((each) => each.trim()).filter((each) => is_multiaddr(each));
  return addresses.length > 0 ? addresses : null;
}

// Whether a multiaddr reaches the device through another one, as a phone is reached through a daemon's relay.
export function is_relayed_address(address: string): boolean {
  return address.includes("/p2p-circuit");
}

export const sync_hello_path = "sync/peer/hello";

// A linked device's answer: its device key and a fresh one-time key.
export interface LinkAnswer {
  by: string;
  device_key: string;
  name: string;
  one_time: string;
  // Set by a host that takes the device asking from its configuration: its id is checked in place of a code.
  configured?: boolean;
}

// The new device's one-time key, revealed to the one answer it chose, after that answer arrived.
export interface LinkReveal {
  to: string;
  one_time: string;
}

// A request to link a device, passed on through the group: each part is written once, by the device it belongs to.
export interface LinkEntry {
  id: string;
  new_device: PeerRecord;
  // A hash of the new device's one-time key, sent before it sees any answer.
  commitment: string;
  // The group member the new device reached, which carries its messages.
  contact: string;
  expires_at: number;
  answers: Record<string, LinkAnswer>;
  reveal?: LinkReveal;
  // Each side's proof that the user pressed Accept; the linked device's vouches for the group's device list it sends.
  new_proof?: string;
  linked_proof?: { proof: string; peers: PeerRecord[] };
  cancelled?: boolean;
  // Set by a new device that takes the device it links with from its configuration, so no one compares codes on it.
  configured?: boolean;
}

export type LinkState = "waiting" | "comparing" | "accepted" | "linked" | "failed";

// A link as the page shows it, on either device.
export interface LinkView {
  id: string;
  // "new" on the device being linked, "linked" on a device of the group.
  role: "new" | "linked";
  // The other device's name, or the group member reached while no one has answered yet.
  name: string;
  // The other device's id, as name is; once linked, the device linked with. Two devices may share a name, never an id.
  device: string;
  state: LinkState;
  // The code both screens show, once both one-time keys are known.
  code: { emoji: string[]; numbers: number[] } | null;
  expires_at: string;
  error: string;
  // The other device takes this one from its configuration: the person checks its device ID instead of the code.
  configured?: boolean;
}

export type PeerCallName = keyof PeerCalls;

// What goes inside a sealed call: who it is for and when it was made, so it cannot be replayed to another device or later.
export interface PeerCallBody {
  to: string;
  at: number;
  call: PeerCallName;
  args: unknown;
}

// What goes inside a sealed answer: the call it answers, and either its result or why it was refused.
export interface PeerAnswerBody {
  reply_to: string;
  result?: unknown;
  error?: string;
}

// ── Pairing ──────────────────────────────────────────────────────────────────

// What a pairing code carries, so the device typing it can reach this one and knows its key.
export interface PairingOffer {
  app: string;
  device: string;
  public_key: string;
  name: string;
  addresses: string[];
  secret: string;
}

export interface PairingCode {
  code: string;
  expires_at: string;
}

// ── Device status ────────────────────────────────────────────────────────────

// Off with no paired device.
export type SyncState = "off" | "idle" | "syncing" | "offline" | "failed";

export type PeerState = "idle" | "syncing" | "offline" | "failed";

export interface PeerStatus {
  device: string;
  name: string;
  kind?: DeviceKind;
  // The addresses the user gave it, in the order they are tried, and whether it is also found automatically.
  address_list?: string[];
  find_automatically?: boolean;
  // The address that reached it last, and its place in address_list, or null when it was found automatically.
  reached?: { address: string; rank: number | null } | null;
  addresses: string[];
  state: PeerState;
  // When the last exchange with this device finished, as an ISO time; empty if never.
  last_synced_at: string;
  error: string;
}

export interface SyncStatus {
  state: SyncState;
  device: string;
  name: string;
  // What sort of device this one is, when its host says.
  kind?: DeviceKind;
  // Where other devices can reach this one; empty when it only reaches out.
  addresses: string[];
  // It neither looks for devices on the local network nor shows itself there; missing otherwise.
  quiet?: boolean;
  // Whether the user may change that here, as set_announce_on_network does; missing where the host sets it, such as a server's config.
  quiet_can_change?: boolean;
  peers: PeerStatus[];
  last_synced_at: string;
  // How many rows this device changed that some paired device has not had yet.
  pending_changes: number;
  error: string;
  // The server this device signed in to, or null.
  server?: ServerSummary | null;
  // A sign-in in a browser this device is waiting on, or null.
  server_sign_in?: ServerSignIn | null;
  // Links this device started, and requests from devices waiting to join the group.
  links?: LinkView[];
  // Invites this device sent to a device outside the group, and invites it received from a device of another one.
  invites?: InviteView[];
}

// ── Device calls ─────────────────────────────────────────────────────────────

// What a page asks of the app that keeps its copy, such as through Electron's preload or a phone's bridge.
// What became of a request one device made of another: waiting until answered or run out.
export type ResultState = "done" | "refused" | "failed" | "ran_out";
export type RequestState = "waiting" | ResultState;

// A request as this device sees it: the opened result and reason only on the device that asked.
export interface RequestView {
  id: string;
  from_device: string;
  to_device: string;
  command: string;
  scope: string | null;
  asked_at: number;
  expires_at: number;
  state: RequestState;
  answered_at: number | null;
  result?: unknown;
  reason?: string;
}

// ── Streams ──────────────────────────────────────────────────────────────────

// The largest message a stream carries, JSON or bytes; a file goes as several.
export const longest_stream_message = 256 * 1024;

// Why a stream did not open or did not last; lost is a dropped connection, closed one used after it was over.
export type StreamFailure = "refused" | "unreachable" | "failed" | "cancelled" | "lost" | "closed";

export class DeviceStreamError extends Error {
  readonly state: StreamFailure;
  constructor(state: StreamFailure, reason: string) {
    super(reason);
    this.name = "DeviceStreamError";
    this.state = state;
  }
}

// One end of a live stream between two devices, which a daemon (device_streams) and a page (web/device_stream) give with a signal.
export interface DeviceStreamBase {
  // Sends JSON, or bytes as a Uint8Array; resolves once the other end has room, so awaiting it keeps to a slow reader's pace.
  send: (message: unknown) => Promise<void>;
  // The next message, bytes as a Uint8Array, or undefined once the other end has nothing more; rejects when the stream failed.
  receive: () => Promise<unknown>;
  // How many messages have arrived and wait to be received.
  readonly waiting: number;
  // Nothing more from this end; what the other still sends can be received.
  close: () => Promise<void>;
  // Stops both ends now, dropping what is not received yet.
  cancel: (reason?: string) => void;
  // Resolves once the command finished, or rejects with why the stream ended.
  closed: Promise<void>;
  // Each message as receive gives it; leaving the loop early cancels the stream.
  [Symbol.asyncIterator]: () => AsyncGenerator<unknown, void, undefined>;
}

// A message as it crosses between a page and its daemon, bytes in base64.
export type StreamPart = { json: unknown } | { bytes: string };

export interface StreamEnd {
  state: StreamFailure;
  reason: string;
}

// A page's stream under its id, or why it did not open.
export type StreamOpened = { id: string; end?: undefined } | { id?: undefined; end: StreamEnd };

// What arrived since the last read; no_more once the other end closed its side, and end once the stream is over.
export interface StreamRead {
  parts: StreamPart[];
  no_more?: boolean;
  end?: StreamEnd;
}

// ── A page's calls ───────────────────────────────────────────────────────────

export interface SyncDeviceMethods {
  get_sync_status: () => SyncStatus;
  // A one-time code another device enters to pair with this one; refused when no other device can reach this one.
  create_pairing_code: () => PairingCode;
  // Pairs with the device that made the code; the two copies merge, the newest write of each value winning.
  pair_device: (code: string) => Promise<SyncStatus>;
  remove_device: (device: string) => SyncStatus;
  sync_now: () => Promise<SyncStatus>;
  // Signs this device in to the server and pairs it with the server's copy in the same step; signing in again replaces it.
  sign_in_to_server: (address: string, credentials: ServerCredentials) => Promise<SyncStatus>;
  // Starts signing in through the server's own page, for a server with single sign-on or when the user would rather not
  // type the password here; the page opens `link`, and the device links itself once the user approves it there.
  start_server_sign_in: (address: string) => Promise<ServerSignIn>;
  cancel_server_sign_in: () => SyncStatus;
  // Stops syncing with the server and gives its token back; the data stays on this device.
  sign_out_of_server: () => Promise<SyncStatus>;
  // Servers of this app announcing themselves on the local network; none where the device cannot listen for them.
  list_found_servers: () => FoundServer[];
  // Asks to join the group through the member answering at the address; every member then shows the request.
  start_linking: (address: string) => Promise<SyncStatus>;
  // On a member: takes up a waiting request, after which both screens show the same code.
  answer_link: (id: string) => SyncStatus;
  // Once the codes match, on each side, with the template it gives the other device (Standard unless given).
  accept_link: (id: string, template?: PermissionTemplate) => SyncStatus;
  cancel_link: (id: string) => SyncStatus;
  // Devices of this app on the local network that are not in the group, by name, to offer for linking.
  list_found_devices: () => FoundDevice[];
  // Invites the device answering at the address, found outside the group, to ask to link with this one; the invite
  // grants nothing, and that device shows it with Link and Ignore. Refused when that device is in a group of its own.
  invite_device: (address: string) => Promise<SyncStatus>;
  // Answers an invite this device received: Link asks to link with the device that sent it, as start_linking does;
  // false ignores it. On an invite this device sent, false takes it back.
  answer_invite: (id: string, accept: boolean) => Promise<SyncStatus>;
  // Sets the addresses tried for a device of the group, in order, and whether it is also found automatically.
  set_device_addresses: (device: string, addresses: string[], find_automatically: boolean) => SyncStatus;
  // Gives this device the name the others list it by; kept on this device and passed on to the group.
  rename_device: (name: string) => SyncStatus;
  // Whether this device shows itself and looks for others on the local network; kept on this device, and refused where the host sets it.
  set_announce_on_network: (on: boolean) => Promise<SyncStatus>;
  // Asks another device to run one of the app's commands, sent at once, waiting as long as its scope says or the shorter wait given, such as "10s".
  ask_device: (device: string, command: string, args?: unknown, wait?: string) => RequestView;
  // A request's state, with the opened result or reason on the device that asked; null for one not kept here.
  get_request: (id: string) => RequestView | null;
  // Opens a stream to a command on another device, held by the page's own daemon; the page uses open_device_stream (web/device_stream).
  open_stream: (device: string, command: string, args?: unknown) => Promise<StreamOpened>;
  send_to_stream: (id: string, parts: StreamPart[]) => Promise<void>;
  // Waits up to 20 seconds for something to arrive; 0 for most reads nothing and only says the page is still there.
  receive_from_stream: (id: string, most?: number) => Promise<StreamRead>;
  close_stream: (id: string) => Promise<void>;
  cancel_stream: (id: string, reason?: string) => void;
}

// The calls of a page's streams, which change no data of the app's, so no other page is told of them.
export const stream_method_names = ["open_stream", "send_to_stream", "receive_from_stream", "close_stream", "cancel_stream"] as const satisfies readonly (keyof SyncDeviceMethods)[];

export function is_stream_call(method: string): boolean {
  return (stream_method_names as readonly string[]).includes(method);
}

export const sync_device_method_names = [
  "get_sync_status",
  "create_pairing_code",
  "pair_device",
  "remove_device",
  "sync_now",
  "sign_in_to_server",
  "start_server_sign_in",
  "cancel_server_sign_in",
  "sign_out_of_server",
  "list_found_servers",
  "start_linking",
  "answer_link",
  "accept_link",
  "cancel_link",
  "list_found_devices",
  "rename_device",
  "invite_device",
  "answer_invite",
  "set_device_addresses",
  "set_announce_on_network",
  "ask_device",
  "get_request",
  ...stream_method_names,
] as const satisfies readonly (keyof SyncDeviceMethods)[];

// The same calls as the page makes them, each answered later, as a bridge's client gives them.
export type SyncDeviceClient = { [Name in keyof SyncDeviceMethods]: (...args: Parameters<SyncDeviceMethods[Name]>) => Promise<Awaited<ReturnType<SyncDeviceMethods[Name]>>> };

// ── Listening ────────────────────────────────────────────────────────────────

// Whether a desktop daemon lets other devices reach it, on which port, and where they reach it.
export interface PeerListening {
  on: boolean;
  port: number;
  // The system set the port, such as a NixOS module's syncPort, so it cannot be changed here; false or missing otherwise.
  port_fixed?: boolean;
  // The change was saved and the daemon is starting again to apply it, so addresses are not known yet; missing otherwise.
  restarting?: boolean;
  addresses: string[];
  // The libp2p peer ID other devices know this one by, for the other device's user to check; empty while the node is not running.
  peer_id: string;
  // Why the port could not be opened, such as another program holding it; empty when it opened.
  error: string;
}

export interface PeerListeningMethods {
  get_peer_listening: () => PeerListening;
  set_peer_listening: (on: boolean, port?: number) => Promise<PeerListening>;
}

export const peer_listening_method_names = ["get_peer_listening", "set_peer_listening"] as const satisfies readonly (keyof PeerListeningMethods)[];

export type PeerListeningClient = { [Name in keyof PeerListeningMethods]: (...args: Parameters<PeerListeningMethods[Name]>) => Promise<Awaited<ReturnType<PeerListeningMethods[Name]>>> };

// ── Data changes ─────────────────────────────────────────────────────────────

// The synced tables a change touched, so a page fetches only what it shows from them; null means anything may have changed.
export interface DataChange {
  tables: readonly string[];
}

// A change event's data as sent; anything else, such as an older daemon's empty data, means anything may have changed.
export function data_change_of(text: string): DataChange | null {
  try {
    const parsed = JSON.parse(text) as { tables?: unknown } | null;
    const tables = parsed?.tables;
    return Array.isArray(tables) && tables.every((table) => typeof table === "string") ? { tables } : null;
  } catch {
    return null;
  }
}

// ── A device's addresses ─────────────────────────────────────────────────────

// What sort of entry an address the user typed is, as the device's address list says under it.
export type TypedAddressKind = "ip" | "ip_port" | "name" | "name_port" | "multiaddr";

export const typed_address_text: Record<TypedAddressKind, string> = {
  ip: "IP address, on this app's sync port",
  ip_port: "IP address and port",
  name: "Name, on this app's sync port",
  name_port: "Name and port",
  multiaddr: "Address and port",
};

interface TypedAddress {
  kind: TypedAddressKind;
  // For a multiaddr, the address as typed; otherwise the host, its family and the port if one was given.
  multiaddr?: string;
  host?: string;
  family?: "ip4" | "ip6" | "dns";
  port?: number;
}

function port_of(text: string, whole: string): number {
  const port = Number(text);
  if (!/^\d+$/.test(text) || port < 1 || port > 65535) throw new Error(`${whole} has no usable port: a port is a number from 1 to 65535.`);
  return port;
}

// Reads an address the user typed, or says in plain words why it isn't one.
export function read_typed_address(typed: string): TypedAddress {
  const text = typed.trim();
  if (text === "") throw new Error("Enter an address.");
  if (/\s/.test(text)) throw new Error(`${text} isn't an address: it has a space in it.`);
  if (text.startsWith("/")) {
    if (!/^\/(ip4|ip6|dns|dns4|dns6)\/[^/]+\/(tcp|udp)\/\d+(\/.*)?$/.test(text)) {
      throw new Error("That isn't an address this app can use. Give the device's IP address or name, and its port if it isn't this app's sync port.");
    }
    return { kind: "multiaddr", multiaddr: text.replace(/\/+$/, "") };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) throw new Error(`${text} is a web address: give the device's IP address or name, without https://.`);
  const bracketed = /^\[([0-9a-f:.]+)\](?::(.*))?$/i.exec(text);
  if (bracketed) return { kind: bracketed[2] === undefined ? "ip" : "ip_port", host: bracketed[1]!, family: "ip6", ...(bracketed[2] !== undefined ? { port: port_of(bracketed[2], text) } : {}) };
  if ((text.match(/:/g) ?? []).length > 1) {
    if (!/^[0-9a-f:.]+$/i.test(text)) throw new Error(`${text} isn't an IP address.`);
    return { kind: "ip", host: text, family: "ip6" };
  }
  const [host, port_text] = text.split(":") as [string, string | undefined];
  const port = port_text === undefined ? undefined : port_of(port_text, text);
  if (/^[\d.]+$/.test(host)) {
    const parts = host.split(".");
    if (parts.length !== 4 || parts.some((part) => part === "")) throw new Error(`${host} isn't an IP address: it has four numbers parted by dots, such as 192.168.1.20.`);
    if (parts.some((part) => Number(part) > 255)) throw new Error(`${host} isn't an IP address: each of its four numbers goes up to 255.`);
    return { kind: port === undefined ? "ip" : "ip_port", host, family: "ip4", ...(port !== undefined ? { port } : {}) };
  }
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(host)) {
    throw new Error(`${host} isn't a name a device can have: use letters, digits, dots and dashes, such as home.example.org.`);
  }
  return { kind: port === undefined ? "name" : "name_port", host: host.toLowerCase(), family: "dns", ...(port !== undefined ? { port } : {}) };
}

// The multiaddr a desktop dials for an address the user typed, such as "192.168.1.5" or "host.example.org:23928": TCP
// at the IP address or name and the port, the app's sync port when none was given, and no peer ID, which the node learns
// from the other side during the handshake. A multiaddr pasted whole is used as it is.
export function dial_address(typed: string, sync_port: number | null): string {
  const entry = read_typed_address(typed);
  if (entry.kind === "multiaddr") return entry.multiaddr!;
  const port = entry.port ?? sync_port;
  if (port === undefined || port === null) throw new Error(`Add the port after ${entry.host}, such as ${entry.host}:23928.`);
  return `/${entry.family}/${entry.host}/tcp/${port}`;
}

// What a device's known addresses tell about reaching it: its peer ID, its sync port, and the hash of its
// WebRTC-Direct certificate, which a phone needs to dial it.
export interface KnownAddresses {
  peer_id: string | null;
  port: number | null;
  certhash: string | null;
}

export function known_from(addresses: readonly string[]): KnownAddresses {
  const peer_id = addresses.map(peer_id_of).find((each) => each !== null) ?? null;
  const direct = addresses.filter((address) => !address.includes("/p2p-circuit"));
  const port = direct.map((address) => /\/(?:tcp|udp)\/(\d+)/.exec(address)?.[1]).find((each) => each !== undefined);
  const certhash = direct.map((address) => /\/certhash\/([^/]+)/.exec(address)?.[1]).find((each) => each !== undefined) ?? null;
  return { peer_id, port: port === undefined ? null : Number(port), certhash };
}

// The libp2p addresses an entry the user typed stands for, the peer ID added when it has none: TCP for daemons, and
// WebRTC-Direct as well, for a phone, when the device's certificate hash is known. A name is dialled as /dns/, which
// the node resolves itself.
export function addresses_for_entry(typed: string, known: KnownAddresses, sync_port: number | null): string[] {
  const entry = read_typed_address(typed);
  if (entry.kind === "multiaddr") {
    const named = peer_id_of(entry.multiaddr!);
    if (named !== null) {
      if (known.peer_id !== null && named !== known.peer_id) throw new Error(`${plain_address(typed)} is another device's address.`);
      return [entry.multiaddr!];
    }
    return [known.peer_id === null ? entry.multiaddr! : `${entry.multiaddr}/p2p/${known.peer_id}`];
  }
  const port = entry.port ?? sync_port ?? known.port;
  if (port === null) throw new Error(`Add the port after ${entry.host}, such as ${entry.host}:23928.`);
  const base = `/${entry.family}/${entry.host}`;
  // Without the device's peer ID the node dials the address bare and learns it in the handshake; every call is sealed
  // with the device's key besides, so whatever else answers there is refused.
  const peer = known.peer_id === null ? "" : `/p2p/${known.peer_id}`;
  return [
    `${base}/tcp/${port}${peer}`,
    ...(known.certhash && known.peer_id !== null && entry.family !== "dns" ? [`${base}/udp/${port}/webrtc-direct/certhash/${known.certhash}${peer}`] : []),
  ];
}
