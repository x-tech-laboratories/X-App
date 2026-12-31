// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import type { CertificateClient } from "../src/certificate_protocol.ts";
import { device_link, type PeerListening, type PeerListeningClient, type PeerStatus, type SyncDeviceClient, type SyncStatus } from "../src/sync_protocol.ts";
import { SyncCertificatePrompt } from "../src/web/react/certificates.tsx";
import { close_all_dialogs, Dialogs } from "../src/web/react/dialog.tsx";
import { ContextMenus } from "../src/web/react/menus.tsx";
import { follow_link, PeerListeningSettings, phone_addresses, reached_detail, reached_text, SyncButton, SyncSettings, synced_ago } from "../src/web/react/sync_settings.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";

afterEach(() => {
  cleanup();
  close_all_dialogs();
});

const off: SyncStatus = { state: "off", device: "ABCDEFGHIJKLMNOP", name: "Laptop", addresses: [], peers: [], last_synced_at: "", pending_changes: 0, error: "" };
const desktop: PeerStatus = { device: "QRSTUVWXYZ234567", name: "Desktop", kind: "computer", addresses: ["/ip4/192.168.1.5/tcp/23928/p2p/12D3KooWDesk"], state: "idle", last_synced_at: "", error: "" };

function device_with(status: () => SyncStatus, overrides: Partial<SyncDeviceClient> = {}): SyncDeviceClient {
  return {
    get_sync_status: async () => status(),
    create_pairing_code: async () => ({ code: "x-sync:abc", expires_at: "2026-11-28T12:00:00Z" }),
    pair_device: async () => status(),
    remove_device: async () => status(),
    sync_now: async () => status(),
    sign_in_to_server: async () => status(),
    sign_out_of_server: async () => status(),
    list_found_servers: async () => [],
    start_server_sign_in: async () => ({ address: "https://tasks.example.org", code: "K7QM-4XPD", link: "https://tasks.example.org/#/link-device?code=K7QM-4XPD", expires_at: "", error: "" }),
    cancel_server_sign_in: async () => status(),
    start_linking: async () => status(),
    answer_link: async () => status(),
    accept_link: async () => status(),
    cancel_link: async () => status(),
    list_found_devices: async () => [],
    rename_device: async () => status(),
    invite_device: async () => status(),
    answer_invite: async () => status(),
    set_device_addresses: async () => status(),
    set_announce_on_network: async () => status(),
    ask_device: async () => { throw new Error("asks nothing"); },
    get_request: async () => null,
    open_stream: async () => ({ end: { state: "unreachable", reason: "opens nothing" } }), send_to_stream: async () => {}, receive_from_stream: async () => ({ parts: [] }), close_stream: async () => {}, cancel_stream: async () => {},
    ...overrides,
  };
}

test("alone, it says the data is only on this device, names it with its device ID, and keeps the port under Advanced", async () => {
  render(<><SyncSettings device={device_with(() => off)} data_name="tasks" extra={<p>Let other devices connect</p>} /><Dialogs /></>);

  await screen.findByText("Only on this device");
  screen.getByText("Link another device to keep your tasks the same on both.");
  expect(screen.queryByRole("button", { name: "Sync now" })).toBeNull();
  screen.getByText("Laptop");
  screen.getByText("Device ID ABCDEFGH-IJKLMNOP.");
  screen.getByText("No other devices yet.");
  const advanced = screen.getByText("Advanced").closest("details")!;
  expect(advanced.open).toBe(false);
  expect(advanced.textContent).toContain("Let other devices connect");
  expect(advanced.textContent).toContain("Device ID");
  // Servers, sign-in and pairing codes are gone: a server is one more device, linked like any other.
  for (const gone of [/Server/, /Sign in/, /Pair/, /pairing code/]) expect(screen.queryByText(gone)).toBeNull();
  expect(screen.queryByPlaceholderText("x-sync:…")).toBeNull();
});

test("lists each linked device with its kind, how it is reached and its state, and syncs now", async () => {
  const minute_ago = new Date(Date.now() - 90_000).toISOString();
  const server: PeerStatus = { device: "SERVER234567ABCD", name: "Home server", kind: "always_on", addresses: ["/ip4/192.168.1.10/tcp/23928/p2p/12D3KooWServ"], state: "idle", last_synced_at: minute_ago, error: "" };
  const phone: PeerStatus = { device: "PHONE234567ABCDE", name: "Pixel 8", kind: "phone", addresses: ["/ip4/192.168.1.10/tcp/23928/p2p/12D3KooWServ/p2p-circuit/p2p/12D3KooWPhone"], state: "syncing", last_synced_at: "", error: "" };
  const laptop: PeerStatus = { ...desktop, device: "LAPTOP234567ABCD", name: "Old laptop", state: "offline", addresses: [], error: "cannot be reached" };
  let syncs = 0;
  const status: SyncStatus = { ...off, state: "idle", peers: [server, phone, laptop], last_synced_at: minute_ago, pending_changes: 2 };
  render(<><SyncSettings device={device_with(() => status, { sync_now: async () => (syncs++, status) })} /><Dialogs /></>);

  await screen.findByText("Home server");
  screen.getByText("Last synced a minute ago · 2 changes waiting");
  screen.getByText("Always on");
  screen.getByText("Phone");
  screen.getByText("Computer");
  screen.getByText("192.168.1.10:23928 · last synced a minute ago");
  screen.getByText("Through Home server · not synced yet");
  screen.getByText("Not synced yet · cannot be reached");
  expect(screen.getAllByText("Synced")).toHaveLength(2);
  screen.getByText("Syncing");
  screen.getByText("Offline");
  fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
  await waitFor(() => expect(syncs).toBe(1));
});

test("removes a device from its ⋯ menu, after asking", async () => {
  let status: SyncStatus = { ...off, state: "idle", peers: [desktop] };
  const removed: string[] = [];
  const device = device_with(() => status, { remove_device: async (id) => ((removed.push(id), status = { ...status, state: "off", peers: [] }), status) });
  render(<><SyncSettings device={device} /><Dialogs /><ContextMenus /></>);

  fireEvent.click(await screen.findByRole("button", { name: "More for Desktop" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
  await screen.findByText("Remove Desktop?");
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(removed).toEqual([desktop.device]));
  await screen.findByText("Only on this device");
});

test("renames this device", async () => {
  let status = off;
  const names: string[] = [];
  const device = device_with(() => status, { rename_device: async (name) => (names.push(name), (status = { ...status, name }), status) });
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
  const field = screen.getByLabelText("Name");
  expect((field as HTMLInputElement).value).toBe("Laptop");
  fireEvent.change(field, { target: { value: "Kitchen laptop" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Rename" }).at(-1)!);
  await screen.findByText("Kitchen laptop");
  expect(names).toEqual(["Kitchen laptop"]);
});

test("links a device found on this network with a click, or one typed by its device ID or address", async () => {
  const found = [
    { device: "SERVER234567ABCD", name: "Home server", kind: "always_on" as const, address: "/ip4/192.168.1.10/tcp/23928/p2p/12D3KooWServ" },
    { device: "QRSTUVWXYZ234567", name: "Desktop", kind: "computer" as const, address: "/ip4/192.168.1.5/tcp/23928/p2p/12D3KooWDesk" },
  ];
  const asked: string[] = [];
  const device = device_with(() => off, { list_found_devices: async () => found, start_linking: async (address) => (asked.push(address), off) });
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  await screen.findByText("Found on this network");
  screen.getByText("Always on · 192.168.1.10:23928");
  fireEvent.click(await screen.findByRole("button", { name: /Home server/ }));
  await waitFor(() => expect(asked).toEqual([found[0]!.address]));

  fireEvent.click(screen.getByRole("button", { name: "Link a device" }));
  await screen.findByText("Desktop");
  fireEvent.click(screen.getByText("Enter an address instead"));
  fireEvent.change(screen.getByLabelText("Address"), { target: { value: "qrstuvwx-yz234567" } });
  fireEvent.click(await screen.findByRole("button", { name: "Ask to link" }));
  await waitFor(() => expect(asked).toEqual([found[0]!.address, found[1]!.address]));

  fireEvent.click(screen.getByRole("button", { name: "Link a device" }));
  fireEvent.click(await screen.findByText("Enter an address instead"));
  fireEvent.change(screen.getByLabelText("Address"), { target: { value: "/ip4/10.0.0.2/tcp/23928/p2p/12D3KooWFar" } });
  fireEvent.click(await screen.findByRole("button", { name: "Ask to link" }));
  await waitFor(() => expect(asked.at(-1)).toBe("/ip4/10.0.0.2/tcp/23928/p2p/12D3KooWFar"));
});

test("on a device already in a group, Link a device invites a found device or a typed one", async () => {
  const found = [{ device: "PHONE234567ABCDE", name: "Pixel 8", kind: "phone" as const, address: "/ip4/192.168.1.23/tcp/23928/p2p/12D3KooWPixel" }];
  const invited: string[] = [];
  const linked: string[] = [];
  const device = device_with(() => ({ ...off, state: "idle", peers: [desktop] }), {
    list_found_devices: async () => found,
    invite_device: async (address) => (invited.push(address), { ...off, state: "idle", peers: [desktop] }),
    start_linking: async (address) => (linked.push(address), off),
  });
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  await screen.findByText("Pick the device to invite. It then asks to join your devices, and both show a code to compare.");
  // Each found device has its own Invite; the bottom one is for a typed address only.
  expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: /Pixel 8.*Invite/ }));
  await waitFor(() => expect(invited).toEqual([found[0]!.address]));

  fireEvent.click(screen.getByRole("button", { name: "Link a device" }));
  fireEvent.click(await screen.findByText("Enter an address instead"));
  fireEvent.change(screen.getByLabelText("Address"), { target: { value: "/ip4/10.0.0.2/tcp/23928/p2p/12D3KooWFar" } });
  fireEvent.click(await screen.findByRole("button", { name: "Invite" }));
  await waitFor(() => expect(invited.at(-1)).toBe("/ip4/10.0.0.2/tcp/23928/p2p/12D3KooWFar"));
  expect(linked).toEqual([]);
});

test("shows an invite received with Link and Ignore, Link following the link in the dialog, and draws no invite sent in the card", async () => {
  let status: SyncStatus = { ...off, invites: [{ id: "i1", role: "received", name: "Workstation", device: "WORKSTATION23456", kind: "computer", expires_at: "" }] };
  const answers: [string, boolean][] = [];
  const device = device_with(() => status, {
    answer_invite: async (id, accept) => (answers.push([id, accept]), (status = { ...off, invites: [], links: accept ? [{ id: "r1", role: "new", name: "Workstation", device: "WORKSTATION23456", state: "waiting", code: null, expires_at: "", error: "" }] : [] }), status),
  });
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);

  const row = await screen.findByText("Workstation asks you to link with it");
  screen.getByText("Link asks to join its devices, and both then show a code to compare. Only link if it is yours.");
  expect(row.compareDocumentPosition(screen.getByText("Devices")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  screen.getByRole("button", { name: "Ignore" });
  fireEvent.click(screen.getByRole("button", { name: "Link" }));
  await screen.findByText(/^Asking Workstation. Open Sync on Workstation/);
  expect(answers).toEqual([["i1", true]]);

  cleanup();
  close_all_dialogs();
  status = { ...off, state: "idle", peers: [desktop], invites: [{ id: "i2", role: "sent", name: "Pixel 8", device: "PHONE234567ABCDE", kind: "phone", expires_at: "" }] };
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);
  await screen.findByText("Desktop");
  expect(screen.queryByText(/Pixel 8/)).toBeNull();
});

test("links in one dialog: picks the device, waits, compares the codes, accepts, and ends on the device linked", async () => {
  const code = { emoji: ["🐶", "🐱", "🦁", "🐎", "🦄", "🐷", "🐘"], numbers: [1234, 5678, 9012] };
  const asking = { id: "r1", role: "new" as const, name: "Desktop", device: desktop.device, state: "waiting" as const, code: null, expires_at: "", error: "" };
  let status: SyncStatus = off;
  const calls: string[] = [];
  const device = device_with(() => status, {
    start_linking: async (address) => (calls.push(`ask ${address}`), (status = { ...off, links: [asking] }), status),
    accept_link: async (id, template) => (calls.push(`accept ${id} ${String(template)}`), (status = { ...status, links: [{ ...asking, state: "accepted", code }] }), status),
  });
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  fireEvent.click(await screen.findByText("Enter an address instead"));
  fireEvent.change(screen.getByLabelText("Address"), { target: { value: "192.168.1.5" } });
  fireEvent.click(await screen.findByRole("button", { name: "Ask to link" }));
  await screen.findByText(/^Asking Desktop. Open Sync on Desktop, or on any device linked to it, and press Compare codes. The request lasts 10 minutes.$/);
  // Nothing of the link is drawn in the card behind.
  expect(screen.queryByText("Compare with Desktop")).toBeNull();

  status = { ...off, links: [{ ...asking, state: "comparing", code }] };
  await screen.findByText("🐶 🐱 🦁 🐎 🦄 🐷 🐘", {}, { timeout: 3000 });
  screen.getByText("1234 5678 9012");
  screen.getByText("Compare with Desktop");
  screen.getByRole("button", { name: "They don't match" });
  fireEvent.click(screen.getByRole("button", { name: "They match" }));
  await screen.findByText("Waiting for Desktop to accept too.");
  expect(calls).toEqual(["ask 192.168.1.5", "accept r1 undefined"]);

  status = { ...off, state: "idle", peers: [{ ...desktop, name: "Desktop" }] };
  await screen.findByText("Linked.", {}, { timeout: 3000 });
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByText("Linked.")).toBeNull());
});

test("checks a host's device ID in place of a code when the host takes this device from its configuration", async () => {
  const code = { emoji: ["🐶", "🐱", "🦁", "🐎", "🦄", "🐷", "🐘"], numbers: [1234, 5678, 9012] };
  const host = "HOSTHOSTHOSTHOSTHOSTHOSTHOST2345";
  const asking = { id: "r2", role: "new" as const, name: "Host", device: host, state: "waiting" as const, code: null, expires_at: "", error: "" };
  let status: SyncStatus = off;
  const calls: string[] = [];
  const device = device_with(() => status, {
    start_linking: async () => ((status = { ...off, links: [asking] }), status),
    accept_link: async (id, template) => (calls.push(`accept ${id} ${String(template)}`), (status = { ...status, links: [{ ...asking, state: "accepted", code, configured: true }] }), status),
  });
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  fireEvent.click(await screen.findByText("Enter an address instead"));
  fireEvent.change(screen.getByLabelText("Address"), { target: { value: "192.168.1.9" } });
  fireEvent.click(await screen.findByRole("button", { name: "Ask to link" }));
  await screen.findByText(/^Asking Host/);
  status = { ...off, links: [{ ...asking, state: "comparing", code, configured: true }] };
  await screen.findByText("Check Host", {}, { timeout: 3000 });
  screen.getByText("HOSTHOST-HOSTHOST-HOSTHOST-HOST2345");
  expect(screen.queryByText("🐶 🐱 🦁 🐎 🦄 🐷 🐘")).toBeNull();
  // One copy button in the dialog beside this device's own under Advanced.
  expect(screen.getAllByRole("button", { name: "Copy device ID" })).toHaveLength(2);
  screen.getByRole("button", { name: "Not this device" });
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await screen.findByText("Waiting for Host to finish linking.");
  expect(calls).toEqual(["accept r2 undefined"]);
});

test("offers to check the device ID of a host asking to link from its configuration, in the card", async () => {
  const status: SyncStatus = { ...off, state: "idle", peers: [desktop], links: [{ id: "r3", role: "linked", name: "Host", device: "HOSTHOSTHOSTHOSTHOSTHOSTHOST2345", state: "waiting", code: null, expires_at: "", error: "", configured: true }] };
  render(<><SyncSettings device={device_with(() => status)} /><Dialogs /></>);
  await screen.findByText("Host wants to link");
  screen.getByText("It takes this device from its configuration. Only accept if it is yours.");
  screen.getByRole("button", { name: "Check device ID" });
  expect(screen.queryByRole("button", { name: "Compare codes" })).toBeNull();
});

test("says in the dialog when the codes don't match, the request ran out or failed, and starts again", async () => {
  const asking = { id: "r1", role: "new" as const, name: "Desktop", device: desktop.device, state: "waiting" as const, code: null, expires_at: "", error: "" };
  let status: SyncStatus = off;
  const cancelled: string[] = [];
  const device = device_with(() => status, {
    start_linking: async () => ((status = { ...off, links: [asking] }), status),
    cancel_link: async (id) => (cancelled.push(id), (status = off), status),
  });
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  fireEvent.click(await screen.findByText("Enter an address instead"));
  fireEvent.change(screen.getByLabelText("Address"), { target: { value: "192.168.1.5" } });
  fireEvent.click(await screen.findByRole("button", { name: "Ask to link" }));
  await screen.findByText(/^Asking Desktop/);
  status = { ...off, links: [{ ...asking, state: "failed", error: "nobody answered in time; start again" }] };
  await screen.findByText("Linking failed. nobody answered in time; start again", {}, { timeout: 3000 });
  fireEvent.click(screen.getByRole("button", { name: "Start again" }));
  await screen.findByText("Found on this network");

  expect(follow_link({ kind: "link", id: "r1", device: desktop.device, name: "Desktop" }, [], off)).toEqual({ failed: "The link was cancelled on the other device, or it ran out after 10 minutes." });
  expect(follow_link({ kind: "invite", id: "i1", device: "PHONE234567ABCDE", name: "Pixel 8" }, [], off)).toEqual({ failed: "Pixel 8 didn't answer the invite, or it ran out." });
  const came_back: SyncStatus = { ...off, links: [{ id: "r9", role: "linked", name: "Pixel 8", device: "PHONE234567ABCDE", state: "waiting", code: null, expires_at: "", error: "" }] };
  expect(follow_link({ kind: "invite", id: "i1", device: "PHONE234567ABCDE", name: "Pixel 8" }, [], came_back)).toEqual({ tracked: { kind: "link", id: "r9", device: "PHONE234567ABCDE", name: "Pixel 8" }, answer: "r9" });
  // Two devices of the same name: the request answered and the device linked are the ones with the invited device's id.
  const twin = { id: "r8", role: "linked" as const, name: "Pixel 8", device: "OTHERPIXEL234567", state: "waiting" as const, code: null, expires_at: "", error: "" };
  const both: SyncStatus = { ...off, links: [twin, { ...twin, id: "r9", device: "PHONE234567ABCDE" }] };
  expect(follow_link({ kind: "invite", id: "i1", device: "PHONE234567ABCDE", name: "Pixel 8" }, [], both)).toMatchObject({ answer: "r9" });
  const twins: PeerStatus[] = [{ ...desktop, device: "OTHERPIXEL234567", name: "Pixel 8" }, { ...desktop, device: "PHONE234567ABCDE", name: "Pixel 8" }];
  expect(follow_link({ kind: "invite", id: "i1", device: "PHONE234567ABCDE", name: "Pixel 8" }, [], { ...off, peers: twins })).toEqual({ linked: { device: "PHONE234567ABCDE", name: "Pixel 8" } });
  expect(follow_link({ kind: "link", id: "r1", device: "PHONE234567ABCDE", name: "Pixel 8" }, ["OTHERPIXEL234567"], { ...off, peers: twins.slice(0, 1) })).toMatchObject({ failed: expect.any(String) });
  expect(cancelled).toEqual([]);
});

test("shows a device that wants to link above the device list, and compares codes or declines", async () => {
  const status: SyncStatus = { ...off, state: "idle", peers: [desktop], links: [{ id: "r2", role: "linked", name: "Phone", device: "PHONE234567ABCDE", state: "waiting", code: null, expires_at: "", error: "" }] };
  const answered: string[] = [];
  const cancelled: string[] = [];
  const device = device_with(() => status, { answer_link: async (id) => (answered.push(id), status), cancel_link: async (id) => (cancelled.push(id), status) });
  render(<><SyncSettings device={device} /><Dialogs /></>);

  const request = await screen.findByText("Phone wants to link");
  screen.getByText("It asked to join your devices. Only accept if it is yours.");
  expect(request.compareDocumentPosition(screen.getByText("Devices")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Compare codes" }));
  await waitFor(() => expect(answered).toEqual(["r2"]));
  await screen.findByText("Getting the code to compare with Phone…");
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  await waitFor(() => expect(cancelled).toEqual(["r2"]));
});

test("draws nothing in the card of a link this device asked for, which only the link dialog follows", async () => {
  const current: SyncStatus = { ...off, links: [{ id: "l1", role: "new", name: "Desktop", device: desktop.device, state: "comparing", code: { emoji: ["🐼"], numbers: [1234, 5678, 9012] }, expires_at: "", error: "" }] };
  render(<SyncSettings device={device_with(() => current)} />);
  await screen.findByText("Laptop");
  expect(screen.queryByText(/Desktop/)).toBeNull();
  expect(screen.queryByRole("button", { name: "They match" })).toBeNull();
});

test("says when a device last synced, and how it is reached", () => {
  const now = new Date(2026, 11, 14, 12, 0);
  expect(synced_ago("", now)).toBe("never");
  expect(synced_ago(new Date(2026, 11, 14, 11, 59, 30).toISOString(), now)).toBe("just now");
  expect(synced_ago(new Date(2026, 11, 14, 11, 55).toISOString(), now)).toBe("5 minutes ago");
  expect(synced_ago(new Date(2026, 11, 14, 9, 5).toISOString(), now)).toMatch(/^today at /);
  expect(synced_ago(new Date(2026, 11, 13, 18, 20).toISOString(), now)).toMatch(/^yesterday at /);
  const relay = { name: "Home server", addresses: ["/ip4/192.168.1.10/tcp/23928/p2p/12D3KooWServ"] };
  expect(reached_text(relay, [relay])).toBe("192.168.1.10:23928");
  expect(reached_text({ addresses: ["/ip4/192.168.1.10/tcp/23928/p2p/12D3KooWServ/p2p-circuit/p2p/12D3KooWPhone"] }, [relay])).toBe("Through Home server");
  expect(reached_text({ addresses: ["/ip4/10.0.0.1/tcp/1/p2p/12D3KooWElse/p2p-circuit/p2p/12D3KooWPhone"] }, [relay])).toBe("Through another device");
  expect(reached_text({ addresses: [] }, [relay])).toBe("");
});


test("offers to trust a paired device's self-signed https certificate when syncing with it fails", async () => {
  let trusted = false;
  let syncs = 0;
  const server: PeerStatus = { ...desktop, name: "Server", addresses: ["https://nas.lan/api/"], state: "failed", error: "self-signed certificate" };
  const device = device_with(() => ({ ...off, state: "failed", peers: [server] }), { sync_now: async () => (syncs++, off) });
  const leaf = { subject: "CN=nas.lan", issuer: "CN=nas.lan", alt_names: [], valid_from: "2026-01-01T00:00:00Z", valid_to: "2027-01-01T00:00:00Z", fingerprint: "AB:CD", serial_number: "01", pem: "" };
  const certificates: CertificateClient = {
    check_certificate: async () => ({ origin: "https://nas.lan", host: "nas.lan", problems: ["self_signed"], reason: "DEPTH_ZERO_SELF_SIGNED_CERT", chain: [leaf], trusted }),
    trust_certificate: async () => ((trusted = true), []),
    list_trusted_certificates: async () => [],
    forget_certificate: async () => [],
  };
  render(<><SyncCertificatePrompt device={device} certificates={certificates} /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Trust this certificate" }));
  await waitFor(() => expect(syncs).toBe(1));
});

test("the sidebar button says sync is not set up while off and opens the settings, shows what is waiting, syncs on a click and opens the settings when sync fails", async () => {
  let status: SyncStatus = off;
  let syncs = 0;
  let opened = 0;
  const device = device_with(() => status, { sync_now: async () => ((syncs++, status = { ...status, pending_changes: 0 }), status) });
  let listener = () => {};
  render(<SyncButton device={device} subscribe={(next) => ((listener = next), () => {})} on_open_settings={() => opened++} />);
  fireEvent.click(await screen.findByRole("button", { name: /Sync not set up/ }));
  expect(opened).toBe(1);
  expect(syncs).toBe(0);

  status = { ...off, state: "idle", peers: [desktop], pending_changes: 3 };
  listener();
  fireEvent.click(await screen.findByRole("button", { name: /Synced/ }));
  expect(screen.getByText("3 pending")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("3 pending")).toBeNull());
  expect(syncs).toBe(1);

  status = { ...status, state: "failed", error: "not paired" };
  listener();
  fireEvent.click(await screen.findByRole("button", { name: /Sync failed/ }));
  expect(opened).toBe(2);
  expect(syncs).toBe(1);
});

test("turns letting other devices connect on, shows where they reach it, moves the port, and says why a port would not open", async () => {
  let state: PeerListening = { on: false, port: 23928, addresses: [], peer_id: "", error: "" };
  const calls: [boolean, number | undefined][] = [];
  const listening: PeerListeningClient = {
    get_peer_listening: async () => state,
    set_peer_listening: async (on, port) => {
      calls.push([on, port]);
      state = port === 80 ? { on, port, addresses: [], peer_id: "12D3KooWTest", error: "permission denied" } : { on, port: port ?? 23928, addresses: on ? [`/ip4/192.168.1.5/tcp/${port}/p2p/12D3KooWTest`] : [], peer_id: "12D3KooWTest", error: "" };
      return state;
    },
  };
  render(<><PeerListeningSettings listening={listening} /><Toasts /></>);

  fireEvent.click(await screen.findByRole("switch", { name: "Let other devices connect" }));
  await waitFor(() => expect(state.on).toBe(true));
  // The libp2p peer ID and multiaddrs stay inside; the Sync section lists this device's addresses as IP and port.
  screen.getByText("Lets your other devices reach this one directly, so they sync without a server between them. Its addresses are below.");
  expect(document.body.textContent).not.toMatch(/12D3KooW|\/ip4\/|network ID/);
  screen.getByText("Other devices connect on TCP and UDP 23928; a firewall on this computer must let both in. Pick a port from 10000 to 32767.");
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "80" } });
  fireEvent.blur(screen.getByRole("spinbutton"));
  await waitFor(() => screen.getByText("Other devices cannot connect: permission denied"));
  expect(calls).toEqual([[true, 23928], [true, 80]]);
});

test("shows a port the system set without letting it be changed", async () => {
  const listening = { get_peer_listening: async () => ({ on: true, port: 23928, port_fixed: true, addresses: [], peer_id: "", error: "" }), set_peer_listening: async () => ({ on: true, port: 23928, port_fixed: true, addresses: [], peer_id: "", error: "" }) };
  render(<PeerListeningSettings listening={listening} />);

  await screen.findByText("Other devices connect on TCP and UDP 23928. Set by the system, such as this computer's NixOS configuration, which also opens it in the firewall.");
  expect((screen.getByRole("spinbutton") as HTMLInputElement).disabled).toBe(true);
});

test("says which of a device's addresses reached it, or that none did", () => {
  const server: PeerStatus = { ...desktop, name: "Home server", address_list: ["192.168.1.10", "home.example.org"], reached: { address: "/ip4/192.168.1.10/tcp/23928/p2p/12D3KooWServ", rank: 0 } };
  expect(reached_detail(server, [server])).toBe("192.168.1.10:23928 · 1st address");
  expect(reached_detail({ ...server, reached: { address: "/dns/home.example.org/tcp/23928/p2p/12D3KooWServ", rank: 1 } }, [server])).toBe("home.example.org:23928 · 2nd address");
  expect(reached_detail({ ...server, address_list: [], reached: { address: "/ip4/192.168.1.23/tcp/23928/p2p/12D3KooWServ", rank: null } }, [server])).toBe("192.168.1.23:23928 · found automatically");
  expect(reached_detail({ ...server, state: "offline" }, [server])).toBe("Couldn't reach any of its 2 addresses");
});

test("edits a device's addresses from its ⋯ menu: adds, refuses a bad one, reorders, removes and turns finding it off", async () => {
  const server: PeerStatus = { ...desktop, name: "Home server", kind: "always_on", address_list: ["192.168.1.10"], find_automatically: true, reached: { address: "/ip4/192.168.1.10/tcp/23928/p2p/12D3KooWServ", rank: 0 } };
  const saved: [string, string[], boolean][] = [];
  const device = device_with(() => ({ ...off, state: "idle", peers: [server] }), { set_device_addresses: async (id, addresses, automatic) => (saved.push([id, addresses, automatic]), { ...off, state: "idle", peers: [server] }) });
  render(<><SyncSettings device={device} /><Dialogs /><ContextMenus /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "More for Home server" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit…" }));
  await screen.findByText("Addresses");
  screen.getByText("Reached last");
  screen.getByText("IP address, on this app's sync port");
  const field = screen.getByLabelText("Add an address");
  fireEvent.change(field, { target: { value: "192.168.1.300" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  screen.getByText("192.168.1.300 isn't an IP address: each of its four numbers goes up to 255.");
  fireEvent.change(field, { target: { value: "home.example.org:23928" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  screen.getByText("Name and port");
  fireEvent.click(screen.getAllByRole("button", { name: "Move up" })[1]!);
  fireEvent.click(screen.getByRole("button", { name: "Remove 192.168.1.10" }));
  fireEvent.click(screen.getByRole("switch", { name: "Also find it automatically" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved).toEqual([[desktop.device, ["home.example.org:23928"], false]]));
});

// ── Plain addresses ──────────────────────────────────────────────────────────

const desk_tcp = "/ip4/192.168.1.5/tcp/23928/p2p/12D3KooWDesk";
const desk_webrtc = "/ip4/192.168.1.5/udp/23928/webrtc-direct/certhash/uEiHash/p2p/12D3KooWDesk";
const desk_webrtc6 = "/ip6/fd00::5/udp/23928/webrtc-direct/certhash/uEiHash/p2p/12D3KooWDesk";

// No multiaddr, peer ID or "network ID" anywhere in the page, its text or its attributes.
function expect_no_multiaddrs(): void {
  const html = document.body.innerHTML;
  for (const inside of ["/p2p/", "/ip4/", "/ip6/", "/dns/", "12D3KooW", "certhash", "network ID", "libp2p"]) expect(html).not.toContain(inside);
}

test("links a device at a typed IP address or name, with an optional port, and says what is wrong with one in plain words", async () => {
  const asked: string[] = [];
  const device = device_with(() => off, { start_linking: async (address) => (asked.push(address), off) });
  render(<><SyncSettings device={device} /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  fireEvent.click(await screen.findByText("Enter an address instead"));
  const field = screen.getByLabelText("Address");
  expect(field.getAttribute("placeholder")).toBe("192.168.1.5 or host.example.org:23928");
  screen.getByText("The other device's IP address or name. Add the port after a colon if it isn't this app's sync port.");
  expect_no_multiaddrs();

  fireEvent.change(field, { target: { value: "192.168.1.300" } });
  fireEvent.click(await screen.findByRole("button", { name: "Ask to link" }));
  expect(screen.getByRole("alert").textContent).toBe("192.168.1.300 isn't an IP address: each of its four numbers goes up to 255.");
  fireEvent.change(field, { target: { value: "host.example.org:port" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Ask to link" }));
  screen.getByText(/host.example.org:port has no usable port/);
  expect(asked).toEqual([]);

  fireEvent.change(field, { target: { value: "host.example.org:23929" } });
  fireEvent.click(await screen.findByRole("button", { name: "Ask to link" }));
  await waitFor(() => expect(asked).toEqual(["host.example.org:23929"]));
});

test("says in the dialog, in plain words, why linking at a typed address failed", async () => {
  const device = device_with(() => off, { start_linking: async () => Promise.reject(new Error(`nothing answers at ${desk_tcp}: connection refused`)) });
  render(<><SyncSettings device={device} /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  fireEvent.click(await screen.findByText("Enter an address instead"));
  fireEvent.change(screen.getByLabelText("Address"), { target: { value: "192.168.1.5" } });
  fireEvent.click(await screen.findByRole("button", { name: "Ask to link" }));

  expect((await screen.findByRole("alert")).textContent).toBe("nothing answers at 192.168.1.5:23928: connection refused");
  expect_no_multiaddrs();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
});

test("a phone running the app's own daemon is told to type an address as a computer is, not to use a computer's code", async () => {
  const device = device_with(() => ({ ...off, kind: "phone", addresses: ["/ip4/192.168.1.23/tcp/23928/p2p/12D3KooWPixel"] }));
  render(<><SyncSettings device={device} link_scheme="x-test" /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  fireEvent.click(await screen.findByText("Enter an address instead"));
  expect(screen.queryByText(/Add the port after a colon/)).not.toBeNull();
  expect(screen.queryByText(/linked from its own code/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
});

test("on a phone, a typed IP address no found device has says to scan the computer's code", async () => {
  const phone_text = "A phone can't reach a computer by its address alone. On that computer, open Link a device and scan its code.";
  const device = device_with(() => ({ ...off, kind: "phone" }), { start_linking: async () => Promise.reject(new Error(phone_text)) });
  render(<><SyncSettings device={device} link_scheme="x-test" /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  expect(screen.queryByRole("button", { name: "Show a code for a phone" })).toBeNull();
  fireEvent.click(await screen.findByText("Enter an address instead"));
  fireEvent.change(screen.getByLabelText("Address"), { target: { value: "192.168.1.5" } });
  fireEvent.click(await screen.findByRole("button", { name: "Ask to link" }));

  expect((await screen.findByRole("alert")).textContent).toBe(phone_text);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
});

test("lists this device's addresses under Advanced as IP and port, each with Copy, and no network ID", async () => {
  const status: SyncStatus = { ...off, addresses: [desk_tcp, desk_webrtc, "/ip6/fd00::5/tcp/23928/p2p/12D3KooWDesk", desk_webrtc6, "/ip4/10.0.0.1/tcp/23928/p2p/12D3KooWRelay/p2p-circuit/p2p/12D3KooWDesk"] };
  render(<><SyncSettings device={device_with(() => status)} extra={<PeerListeningSettings listening={{ get_peer_listening: async () => ({ on: true, port: 23928, addresses: [desk_tcp], peer_id: "12D3KooWDesk", error: "" }), set_peer_listening: async () => ({ on: true, port: 23928, addresses: [], peer_id: "", error: "" }) }} />} /><Dialogs /></>);

  await screen.findByText("This device's addresses");
  await screen.findByText("Let other devices connect");
  screen.getByText("192.168.1.5:23928");
  screen.getByText("[fd00::5]:23928");
  expect(screen.getAllByRole("button", { name: /^Copy \S+:23928$/ }).map((button) => button.getAttribute("title"))).toEqual(["Copy 192.168.1.5:23928", "Copy [fd00::5]:23928"]);
  screen.getByRole("button", { name: "Copy device ID" });
  expect_no_multiaddrs();
});

test("never shows a multiaddr: device rows, errors, found devices, links and a device's addresses", async () => {
  const far = `/ip4/10.0.0.9/tcp/23928/p2p/12D3KooWFar`;
  const server: PeerStatus = { device: "SERVER234567ABCD", name: "Home server", kind: "always_on", addresses: [desk_tcp, desk_webrtc], state: "failed", last_synced_at: "", error: `cannot be reached: nothing answers at ${desk_webrtc}`, address_list: [far, "192.168.1.5"], find_automatically: true, reached: { address: desk_tcp, rank: 1 } };
  const phone: PeerStatus = { device: "PHONE234567ABCDE", name: "Pixel 8", kind: "phone", addresses: [`${desk_tcp}/p2p-circuit/p2p/12D3KooWPixel`], state: "idle", last_synced_at: "", error: "" };
  const status: SyncStatus = {
    ...off, state: "failed", error: `Home server cannot be reached: nothing answers at ${far}`, addresses: [desk_tcp, desk_webrtc], peers: [server, phone],
    links: [{ id: "r1", role: "new", name: "Desktop", device: desktop.device, state: "failed", code: null, expires_at: "", error: `nothing answers at ${far}` }],
  };
  const found = [{ device: "QRSTUVWXYZ234567", name: "Laptop", kind: "computer" as const, address: "/ip4/192.168.1.7/tcp/23928/p2p/12D3KooWLap" }];
  render(<><SyncSettings device={device_with(() => status, { list_found_devices: async () => found })} link_scheme="x-test" /><Dialogs /><ContextMenus /><Toasts /></>);

  await screen.findByText("Home server");
  screen.getByText("Through Home server · not synced yet");
  screen.getByText(/nothing answers at 192.168.1.5:23928/);
  // A failed link is said in the link dialog, never in the card.
  expect(follow_link({ kind: "link", id: "r1", device: desktop.device, name: "Desktop" }, [], status)).toEqual({ failed: "Linking failed. nothing answers at 10.0.0.9:23928" });
  expect_no_multiaddrs();

  fireEvent.click(screen.getByRole("button", { name: "More for Home server" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit…" }));
  await screen.findByText("Addresses");
  expect(document.querySelector("dialog")!.textContent).toContain("10.0.0.9:23928");
  screen.getByRole("button", { name: "Remove 10.0.0.9:23928" });
  expect_no_multiaddrs();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  fireEvent.click(screen.getByRole("button", { name: "Link a device" }));
  await screen.findByText("Computer · 192.168.1.7:23928");
  fireEvent.click(screen.getByText("Enter an address instead"));
  expect_no_multiaddrs();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
});

test("shows a computer's code for a phone: a link in the app's scheme holding its WebRTC-Direct addresses, drawn as a QR code", async () => {
  const status: SyncStatus = { ...off, kind: "computer", addresses: [desk_tcp, desk_webrtc, desk_webrtc6] };
  render(<><SyncSettings device={device_with(() => status)} link_scheme="x-test" /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  screen.getByText("Linking a phone?");
  fireEvent.click(screen.getByRole("button", { name: "Show a code for a phone" }));

  await screen.findByText("Scan with your phone");
  expect(screen.queryByText("Link a device", { selector: "h2" })).toBeNull();
  const code = screen.getByRole("img", { name: "Code to link a phone" });
  await waitFor(() => expect(code.querySelector("svg path")).not.toBeNull());
  expect(code.querySelector("svg")!.getAttribute("width")).toBe("100%");
  screen.getByText("The phone must be on the same network, at 192.168.1.5:23928 or [fd00::5]:23928.");
  expect_no_multiaddrs();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByText("Scan with your phone")).toBeNull());
});

test("the code for a phone holds only the addresses a phone can dial, IPv4 first", () => {
  expect(phone_addresses([desk_tcp, desk_webrtc6, desk_webrtc, `${desk_tcp}/p2p-circuit/p2p/12D3KooWPixel`])).toEqual([desk_webrtc, desk_webrtc6]);
  expect(device_link("x-test", phone_addresses([desk_webrtc]))).toBe(`x-test://link?a=${encodeURIComponent(desk_webrtc)}`);
});

test("a server that stays quiet on the network says how to link instead of looking for devices", async () => {
  render(<><SyncSettings device={device_with(() => ({ ...off, kind: "always_on", quiet: true }))} /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));

  await screen.findByText(/set to stay quiet on the network.*Enter the other device's address below/);
  expect(screen.queryByText(/Looking for devices/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
});

test("a server that stays quiet on the network shows finding a device automatically as off, and saves without changing it", async () => {
  const status: SyncStatus = { ...off, state: "idle", kind: "always_on", quiet: true, peers: [{ ...desktop, address_list: ["192.168.1.5"], find_automatically: true }] };
  const saved: unknown[] = [];
  const device = device_with(() => status, { set_device_addresses: async (id, addresses, automatic) => (saved.push([id, addresses, automatic]), status) });
  render(<><SyncSettings device={device} /><Dialogs /><ContextMenus /></>);

  fireEvent.click(await screen.findByRole("button", { name: "More for Desktop" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit…" }));
  const automatic = await screen.findByRole("switch", { name: "Also find it automatically" });
  screen.getByText(/^Off, as this server is set to stay quiet on the network\./);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect(automatic.getAttribute("aria-checked")).toBe("false");
  expect((automatic as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(saved).toEqual([[desktop.device, ["192.168.1.5"], true]]));
});

test("says to let other devices connect when a computer has no address a phone could use", async () => {
  render(<><SyncSettings device={device_with(() => ({ ...off, kind: "computer" }))} link_scheme="x-test" /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  fireEvent.click(screen.getByRole("button", { name: "Show a code for a phone" }));

  await screen.findByText("A phone can't reach this computer yet. Turn on Let other devices connect under Advanced, then show the code again.");
  expect(screen.queryByRole("img", { name: "Code to link a phone" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
});

test("offers no code for a phone where the app gave no link scheme, and looks for devices", async () => {
  render(<><SyncSettings device={device_with(() => off)} /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  await screen.findByText("Found on this network");
  screen.getByText(/^Looking for devices…/);
  expect(screen.queryByRole("button", { name: "Show a code for a phone" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
});

// ── Finding devices on this network ──────────────────────────────────────────

const find_devices = { name: "Find devices on this network", hidden: true };

test("offers no switch for finding devices where the host decides, such as a server", async () => {
  render(<><SyncSettings device={device_with(() => ({ ...off, kind: "always_on", quiet: true }))} /><Dialogs /></>);

  await screen.findByText("Only on this device");
  expect(screen.queryByRole("switch", find_devices)).toBeNull();
});

test("turns finding devices on this network off and on again", async () => {
  let status: SyncStatus = { ...off, kind: "computer", quiet_can_change: true };
  const chosen: boolean[] = [];
  const set_announce_on_network = async (on: boolean) => {
    chosen.push(on);
    const { quiet: _quiet, ...others } = status;
    return (status = on ? others : { ...others, quiet: true });
  };
  render(<><SyncSettings device={device_with(() => status, { set_announce_on_network })} /><Dialogs /></>);

  const find_switch = await screen.findByRole("switch", find_devices);
  expect(find_switch.closest("details")!.querySelector("summary")!.textContent).toContain("Advanced");
  expect(find_switch.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(find_switch);
  await waitFor(() => expect(screen.getByRole("switch", find_devices).getAttribute("aria-checked")).toBe("false"));
  fireEvent.click(screen.getByRole("switch", find_devices));
  await waitFor(() => expect(screen.getByRole("switch", find_devices).getAttribute("aria-checked")).toBe("true"));
  expect(chosen).toEqual([false, true]);
});

test("says why finding devices could not be changed, and leaves the switch as it was", async () => {
  const device = device_with(() => ({ ...off, quiet_can_change: true }), { set_announce_on_network: async () => { throw new Error("The disk is full."); } });
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("switch", find_devices));
  await screen.findByText(/The disk is full\./);
  expect(screen.getByRole("switch", find_devices).getAttribute("aria-checked")).toBe("true");
});

const scan_code = "scan the code a computer or server shows";
const type_address = "enter the other device's IP address or name";
const this_code = "let a phone scan this computer's code";
const starts_again = "starts the app's background part again";

test.each([
  { on: "a computer", status: { kind: "computer" as const, addresses: [desk_tcp] }, says: [type_address, this_code, starts_again], leaves_out: [scan_code] },
  { on: "a phone with its own daemon", status: { kind: "phone" as const, addresses: [desk_tcp] }, says: [type_address], leaves_out: [scan_code, this_code, starts_again] },
  { on: "a phone's page", status: { kind: "phone" as const, addresses: [] }, says: [scan_code], leaves_out: [type_address, this_code, starts_again] },
])("says what to do instead of finding devices on $on", async ({ status, says, leaves_out }) => {
  render(<><SyncSettings device={device_with(() => ({ ...off, ...status, quiet_can_change: true }))} /><Dialogs /></>);

  const row = (await screen.findByText(/^Your devices find each other here by themselves\./)).textContent!;
  for (const text of [...says, "through a relay", "Edit…"]) expect(row).toContain(text);
  for (const text of leaves_out) expect(row).not.toContain(text);
});

test.each([
  { on: "a computer", status: { kind: "computer" as const, addresses: [desk_tcp] }, says: /^This app is set to stay quiet.*Enter the other device's address below, or this device's address on that device\.$/ },
  { on: "a phone's page", status: { kind: "phone" as const, addresses: [] }, says: /^This app is set to stay quiet.*Scan the code a computer or server shows under Link a device\.$/ },
])("kept quiet, $on says in the link dialog how to link", async ({ status, says }) => {
  render(<><SyncSettings device={device_with(() => ({ ...off, ...status, quiet: true, quiet_can_change: true }))} /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link a device" }));
  await screen.findByText(says);
  expect(screen.queryByText(/Looking for devices/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
});

test("kept quiet, a computer says it is this app that finds no device automatically", async () => {
  const status: SyncStatus = { ...off, state: "idle", kind: "computer", quiet: true, quiet_can_change: true, peers: [{ ...desktop, address_list: ["192.168.1.5"] }] };
  render(<><SyncSettings device={device_with(() => status)} /><Dialogs /><ContextMenus /></>);

  fireEvent.click(await screen.findByRole("button", { name: "More for Desktop" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit…" }));
  await screen.findByText(/^Off, as this app is set to stay quiet on the network\./);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
});
