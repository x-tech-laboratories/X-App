// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { base_permission_scopes, format_grant, read_grant, template_grants, template_of, type DevicePermissions, type PermissionScopes, type PermissionTemplate } from "../src/permissions.ts";
import type { PeerStatus, SyncDeviceClient, SyncStatus } from "../src/sync_protocol.ts";
import { allows_text, choice_description, CustomDialog, scopes_shown, type DevicePermissionsClient } from "../src/web/react/device_permissions.tsx";
import { Dialogs } from "../src/web/react/dialog.tsx";
import { ContextMenus } from "../src/web/react/menus.tsx";
import { SyncSettings } from "../src/web/react/sync_settings.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";

afterEach(cleanup);

const scopes: PermissionScopes = { ...base_permission_scopes, commands: { media: {}, power: { sensitive: true, label: "Suspend and shut down" } } };

const written = (template: PermissionTemplate) => template_grants(template).map((grant) => ({ grant: format_grant(grant), ...grant }));

function entry_for(device: string, template: PermissionTemplate, theirs: PermissionTemplate | null = null): DevicePermissions {
  return { device, listed: true, template, grants: written(template), allows_this_device: theirs ? { template: theirs, grants: written(theirs) } : null };
}

// A device's list kept in memory, as the page's calls answer it.
function memory_client(entries: DevicePermissions[], calls: string[] = []): DevicePermissionsClient {
  const store = new Map(entries.map((entry) => [entry.device, entry]));
  const regrade = (device: string, grants: DevicePermissions["grants"]): DevicePermissions => {
    const next = { ...store.get(device)!, grants, template: template_of(grants) };
    store.set(device, next);
    return next;
  };
  return {
    list_device_permissions: async () => [...store.values()],
    set_device_template: async (device, template) => (calls.push(`template ${device} ${template}`), regrade(device, written(template))),
    set_device_grant: async (device, text) => {
      calls.push(`set ${device} ${text}`);
      const grant = read_grant(text);
      const others = store.get(device)!.grants.filter((each) => !(each.domain === grant.domain && each.scope === grant.scope));
      return regrade(device, [...others, { grant: format_grant(grant), ...grant }]);
    },
    unlist_device: async (device) => (calls.push(`unlist ${device}`), store.set(device, { ...store.get(device)!, listed: false, template: null, grants: [] }), store.get(device)!),
    remove_device_grant: async (device, text) => {
      calls.push(`remove ${device} ${text}`);
      const [domain, scope] = text.split(".");
      return regrade(device, store.get(device)!.grants.filter((each) => !(each.domain === domain && each.scope === scope)));
    },
  };
}

const off: SyncStatus = { state: "idle", device: "ABCDEFGHIJKLMNOP", name: "Laptop", addresses: [], peers: [], last_synced_at: "", pending_changes: 0, error: "" };
const phone: PeerStatus = { device: "PHONE234567ABCDE", name: "Pixel 8", kind: "phone", addresses: [], state: "idle", last_synced_at: "", error: "" };

function device_with(status: () => SyncStatus, overrides: Partial<SyncDeviceClient> = {}): SyncDeviceClient {
  const answer = async () => status();
  return {
    get_sync_status: answer, create_pairing_code: async () => ({ code: "", expires_at: "" }), pair_device: answer, remove_device: answer, sync_now: answer,
    sign_in_to_server: answer, sign_out_of_server: answer, list_found_servers: async () => [], cancel_server_sign_in: answer,
    start_server_sign_in: async () => ({ address: "", code: "", link: "", expires_at: "", error: "" }),
    start_linking: answer, answer_link: answer, accept_link: answer, cancel_link: answer, list_found_devices: async () => [], rename_device: answer,
    invite_device: answer, answer_invite: answer, set_device_addresses: answer,
    ...overrides,
  };
}

describe("the words", () => {
  it("says in one sentence what each choice lets a device do", () => {
    expect(choice_description("portable", "tasks")).toBe("May change your tasks and ask for everyday actions, but not settings or secrets.");
    expect(choice_description("read_only", "tasks")).toBe("May see your tasks and your devices, but change nothing.");
    expect(choice_description("nothing", "tasks")).toBe("Allowed nothing until you choose.");
  });

  it("says what the other device allows this one, from its published list", () => {
    expect(allows_text(entry_for("a", "portable", "trusted"))).toBe("It allows this device: Trusted");
    expect(allows_text({ allows_this_device: { template: null, grants: [] } })).toBe("It allows this device: Custom");
    expect(allows_text(entry_for("a", "portable"))).toBe("It allows this device: not known yet");
  });

  it("shows under a domain the scopes kept apart and any its grants name", () => {
    expect(scopes_shown(scopes, [], "commands")).toEqual([{ id: "power", label: "Suspend and shut down" }]);
    expect(scopes_shown(scopes, written("managed"), "data").map((scope) => scope.id)).toEqual(["settings", "own"]);
    expect(scopes_shown(scopes, written("managed"), "secrets")).toEqual([{ id: "own", label: "Its own secrets" }]);
  });
});

describe("the device rows", () => {
  it("show what this device allows each device and what it allows this one, and change it by template", async () => {
    const calls: string[] = [];
    const client = memory_client([entry_for(phone.device, "portable", "read_only")], calls);
    render(<><SyncSettings device={device_with(() => ({ ...off, peers: [phone] }))} data_name="tasks" permissions={{ client, scopes }} /><Dialogs /><Toasts /></>);

    const select = await screen.findByRole("combobox", { name: "What Pixel 8 may do here" }) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("portable"));
    screen.getByText("May change your tasks and ask for everyday actions, but not settings or secrets.");
    screen.getByText("It allows this device: Read-only");
    expect([...select.options].map((option) => option.text)).toEqual(["Nothing", "Trusted", "Portable", "Managed", "Read-only", "Custom"]);

    fireEvent.change(select, { target: { value: "trusted" } });
    await waitFor(() => expect(calls).toEqual([`template ${phone.device} trusted`]));
    await screen.findByText("May do everything here, including change what your other devices may do.");
  });

  it("shows Nothing for a device this device does not list, and choosing Nothing takes a listed one off the list", async () => {
    const calls: string[] = [];
    const laptop: PeerStatus = { ...phone, device: "LAPTOP234567ABCD", name: "Old laptop", kind: "computer" };
    const client = memory_client([entry_for(phone.device, "portable")], calls);
    render(<><SyncSettings device={device_with(() => ({ ...off, peers: [phone, laptop] }))} data_name="tasks" permissions={{ client, scopes }} /><Dialogs /><Toasts /></>);

    const unlisted = await screen.findByRole("combobox", { name: "What Old laptop may do here" }) as HTMLSelectElement;
    expect(unlisted.value).toBe("nothing");
    screen.getByText("Allowed nothing until you choose.");
    const listed = screen.getByRole("combobox", { name: "What Pixel 8 may do here" }) as HTMLSelectElement;
    await waitFor(() => expect(listed.value).toBe("portable"));
    fireEvent.change(listed, { target: { value: "nothing" } });
    await waitFor(() => expect(calls).toEqual([`unlist ${phone.device}`]));
    await waitFor(() => expect(screen.getAllByText("Allowed nothing until you choose.")).toHaveLength(2));
  });

  it("opens Custom without changing anything, with a level per domain and per scope kept apart", async () => {
    const calls: string[] = [];
    const client = memory_client([entry_for(phone.device, "portable")], calls);
    render(<><SyncSettings device={device_with(() => ({ ...off, peers: [phone] }))} permissions={{ client, scopes }} /><Dialogs /><ContextMenus /><Toasts /></>);

    const select = await screen.findByRole("combobox", { name: "What Pixel 8 may do here" }) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("portable"));
    fireEvent.change(select, { target: { value: "custom" } });
    expect((await screen.findByRole("combobox", { name: "Data for Pixel 8" }) as HTMLSelectElement).value).toBe("use");
    expect(calls).toEqual([]);
    expect((screen.getByRole("combobox", { name: "Secrets for Pixel 8" }) as HTMLSelectElement).value).toBe("none");
    expect((screen.getByRole("combobox", { name: "Suspend and shut down for Pixel 8" }) as HTMLSelectElement).value).toBe("none");
  });
});

describe("the Custom dialog", () => {
  it("saves each level as it changes, removing one set to None", async () => {
    const calls: string[] = [];
    const client = memory_client([entry_for(phone.device, "portable")], calls);
    const changed: DevicePermissions[] = [];
    render(<CustomDialog name="Pixel 8" entry={entry_for(phone.device, "portable")} options={{ client, scopes }} data_name="tasks" on_change={(entry) => changed.push(entry)} on_close={() => {}} />);

    screen.getByText("The tasks this device keeps.");
    fireEvent.change(screen.getByRole("combobox", { name: "Suspend and shut down for Pixel 8" }), { target: { value: "use" } });
    await waitFor(() => expect(calls).toEqual([`set ${phone.device} commands.power:use`]));
    await waitFor(() => expect((screen.getByRole("combobox", { name: "Suspend and shut down for Pixel 8" }) as HTMLSelectElement).value).toBe("use"));
    fireEvent.change(screen.getByRole("combobox", { name: "Devices for Pixel 8" }), { target: { value: "none" } });
    await waitFor(() => expect(calls).toEqual([`set ${phone.device} commands.power:use`, `remove ${phone.device} devices`]));
    expect(changed.at(-1)?.template).toBeNull();
  });
});

describe("accepting a link", () => {
  it("passes the template chosen, Portable unless changed", async () => {
    const accepted: unknown[][] = [];
    const code = { emoji: ["🐶", "🐱", "🦁", "🐎", "🦄", "🐷", "🐘"], numbers: [1234, 5678, 9012] };
    const status: SyncStatus = { ...off, links: [{ id: "r1", role: "linked", name: "Pixel 8", state: "comparing", code, expires_at: "", error: "" }] };
    render(<><SyncSettings device={device_with(() => status, { accept_link: async (...args) => (accepted.push(args), status) })} /><Dialogs /><Toasts /></>);

    const select = await screen.findByRole("combobox", { name: "Allow Pixel 8" }) as HTMLSelectElement;
    expect(select.value).toBe("portable");
    expect([...select.options].map((option) => option.text)).toEqual(["Trusted", "Portable", "Managed", "Read-only"]);
    fireEvent.change(select, { target: { value: "read_only" } });
    fireEvent.click(screen.getByRole("button", { name: "They match" }));
    await waitFor(() => expect(accepted).toEqual([["r1", "read_only"]]));
  });
});
