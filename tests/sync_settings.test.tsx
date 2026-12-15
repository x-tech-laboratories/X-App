// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import type { CertificateClient } from "../src/certificate_protocol.ts";
import type { PeerListening, PeerListeningClient, PeerStatus, SyncDeviceClient, SyncStatus } from "../src/sync_protocol.ts";
import { SyncCertificatePrompt } from "../src/web/react/certificates.tsx";
import { Dialogs } from "../src/web/react/dialog.tsx";
import { PeerListeningSettings, SyncButton, SyncSettings } from "../src/web/react/sync_settings.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";

afterEach(cleanup);

const off: SyncStatus = { state: "off", device: "ABCDEFGHIJKLMNOP", name: "Laptop", addresses: [], peers: [], last_synced_at: "", pending_changes: 0, error: "" };
const desktop: PeerStatus = { device: "QRSTUVWXYZ234567", name: "Desktop", addresses: ["http://192.168.1.5:3920/"], state: "idle", last_synced_at: "", error: "" };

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
    ...overrides,
  };
}

test("pairs with the code another device shows, then lists that device", async () => {
  let status = off;
  const codes: string[] = [];
  const device = device_with(() => status, {
    pair_device: async (code) => {
      codes.push(code);
      status = { ...status, state: "idle", peers: [desktop] };
      return status;
    },
  });
  render(<><SyncSettings device={device} data_name="tasks" extra={<p>Let other devices connect</p>} /><Dialogs /></>);

  await waitFor(() => screen.getByText("This device: Laptop"));
  expect(screen.getByText("ABCDEFGH-IJKLMNOP · other devices cannot reach it; it reaches them")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show pairing code" })).toBeNull();
  expect(screen.getByText("Let other devices connect")).toBeTruthy();
  fireEvent.change(screen.getByPlaceholderText("x-sync:…"), { target: { value: "x-sync:from-desktop" } });
  fireEvent.click(screen.getByRole("button", { name: "Pair" }));

  await waitFor(() => screen.getByText("Desktop"));
  expect(codes).toEqual(["x-sync:from-desktop"]);
});

test("shows a pairing code when other devices can reach it, and says why pairing failed", async () => {
  const status = { ...off, addresses: ["http://192.168.1.9:3920/"] };
  const device = device_with(() => status, { pair_device: async () => { throw new Error("Error invoking remote method 'pair_device': Error: the pairing code was used already"); } });
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Show pairing code" }));
  await waitFor(() => screen.getByText(/x-sync:abc/));
  fireEvent.change(screen.getByPlaceholderText("x-sync:…"), { target: { value: "x-sync:old" } });
  fireEvent.click(screen.getByRole("button", { name: "Pair" }));
  await waitFor(() => screen.getByText("the pairing code was used already"));
});

test("asks before removing a paired device, and syncs now", async () => {
  let status: SyncStatus = { ...off, state: "idle", peers: [{ ...desktop, state: "offline", error: "cannot be reached" }], pending_changes: 2 };
  const removed: string[] = [];
  let syncs = 0;
  const device = device_with(() => status, {
    remove_device: async (id) => ((removed.push(id), status = { ...status, peers: [] }), status),
    sync_now: async () => (syncs++, status),
  });
  let listener = () => {};
  render(<><SyncSettings device={device} subscribe={(next) => ((listener = next), () => {})} /><Dialogs /></>);

  await waitFor(() => screen.getByText(/2 changes waiting/));
  expect(screen.getByText(/cannot be reached/)).toBeTruthy();
  listener();
  fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
  await waitFor(() => expect(syncs).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2));
  fireEvent.click(screen.getAllByRole("button", { name: "Remove" }).at(-1)!);
  await waitFor(() => expect(removed).toEqual([desktop.device]));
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
  await waitFor(() => screen.getByText("Paired devices reach this one at /ip4/192.168.1.5/tcp/23928/p2p/12D3KooWTest. Its device ID is 12D3KooWTest."));
  screen.getByText("Other devices connect on TCP and UDP 23928; a firewall on this computer must let both in. Pick a port from 10000 to 32767.");
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "80" } });
  fireEvent.blur(screen.getByRole("spinbutton"));
  await waitFor(() => screen.getByText("Other devices cannot connect: permission denied"));
  expect(calls).toEqual([[true, 23928], [true, 80]]);
});

test("asks to review and trust a desktop's self-signed certificate when pairing fails over it, then pairs again", async () => {
  let trusted = false;
  let tries = 0;
  const code = `x-sync:${btoa(JSON.stringify({ app: "x-test", addresses: ["https://192.168.1.5:3920/"] })).replace(/=+$/, "")}`;
  const device = device_with(() => off, {
    pair_device: async () => {
      tries += 1;
      if (!trusted) throw new Error("Desktop cannot be reached: fetch failed: self-signed certificate");
      return { ...off, state: "idle", peers: [desktop] };
    },
  });
  const leaf = { subject: "CN=x-test on this computer", issuer: "CN=x-test on this computer", alt_names: [], valid_from: "2026-01-01T00:00:00Z", valid_to: "2036-01-01T00:00:00Z", fingerprint: "AB:CD", serial_number: "01", pem: "" };
  const certificates: CertificateClient = {
    check_certificate: async () => ({ origin: "https://192.168.1.5:3920", host: "192.168.1.5", problems: ["self_signed"], reason: "DEPTH_ZERO_SELF_SIGNED_CERT", chain: [leaf], trusted }),
    trust_certificate: async () => ((trusted = true), []),
    list_trusted_certificates: async () => [],
    forget_certificate: async () => [],
  };
  render(<><SyncSettings device={device} certificates={certificates} /><Dialogs /><Toasts /></>);

  fireEvent.change(await screen.findByPlaceholderText("x-sync:…"), { target: { value: code } });
  fireEvent.click(screen.getByRole("button", { name: "Pair" }));
  expect(await screen.findByText("AB:CD")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Trust this certificate" }));
  await waitFor(() => expect(tries).toBe(2));
});

test("signs in to a server from a dialog, asking for the code when the server does, then signs out", async () => {
  let status = off;
  const tried: unknown[] = [];
  const device = device_with(() => status, {
    sign_in_to_server: async (address, credentials) => {
      tried.push([address, credentials]);
      if (!credentials.code) throw new Error("Error invoking remote method 'sign_in_to_server': Error: Enter the code from your authenticator app.");
      status = { ...status, state: "idle", peers: [{ ...desktop, name: "Tasks server" }], server: { address: "https://tasks.example.org", user: "alice", device: desktop.device } };
      return status;
    },
    sign_out_of_server: async () => ((status = off), status),
  });
  render(<><SyncSettings device={device} data_name="tasks" /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Sign in to a server" }));
  fireEvent.change(screen.getByLabelText("Server address"), { target: { value: "tasks.example.org" } });
  fireEvent.change(screen.getByLabelText("User name"), { target: { value: "alice" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  fireEvent.change(await screen.findByLabelText(/authenticator app/), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

  await waitFor(() => screen.getByText("Signed in to https://tasks.example.org as alice."));
  expect(screen.getByText(/^Server · /)).toBeTruthy();
  expect(tried).toEqual([["tasks.example.org", { name: "alice", password: "secret" }], ["tasks.example.org", { name: "alice", password: "secret", code: "123456" }]]);

  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Sign out" })).toHaveLength(2));
  fireEvent.click(screen.getAllByRole("button", { name: "Sign out" }).at(-1)!);
  await waitFor(() => screen.getByRole("button", { name: "Sign in to a server" }));
});

test("offers the servers found on this network in the sign-in dialog", async () => {
  const device = device_with(() => off, { list_found_servers: async () => [{ name: "X-Tasks server on nas", address: "https://tasks.example.org" }] });
  render(<><SyncSettings device={device} /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Sign in to a server" }));
  await waitFor(() => screen.getByText(/Found on this network: X-Tasks server on nas/));
  expect(document.querySelector("datalist option")?.getAttribute("value")).toBe("https://tasks.example.org");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
});

test("signs in on the server's page: opens it, waits with the code, and can be cancelled", async () => {
  let status = off;
  const opened: string[] = [];
  const sign_in = { address: "https://tasks.example.org", code: "K7QM-4XPD", link: "https://tasks.example.org/#/link-device?code=K7QM-4XPD", expires_at: "", error: "" };
  const device = device_with(() => status, {
    start_server_sign_in: async () => ((status = { ...status, server_sign_in: sign_in }), sign_in),
    cancel_server_sign_in: async () => ((status = { ...status, server_sign_in: null }), status),
  });
  render(<><SyncSettings device={device} open_link={(url) => opened.push(url)} /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Sign in to a server" }));
  fireEvent.change(screen.getByLabelText("Server address"), { target: { value: "tasks.example.org" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in on the server's page" }));

  await waitFor(() => screen.getByText(/Approve this device on https:\/\/tasks.example.org in your browser. The page shows the code K7QM-4XPD./));
  expect(opened).toEqual([sign_in.link]);
  fireEvent.click(screen.getByRole("button", { name: "Open the page again" }));
  expect(opened).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => screen.getByRole("button", { name: "Sign in to a server" }));
});

test("links to the group: asks through an address, shows the same code, and accepts when they match", async () => {
  const linking: SyncStatus["links"] = [{ id: "r1", role: "new", name: "Desktop", state: "waiting", code: null, expires_at: "", error: "" }];
  let status: SyncStatus = off;
  const calls: string[] = [];
  const code = { emoji: ["🐶", "🐱", "🦁", "🐎", "🦄", "🐷", "🐘"], numbers: [1234, 5678, 9012] };
  const device = device_with(() => status, {
    start_linking: async (address) => (calls.push(`start ${address}`), (status = { ...status, links: linking }), status),
    accept_link: async (id) => (calls.push(`accept ${id}`), (status = { ...status, links: [{ ...linking[0]!, name: "Laptop", state: "accepted", code }] }), status),
  });
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Link to your devices" }));
  fireEvent.change(screen.getByLabelText("Device or server address"), { target: { value: "192.168.1.5:3920" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask to link" }));
  await waitFor(() => screen.getByText("Linking to Desktop"));
  expect(screen.getByText(/Open Sync on one of your devices to answer/)).toBeTruthy();

  status = { ...status, links: [{ ...linking[0]!, name: "Laptop", state: "comparing", code }] };
  cleanup();
  render(<><SyncSettings device={device} /><Dialogs /><Toasts /></>);
  await waitFor(() => screen.getByText("🐶 🐱 🦁 🐎 🦄 🐷 🐘"));
  expect(screen.getByText("1234 5678 9012")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "They match" }));
  await waitFor(() => screen.getByText("Waiting for Laptop to accept too."));
  expect(calls).toEqual(["start 192.168.1.5:3920", "accept r1"]);
});

test("shows a device that wants to link, and compares codes on a click", async () => {
  const status: SyncStatus = { ...off, state: "idle", peers: [desktop], links: [{ id: "r2", role: "linked", name: "Phone", state: "waiting", code: null, expires_at: "", error: "" }] };
  const answered: string[] = [];
  const device = device_with(() => status, { answer_link: async (id) => (answered.push(id), status) });
  render(<><SyncSettings device={device} /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Compare codes" }));
  await waitFor(() => expect(answered).toEqual(["r2"]));
  expect(screen.getByText("Phone wants to link")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Link to your devices" })).toBeNull();
});

test("shows a link answered on the other device without any change to the data, reading the status again every two seconds", async () => {
  let current: SyncStatus = { ...off, links: [{ id: "l1", role: "new", name: "Desktop", state: "waiting", code: null, expires_at: "", error: "" }] };
  render(<SyncSettings device={device_with(() => current)} />);
  await screen.findByText("Linking to Desktop");
  current = { ...current, links: [{ id: "l1", role: "new", name: "Desktop", state: "comparing", code: { emoji: ["🐼"], numbers: [1234, 5678, 9012] }, expires_at: "", error: "" }] };
  await waitFor(() => screen.getByRole("button", { name: "They match" }), { timeout: 3000 });
});
