// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import type { ConnectionClient, ConnectionCredentials, ConnectionsView } from "../src/connection_protocol.ts";
import { ConnectionSettings } from "../src/web/react/connections.tsx";
import { Dialogs } from "../src/web/react/dialog.tsx";

afterEach(cleanup);

const local = { id: "local", name: "This computer", kind: "local", address: "", user: "" } as const;
const home = { id: "remote-1", name: "Home server", kind: "remote", address: "https://home.example.org", user: "ada" } as const;

// A client over a list held here, asking for the code the first time it adds a daemon.
function fake_client(start: ConnectionsView) {
  let view = start;
  const tries: { address: string; credentials: ConnectionCredentials; name?: string }[] = [];
  const client: ConnectionClient = {
    list_connections: async () => view,
    add_connection: async (address, credentials, name) => {
      tries.push({ address, credentials, name });
      if (!credentials.code) throw new Error("Error invoking remote method 'add_connection': Error: Enter the code from your authenticator app.");
      view = { ...view, connections: [...view.connections, { ...home, name: name || "home.example.org" }] };
      return view;
    },
    rename_connection: async (id, name) => (view = { ...view, connections: view.connections.map((each) => (each.id === id ? { ...each, name } : each)) }),
    remove_connection: async (id) => (view = { connections: view.connections.filter((each) => each.id !== id), current: view.current === id ? "local" : view.current }),
    choose_connection: async (id) => (view = { ...view, current: id }),
  };
  return { client, tries };
}

test("uses another daemon from a dialog: its address and owner password, the code when asked, then connects to it", async () => {
  const { client, tries } = fake_client({ connections: [local], current: "local" });
  render(<><ConnectionSettings client={client} data_name="tasks" /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Use another daemon…" }));
  const dialog = await screen.findByRole("dialog");
  within(dialog).getByText("This window then shows that daemon's tasks instead of its own. Sync carries on as before.");
  fireEvent.change(within(dialog).getByLabelText("Address"), { target: { value: "home.example.org" } });
  fireEvent.change(within(dialog).getByLabelText("Owner password"), { target: { value: "secret" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Connect" }));
  fireEvent.change(await within(dialog).findByLabelText("Code from your authenticator app, or a recovery code"), { target: { value: "123456" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Connect" }));

  await waitFor(() => screen.getByText("https://home.example.org"));
  expect(tries.map((each) => each.credentials)).toEqual([{ name: "", password: "secret" }, { name: "", password: "secret", code: "123456" }]);
  expect(screen.getByText("Connected").closest(".setting-row")?.textContent).toContain("home.example.org");
});

test("renames and, after asking, removes a daemon on another host, and lists no row for this computer's own", async () => {
  const { client } = fake_client({ connections: [local, home], current: "local" });
  render(<><ConnectionSettings client={client} /><Dialogs /></>);

  await waitFor(() => screen.getByText("Home server"));
  expect(screen.queryByText("This computer")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Attic NAS" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  await waitFor(() => screen.getByText("Attic NAS"));
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await screen.findByText("Connected");

  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByText("Attic NAS")).toBeNull());
});

test("a portal app with no daemon yet offers to use one", async () => {
  const { client } = fake_client({ connections: [], current: null });
  render(<ConnectionSettings client={client} here="app" />);

  await screen.findByRole("button", { name: "Use another daemon…" });
});
