// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { CertificateCheck, CertificateClient } from "../src/certificate_protocol.ts";
import type { ConnectionClient, ConnectionsView } from "../src/connection_protocol.ts";
import { offer_certificate_trust } from "../src/web/react/certificates.tsx";
import { DaemonSettings, NoDaemon, OtherDaemonNotice, use_daemon_answering } from "../src/web/react/daemon_settings.tsx";
import { Dialogs } from "../src/web/react/dialog.tsx";

afterEach(cleanup);

const local = { id: "local", name: "This computer", kind: "local", address: "", user: "" } as const;
const home = { id: "remote-1", name: "Home server", kind: "remote", address: "https://home.example.org:7760", user: "" } as const;

function connections_of(start: ConnectionsView): ConnectionClient & { chosen: string[] } {
  let view = start;
  const chosen: string[] = [];
  return {
    chosen,
    list_connections: async () => view,
    add_connection: async () => view,
    rename_connection: async () => view,
    remove_connection: async () => view,
    choose_connection: async (id) => (chosen.push(id), (view = { ...view, current: id })),
  };
}

test("a desktop window says which daemon it talks to, at its socket, and offers another", async () => {
  const read_status = vi.fn(async () => ({ kind: "local" as const, name: "This computer", where: "/run/user/1000/x-tasks.sock", answering: true, error: "" }));
  render(<><DaemonSettings host="desktop" app_name="X-Tasks" data_name="tasks" has_own read_status={read_status} connections={connections_of({ connections: [local], current: "local" })} /><Dialogs /></>);

  await screen.findByText("X-Tasks's daemon on this computer, at /run/user/1000/x-tasks.sock. It starts with the app.");
  screen.getByText("Running");
  screen.getByText("This window talks to");
  fireEvent.click(await screen.findByRole("button", { name: "Use another daemon…" }));
  within(await screen.findByRole("dialog")).getByLabelText("Owner password");
});

test("while it shows another daemon, it offers the way back and hides the web UI switch", async () => {
  const connections = connections_of({ connections: [local, home], current: "remote-1" });
  const remote = { get_remote_access: vi.fn(), set_remote_access: vi.fn(), set_remote_password: vi.fn() };
  render(<DaemonSettings host="desktop" app_name="X-Tasks" data_name="tasks" has_own connections={connections} remote_access={remote} read_status={async () => ({ kind: "remote", name: "Home server", where: home.address, answering: true, error: "" })} />);

  await screen.findByText("Home server's daemon, at https://home.example.org:7760. This window shows its tasks, not this computer's.");
  expect(screen.queryByText("Let other web UIs reach this daemon")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Use this computer's own" }));
  await waitFor(() => expect(connections.chosen).toEqual(["local"]));
});

test("on a phone it shows only what the app talks to, and another daemon where the app keeps no data", async () => {
  render(<DaemonSettings host="android" app_name="X-Tasks" data_name="tasks" has_own />);
  await screen.findByText("Its own daemon, which runs inside the app and keeps your tasks on this phone.");
  expect(screen.queryByRole("button", { name: "Use another daemon…" })).toBeNull();
  cleanup();

  render(<DaemonSettings host="android" app_name="X-Tasks" data_name="tasks" has_own={false} connections={connections_of({ connections: [home], current: "remote-1" })} />);
  await screen.findByText("This app talks to");
  screen.getByText("Home server's daemon, at https://home.example.org:7760. This app shows its tasks, not this phone's.");
  await screen.findByRole("button", { name: "Use another daemon…" });
});

test("the notice at the top of Settings names the other daemon and goes back to this device's own", async () => {
  const connections = connections_of({ connections: [local, home], current: "remote-1" });
  render(<OtherDaemonNotice connections={connections} has_own />);
  await screen.findByText("Home server's");
  fireEvent.click(screen.getByRole("button", { name: "Use this device's own" }));
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  expect(connections.chosen).toEqual(["local"]);
});

test("the screen shown without a daemon says where it was tried and offers another", async () => {
  const start = vi.fn();
  render(<><NoDaemon title="X-Tasks's daemon isn't running" text="It may have stopped." where="/run/user/1000/x-tasks.sock" error="EADDRINUSE" buttons={<button type="button" onClick={start}>Start it</button>} connections={connections_of({ connections: [local], current: "local" })} /><Dialogs /></>);
  screen.getByText("/run/user/1000/x-tasks.sock");
  screen.getByText("EADDRINUSE");
  fireEvent.click(screen.getByRole("button", { name: "Start it" }));
  expect(start).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Connect to another daemon…" }));
  await waitFor(() => expect(screen.getAllByText("Use another daemon").length).toBeGreaterThan(0));
});

test("a page asks again whether its daemon answers, and shows when it stopped", async () => {
  let up = true;
  const ping = async () => up;
  function Probe() {
    const { answering, retry } = use_daemon_answering(ping, 20);
    return <button type="button" onClick={retry}>{answering ? "up" : "down"}</button>;
  }
  render(<Probe />);
  await screen.findByText("up");
  up = false;
  await screen.findByText("down");
  up = true;
  fireEvent.click(screen.getByRole("button"));
  await screen.findByText("up");
});

test("a daemon met for the first time asks to trust it by its fingerprint, in lines of eight", async () => {
  const fingerprint = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, "0").toUpperCase()).join(":");
  const check: CertificateCheck = { origin: "https://home.example.org:7760", host: "home.example.org", problems: ["self_signed"], reason: "DEPTH_ZERO_SELF_SIGNED_CERT", trusted: false,
    chain: [{ subject: "CN=X-Tasks on home", issuer: "CN=X-Tasks on home", alt_names: [], valid_from: "2026-12-14T00:00:00Z", valid_to: "2036-12-14T00:00:00Z", fingerprint, serial_number: "01", pem: "" }] };
  const certificates: CertificateClient = { check_certificate: vi.fn(async () => check), trust_certificate: vi.fn(async () => []), list_trusted_certificates: vi.fn(async () => []), forget_certificate: vi.fn(async () => []) };
  render(<Dialogs />);
  const asked = offer_certificate_trust("https://home.example.org:7760", certificates, { daemon: true });
  const dialog = (await screen.findByText("Trust this daemon?")).closest("dialog")!;
  within(dialog).getByText("00:01:02:03:04:05:06:07");
  within(dialog).getByText(/Issued to X-Tasks on home, by itself/);
  // The dialog opens a moment after its text is there, and its button counts as shown only then.
  fireEvent.click(await within(dialog).findByRole("button", { name: "Trust this daemon" }));
  expect(await asked).toBe(true);
  expect(certificates.trust_certificate).toHaveBeenCalledWith("https://home.example.org:7760", fingerprint);
});
