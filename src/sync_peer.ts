// One device's side of sync with no server: every copy of the app's data is a peer of the others. It pairs with another
// device through a one-time code, then sends each paired device its changes within seconds, takes theirs in the same
// round trip, hears of their changes at once through a waiting call, and passes on what it took from the others, so
// devices that never reach each other still end up alike. The copies merge value by value, the newest write winning.
// A device the others can reach answers their calls too; the calls are the same whichever side starts them. It runs
// wherever fetch does: a desktop daemon, a server, or a phone's page.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { SqlDatabase } from "./sql.ts";
import type { AccessDomain, ApplyCheck, MaySee, RowVet, SecretGrant, SyncEngine } from "./sync_engine.ts";
import { command_refusal, command_table_names, command_vet, forget_ended, has_command_tables, parties_of, read_request, record_run, requests_to_run, run_request, write_request, type CommandContext, type CommandKeys, type RequestView } from "./command_requests.ts";
import { answer_wire, open_over, page_streams, stream_open_ms, DeviceStreamError, type Channel, type DeviceStream, type OpenWire, type StreamTimes, type StreamWire } from "./device_streams.ts";
import { parse_duration } from "./durations.ts";
import { hash_bytes, is_file_name, type FileReference, type SyncFilesOptions } from "./sync_files.ts";
import {
  is_change_list,
  is_withdrawn_list,
  type WithdrawnRow,
  peer_device_header,
  peer_key_header,
  sync_peer_path,
  type PairingCode,
  type PeerAnswerBody,
  type PeerCallBody,
  type PeerCallName,
  type PeerCalls,
  type PeerExchangeRequest,
  type PeerExchangeResponse,
  type PeerIdentity,
  type PeerRecord,
  type PeerState,
  type PeerStatus,
  type PeerStorage,
  type DeviceAddresses,
  type DeviceKind,
  addresses_for_entry,
  known_from,
  type FoundDevice,
  type InviteFrom,
  type InviteView,
  type FoundServer,
  kind_of,
  type LinkAnswer,
  type LinkEntry,
  type LinkReveal,
  type LinkView,
  type PeerHello,
  sync_hello_path,
  type PairingOffer,
  type SavedServer,
  type ServerCredentials,
  type ServerSignIn,
  type ServerSummary,
  is_https_or_loopback,
  address_host,
  dial_address,
  is_multiaddr,
  peer_id_of,
  plain_address,
  read_typed_address,
  server_address,
  wire_peer_header,
  type SyncDeviceMethods,
  type SyncStatus,
} from "./sync_protocol.ts";
import { adopt_linked_devices, followed_devices, follows_to_refresh, forget_holder, has_permission_tables, list_unlisted_devices, introduced_list, lists_above_none, published_at, read_holder, published_permissions_table, read_permission_list, receive_followed_list, record_linked_device, set_declared_grants } from "./permission_store.ts";
import { trusts_device, type DeclaredSync } from "./sync_declared.ts";
import { base_permission_scopes, check_permission, default_link_template, is_permission_template, type PermissionScopes, type PermissionTemplate } from "./permissions.ts";
import { accept_proof, checks_proof, commitment_of, link_code, link_secret, matches_commitment, one_time_key, type OneTimeKey } from "./sync_link.ts";
import { create_identity, decode_pairing_offer, device_id_of, encode_pairing_offer, open_sealed, random_secret, seal } from "./sync_seal.ts";
import { open_secrets, seal_secrets } from "./sync_secrets.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface SyncPeerOptions {
  // The app's id, such as "x-tasks", so a code made by another app is refused.
  app: string;
  engine: SyncEngine;
  database: () => SqlDatabase;
  storage: PeerStorage;
  // What the other devices list this one as, such as "X-Tasks on laptop", until the user renames it.
  device_name: string;
  // What sort of device this is, for the badge the others show: "computer", "phone" or "always_on".
  device_kind?: DeviceKind;
  // Whether it dials typed addresses over TCP, as every daemon does; a phone's page only dials WebRTC-Direct, so a "phone" does not unless set.
  dials_tcp?: boolean;
  // Files the rows name, such as covers, sent and fetched after each exchange of changes.
  files?: SyncFilesOptions<SqlDatabase>;
  // Where other devices can reach this one, such as "https://192.168.1.5:3920/"; none when it only reaches out.
  addresses?: () => string[];
  // Set where the host keeps off the local network, so the page says how to link instead of looking for devices.
  quiet?: boolean | (() => boolean);
  // Keeps the host off the local network or lets it back on, for the user's switch; the host decides alone unless set.
  set_announce_on_network?: (on: boolean) => Promise<void>;
  // Runs whenever changes from elsewhere land in the database, or files they name arrive.
  on_remote_change?: () => void;
  // Servers of this app found on the local network, such as from `find_servers`; none unless set.
  found_servers?: () => FoundServer[];
  // Runs whenever the status changes, for a page that shows it.
  on_status?: (status: SyncStatus) => void;
  fetch?: typeof fetch;
  // Carries calls to a device at a libp2p multiaddr, such as a daemon's node (peer_wire); such addresses are skipped unless set.
  peer_fetch?: (address: string, path: string, init: RequestInit) => Promise<Response>;
  // Opens a stream's wire to a device at a libp2p multiaddr, such as a daemon's node (peer_wire); no stream opens unless set.
  peer_stream?: OpenWire;
  // How often a quiet stream says it is there, how long until one counts as dropped, and how often its grant is checked.
  stream_times?: StreamTimes & { recheck_ms?: number };
  local_check_ms?: number;
  full_sync_ms?: number;
  retry_after_failure_ms?: number;
  // How long a waiting call is held before it answers that nothing changed.
  wait_ms?: number;
  pairing_code_ms?: number;
  // How often a device waiting to be linked asks after its request.
  link_poll_ms?: number;
  // How often a device signing in from a browser asks whether the user approved it.
  sign_in_poll_ms?: number;
  // How long a device found on the network that is not in the group stays offered after it was last found, and how
  // long its name, asked at its hello path, is kept before it is asked again.
  found_device_ms?: number;
  found_name_ms?: number;
  // The app's sync port, used for an address the user gave a device without one.
  sync_port?: number;
  // How long a link request or an invite waits; ten minutes unless set.
  link_ms?: number;
  // How soon after an invite the same device may send this one another, so no device can flood another's settings.
  invite_gap_ms?: number;
  // How far apart two devices' clocks may be before their calls are refused as stale.
  clock_skew_ms?: number;
  // Refuse a device that does not say which migration steps it has run, as one older than the schema check, such as
  // after a release whose layout such a device would sync wrongly.
  require_peer_schema?: boolean;
  // The most changes one exchange carries each way; more go in the exchanges that follow.
  changes_per_call?: number;
  // The commands other devices may ask of this one: each one's scope (null for one the app lacks), and what runs it here, absent where it only asks.
  commands?: {
    scope_of: (command: string) => string | undefined | null;
    run?: (command: string, args: unknown, context: CommandContext) => unknown;
    stream_scope_of?: (command: string) => string | undefined | null;
    run_stream?: (command: string, stream: DeviceStream, args: unknown, context: CommandContext) => unknown;
  };
  // The devices a host without a page takes from its configuration: it links only with those, without comparing codes; null or unset links as before.
  declared?: () => DeclaredSync | null;
}

// A call as the listening side hands it over, from any transport.
export interface PeerRequest {
  device: string;
  // The caller's public key, sent only while pairing.
  key?: string;
  body: Uint8Array;
}

export interface PeerReply {
  status: number;
  body: Uint8Array | string;
}

export type SyncPeer = ReturnType<typeof create_sync_peer>;

// The device could not be reached at any of its addresses.
export class PeerOffline extends Error {}

// Every address was tried and the last ran out of time, as when the device is too slow to finish the call.
class PeerTimedOut extends PeerOffline {}

// The device answered, but refused the call.
export class PeerRefused extends Error {}

// A call this device refuses, answered in plain words.
class CallRefused extends Error {}

interface Link {
  state: PeerState;
  last_synced_at: string;
  error: string;
  last_failure_at: number;
  running: Promise<void> | null;
  waiting: AbortController | null;
  // Files known to be on both devices, so each round only looks at new ones.
  settled_files: Set<string>;
  // The address that answered last, and its place in the user's list for the device, or null when found automatically.
  reached: { address: string; rank: number | null } | null;
  // How many changes go in one exchange with the device, smaller while it runs out of time; the full page unless set.
  page?: number;
  // The rows the device's last answer withdrew, dealt with here, which the next exchange tells it of.
  withdrawn_taken?: WithdrawnRow[];
}

const call_timeout_ms = 30_000;
const default_changes_per_call = 1000;
// A page halves after an exchange that ran out of time, down to this, and doubles back after one that did not.
const smallest_page = 25;
const file_timeout_ms = 300_000;
const wait_poll_ms = 500;
const longest_wait_ms = 30_000;
const files_in_flight = 4;

// Where a server signs a device in and out, and makes a pairing code for an admin.
const server_sign_in_path = "/api/login";
const server_sign_out_path = "/api/logout";
const server_pairing_path = "/api/sync/create_pairing_code";
const server_removal_path = "/api/sync/remove_device";
// How long a link request waits, and how many wait on one device at a time.
const default_link_ms = 10 * 60_000;
const most_link_requests = 8;
// What a phone says for an IP address no device found on the network has.
export const phone_needs_code_text = "A phone can't reach a computer by its address alone. On that computer, open Link a device and scan its code.";
// What a device in a group of its own answers an invite with, which the device inviting turns into its own words.
const in_a_group_text = "this device is linked with other devices of its own";
const not_declared_text = "this device links only with the devices its configuration names";
// Calls a device not in the group yet may make, sealed with the key it sends along.
const unpaired_calls = new Set<PeerCallName>(["pair", "link_request", "link_poll", "invite"]);
const device_sign_in_start_path = "/api/login/device/start";
const device_sign_in_poll_path = "/api/login/device/poll";


// fetch reports every network problem as "fetch failed", so the reason underneath is shown with it.
// The migration step each owner of the data has run, from `migrate`'s schema_versions; none before any has run.
export function schema_of(database: SqlDatabase): Record<string, number> {
  try {
    const rows = database.prepare("SELECT owner, version FROM schema_versions").all() as { owner: string; version: number }[];
    return Object.fromEntries(rows.map((row) => [row.owner, Number(row.version)]));
  } catch {
    return {};
  }
}

// Why two devices keeping their data in different layouts cannot trade changes, in plain words; null when they can.
// An owner one device lacks counts as not yet run there.
export function schema_problem(mine: Record<string, number>, theirs: Record<string, number> | undefined, name: string, required: boolean): string | null {
  if (theirs === undefined || theirs === null || typeof theirs !== "object") return required ? `${name} runs an older version of the app; update it to sync` : null;
  const owners = new Set([...Object.keys(mine), ...Object.keys(theirs)]);
  const behind = [...owners].some((owner) => (Number(theirs[owner]) || 0) < (mine[owner] ?? 0));
  const ahead = [...owners].some((owner) => (Number(theirs[owner]) || 0) > (mine[owner] ?? 0));
  if (behind) return `${name} keeps its data in an older layout; update it to sync`;
  if (ahead) return `this device keeps its data in an older layout than ${name}; update it to sync`;
  return null;
}

// The rows of one list not in another.
function without(rows: readonly WithdrawnRow[], left_out: readonly WithdrawnRow[]): WithdrawnRow[] {
  const out = new Set(left_out.map((row) => `${row.table}\u0000${row.key}`));
  return rows.filter((row) => !out.has(`${row.table}\u0000${row.key}`));
}

function is_timeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || (error.cause instanceof Error && error.cause.name === "TimeoutError"));
}

function describe_failure(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? error.cause.message : "";
  return cause ? `${error.message}: ${cause}` : error.message;
}

// A trailing slash keeps a device's own folder when the call's path is resolved against its address.
export function normalise_address(address: string): string {
  // A libp2p multiaddr is kept as it is, with the peer it reaches or, typed by the user, without.
  if (is_multiaddr(address)) return address.trim();
  const url = new URL(address.trim());
  if (!is_https_or_loopback(url.href)) throw new Error("a device's address must start with https://");
  return url.href.endsWith("/") ? url.href : `${url.href}/`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });
}

// ── Peer ─────────────────────────────────────────────────────────────────────

export function create_sync_peer(options: SyncPeerOptions) {
  const { engine, storage } = options;
  const local_check_ms = options.local_check_ms ?? 2000;
  const full_sync_ms = options.full_sync_ms ?? 60_000;
  const changes_per_call = options.changes_per_call ?? default_changes_per_call;
  const retry_after_failure_ms = options.retry_after_failure_ms ?? 30_000;
  const wait_ms = Math.min(options.wait_ms ?? 25_000, longest_wait_ms);
  const pairing_code_ms = options.pairing_code_ms ?? 10 * 60_000;
  const clock_skew_ms = options.clock_skew_ms ?? 10 * 60_000;
  const do_fetch = (input: URL, init?: RequestInit) => (options.fetch ?? fetch)(input, init);
  // A call to a device at an address, over https or, for a multiaddr, over the libp2p node.
  const call_at = (address: string, path: string, init: RequestInit): Promise<Response> => {
    const normalised = normalise_address(address);
    if (!is_multiaddr(normalised)) return do_fetch(new URL(path, normalised), init);
    if (!options.peer_fetch) return Promise.reject(new Error("this device has no libp2p node to reach a multiaddr with"));
    return options.peer_fetch(normalised, path, init);
  };
  const addresses = () => (options.addresses?.() ?? []).map(normalise_address);

  const found_device_ms = options.found_device_ms ?? 10 * 60_000;
  const link_ms = options.link_ms ?? default_link_ms;
  const invite_gap_ms = options.invite_gap_ms ?? 60_000;
  const found_name_ms = options.found_name_ms ?? 5 * 60_000;

  const identity: PeerIdentity = storage.read_identity() ?? create_identity();
  if (storage.read_identity() === null) storage.write_identity(identity);
  const me = identity.device;
  // Whether this device takes the devices it links with from its configuration, and whether it trusts one.
  const configured = (): boolean => (options.declared?.() ?? null) !== null;
  const trusts = (device: string): boolean => trusts_device(options.declared?.() ?? null, device);

  let roster = storage.read_peers();
  // The addresses the user gave each device, kept on this device only.
  let address_book: Record<string, DeviceAddresses> = storage.read_device_addresses?.() ?? {};
  // The name the user gave this device, kept by the storage; the host's default until then.
  let given_name = storage.read_name?.() ?? null;
  const device_name = (): string => given_name ?? options.device_name;
  const links = new Map<string, Link>();
  // Addresses found on the local network, tried before the ones the group passed on.
  const found_addresses = new Map<string, string>();
  // Codes this device handed out, by secret, until they are used or run out.
  const pairing_secrets = new Map<string, number>();
  // Nonces of calls already answered, until they would be refused as stale anyway.
  const seen_nonces = new Map<string, number>();
  let timers: ReturnType<typeof setTimeout>[] = [];
  let running = false;

  function database(): SqlDatabase {
    const opened = options.database();
    engine.claim_for_device(opened, me);
    return opened;
  }

  // ── Group ────────────────────────────────────────────────────────────────

  function save_roster(peers: PeerRecord[]): void {
    roster = peers;
    storage.write_peers(peers);
  }

  // This device's own entry, newer whenever its name or addresses changed, so the change reaches the group.
  function my_record(): PeerRecord {
    const saved = roster.find((peer) => peer.device === me);
    const current = { name: device_name(), addresses: addresses(), ...(options.device_kind ? { kind: options.device_kind } : {}) };
    if (saved && saved.name === current.name && saved.kind === current.kind && JSON.stringify(saved.addresses) === JSON.stringify(current.addresses)) return saved;
    const record: PeerRecord = { device: me, public_key: identity.public_key, ...current, updated_at: Math.max(Date.now(), (saved?.updated_at ?? 0) + 1), removed: false };
    save_roster([...roster.filter((peer) => peer.device !== me), record]);
    return record;
  }

  function group(): PeerRecord[] {
    my_record();
    return roster;
  }

  function active_peers(): PeerRecord[] {
    return roster.filter((peer) => peer.device !== me && !peer.removed);
  }

  function find_peer(device: string): PeerRecord | undefined {
    return active_peers().find((peer) => peer.device === device);
  }

  // Takes each entry newer than this device's copy of it, but never one about this device, which only it may change.
  function merge_roster(incoming: unknown): void {
    if (!Array.isArray(incoming)) return;
    const peers = new Map(roster.map((peer) => [peer.device, peer]));
    let changed = false;
    for (const record of incoming as PeerRecord[]) {
      if (typeof record?.device !== "string" || typeof record.public_key !== "string" || record.device === me) continue;
      if (device_id_of(record.public_key) !== record.device) continue;
      const current = peers.get(record.device);
      if (current && current.updated_at >= record.updated_at) continue;
      // A kind this device does not know, such as one added later, is left off rather than kept.
      const kept: PeerRecord = { ...record, addresses: Array.isArray(record.addresses) ? record.addresses.filter((address) => typeof address === "string") : [] };
      const kind = kind_of(record.kind);
      if (kind) kept.kind = kind;
      else delete kept.kind;
      peers.set(record.device, kept);
      changed = true;
    }
    if (!changed) return;
    save_roster([...peers.values()]);
    refresh_links();
  }

  // A device paired now wins over an older removal of it, and is not made to match a restore made before it joined.
  function add_paired(record: PeerRecord): void {
    const added = { ...record, updated_at: Math.max(Date.now(), record.updated_at + 1), removed: false };
    save_roster([...roster.filter((peer) => peer.device !== record.device), added]);
    const opened = database();
    engine.write_peer(opened, record.device, { claimed: engine.read_state(opened).claim_generation });
    // This device's own half of a direct pairing or sign-in gets the default; linking then sets the template chosen.
    list_unlisted_devices(opened, [record.device]);
    refresh_links();
  }

  // ── Status ───────────────────────────────────────────────────────────────

  function link_of(device: string): Link {
    let link = links.get(device);
    if (!link) {
      link = { state: "offline", last_synced_at: "", error: "", last_failure_at: 0, running: null, waiting: null, settled_files: new Set(), reached: null };
      links.set(device, link);
    }
    return link;
  }

  function is_quiet(): boolean {
    return typeof options.quiet === "function" ? options.quiet() : options.quiet === true;
  }

  function get_status(): SyncStatus {
    const peers: PeerStatus[] = active_peers().map((peer) => {
      const link = link_of(peer.device);
      const chosen = address_book[peer.device];
      return {
        device: peer.device, name: peer.name, ...(kind_of(peer.kind) ? { kind: peer.kind! } : {}), addresses: peer.addresses,
        address_list: chosen?.addresses ?? [], find_automatically: chosen?.find_automatically !== false, reached: link.reached,
        state: link.state, last_synced_at: link.last_synced_at, error: link.error,
      };
    });
    const states = new Set(peers.map((peer) => peer.state));
    const state = peers.length === 0 ? "off" : states.has("syncing") ? "syncing" : states.has("idle") ? "idle" : states.has("failed") ? "failed" : "offline";
    const last_synced_at = peers.map((peer) => peer.last_synced_at).sort().at(-1) ?? "";
    const error = state === "idle" || state === "syncing" ? "" : (peers.find((peer) => peer.error)?.error ?? "");
    const pending_changes = engine.count_unsent_rows(database(), peers.map((peer) => peer.device));
    return { state, device: me, name: device_name(), ...(options.device_kind ? { kind: options.device_kind } : {}), addresses: addresses(), ...(is_quiet() ? { quiet: true } : {}), ...(options.set_announce_on_network ? { quiet_can_change: true } : {}), peers, last_synced_at, pending_changes, error, server: server_summary(), server_sign_in: browser_sign_in ? { ...browser_sign_in.shown } : null, links: link_views(), invites: invite_views() };
  }

  function set_link(device: string, changes: Partial<Link>): void {
    Object.assign(link_of(device), changes);
    options.on_status?.(get_status());
  }

  function record_failure(device: string, error: unknown): void {
    set_link(device, { state: error instanceof PeerOffline ? "offline" : "failed", error: describe_failure(error), last_failure_at: Date.now() });
  }

  // ── Calling another device ───────────────────────────────────────────────

  // What the device's known addresses say about its peer ID, port and certificate, for turning typed entries into
  // addresses to dial.
  function known_of(peer: PeerRecord): ReturnType<typeof known_from> {
    const found = found_addresses.get(peer.device);
    return known_from([...(found ? [found] : []), ...peer.addresses]);
  }

  // The user's addresses for the device first, in their order, then, unless the user turned it off, where it was
  // found on the network and the addresses the group passed on. An entry that cannot be read yet is skipped.
  function addresses_of(peer: PeerRecord): { address: string; rank: number | null }[] {
    const chosen = address_book[peer.device];
    const tried: { address: string; rank: number | null }[] = [];
    const add = (address: string, rank: number | null) => {
      try {
        const normalised = normalise_address(address);
        if (!tried.some((each) => each.address === normalised)) tried.push({ address: normalised, rank });
      } catch {
        // An address of a kind this device cannot reach, such as one from an older device, is left out.
      }
    };
    (chosen?.addresses ?? []).forEach((entry, rank) => {
      try {
        for (const address of addresses_for_entry(entry, known_of(peer), options.sync_port ?? null)) add(address, rank);
      } catch {
        // Not readable until the device's network ID is known.
      }
    });
    if (chosen?.find_automatically !== false) {
      const found = found_addresses.get(peer.device);
      for (const address of [...(found ? [found] : []), ...peer.addresses]) add(address, null);
    }
    return tried;
  }

  // Tries each of the device's addresses in turn; the answer must be sealed by that device for this call.
  async function call<Name extends PeerCallName>(
    peer: PeerRecord,
    name: Name,
    args: PeerCalls[Name]["args"],
    extra: { bytes?: Uint8Array; pairing?: boolean; timeout_ms?: number; signal?: AbortSignal } = {},
  ): Promise<{ result: PeerCalls[Name]["result"]; bytes: Uint8Array }> {
    const body: PeerCallBody = { to: peer.device, at: Date.now(), call: name, args };
    const sealed = seal(body, extra.bytes, peer.public_key, identity.secret_key);
    const headers: Record<string, string> = { "content-type": "application/octet-stream", [peer_device_header]: me };
    if (extra.pairing) headers[peer_key_header] = identity.public_key;

    const tried = addresses_of(peer);
    if (tried.length === 0) throw new PeerOffline(`${peer.name} cannot be reached; it reaches this device instead`);
    let failure: unknown = null;
    for (const { address, rank } of tried) {
      let response: Response;
      try {
        const timeout = AbortSignal.timeout(extra.timeout_ms ?? call_timeout_ms);
        response = await call_at(address, sync_peer_path, {
          method: "POST",
          headers,
          body: sealed.body as Uint8Array<ArrayBuffer>,
          signal: extra.signal ? AbortSignal.any([timeout, extra.signal]) : timeout,
        });
      } catch (error) {
        failure = error;
        continue;
      }
      if (!response.ok) throw new PeerRefused(`${peer.name} answered ${response.status}: ${await response.text()}`);
      const opened = open_sealed(new Uint8Array(await response.arrayBuffer()), peer.public_key, identity.secret_key);
      const answer = opened?.json as PeerAnswerBody | undefined;
      if (!opened || answer?.reply_to !== sealed.nonce) throw new PeerRefused(`the answer from ${address} was not sealed by ${peer.name}`);
      if (answer.error !== undefined) throw new PeerRefused(`${peer.name} refused: ${answer.error}`);
      if (find_peer(peer.device)) link_of(peer.device).reached = { address, rank };
      return { result: answer.result as PeerCalls[Name]["result"], bytes: opened.bytes };
    }
    const Failure = is_timeout(failure) ? PeerTimedOut : PeerOffline;
    throw new Failure(`${peer.name} cannot be reached: ${describe_failure(failure)}`);
  }

  // ── Exchanging ───────────────────────────────────────────────────────────

  async function exchange_with(peer: PeerRecord): Promise<void> {
    set_link(peer.device, { state: "syncing" });
    const opened = database();

    // After a restore the device's data is made to match this copy's once, removing what the restore took back.
    let replaces = false;
    if (engine.needs_claim(opened, peer.device)) {
      const { result: snapshot } = await call(peer, "snapshot", {});
      engine.claim_everything(opened, snapshot.changes);
      replaces = true;
    }

    let applied = 0;
    let restarted = false;
    // Asked to send everything again, the caller starts over once per sync, so a peer that keeps asking cannot hold it in a loop.
    let started_over = false;
    for (let more = true; more; replaces = false) {
      const state = engine.read_state(opened);
      const known = engine.read_peer(opened, peer.device);
      const link = link_of(peer.device);
      const page = link.page ?? changes_per_call;
      const filter = sending_filter(peer.device);
      engine.catch_up_scope_moves(opened, peer.device, filter !== null);
      engine.plan_withdrawals(opened, peer.device, filter);
      const withdrawn = filter ? engine.pending_withdrawals(opened, peer.device, filter) : [];
      const sent_from = engine.read_peer(opened, peer.device).sent_seq;
      const outgoing = engine.collect_changes_page(opened, sent_from, known.site, page, filter);
      // Asked to have all the peer's changes again, this device reads them from the start.
      const asked = engine.asked_again(opened, peer.device);
      engine.note_sent(opened, peer.device, outgoing.changes, filter);
      const secrets = engine.takes_secrets(opened, peer.device) ? sealed_secrets_for(peer.device, peer.public_key, sent_from, outgoing.up_to_seq, known.site) : undefined;
      const taken = link.withdrawn_taken ?? [];
      const request: PeerExchangeRequest = {
        site: state.site,
        generation: state.generation,
        cursor: { generation: known.generation, seq: asked > 0 ? 0 : known.received_seq },
        changes: outgoing.changes,
        up_to_seq: outgoing.up_to_seq,
        more: outgoing.more,
        page,
        replaces,
        peers: group(),
        schema: schema_of(opened),
        links: board_entries(),
        ...(withdrawn.length > 0 ? { withdrawn } : {}),
        ...(taken.length > 0 ? { withdrawn_taken: taken } : {}),
        sent_from,
        takes_secrets: true,
        ...(secrets ? { secrets } : {}),
      };
      let result: PeerExchangeResponse;
      try {
        ({ result } = await call(peer, "exchange", request));
      } catch (error) {
        // A device too slow to take a page and send one back in time gets smaller pages, both ways, until it can.
        if (!(error instanceof PeerTimedOut) || page <= smallest_page) throw error;
        link.page = Math.max(smallest_page, Math.floor(page / 2));
        continue;
      }
      link.page = Math.min(changes_per_call, page * 2);
      if (!is_change_list(result.changes)) throw new PeerRefused(`${peer.name} sent changes this device cannot read`);
      const problem = schema_problem(request.schema!, result.schema, peer.name, options.require_peer_schema === true);
      if (problem) throw new PeerRefused(problem);

      // A withdrawal the peer kept for now stays queued and is offered again.
      const kept = is_withdrawn_list(result.withdrawn_kept) ? result.withdrawn_kept : [];
      engine.withdrawals_delivered(opened, peer.device, without(withdrawn, kept));
      link.withdrawn_taken = [];
      applied += engine.apply_changes(opened, result.changes, writing_check(peer.device), arrival_vet(peer.device), peer.device);
      applied += take_secrets(peer.device, peer.public_key, result.secrets);
      // Rows the device no longer shows this one go here without a trace, judged against what this device sent it by now.
      if (is_withdrawn_list(result.withdrawn) && result.withdrawn.length > 0) {
        const sent_up_to = Math.max(outgoing.up_to_seq, engine.read_peer(opened, peer.device).sent_seq);
        const withdrew = engine.apply_withdrawals(opened, result.withdrawn, { sender: peer.device, sent_up_to, check: writing_check(peer.device) });
        if (withdrew.removed > 0) engine.ask_peers_again(opened, peer.device);
        applied += withdrew.removed;
        link.withdrawn_taken = without(result.withdrawn, withdrew.kept).map((row) => ({ table: row.table, key: row.key }));
      }
      // A device whose counter started again, as after its own restore, gets every change once more.
      restarted = known.generation !== "" && known.generation !== result.generation;
      engine.write_peer(opened, peer.device, {
        site: result.site,
        generation: result.generation,
        received_seq: result.up_to_seq,
        sent_seq: restarted || result.send_again === true ? 0 : outgoing.up_to_seq,
        ...(replaces ? { claimed: state.claim_generation } : {}),
      });
      if (asked > 0) engine.answered_again(opened, peer.device, asked);
      merge_roster(result.peers);
      merge_links(result.links);
      if (result.takes_secrets === true && engine.heard_takes_secrets(opened, peer.device)) restarted = true;
      const start_over: boolean = result.send_again === true && sent_from > 0 && !started_over;
      started_over ||= start_over;
      more = (!restarted && (outgoing.more || result.more === true)) || start_over;
      if (more) set_link(peer.device, { state: "syncing", last_synced_at: new Date().toISOString(), error: "" });
    }
    if (applied > 0) {
      options.on_remote_change?.();
      void run_requests();
    }
    if (await move_files(peer)) options.on_remote_change?.();
    set_link(peer.device, { state: "idle", last_synced_at: new Date().toISOString(), error: "" });
    await refresh_follows(peer.device);
    if (restarted) sync_soon(peer.device);
  }

  // ── Following ────────────────────────────────────────────────────────────

  // Lists being asked for now, by the followed device's id, so one is asked for once at a time.
  const refreshing = new Set<string>();

  // Asks followed devices for their lists, from themselves: the one just synced with, and any whose published row changed.
  async function refresh_follows(synced?: string): Promise<void> {
    const opened = database();
    if (!has_permission_tables(opened)) return;
    const followed = followed_devices(opened);
    const due = new Set(follows_to_refresh(opened));
    if (synced !== undefined && followed.includes(synced)) due.add(synced);
    await Promise.all([...due].map(async (device) => {
      const peer = find_peer(device);
      if (!peer || refreshing.has(device) || addresses_of(peer).length === 0) return;
      refreshing.add(device);
      try {
        const seen = published_at(database(), device);
        const { result } = await call(peer, "permission_list", {});
        if (receive_followed_list(database(), device, result?.holders, seen)) options.on_remote_change?.();
      } catch {
        // Kept as it was until the device answers.
      } finally {
        refreshing.delete(device);
      }
    }));
  }

  // ── What a peer may be sent ──────────────────────────────────────────────

  // What the list lets the peer see; null for one that may see everything, or without lists, sent as before lists existed.
  function sending_filter(device: string): MaySee | null {
    const opened = database();
    if (!has_permission_tables(opened)) return null;
    const list = read_permission_list(opened);
    const scopes = engine.permission_scopes ?? base_permission_scopes;
    const at = Date.now();
    const sees = (domain: AccessDomain, scope: string | undefined) => check_permission(list, { holder: device, domain, level: "view", ...(scope === undefined ? {} : { scope }), at }, scopes) === "allowed";
    // A row about the peer itself is also in its domain's scope own for it; a request or its result goes to the two devices it is between.
    const may: MaySee = (domain, scope, about, row) => {
      if (row && command_table_names.has(row.table) && parties_of(opened, row.table, row.key, row.values).includes(device)) return true;
      return sees(domain, scope) || (about === device && sees(domain, "own"));
    };
    const sees_everything = check_permission(list, { holder: device, domain: "data", level: "manage", at }, scopes) === "allowed" && may("devices", undefined) && may("commands", undefined);
    return sees_everything ? null : may;
  }

  // What the peer may write here: Use in a row's scope, or in own for a row about itself before and after; a published list its own unless Devices at Manage; a request or result from any device listed; null for everything.
  function writing_check(device: string): ApplyCheck | null {
    const opened = database();
    if (!has_permission_tables(opened)) return null;
    const list = read_permission_list(opened);
    const scopes = engine.permission_scopes ?? base_permission_scopes;
    const at = Date.now();
    const manages = (domain: "data" | "devices") => check_permission(list, { holder: device, domain, level: "manage", at }, scopes) === "allowed";
    const manages_devices = manages("devices");
    if (manages("data") && manages_devices) return null;
    const uses = (domain: AccessDomain, scope: string | undefined) => check_permission(list, { holder: device, domain, level: "use", ...(scope === undefined ? {} : { scope }), at }, scopes) === "allowed";
    const listed = list.some((entry) => entry.holder === device);
    return {
      sender: device,
      may_write: ({ table, key, domain, scope, about }) => {
        if (table === published_permissions_table) return key === device || manages_devices;
        if (command_table_names.has(table)) return listed;
        return uses(domain, scope) || (about === device && uses(domain, "own"));
      },
    };
  }

  // ── Secrets ──────────────────────────────────────────────────────────────

  // Which Secrets scopes the list lets the peer have (use) or set (manage), a secret about the peer in own too; every one on a device without lists.
  function secret_grant(device: string, level: "use" | "manage"): SecretGrant {
    const opened = database();
    if (!has_permission_tables(opened)) return () => true;
    const list = read_permission_list(opened);
    const scopes = engine.permission_scopes ?? base_permission_scopes;
    const at = Date.now();
    const allowed = (scope: string) => check_permission(list, { holder: device, domain: "secrets", level, scope, at }, scopes) === "allowed";
    return (scope, about) => allowed(scope) || (about === device && allowed("own"));
  }

  // The secrets after the cursor the peer may have, sealed to it; none when there are none for it.
  function sealed_secrets_for(device: string, public_key: string, since: number, up_to_seq: number, except_site: string): string | undefined {
    const changes = engine.collect_secrets(database(), since, up_to_seq, except_site, secret_grant(device, "use"));
    return changes.length > 0 ? seal_secrets(changes, { me, secret_key: identity.secret_key, other: device, other_key: public_key }) : undefined;
  }

  // Takes the secrets the peer sealed to this device as far as it may set them; a seal that does not open as its is refused whole.
  function take_secrets(device: string, public_key: string, sealed: unknown): number {
    if (sealed === undefined) return 0;
    const changes = typeof sealed === "string" ? open_secrets(sealed, { me, secret_key: identity.secret_key, other: device, other_key: public_key }) : null;
    if (!changes) {
      engine.record_refusal(database(), device, "secrets", "");
      return 0;
    }
    return engine.apply_secrets(database(), changes, secret_grant(device, "manage"), device);
  }

  // ── Commands ─────────────────────────────────────────────────────────────

  // This device's keys and every other one's, from the device list.
  function command_keys(): CommandKeys {
    return { me, secret_key: identity.secret_key, public_key_of: (device) => roster.find((peer) => peer.device === device && !peer.removed && device !== me)?.public_key };
  }

  // Requests and results this device is party to are taken only when their seal opens, whoever passes them on.
  function arrival_vet(device: string): (RowVet & { sender: string }) | null {
    return has_command_tables(database()) ? { ...command_vet(database, command_keys()), sender: device } : null;
  }

  // How long a scope's requests wait, from what the app declared.
  function scope_wait_ms(scope: string | undefined): number | undefined {
    const wait = scope === undefined ? undefined : (engine.permission_scopes as PermissionScopes | undefined)?.commands?.[scope]?.wait;
    return wait === undefined ? undefined : parse_duration(wait, `commands.${scope}.wait`) * 1000;
  }

  // Sends a device what changed at once: directly when it can be reached, else through every device that can.
  function sync_toward(device: string): void {
    const peer = find_peer(device);
    if (peer && addresses_of(peer).length > 0) void sync_with(device);
    else void sync_now();
  }

  // Asks another device to run a command; the request waits as long as its scope says, or the shorter wait given.
  function ask_device(device: string, command: string, args?: unknown, wait?: string): RequestView {
    const opened = database();
    if (!has_command_tables(opened)) throw new Error("This app keeps no requests.");
    if (!find_peer(device)) throw new Error(`${device} is not one of this device's devices.`);
    const scope = options.commands?.scope_of(command);
    if (scope === null && (options.commands?.stream_scope_of?.(command) ?? null) !== null) throw new Error(`${command} is a stream; open it with open_stream.`);
    if (scope === null || !options.commands) throw new Error(`There is no command ${command}.`);
    const wait_ms = wait === undefined ? undefined : parse_duration(wait, "wait") * 1000;
    const id = write_request(opened, command_keys(), { to: device, command, scope, args: args ?? null, scope_wait_ms: scope_wait_ms(scope), ...(wait_ms !== undefined ? { wait_ms } : {}) });
    sync_toward(device);
    return read_request(opened, command_keys(), id)!;
  }

  function read_request_view(id: string): RequestView | null {
    const opened = database();
    return has_command_tables(opened) ? read_request(opened, command_keys(), id) : null;
  }

  // What a command is told: who asked, by this device's own list of devices, and which device this is.
  function command_context(from: string): CommandContext {
    const from_name = roster.find((peer) => peer.device === from)?.name || undefined;
    return { from, ...(from_name === undefined ? {} : { from_name }), device: me, device_name: device_name() };
  }

  // Runs what arrived for this device, one at a time, answering each asker at once; a call while it runs goes again after.
  let running_requests: Promise<void> | null = null;
  let run_again = false;
  function run_requests(): Promise<void> {
    const run = options.commands?.run;
    if (!run || !has_command_tables(database())) return Promise.resolve();
    if (running_requests) {
      run_again = true;
      return running_requests;
    }
    running_requests = (async () => {
      do {
        run_again = false;
        for (const row of requests_to_run(database(), me)) {
          const opened = database();
          await run_request(database, command_keys(), row, {
            list: has_permission_tables(opened) ? read_permission_list(opened) : [],
            scopes: engine.permission_scopes ?? base_permission_scopes,
            scope_of: options.commands!.scope_of,
            run: (command, args, from) => Promise.resolve(run(command, args, command_context(from))),
          });
          options.on_remote_change?.();
          sync_toward(row.from_device);
        }
      } while (run_again);
    })().finally(() => {
      running_requests = null;
    });
    return running_requests;
  }

  // ── Streams ──────────────────────────────────────────────────────────────

  // The streams open now, either way, with the other device of each, so a removed device or a stop ends them.
  const open_streams = new Map<DeviceStream, string>();

  function hold_stream(stream: DeviceStream, device: string): void {
    open_streams.set(stream, device);
    stream.signal.addEventListener("abort", () => open_streams.delete(stream), { once: true });
  }

  function end_streams(reason: string, device?: string): void {
    for (const [stream, other] of open_streams) if (device === undefined || other === device) stream.cancel(reason);
  }

  // Opens a stream to a command on another device, over whichever of its libp2p addresses answers first; the device is asked now or not at all.
  async function open_stream(device: string, command: string, args?: unknown, asked: { signal?: AbortSignal } = {}): Promise<DeviceStream> {
    const peer = find_peer(device);
    if (!peer) throw new Error(`${device} is not one of this device's devices.`);
    const { scope_of, stream_scope_of } = options.commands ?? {};
    if (!stream_scope_of || stream_scope_of(command) === null) throw new Error((scope_of?.(command) ?? null) === null && scope_of?.(command) !== undefined ? `There is no command ${command}.` : `${command} is not a stream; ask for it with ask_device.`);
    const tried = addresses_of(peer);
    const reachable = tried.filter(({ address }) => is_multiaddr(address));
    if (tried.length === 0) throw new DeviceStreamError("unreachable", `${peer.name} cannot be reached; it reaches this device instead.`);
    if (reachable.length === 0) throw new DeviceStreamError("unreachable", `${peer.name} is only reached over https, which carries no streams; let this device reach its sync port.`);
    if (!options.peer_stream) throw new DeviceStreamError("unreachable", "This device has no libp2p node to open a stream with.");
    let failure: unknown = null;
    for (const { address, rank } of reachable) {
      const timeout = AbortSignal.timeout(stream_open_ms);
      const signal = asked.signal ? AbortSignal.any([timeout, asked.signal]) : timeout;
      let channel: Channel;
      try {
        channel = await open_over(await options.peer_stream(address, signal), { me, secret_key: identity.secret_key }, peer, command, args, signal, options.stream_times);
      } catch (error) {
        if (asked.signal?.aborted) throw new DeviceStreamError("cancelled", "It was cancelled before it opened.");
        if (error instanceof DeviceStreamError) throw error;
        failure = timeout.aborted ? new Error("it did not answer in time") : error;
        continue;
      }
      link_of(peer.device).reached = { address, rank };
      hold_stream(channel, device);
      // The caller's signal ends the stream too, for as long as it is open.
      const stop = () => channel.cancel();
      asked.signal?.addEventListener("abort", stop, { once: true });
      channel.signal.addEventListener("abort", () => asked.signal?.removeEventListener("abort", stop), { once: true });
      if (asked.signal?.aborted) stop();
      return channel;
    }
    throw new DeviceStreamError("unreachable", `${peer.name} cannot be reached: ${describe_failure(failure)}`);
  }

  // Answers a stream another device opens here, once this device's own list allows its command.
  async function answer_stream(wire: StreamWire): Promise<void> {
    const run = options.commands?.run_stream;
    try {
      await answer_wire(wire, {
        keys: { me, secret_key: identity.secret_key },
        public_key_of: (device) => find_peer(device)?.public_key,
        stale: (nonce, at) => stale_call(nonce, at),
        refusal: (command, from) => {
          if (!find_peer(from)) return "The device asking is not in this device's list of devices.";
          if (!run) return "This device answers no streams.";
          const opened = database();
          return command_refusal({ list: has_permission_tables(opened) ? read_permission_list(opened) : [], scopes: engine.permission_scopes ?? base_permission_scopes, scope_of: options.commands!.stream_scope_of! }, command, from, Date.now());
        },
        run: async (command, stream, args, from) => {
          hold_stream(stream, from);
          await run!(command, stream, args, command_context(from));
        },
        record: (request, from_device, command, state, reason) => {
          const opened = database();
          if (has_command_tables(opened)) record_run(opened, { request, from_device, command, state, reason, at: Date.now() });
        },
        ...(options.stream_times?.recheck_ms !== undefined ? { recheck_ms: options.stream_times.recheck_ms } : {}),
      }, options.stream_times);
    } catch (error) {
      wire.abort(error instanceof Error ? error : new Error(String(error)));
    }
  }

  // ── What files a peer may have ───────────────────────────────────────────

  // Whether the peer is sent only some files: it is, unless it may see everything.
  function files_filtered(device: string): boolean {
    return sending_filter(device) !== null;
  }

  // The files the peer may have: each a row referring to it may be sent, a plain name as ordinary Data; all for Full access.
  function files_for(device: string): Set<string> {
    const files = options.files;
    if (!files) return new Set();
    const opened = database();
    const references: (string | FileReference)[] = files.referenced(opened);
    const may = sending_filter(device);
    const names = new Set<string>();
    for (const reference of references) {
      const name = typeof reference === "string" ? reference : reference?.name;
      if (!is_file_name(name) || names.has(name)) continue;
      if (!may || (typeof reference === "string" ? may("data", undefined) : engine.may_send_row(opened, String(reference.table), String(reference.key), may))) names.add(name);
    }
    return names;
  }

  // Whether this device takes files from the peer: one with Data at Use in the ordinary part, so no other fills its disk.
  function takes_files_from(device: string): boolean {
    const opened = database();
    if (!has_permission_tables(opened)) return true;
    return check_permission(read_permission_list(opened), { holder: device, domain: "data", level: "use", at: Date.now() }, engine.permission_scopes ?? base_permission_scopes) === "allowed";
  }

  // One exchange with the device at a time; a call made while one runs waits for it.
  function sync_with(device: string): Promise<void> {
    const peer = find_peer(device);
    if (!peer) return Promise.resolve();
    const link = link_of(device);
    link.running ??= exchange_with(peer)
      .catch((error: unknown) => record_failure(device, error))
      .finally(() => {
        link.running = null;
      });
    return link.running;
  }

  async function sync_now(): Promise<SyncStatus> {
    await Promise.all(active_peers().filter((peer) => addresses_of(peer).length > 0).map((peer) => sync_with(peer.device)));
    return get_status();
  }

  // Local changes go out within seconds, but a device that could not be reached waits a while before it is tried again.
  function sync_soon(device: string): void {
    const peer = find_peer(device);
    if (!peer || addresses_of(peer).length === 0 || Date.now() - link_of(device).last_failure_at < retry_after_failure_ms) return;
    void sync_with(device);
  }

  // ── Files ────────────────────────────────────────────────────────────────

  async function each_few<Item>(items: Item[], work: (item: Item) => Promise<void>): Promise<void> {
    const queue = [...items];
    const worker = async (): Promise<void> => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    };
    await Promise.all(Array.from({ length: files_in_flight }, worker));
  }

  // Sends the device the named files it lacks and fetches those this device lacks; true when any arrived here.
  // A file neither has yet is tried again next round, once the device that made it has passed it on.
  async function move_files(peer: PeerRecord): Promise<boolean> {
    const files = options.files;
    if (!files) return false;
    const settled = link_of(peer.device).settled_files;
    const names = [...files_for(peer.device)].filter((name) => !settled.has(name));
    if (names.length === 0) return false;

    const here: string[] = [];
    const absent: string[] = [];
    for (const name of names) ((await files.store.has(name)) ? here : absent).push(name);

    if (here.length > 0) {
      const { result } = await call(peer, "files_missing", { names: here });
      await each_few(result.missing.filter((name) => here.includes(name)), async (name) => {
        const bytes = await files.store.read(name);
        if (bytes) await call(peer, "file_put", { name }, { bytes, timeout_ms: file_timeout_ms });
      });
      for (const name of here) settled.add(name);
    }

    let arrived = false;
    if (!takes_files_from(peer.device)) return arrived;
    await each_few(absent, async (name) => {
      const { result, bytes } = await call(peer, "file_get", { name }, { timeout_ms: file_timeout_ms });
      if (!result.found || (await hash_bytes(bytes)) !== name) return;
      await files.store.write(name, bytes);
      settled.add(name);
      arrived = true;
    });
    return arrived;
  }

  // ── Pairing ──────────────────────────────────────────────────────────────

  function create_pairing_code(): PairingCode {
    const reachable = addresses();
    if (reachable.length === 0) throw new Error("Other devices cannot reach this one, so it cannot make a pairing code; enter a code made on a device they can reach.");
    const secret = random_secret();
    const expires_at = Date.now() + pairing_code_ms;
    pairing_secrets.set(secret, expires_at);
    const code = encode_pairing_offer({ app: options.app, device: me, public_key: identity.public_key, name: device_name(), addresses: reachable, secret });
    return { code, expires_at: new Date(expires_at).toISOString() };
  }

  async function pair_device(code: string): Promise<SyncStatus> {
    await pair_with(decode_pairing_offer(code));
    return get_status();
  }

  async function pair_with(offer: PairingOffer): Promise<void> {
    if (offer.app !== options.app) throw new Error(`that pairing code is for ${offer.app}, not this app`);
    if (offer.device === me) throw new Error("that pairing code was made on this device; enter it on the other one");
    const peer: PeerRecord = { device: offer.device, public_key: offer.public_key, name: offer.name, addresses: offer.addresses, updated_at: 0, removed: false };

    const { result } = await call(peer, "pair", { secret: offer.secret, me: my_record() }, { pairing: true });
    if (result.me?.device !== offer.device || result.me.public_key !== offer.public_key) throw new Error(`${offer.name} answered as another device`);
    add_paired(result.me);
    merge_roster(result.peers);
    await sync_with(offer.device);
  }

  // ── Server ───────────────────────────────────────────────────────────────

  function saved_server(): SavedServer | null {
    return storage.read_server?.() ?? null;
  }

  function server_summary(): ServerSummary | null {
    const server = saved_server();
    return server ? { address: server.address, user: server.user, device: server.device } : null;
  }

  // Posts to the server, answering its JSON; a refusal keeps the server's own words, such as asking for the code.
  async function post_to_server(address: string, path: string, body: unknown, token?: string): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(`${address}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
      throw new Error(`The server at ${address} did not answer${cause}.`);
    }
    const text = await response.text();
    let answer: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object") answer = parsed as Record<string, unknown>;
    } catch {
      // A plain-text answer, such as a refused call.
    }
    if (!response.ok) {
      if (response.status === 403 && path.startsWith(server_pairing_path)) throw new Error("Only an admin of the server can link a device to it.");
      throw new Error(typeof answer.error === "string" ? answer.error : text.trim() || `The server answered ${response.status}.`);
    }
    return answer;
  }

  // Gives the token back so the server forgets this device; a server out of reach keeps it until revoked there.
  function give_back(server: Pick<SavedServer, "address" | "token">): void {
    void post_to_server(server.address, server_sign_out_path, {}, server.token).catch(() => {});
  }

  // Signs in for a token of this device's own, then links with it.
  async function sign_in_to_server(typed_address: string, credentials: ServerCredentials): Promise<SyncStatus> {
    if (!storage.write_server) throw new Error("This device cannot keep a server sign-in.");
    const address = server_address(typed_address);
    const signed_in = await post_to_server(address, server_sign_in_path, { name: credentials.name, password: credentials.password, ...(credentials.code ? { code: credentials.code } : {}), device: device_name() });
    const token = typeof signed_in.token === "string" ? signed_in.token : "";
    if (token === "") throw new Error(`The server at ${address} gave no token.`);
    await link_with_token(address, credentials.name.trim().toLowerCase(), token);
    return get_status();
  }

  // Has the server make a pairing code with the token and pairs with that, so signing in is the whole of linking the
  // device to a server; the server's own copy merges with this one, nothing asked. The token goes back if it fails.
  async function link_with_token(address: string, user: string, token: string): Promise<void> {
    try {
      const made = await post_to_server(address, server_pairing_path, [], token);
      if (typeof made.code !== "string") throw new Error(`The server at ${address} made no pairing code.`);
      const offer = decode_pairing_offer(made.code);
      const before = saved_server();
      await pair_with(offer);
      if (before && before.device !== offer.device) remove_device(before.device);
      else if (before) give_back(before);
      storage.write_server!({ address, user, token, device: offer.device });
    } catch (error) {
      give_back({ address, token });
      throw error;
    }
    options.on_status?.(get_status());
  }

  // ── Signing in from a browser ────────────────────────────────────────────

  let browser_sign_in: { shown: ServerSignIn; poll: string; stop: AbortController } | null = null;

  function end_browser_sign_in(error = ""): void {
    if (!browser_sign_in) return;
    browser_sign_in.stop.abort();
    browser_sign_in = error ? { ...browser_sign_in, shown: { ...browser_sign_in.shown, error } } : null;
    options.on_status?.(get_status());
  }

  async function start_server_sign_in(typed_address: string): Promise<ServerSignIn> {
    if (!storage.write_server) throw new Error("This device cannot keep a server sign-in.");
    const address = server_address(typed_address);
    const started = await post_to_server(address, device_sign_in_start_path, { device: device_name() });
    if (typeof started.poll !== "string" || typeof started.code !== "string" || typeof started.link !== "string") throw new Error(`The server at ${address} cannot sign a device in from the browser; update it.`);
    browser_sign_in?.stop.abort();
    const shown: ServerSignIn = { address, code: started.code, link: new URL(started.link, `${address}/`).href, expires_at: String(started.expires_at ?? ""), error: "" };
    const current = { shown, poll: started.poll, stop: new AbortController() };
    browser_sign_in = current;
    void wait_for_approval(current);
    options.on_status?.(get_status());
    return { ...shown };
  }

  // Asks every few seconds whether the user approved the device on the server's page, then links with the token.
  async function wait_for_approval(current: NonNullable<typeof browser_sign_in>): Promise<void> {
    const { address } = current.shown;
    while (!current.stop.signal.aborted) {
      await sleep(options.sign_in_poll_ms ?? 2000, current.stop.signal);
      if (current.stop.signal.aborted) return;
      let answer: Record<string, unknown>;
      try {
        answer = await post_to_server(address, device_sign_in_poll_path, { poll: current.poll });
      } catch (error) {
        if (browser_sign_in === current) end_browser_sign_in(describe_failure(error));
        return;
      }
      if (typeof answer.token !== "string") continue;
      try {
        await link_with_token(address, String(answer.user ?? "").toLowerCase(), answer.token);
        if (browser_sign_in === current) end_browser_sign_in();
      } catch (error) {
        if (browser_sign_in === current) end_browser_sign_in(describe_failure(error));
      }
      return;
    }
  }

  function cancel_server_sign_in(): SyncStatus {
    browser_sign_in?.stop.abort();
    browser_sign_in = null;
    return get_status();
  }

  // Signing out takes this device out of the group: the server removes it, which reaches every other device, and this
  // device forgets the group. The data stays here.
  async function sign_out_of_server(): Promise<SyncStatus> {
    const server = saved_server();
    if (!server) return get_status();
    await post_to_server(server.address, server_removal_path, [me], server.token).catch(() => {});
    storage.write_server?.(null);
    give_back(server);
    const opened = database();
    for (const peer of roster) {
      if (peer.device === me) continue;
      engine.remove_peer(opened, peer.device);
      forget_holder(opened, peer.device);
    }
    save_roster(roster.filter((peer) => peer.device === me));
    for (const link of links.values()) link.waiting?.abort();
    links.clear();
    refresh_links();
    return get_status();
  }

  // The removal reaches the rest of the group with the next exchange, and the device is refused from then on.
  function remove_device(device: string): SyncStatus {
    const record = roster.find((peer) => peer.device === device);
    const server = saved_server();
    if (server?.device === device) {
      storage.write_server?.(null);
      give_back(server);
    }
    if (record && device !== me) {
      save_roster([...roster.filter((peer) => peer.device !== device), { ...record, addresses: [], updated_at: Math.max(Date.now(), record.updated_at + 1), removed: true }]);
      engine.remove_peer(database(), device);
      forget_holder(database(), device);
      refresh_links();
    }
    return get_status();
  }

  // Remembers a device's address on the local network, such as one found by discovery, and syncs with it soon.
  function found_address(device: string, address: string): void {
    if (!find_peer(device) || found_addresses.get(device) === address) return;
    found_addresses.set(device, normalise_address(address));
    refresh_links();
    sync_soon(device);
  }

  // Devices found on the network outside the group, by libp2p peer ID: where they answer, when they were last found,
  // and who they said they are at their hello path, asked once in a while.
  const strangers = new Map<string, { address: string; found_at: number; hello: PeerHello | null; asked_at: number; asking: boolean }>();

  // Remembers where a device found on the network by its libp2p peer ID is: a device of the group syncs there soon, and
  // any other is asked who it is, to be offered for linking. Its first address is kept, as the node lists the most
  // direct first.
  function found_peer(addresses: string[]): void {
    const id = addresses.map(peer_id_of).find((each) => each !== null);
    if (!id || addresses.length === 0) return;
    const known = roster.find((peer) => !peer.removed && peer.addresses.some((address) => peer_id_of(address) === id));
    if (known) return found_address(known.device, addresses[0]!);
    const now = Date.now();
    const stranger = strangers.get(id) ?? { address: addresses[0]!, found_at: now, hello: null, asked_at: 0, asking: false };
    Object.assign(stranger, { address: addresses[0]!, found_at: now });
    strangers.set(id, stranger);
    if (stranger.asking || now - stranger.asked_at < found_name_ms) return;
    stranger.asking = true;
    void hello_at(stranger.address).then(
      (record) => {
        stranger.hello = { app: options.app, device: record.device, public_key: record.public_key, name: record.name, ...(record.kind ? { kind: record.kind } : {}) };
        // A group member whose saved addresses carry no network ID, such as one linked before devices synced over
        // libp2p, is known again by the key it answers with, so an upgraded group finds itself.
        const member = find_peer(record.device);
        if (member && !member.removed && member.public_key === record.public_key) found_address(member.device, stranger.address);
      },
      () => (stranger.hello = null),
    ).finally(() => Object.assign(stranger, { asking: false, asked_at: Date.now() }));
  }

  // Forgets a device found by connecting to this one, such as a phone, once its connection closed.
  function lost_peer(peer_id: string): void {
    strangers.delete(peer_id);
  }

  // The devices found on the network lately that answered who they are and are neither this one nor in the group.
  function list_found_devices(): FoundDevice[] {
    const now = Date.now();
    const found: FoundDevice[] = [];
    for (const [id, stranger] of strangers) {
      if (now - stranger.found_at > found_device_ms) {
        strangers.delete(id);
        continue;
      }
      const hello = stranger.hello;
      if (!hello || hello.device === me || find_peer(hello.device)) continue;
      found.push({ device: hello.device, name: hello.name, ...(hello.kind ? { kind: hello.kind } : {}), address: stranger.address });
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  // Sets the addresses tried for a device, in order, and whether it is also found automatically; each entry is
  // checked first, and the list stays on this device.
  function set_device_addresses(device: string, entries: string[], find_automatically: boolean): SyncStatus {
    const peer = find_peer(device);
    if (!peer) throw new Error("That device isn't one of your devices.");
    const addresses = [...new Set(entries.map((entry) => entry.trim()).filter((entry) => entry !== ""))];
    if (addresses.length === 0 && !find_automatically) throw new Error("Add an address, or let it be found automatically.");
    for (const entry of addresses) addresses_for_entry(entry, known_of(peer), options.sync_port ?? null);
    address_book = { ...address_book, [device]: { addresses, find_automatically } };
    storage.write_device_addresses?.(address_book);
    link_of(device).reached = null;
    sync_soon(device);
    options.on_status?.(get_status());
    return get_status();
  }

  // Shows this device on the local network and looks for others there, or keeps off it; devices found before are offered no more.
  async function set_announce_on_network(on: boolean): Promise<SyncStatus> {
    if (typeof on !== "boolean") throw new Error("Finding devices on this network is either on or off.");
    if (!options.set_announce_on_network) throw new Error("Whether this device is found on the network is set where it runs, such as in a server's config.");
    await options.set_announce_on_network(on);
    if (is_quiet()) strangers.clear();
    options.on_status?.(get_status());
    return get_status();
  }

  // Gives this device a name of the user's choosing, which reaches the group with the next exchange.
  function rename_device(name: string): SyncStatus {
    const trimmed = name.trim();
    if (trimmed === "") throw new Error("Enter a name for this device.");
    if (trimmed.length > 64) throw new Error("A device's name can be at most 64 letters long.");
    given_name = trimmed;
    storage.write_name?.(trimmed);
    my_record();
    for (const peer of active_peers()) sync_soon(peer.device);
    options.on_status?.(get_status());
    return get_status();
  }

  // ── Linking ──────────────────────────────────────────────────────────────

  // Requests to join the group, passed on with every exchange; each part is written once, by the device it belongs to.
  const board = new Map<string, LinkEntry>();
  let board_version = 0;
  // This device's own side of each link: the new device's one request, or the answers it gave as a member.
  let my_request: {
    id: string; contact: PeerRecord; once: OneTimeKey; accepted: boolean; stop: AbortController; expires_at: number;
    // What this device gives the device it links with, chosen on accepting.
    template: PermissionTemplate;
    // The device's name and id as the page shows them: the member reached, then the member that answered.
    name: string; device: string; state: LinkView["state"]; code: LinkView["code"]; error: string;
    // Whether the device answering takes this one from its configuration, so its id is checked instead of a code.
    configured: boolean;
  } | null = null;
  const my_answers = new Map<string, { once: OneTimeKey; accepted: boolean; done: boolean; template: PermissionTemplate }>();

  function forget_expired_links(): void {
    const now = Date.now();
    for (const [id, entry] of board) if (entry.expires_at < now) board.delete(id);
    for (const id of my_answers.keys()) if (!board.has(id)) my_answers.delete(id);
  }

  function board_entries(): LinkEntry[] {
    forget_expired_links();
    return [...board.values()];
  }

  // Keeps the entry, tells the group of it straight away, and moves this device's own side on.
  function put_link(entry: LinkEntry): void {
    board.set(entry.id, entry);
    board_version += 1;
    for (const peer of active_peers()) sync_soon(peer.device);
    advance_answers();
    options.on_status?.(get_status());
  }

  // Takes what other members know of each request: every part this device lacks, never a part it has already.
  function merge_links(incoming: unknown): void {
    if (!Array.isArray(incoming)) return;
    let changed = false;
    for (const theirs of incoming as LinkEntry[]) {
      if (typeof theirs?.id !== "string" || typeof theirs.expires_at !== "number" || theirs.expires_at < Date.now()) continue;
      if (theirs.new_device?.device === me || typeof theirs.new_device?.public_key !== "string") continue;
      if (device_id_of(theirs.new_device.public_key) !== theirs.new_device.device) continue;
      const mine = board.get(theirs.id);
      const merged: LinkEntry = mine ? { ...mine, answers: { ...mine.answers } } : { ...theirs, answers: {} };
      for (const [by, answer] of Object.entries(theirs.answers ?? {})) {
        if (merged.answers[by] || answer?.by !== by || typeof answer.device_key !== "string" || device_id_of(answer.device_key) !== by) continue;
        merged.answers[by] = answer;
      }
      merged.reveal ??= theirs.reveal;
      merged.new_proof ??= theirs.new_proof;
      merged.linked_proof ??= theirs.linked_proof;
      merged.cancelled = merged.cancelled === true || theirs.cancelled === true;
      if (JSON.stringify(merged) === JSON.stringify(mine)) continue;
      board.set(merged.id, merged);
      changed = true;
    }
    if (!changed) return;
    board_version += 1;
    advance_answers();
    options.on_status?.(get_status());
  }

  function transcript_of(entry: LinkEntry, answer: { device_key: string; one_time: string }) {
    return { request: entry.id, new_device_key: entry.new_device.public_key, new_one_time: entry.reveal!.one_time, linked_device_key: answer.device_key, linked_one_time: answer.one_time };
  }

  // The group's device list the linked device vouches for, in an order every device computes alike.
  const roster_text = (peers: PeerRecord[]) => JSON.stringify([...peers].map((peer) => [peer.device, peer.public_key]).sort());

  // The template chosen on accepting, then on a host with a configuration the access it gives that device.
  function record_link(device: string, template: PermissionTemplate): void {
    record_linked_device(database(), device, template);
    const declared = options.declared?.()?.devices.get(device);
    if (declared) set_declared_grants(database(), device, declared);
  }

  // On a member: once the new device revealed its key to this device's answer, checks it against the commitment, and once
  // both sides accepted, adds the device to the group.
  function advance_answers(): void {
    for (const [id, mine] of my_answers) {
      const entry = board.get(id);
      if (!entry || mine.done || entry.cancelled || entry.reveal?.to !== me) continue;
      if (!matches_commitment(entry.commitment, entry.id, entry.new_device.public_key, entry.reveal.one_time)) {
        put_link({ ...entry, cancelled: true });
        continue;
      }
      const answer = entry.answers[me]!;
      const secret = link_secret(transcript_of(entry, answer), mine.once.secret_key, entry.reveal.one_time);
      if (!secret || !mine.accepted) continue;
      if (!entry.linked_proof) {
        const peers = group();
        board.set(id, { ...entry, linked_proof: { proof: accept_proof(secret, "linked", answer.device_key, roster_text(peers)), peers } });
        board_version += 1;
        for (const peer of active_peers()) sync_soon(peer.device);
      }
      if (entry.new_proof && checks_proof(entry.new_proof, secret, "new", entry.new_device.public_key)) {
        mine.done = true;
        add_paired({ ...entry.new_device, updated_at: 0, removed: false });
        record_link(entry.new_device.device, mine.template);
      }
    }
  }

  function answer_link(id: string): SyncStatus {
    forget_expired_links();
    const entry = board.get(id);
    if (!entry || entry.cancelled) throw new Error("that device is no longer waiting to be linked");
    if (!my_answers.has(id)) {
      const once = one_time_key();
      my_answers.set(id, { once, accepted: false, done: false, template: default_link_template });
      put_link({ ...entry, answers: { ...entry.answers, [me]: { by: me, device_key: identity.public_key, name: device_name(), one_time: once.public_key, ...(configured() ? { configured: true } : {}) } } });
    }
    return get_status();
  }

  // Each side sets its own half: the template it gives the other device once both accepted, Standard unless given.
  function accept_link(id: string, template?: PermissionTemplate): SyncStatus {
    if (template !== undefined && !is_permission_template(template)) throw new Error(`${JSON.stringify(template)} is not a template; use view_only, execute_only, standard or full_access`);
    // A host that takes this device from its configuration is listed as Execute only unless chosen otherwise.
    const given = template ?? (link_is_configured(id) ? "execute_only" : default_link_template);
    if (my_request?.id === id) {
      my_request.accepted = true;
      my_request.template = given;
      if (my_request.state === "comparing") my_request.state = "accepted";
    } else {
      const mine = my_answers.get(id);
      if (!mine) throw new Error("answer that device first");
      mine.accepted = true;
      mine.template = given;
      advance_answers();
    }
    options.on_status?.(get_status());
    return get_status();
  }

  // Whether the other device of a link takes this one from its configuration, as its answer or its request says.
  function link_is_configured(id: string): boolean {
    if (my_request?.id === id) return my_request.configured;
    return board.get(id)?.configured === true;
  }

  function cancel_link(id: string): SyncStatus {
    if (my_request?.id === id) {
      my_request.stop.abort();
      void call(my_request.contact, "link_poll", { id, cancelled: true }, { pairing: true }).catch(() => {});
      my_request = null;
    } else {
      const entry = board.get(id);
      if (entry) put_link({ ...entry, cancelled: true });
      my_answers.delete(id);
    }
    return get_status();
  }

  // Who answers at an address, asked without a seal, since this device does not know the other's key yet.
  async function hello_at(address: string): Promise<PeerRecord> {
    let response: Response;
    try {
      response = await call_at(address, sync_hello_path, { method: "GET" });
    } catch (error) {
      throw new PeerOffline(`nothing answers at ${address}: ${describe_failure(error)}`);
    }
    const hello = (await response.json().catch(() => null)) as PeerHello | null;
    if (!response.ok || !hello || typeof hello.public_key !== "string" || device_id_of(hello.public_key) !== hello.device) throw new PeerRefused(`${address} is not a device of an X-app`);
    if (hello.app !== options.app) throw new PeerRefused(`${address} is ${hello.app}, not this app`);
    const kind = kind_of(hello.kind);
    // An address dialled without a peer ID is kept whole, with the one the node learnt in the handshake.
    const answered = response.headers.get(wire_peer_header);
    const whole = is_multiaddr(address) && peer_id_of(address) === null && answered ? `${address.trim()}/p2p/${answered}` : address;
    return { device: hello.device, public_key: hello.public_key, name: String(hello.name), ...(kind ? { kind } : {}), addresses: [normalise_address(whole)], updated_at: 0, removed: false };
  }

  // On the new device: asks to join through the member at the address, then asks after the request every second or so,
  // revealing its key to the first answer, and joining once both sides accepted.
  async function start_linking(address: string): Promise<SyncStatus> {
    if (active_peers().length > 0) throw new Error("this device is in a group already; remove its devices first to join another");
    // A plain IP address or name is dialled over the node without a peer ID; see candidates_for.
    const contact = await contact_at(address);
    if (contact.device === me) throw new Error("that address is this device's own");
    my_request?.stop.abort();
    const id = random_secret();
    const once = one_time_key();
    const entry: LinkEntry = {
      id, contact: contact.device, answers: {}, expires_at: Date.now() + link_ms,
      new_device: { ...my_record(), addresses: addresses() },
      commitment: commitment_of(id, identity.public_key, once.public_key),
      ...(configured() ? { configured: true } : {}),
    };
    await call(contact, "link_request", { entry }, { pairing: true });
    // A host with a configuration has accepted already: it only takes an answer from a device the configuration names.
    const current: NonNullable<typeof my_request> = { id, contact, once, accepted: configured(), template: default_link_template, stop: new AbortController(), expires_at: entry.expires_at, name: contact.name, device: contact.device, state: "waiting", code: null, error: "", configured: false };
    my_request = current;
    board_version += 1;
    void follow_my_request(current, entry);
    options.on_status?.(get_status());
    return get_status();
  }

  async function follow_my_request(current: NonNullable<typeof my_request>, first: LinkEntry): Promise<void> {
    // The answer this device revealed its key to, and the secret shared with it.
    let chosen: { answer: LinkAnswer; secret: Uint8Array } | null = null;
    let proof_sent = false;
    const fail = (error: string) => {
      current.state = "failed";
      current.error = error;
      options.on_status?.(get_status());
    };
    while (!current.stop.signal.aborted) {
      await sleep(options.link_poll_ms ?? 1000, current.stop.signal);
      if (current.stop.signal.aborted) return;
      if (Date.now() > first.expires_at) return fail("nobody answered in time; start again");
      const reveal: LinkReveal | undefined = chosen ? { to: chosen.answer.by, one_time: current.once.public_key } : undefined;
      const new_proof: string | undefined = chosen && current.accepted && !proof_sent ? accept_proof(chosen.secret, "new", identity.public_key) : undefined;
      let entry: LinkEntry | null;
      try {
        entry = (await call(current.contact, "link_poll", { id: current.id, ...(reveal ? { reveal } : {}), ...(new_proof ? { new_proof } : {}) }, { pairing: true })).result.entry;
      } catch (error) {
        if (error instanceof PeerOffline) continue;
        return fail(describe_failure(error));
      }
      if (!entry) return fail("the request ran out; start again");
      if (new_proof) proof_sent = true;
      if (entry.cancelled) return fail("the link was cancelled, or the codes did not match");
      if (!chosen) {
        // The first answer, in an order every device sees alike, is the one this device reveals its key to.
        // An answer whose key is not the one its id is the hash of is passed over, and a host with a configuration takes only one it names.
        const answer: LinkAnswer | undefined = Object.values(entry.answers)
          .filter((each) => typeof each?.device_key === "string" && device_id_of(each.device_key) === each.by && (!configured() || trusts(each.by)))
          .sort((a, b) => a.by.localeCompare(b.by))[0];
        if (!answer) continue;
        const secret = link_secret({ request: current.id, new_device_key: identity.public_key, new_one_time: current.once.public_key, linked_device_key: answer.device_key, linked_one_time: answer.one_time }, current.once.secret_key, answer.one_time);
        if (!secret) return fail(`${answer.name} answered with a key that cannot be used; start again`);
        chosen = { answer, secret };
        current.state = current.accepted ? "accepted" : "comparing";
        current.code = link_code(secret);
        current.name = answer.name;
        current.device = answer.by;
        current.configured = answer.configured === true;
        options.on_status?.(get_status());
        continue;
      }
      if (!proof_sent || !entry.linked_proof) continue;
      const { proof, peers } = entry.linked_proof;
      if (!checks_proof(proof, chosen.secret, "linked", chosen.answer.device_key, roster_text(peers))) return fail("the other device's proof did not check out; start again");
      current.stop.abort();
      my_request = null;
      const linked = chosen.answer;
      add_paired({ device: linked.by, public_key: linked.device_key, name: linked.name, addresses: peers.find((peer) => peer.device === linked.by)?.addresses ?? [], updated_at: 0, removed: false });
      record_link(linked.by, current.template);
      merge_roster(peers);
      found_addresses.set(current.contact.device, current.contact.addresses[0]!);
      await sync_with(current.contact.device).catch(() => {});
      options.on_status?.(get_status());
      return;
    }
  }

  function link_views(): LinkView[] {
    const views: LinkView[] = [];
    if (my_request) {
      const { id, name, device, state, code, expires_at, error } = my_request;
      views.push({ id, role: "new", name, device, state, code, expires_at: new Date(expires_at).toISOString(), error, ...(my_request.configured ? { configured: true } : {}) });
    }
    for (const entry of board_entries()) {
      if (entry.cancelled || entry.new_device.device === me) continue;
      const mine = my_answers.get(entry.id);
      if (mine?.done || find_peer(entry.new_device.device)) continue;
      const answered_elsewhere = entry.reveal !== undefined && entry.reveal.to !== me;
      if (answered_elsewhere) continue;
      let code = null;
      if (mine && entry.reveal?.to === me && matches_commitment(entry.commitment, entry.id, entry.new_device.public_key, entry.reveal.one_time)) {
        const secret = link_secret(transcript_of(entry, entry.answers[me]!), mine.once.secret_key, entry.reveal.one_time);
        code = secret ? link_code(secret) : null;
      }
      views.push({
        id: entry.id, role: "linked", name: entry.new_device.name, device: entry.new_device.device, code,
        state: !mine ? "waiting" : mine.accepted ? "accepted" : code ? "comparing" : "waiting",
        expires_at: new Date(entry.expires_at).toISOString(), error: "", ...(entry.configured === true ? { configured: true } : {}),
      });
    }
    return views;
  }

  // ── Invites ──────────────────────────────────────────────────────────────

  // Invites this device sent, waiting for the device invited to ask to link, and invites it received, by id.
  const sent_invites = new Map<string, { id: string; to: PeerRecord; expires_at: number }>();
  const received_invites = new Map<string, { id: string; from: PeerRecord; expires_at: number }>();
  // When each device last invited this one, for the rate limit.
  const last_invited = new Map<string, number>();

  function forget_expired_invites(): void {
    const now = Date.now();
    for (const [id, sent] of sent_invites) if (sent.expires_at < now || find_peer(sent.to.device)) sent_invites.delete(id);
    for (const [id, received] of received_invites) if (received.expires_at < now || find_peer(received.from.device)) received_invites.delete(id);
    for (const [device, at] of last_invited) if (now - at > Math.max(invite_gap_ms, link_ms)) last_invited.delete(device);
  }

  function invite_views(): InviteView[] {
    forget_expired_invites();
    const view = (id: string, role: InviteView["role"], other: PeerRecord, expires_at: number): InviteView =>
      ({ id, role, name: other.name, device: other.device, ...(other.kind ? { kind: other.kind } : {}), expires_at: new Date(expires_at).toISOString() });
    return [
      ...[...received_invites.values()].map((each) => view(each.id, "received", each.from, each.expires_at)),
      ...[...sent_invites.values()].map((each) => view(each.id, "sent", each.to, each.expires_at)),
    ];
  }

  // The addresses to try for one the user typed. A multiaddr is tried as it is. An IP address or name, with or without a
  // port, is dialled over TCP by a device with a libp2p node, with no peer ID, which the handshake tells. A phone's page can
  // only dial WebRTC-Direct, which needs the daemon's certificate hash, so it takes the address of a device found on
  // the network at that IP address, or says to scan the computer's code. A device with no node, and an https address,
  // reach a desktop at its root and a server under /api/.
  const dials_tcp = options.dials_tcp ?? options.device_kind !== "phone";
  function candidates_for(address: string): string[] {
    const text = address.trim();
    if (is_multiaddr(text)) return [text];
    const web = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
    if (!web && options.peer_fetch) {
      const entry = read_typed_address(text);
      if (dials_tcp) return [dial_address(text, options.sync_port ?? null)];
      const found = [...strangers.values()].map((each) => each.address).filter((each) => each.includes("/webrtc-direct/") && address_host(each).toLowerCase() === entry.host);
      if (found.length > 0) return found;
      throw new Error(phone_needs_code_text);
    }
    const typed = server_address(text);
    return [`${typed}/`, `${typed}/api/`];
  }

  // Who answers at a typed address: a libp2p address as it is, an IP address or name over the node, an https one at its
  // root or under /api/.
  async function contact_at(address: string): Promise<PeerRecord> {
    const candidates = candidates_for(address);
    let first_failure: unknown = null;
    for (const candidate of candidates) {
      try {
        return await hello_at(candidate);
      } catch (error) {
        first_failure ??= error;
      }
    }
    // Nothing answered at an address the user typed: said with the address as typed, and what to check.
    if (first_failure instanceof PeerOffline && !is_multiaddr(address) && options.peer_fetch && dials_tcp) {
      const port = /\/tcp\/(\d+)/.exec(candidates[0]!)?.[1];
      throw new PeerOffline(`Nothing answered at ${plain_address(candidates[0]!)}. Check that the app is open on that device, and that its firewall lets in TCP port ${port}.`);
    }
    throw first_failure;
  }

  function invite_from(): InviteFrom {
    return { ...hello(), addresses: addresses() };
  }

  // Invites a device found outside the group to ask to link with this one; it grants that device nothing.
  async function invite_device(address: string): Promise<SyncStatus> {
    const contact = await contact_at(address);
    if (contact.device === me) throw new Error("that address is this device's own");
    if (find_peer(contact.device)) throw new Error(`${contact.name} is in your devices already`);
    const id = random_secret();
    try {
      await call(contact, "invite", { id, from: invite_from() }, { pairing: true });
    } catch (error) {
      if (error instanceof PeerRefused && error.message.includes(in_a_group_text)) {
        throw new Error(`${contact.name} is linked with other devices of its own. Remove its devices on it first, then invite it again.`);
      }
      throw error;
    }
    sent_invites.set(id, { id, to: contact, expires_at: Date.now() + link_ms });
    options.on_status?.(get_status());
    return get_status();
  }

  // Link asks to link with the device that sent the invite, at each address it gave until one answers; false ignores
  // an invite received or takes back one sent, telling the other device either way.
  async function answer_invite(id: string, accept: boolean): Promise<SyncStatus> {
    forget_expired_invites();
    const received = received_invites.get(id);
    const sent = sent_invites.get(id);
    if (!received && !sent) throw new Error("that invite ran out or was taken back");
    if (!accept) {
      received_invites.delete(id);
      sent_invites.delete(id);
      const other = received?.from ?? sent!.to;
      void call(other, "invite", { id, from: invite_from(), cancelled: true }, { pairing: true }).catch(() => {});
      options.on_status?.(get_status());
      return get_status();
    }
    if (!received) throw new Error("only the device invited can answer an invite");
    let failure: unknown = new Error(`${received.from.name} gave no address to reach it at`);
    for (const address of received.from.addresses) {
      try {
        const status = await start_linking(address);
        received_invites.delete(id);
        options.on_status?.(get_status());
        return { ...status, invites: invite_views() };
      } catch (error) {
        failure = error;
        if (!(error instanceof PeerOffline)) break;
      }
    }
    throw failure;
  }

  function hello(): PeerHello {
    return { app: options.app, device: me, public_key: identity.public_key, name: device_name(), ...(options.device_kind ? { kind: options.device_kind } : {}) };
  }

  // ── Answering another device ─────────────────────────────────────────────

  type Handler = (args: never, from: { device: string; key: string }, bytes: Uint8Array) => Promise<{ result: unknown; bytes?: Uint8Array }>;

  const handlers: Record<PeerCallName, Handler> = {
    pair: async (args: PeerCalls["pair"]["args"], from) => {
      const expires_at = typeof args.secret === "string" ? pairing_secrets.get(args.secret) : undefined;
      if (expires_at === undefined || expires_at < Date.now()) throw new CallRefused("the pairing code was used already or ran out; make a new one");
      pairing_secrets.delete(args.secret);
      if (args.me?.device !== from.device || args.me.public_key !== from.key) throw new CallRefused("the device pairing is not the one that sealed the call");
      const others = group().filter((peer) => peer.device !== from.device);
      add_paired({ ...args.me, name: String(args.me.name), addresses: Array.isArray(args.me.addresses) ? args.me.addresses : [] });
      return { result: { me: my_record(), peers: others } };
    },

    exchange: async (args: PeerExchangeRequest, from) => {
      if (!is_change_list(args.changes) || typeof args.site !== "string" || typeof args.generation !== "string" || typeof args.up_to_seq !== "number") {
        throw new CallRefused("send site, generation, cursor and a list of changes");
      }
      const opened = database();
      const mine = schema_of(opened);
      const problem = schema_problem(mine, args.schema, find_peer(from.device)?.name ?? "that device", options.require_peer_schema === true);
      if (problem) throw new CallRefused(problem);
      if (args.replaces) await storage.back_up_before_replace();
      const applied = engine.apply_changes(opened, args.changes, writing_check(from.device), arrival_vet(from.device), from.device) + take_secrets(from.device, from.key, args.secrets);
      const state = engine.read_state(opened);
      // Counted as sent only from the caller's cursor, since this answer may be lost on the way back.
      if (is_withdrawn_list(args.withdrawn_taken)) engine.withdrawals_delivered(opened, from.device, args.withdrawn_taken);
      const filter = sending_filter(from.device);
      engine.catch_up_scope_moves(opened, from.device, filter !== null);
      const sent_before = engine.read_peer(opened, from.device).sent_seq;
      // Heard here, after what was sent is read and before the cursor, so a first resend owed for secrets starts this answer.
      if (args.takes_secrets === true) engine.heard_takes_secrets(opened, from.device);
      const { generation, since } = engine.answer_cursor(opened, from.device, args.cursor);
      // Rows the caller no longer shows this device go without a trace, judged against what this device sent it before.
      let withdrew = 0;
      let kept: WithdrawnRow[] = [];
      if (is_withdrawn_list(args.withdrawn) && args.withdrawn.length > 0) {
        const result = engine.apply_withdrawals(opened, args.withdrawn, { sender: from.device, sent_up_to: Math.max(since, sent_before), check: writing_check(from.device) });
        if (result.removed > 0) engine.ask_peers_again(opened, from.device);
        ({ removed: withdrew, kept } = result);
      }
      // A caller sending from the start gives everything again; one asked to and not doing so is asked in the answer.
      if (args.sent_from === 0) engine.answered_again(opened, from.device);
      const send_again = typeof args.sent_from === "number" && args.sent_from > 0 && engine.asked_again(opened, from.device) > 0;
      engine.plan_withdrawals(opened, from.device, filter);
      const withdrawn = filter ? engine.pending_withdrawals(opened, from.device, filter) : [];
      const page = typeof args.page === "number" && args.page >= 1 ? Math.min(changes_per_call, Math.floor(args.page)) : changes_per_call;
      const outgoing = engine.collect_changes_page(opened, since, args.site, page, filter);
      engine.note_sent(opened, from.device, outgoing.changes, filter);
      const secrets = args.takes_secrets === true ? sealed_secrets_for(from.device, from.key, since, outgoing.up_to_seq, args.site) : undefined;
      // The generation kept is the one the caller answers under, which only its answers set; its own is taken only while none is known.
      const answered_under = engine.read_peer(opened, from.device).generation || args.generation;
      engine.write_peer(opened, from.device, { site: args.site, generation: answered_under, received_seq: args.up_to_seq, sent_seq: since });
      merge_roster(args.peers);
      merge_links(args.links);
      if (applied > 0 || withdrew > 0) {
        options.on_remote_change?.();
        void run_requests();
      }
      set_link(from.device, { state: "idle", last_synced_at: new Date().toISOString(), error: "" });
      void refresh_follows().catch(() => {});
      return { result: { site: state.site, generation, changes: outgoing.changes, up_to_seq: outgoing.up_to_seq, more: outgoing.more, peers: group(), schema: mine, links: board_entries(), ...(withdrawn.length > 0 ? { withdrawn } : {}), ...(kept.length > 0 ? { withdrawn_kept: kept } : {}), ...(send_again ? { send_again } : {}), takes_secrets: true, ...(secrets ? { secrets } : {}) } };
    },

    snapshot: async (_args: PeerCalls["snapshot"]["args"], from) => {
      const opened = database();
      const state = engine.read_state(opened);
      const snapshot = engine.collect_snapshot(opened, sending_filter(from.device));
      return { result: { site: state.site, generation: state.generation, changes: snapshot.changes, up_to_seq: snapshot.up_to_seq } };
    },

    wait: async (args: PeerCalls["wait"]["args"], from) => {
      const until = Date.now() + Math.min(Number(args.wait_ms) || 0, longest_wait_ms);
      const board_at_start = board_version;
      for (;;) {
        if (!engine.cursor_is_current(database(), from.device, args.cursor)) return { result: { changed: true } };
        if (board_version !== board_at_start) return { result: { changed: true } };
        if (Date.now() >= until) return { result: { changed: false } };
        await sleep(wait_poll_ms);
      }
    },

    // Answers only about the files the caller may have, and asks for none from a device that may not fill this one.
    files_missing: async (args: PeerCalls["files_missing"]["args"], from) => {
      const store = options.files?.store;
      if (!store || !Array.isArray(args.names) || !args.names.every(is_file_name)) throw new CallRefused("send the names of files as sha256 hex");
      const missing: string[] = [];
      if (!takes_files_from(from.device)) return { result: { missing } };
      const allowed = files_filtered(from.device) ? files_for(from.device) : null;
      for (const name of args.names) if ((!allowed || allowed.has(name)) && !(await store.has(name))) missing.push(name);
      return { result: { missing } };
    },

    // A file the caller may not have is answered as one this device does not hold.
    file_get: async (args: PeerCalls["file_get"]["args"], from) => {
      const store = options.files?.store;
      if (!store || !is_file_name(args.name)) throw new CallRefused("a file's name is the sha256 of its bytes");
      if (files_filtered(from.device) && !files_for(from.device).has(args.name)) return { result: { found: false } };
      const bytes = await store.read(args.name);
      return bytes ? { result: { found: true }, bytes } : { result: { found: false } };
    },

    link_request: async (args: PeerCalls["link_request"]["args"], from) => {
      const entry = args.entry;
      if (!entry || typeof entry.id !== "string" || entry.new_device?.device !== from.device || entry.new_device.public_key !== from.key) {
        throw new CallRefused("a link request names the device that sealed it");
      }
      if (find_peer(from.device)) throw new CallRefused("that device is in the group already");
      if (configured() && !trusts(from.device)) throw new CallRefused(not_declared_text);
      forget_expired_links();
      const waiting = [...board.values()].filter((each) => !each.cancelled);
      if (waiting.length >= most_link_requests || waiting.some((each) => each.new_device.device === from.device && each.id !== entry.id)) {
        throw new CallRefused("too many devices are waiting to be linked; try again in a few minutes");
      }
      const kept: LinkEntry = {
        id: entry.id, commitment: String(entry.commitment), contact: me, answers: {},
        new_device: { ...entry.new_device, name: String(entry.new_device.name).slice(0, 120), addresses: [], updated_at: 0, removed: false },
        expires_at: Math.min(Number(entry.expires_at) || 0, Date.now() + link_ms),
        ...(entry.configured === true ? { configured: true } : {}),
      };
      for (const [id, sent] of sent_invites) if (sent.to.device === from.device) sent_invites.delete(id);
      put_link(kept);
      // A host with a configuration answers and accepts a device it names at once, with no code to compare.
      if (configured()) {
        answer_link(kept.id);
        accept_link(kept.id);
      }
      return { result: { entry: board.get(kept.id) ?? kept } };
    },

    link_poll: async (args: PeerCalls["link_poll"]["args"], from) => {
      forget_expired_links();
      const entry = board.get(String(args.id));
      if (!entry) return { result: { entry: null } };
      if (entry.new_device.device !== from.device) throw new CallRefused("that link request belongs to another device");
      const next: LinkEntry = { ...entry };
      if (args.reveal && !entry.reveal && typeof args.reveal.to === "string" && typeof args.reveal.one_time === "string") next.reveal = { to: args.reveal.to, one_time: args.reveal.one_time };
      if (typeof args.new_proof === "string" && !entry.new_proof) next.new_proof = args.new_proof;
      if (args.cancelled === true) next.cancelled = true;
      if (JSON.stringify(next) !== JSON.stringify(entry)) put_link(next);
      return { result: { entry: board.get(entry.id) ?? null } };
    },

    // An invite grants nothing: it is kept to show, and the device invited may answer it by asking to link.
    invite: async (args: PeerCalls["invite"]["args"], from) => {
      const sender = args.from;
      if (typeof args.id !== "string" || sender?.device !== from.device || sender.public_key !== from.key || sender.app !== options.app) {
        throw new CallRefused("an invite names the device that sealed it");
      }
      forget_expired_invites();
      if (args.cancelled === true) {
        if (received_invites.get(args.id)?.from.device === from.device) received_invites.delete(args.id);
        if (sent_invites.get(args.id)?.to.device === from.device) sent_invites.delete(args.id);
        options.on_status?.(get_status());
        return { result: { kept: false } };
      }
      if (find_peer(from.device)) throw new CallRefused("that device is in the group already");
      if (configured() && !trusts(from.device)) throw new CallRefused(not_declared_text);
      if (active_peers().length > 0) throw new CallRefused(`${in_a_group_text}; remove them on it first to link it with another group`);
      const now = Date.now();
      const last = last_invited.get(from.device);
      if (last !== undefined && now - last < invite_gap_ms) throw new CallRefused("it was invited by this device a moment ago; try again in a minute");
      if (received_invites.size >= most_link_requests) throw new CallRefused("too many invites are waiting on it; try again in a few minutes");
      last_invited.set(from.device, now);
      for (const [id, each] of received_invites) if (each.from.device === from.device) received_invites.delete(id);
      const usable = (Array.isArray(sender.addresses) ? sender.addresses : []).filter((address): address is string => {
        try {
          return typeof address === "string" && Boolean(normalise_address(address));
        } catch {
          return false;
        }
      });
      const kind = kind_of(sender.kind);
      const record: PeerRecord = { device: from.device, public_key: from.key, name: String(sender.name).slice(0, 120), ...(kind ? { kind } : {}), addresses: usable, updated_at: 0, removed: false };
      received_invites.set(args.id, { id: args.id, from: record, expires_at: now + link_ms });
      options.on_status?.(get_status());
      // A host with a configuration links back at once, once this answer is on its way.
      if (configured()) setTimeout(() => void answer_invite(args.id, true).catch(() => {}), 0);
      return { result: { kept: true } };
    },

    permission_list: async (_args: PeerCalls["permission_list"]["args"], from) => {
      const opened = database();
      if (!has_permission_tables(opened) || !lists_above_none(read_holder(opened, from.device))) throw new CallRefused("this device does not list that one, so it does not show it its list");
      // Any device listed here is told which devices are listed; what each may do only with Devices at View, as the published row shows it.
      const sees_grants = check_permission(read_permission_list(opened), { holder: from.device, domain: "devices", level: "view", at: Date.now() }, engine.permission_scopes ?? base_permission_scopes) === "allowed";
      return { result: { holders: introduced_list(opened, sees_grants), follows: followed_devices(opened) } };
    },

    file_put: async (args: PeerCalls["file_put"]["args"], from, bytes) => {
      const store = options.files?.store;
      if (!store || !is_file_name(args.name)) throw new CallRefused("a file's name is the sha256 of its bytes");
      if (!takes_files_from(from.device)) throw new CallRefused("this device takes no files from that one");
      if ((await hash_bytes(bytes)) !== args.name) throw new CallRefused("the bytes do not match the name");
      if (!(await store.has(args.name))) await store.write(args.name, bytes);
      return { result: { kept: true } };
    },
  };

  function forget_old_nonces(now: number): void {
    for (const [nonce, expires_at] of seen_nonces) if (expires_at < now) seen_nonces.delete(nonce);
  }

  // Why a call made at that time under that nonce is not taken: too old, ahead of this clock, or answered before; null for one taken now.
  function stale_call(nonce: string, at: number): string | null {
    const now = Date.now();
    if (!(Math.abs(now - at) <= clock_skew_ms)) return "the call was meant for another device or another time; check both devices' clocks";
    forget_old_nonces(now);
    if (seen_nonces.has(nonce)) return "the call was already answered";
    seen_nonces.set(nonce, now + 2 * clock_skew_ms);
    return null;
  }

  // Only a paired device's call is answered, or a pairing call from a device that sends its key; anything else is refused unopened.
  async function answer(request: PeerRequest): Promise<PeerReply> {
    const peer = find_peer(request.device);
    const key = peer?.public_key ?? request.key;
    if (!key || device_id_of(key) !== request.device) return { status: 403, body: "this device is not paired with that one" };

    const opened = open_sealed(request.body, key, identity.secret_key);
    const call_body = opened?.json as PeerCallBody | undefined;
    if (!opened || !call_body || !(call_body.call in handlers)) return { status: 400, body: "the call was not sealed for this device" };
    const stale = stale_call(opened.nonce, call_body.to === me ? Number(call_body.at) : NaN);
    if (stale !== null) return { status: 400, body: stale };
    if (!peer && !unpaired_calls.has(call_body.call)) return { status: 403, body: "this device is not paired with that one" };

    let reply: PeerAnswerBody;
    let bytes: Uint8Array | undefined;
    try {
      const handled = await handlers[call_body.call](call_body.args as never, { device: request.device, key }, opened.bytes);
      reply = { reply_to: opened.nonce, result: handled.result };
      bytes = handled.bytes;
    } catch (error) {
      if (!(error instanceof CallRefused)) throw error;
      reply = { reply_to: opened.nonce, error: error.message };
    }
    return { status: 200, body: seal(reply, bytes, key, identity.secret_key).body };
  }

  // ── Background ───────────────────────────────────────────────────────────

  // Holds a waiting call open on the device, so its changes come over as soon as it has them.
  async function keep_waiting_on(device: string, waiting: AbortController): Promise<void> {
    while (!waiting.signal.aborted) {
      const peer = find_peer(device);
      if (!peer || addresses_of(peer).length === 0) return;
      try {
        const known = engine.read_peer(database(), device);
        const cursor = { generation: known.generation, seq: known.received_seq };
        const { result } = await call(peer, "wait", { cursor, wait_ms }, { timeout_ms: wait_ms + call_timeout_ms, signal: waiting.signal });
        if (result.changed) await sync_with(device);
      } catch (error) {
        if (waiting.signal.aborted) return;
        record_failure(device, error);
        await sleep(retry_after_failure_ms, waiting.signal);
      }
    }
  }

  // Starts waiting on each paired device that can be reached, and stops for removed ones.
  function refresh_links(): void {
    for (const device of new Set(open_streams.values())) if (!find_peer(device)) end_streams("The devices are no longer linked.", device);
    if (!running) return;
    const reachable = new Set(active_peers().filter((peer) => addresses_of(peer).length > 0).map((peer) => peer.device));
    for (const [device, link] of links) {
      if (!reachable.has(device) && link.waiting) {
        link.waiting.abort();
        link.waiting = null;
      }
    }
    for (const device of reachable) {
      const link = link_of(device);
      if (link.waiting) continue;
      link.waiting = new AbortController();
      void keep_waiting_on(device, link.waiting);
    }
    options.on_status?.(get_status());
  }

  function forget_ended_requests(): void {
    const opened = database();
    if (has_command_tables(opened)) forget_ended(opened);
  }

  function check_local_changes(): void {
    const opened = database();
    for (const peer of active_peers()) if (engine.has_unsent_changes(opened, peer.device)) sync_soon(peer.device);
  }

  // Starts syncing with every paired device and brings in what changed while the app was closed.
  function start(): void {
    if (running) return;
    running = true;
    my_record();
    // Devices linked before lists existed may still do everything, as they could then; one met later through others gets nothing.
    adopt_linked_devices(database(), active_peers().map((peer) => peer.device));
    timers.push(setInterval(check_local_changes, local_check_ms), setInterval(() => (forget_ended_requests(), void sync_now()), full_sync_ms));
    refresh_links();
    void sync_now();
    void run_requests();
  }

  function stop(): void {
    running = false;
    end_streams("The app closed on the other device.");
    for (const timer of timers) clearInterval(timer);
    timers = [];
    for (const link of links.values()) {
      link.waiting?.abort();
      link.waiting = null;
    }
  }

  const list_found_servers = (): FoundServer[] => options.found_servers?.() ?? [];

  return { device: me, start, stop, sync_now, ask_device, get_request: read_request_view, open_stream, answer_stream, run_requests, get_status, create_pairing_code, pair_device, remove_device, sign_in_to_server, start_server_sign_in, cancel_server_sign_in, sign_out_of_server, list_found_servers, start_linking, answer_link, accept_link, cancel_link, list_found_devices, rename_device, invite_device, answer_invite, set_device_addresses, set_announce_on_network, hello, found_address, found_peer, lost_peer, answer, is_known: (device: string): boolean => find_peer(device) !== undefined };
}

// The calls a device answers for its page, under the names every app's bridge uses.
export function sync_device_methods(peer: SyncPeer): SyncDeviceMethods {
  return {
    get_sync_status: peer.get_status,
    create_pairing_code: peer.create_pairing_code,
    pair_device: peer.pair_device,
    remove_device: peer.remove_device,
    sync_now: peer.sync_now,
    sign_in_to_server: peer.sign_in_to_server,
    start_server_sign_in: peer.start_server_sign_in,
    cancel_server_sign_in: peer.cancel_server_sign_in,
    sign_out_of_server: peer.sign_out_of_server,
    list_found_servers: peer.list_found_servers,
    start_linking: peer.start_linking,
    answer_link: peer.answer_link,
    accept_link: peer.accept_link,
    cancel_link: peer.cancel_link,
    list_found_devices: peer.list_found_devices,
    rename_device: peer.rename_device,
    invite_device: peer.invite_device,
    answer_invite: peer.answer_invite,
    set_device_addresses: peer.set_device_addresses,
    set_announce_on_network: peer.set_announce_on_network,
    ask_device: peer.ask_device,
    get_request: peer.get_request,
    ...page_streams(peer.open_stream),
  };
}
