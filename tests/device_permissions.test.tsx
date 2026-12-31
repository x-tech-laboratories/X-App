// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { base_permission_scopes, format_grant, read_grant, template_grants, template_of, type DevicePermissions, type PermissionScopes, type PermissionTemplate } from "../src/permissions.ts";
import type { PeerStatus, RequestView, SyncDeviceClient, SyncStatus } from "../src/sync_protocol.ts";
import type { RequestClient } from "../src/web/requests.ts";
import { access_choices, access_label, AccessDialog, allows_text, choice_description, scopes_shown, type DevicePermissionsClient } from "../src/web/react/device_permissions.tsx";
import { close_all_dialogs, Dialogs } from "../src/web/react/dialog.tsx";
import { ContextMenus } from "../src/web/react/menus.tsx";
import { SyncSettings } from "../src/web/react/sync_settings.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";

afterEach(() => {
  cleanup();
  close_all_dialogs();
});

const scopes: PermissionScopes = { ...base_permission_scopes, commands: { media: {}, power: { sensitive: true, label: "Suspend and shut down" } } };

const written = (template: PermissionTemplate) => template_grants(template).map((grant) => ({ grant: format_grant(grant), ...grant }));

function entry_for(device: string, template: PermissionTemplate, theirs: PermissionTemplate | null = null): DevicePermissions {
  return { device, listed: true, template, grants: written(template), allows_this_device: theirs ? { template: theirs, grants: written(theirs) } : null, followed: false, introduced_by: [], set_by: [] };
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
    follow_device: async (device) => {
      calls.push(`follow ${device}`);
      if (device === "REFUSES") throw new Error("That device follows this one, and two devices may not follow each other.");
      store.set(device, { ...store.get(device)!, followed: true });
      return store.get(device)!;
    },
    unfollow_device: async (device) => (calls.push(`unfollow ${device}`), store.set(device, { ...store.get(device)!, followed: false }), store.get(device)!),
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
    invite_device: answer, answer_invite: answer, set_device_addresses: answer, set_announce_on_network: answer,
    ask_device: async () => { throw new Error("asks nothing"); }, get_request: async () => null,
    open_stream: async () => ({ end: { state: "unreachable", reason: "opens nothing" } }), send_to_stream: async () => {}, receive_from_stream: async () => ({ parts: [] }), close_stream: async () => {}, cancel_stream: async () => {},
    ...overrides,
  };
}

describe("the words", () => {
  it("keeps every choice in one table, from the least to the most, Custom last", () => {
    expect(access_choices.map((each) => each.label)).toEqual(["No access", "View only", "Execute only", "Standard", "Full access", "Custom"]);
  });

  it("says in one sentence what each choice lets a device do", () => {
    expect(choice_description("standard", "tasks")).toBe("Changes your tasks and asks for everyday actions; no settings, secrets or sensitive actions. For a phone or anything that can be lost.");
    expect(choice_description("view_only", "tasks")).toBe("Sees your tasks and what was done, and changes nothing.");
    expect(choice_description("no_access", "tasks")).toBe("Gets nothing from this device until you choose.");
  });

  it("names what a device may do here in a word, No access when it is not listed", () => {
    expect(access_label(entry_for("a", "standard"))).toBe("Standard");
    expect(access_label({ listed: true, template: null })).toBe("Custom");
    expect(access_label(undefined)).toBe("No access");
  });

  it("says what the other device allows this one, from its published list", () => {
    expect(allows_text(entry_for("a", "standard", "full_access"))).toBe("Full access");
    expect(allows_text({ allows_this_device: { template: null, grants: [] } })).toBe("Custom");
    expect(allows_text(entry_for("a", "standard"))).toBe("Not known yet");
  });

  it("shows under a domain the scopes kept apart and any its grants name", () => {
    expect(scopes_shown(scopes, [], "commands")).toEqual([{ id: "power", label: "Suspend and shut down" }]);
    expect(scopes_shown(scopes, written("execute_only"), "data").map((scope) => scope.id)).toEqual(["settings", "own"]);
    expect(scopes_shown(scopes, written("execute_only"), "secrets")).toEqual([{ id: "settings", label: "The app's keys and passwords in Settings" }, { id: "own", label: "Its own secrets" }]);
  });
});

describe("the device rows", () => {
  it("show the access in a word beside the state, with no select, and open the Access dialog from the row and the menu", async () => {
    const laptop: PeerStatus = { ...phone, device: "LAPTOP234567ABCD", name: "Old laptop", kind: "computer" };
    const client = memory_client([entry_for(phone.device, "standard", "view_only")]);
    render(<><SyncSettings device={device_with(() => ({ ...off, peers: [phone, laptop] }))} data_name="tasks" permissions={{ client, scopes }} /><Dialogs /><ContextMenus /><Toasts /></>);

    await screen.findByText("Standard");
    screen.getByText("No access");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText(/allows this device/)).toBeNull();

    fireEvent.click(screen.getByText("Pixel 8"));
    const dialog = await screen.findByRole("dialog");
    within(dialog).getByText("What it may do on this device");
    await waitFor(() => expect((within(dialog).getByRole("radio", { name: /Standard/ }) as HTMLInputElement).checked).toBe(true));
    within(dialog).getByText("View only", { selector: "p" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  });
});

describe("the Access dialog", () => {
  it("saves a choice at once, No access taking the device off the list", async () => {
    const calls: string[] = [];
    const client = memory_client([entry_for(phone.device, "standard")], calls);
    render(<><AccessDialog name="Pixel 8" device={phone.device} options={{ client, scopes }} data_name="tasks" on_close={() => {}} /><Toasts /></>);

    const full_access = await screen.findByRole("radio", { name: /Full access/ });
    await waitFor(() => expect((screen.getByRole("radio", { name: /Standard/ }) as HTMLInputElement).checked).toBe(true));
    screen.getByText("Not known yet");
    fireEvent.click(full_access);
    await waitFor(() => expect(calls).toEqual([`template ${phone.device} full_access`]));
    fireEvent.click(screen.getByRole("radio", { name: /No access/ }));
    await waitFor(() => expect(calls).toEqual([`template ${phone.device} full_access`, `unlist ${phone.device}`]));
    await waitFor(() => expect((screen.getByRole("radio", { name: /No access/ }) as HTMLInputElement).checked).toBe(true));
  });

  it("opens Custom's levels in place without changing anything, and saves each level as it changes", async () => {
    const calls: string[] = [];
    const client = memory_client([entry_for(phone.device, "standard")], calls);
    render(<><AccessDialog name="Pixel 8" device={phone.device} options={{ client, scopes }} data_name="tasks" on_close={() => {}} /><Toasts /></>);

    await waitFor(() => expect((screen.getByRole("radio", { name: /Standard/ }) as HTMLInputElement).checked).toBe(true));
    expect(screen.queryByRole("combobox", { name: "Data for Pixel 8" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Custom/ }));
    expect((screen.getByRole("combobox", { name: "Data for Pixel 8" }) as HTMLSelectElement).value).toBe("use");
    expect((screen.getByRole("combobox", { name: "Suspend and shut down for Pixel 8" }) as HTMLSelectElement).value).toBe("none");
    expect(calls).toEqual([]);

    fireEvent.change(screen.getByRole("combobox", { name: "Suspend and shut down for Pixel 8" }), { target: { value: "use" } });
    await waitFor(() => expect(calls).toEqual([`set ${phone.device} commands.power:use`]));
    fireEvent.change(screen.getByRole("combobox", { name: "Devices for Pixel 8" }), { target: { value: "none" } });
    await waitFor(() => expect(calls).toEqual([`set ${phone.device} commands.power:use`, `remove ${phone.device} devices`]));
    expect((screen.getByRole("radio", { name: /Custom/ }) as HTMLInputElement).checked).toBe(true);
  });
});

describe("linking", () => {
  it("answers a request from another device in the link dialog: the codes, then what the device may do here, the default chosen", async () => {
    const code = { emoji: ["🐶", "🐱", "🦁", "🐎", "🦄", "🐷", "🐘"], numbers: [1234, 5678, 9012] };
    const request = { id: "r1", role: "linked" as const, name: "Pixel 8", device: phone.device, state: "waiting" as const, code: null, expires_at: "", error: "" };
    let status: SyncStatus = { ...off, links: [request] };
    const accepted: unknown[][] = [];
    const client = memory_client([entry_for(phone.device, "standard")]);
    const device = device_with(() => status, {
      answer_link: async () => ((status = { ...off, links: [{ ...request, state: "comparing", code }] }), status),
      accept_link: async (...args) => (accepted.push(args), (status = { ...off, peers: [phone] }), status),
    });
    render(<><SyncSettings device={device} permissions={{ client, scopes }} /><Dialogs /><Toasts /></>);

    fireEvent.click(await screen.findByRole("button", { name: "Compare codes" }));
    await screen.findByText("🐶 🐱 🦁 🐎 🦄 🐷 🐘");
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "They match" }));
    await waitFor(() => expect(accepted).toEqual([["r1"]]));
    await screen.findByText("Linked. Choose what it may do on this device.", {}, { timeout: 3000 });
    await waitFor(() => expect((screen.getByRole("radio", { name: /Standard/ }) as HTMLInputElement).checked).toBe(true));
    screen.getByText("What this device may do on it");
    expect(screen.queryByText(/It may do everyday things here/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
  });
});

describe("following", () => {
  it("follows a device from its dialog, what it may do here staying as it was and still chosen here", async () => {
    const calls: string[] = [];
    const client = memory_client([entry_for(phone.device, "standard")], calls);
    render(<><AccessDialog name="Pixel 8" device={phone.device} options={{ client, scopes }} data_name="tasks" on_close={() => {}} /><Toasts /></>);

    await screen.findByText("Add the devices it knows here, and remove them when it does.");
    const follow = await screen.findByRole("switch", { name: "Follow this device" });
    await waitFor(() => expect(follow.getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(follow);
    await waitFor(() => expect(calls).toEqual([`follow ${phone.device}`]));
    await waitFor(() => expect(follow.getAttribute("aria-checked")).toBe("true"));
    expect((screen.getByRole("radio", { name: /Standard/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /View only/ }));
    await waitFor(() => expect(calls).toEqual([`follow ${phone.device}`, `template ${phone.device} view_only`]));
    fireEvent.click(follow);
    await waitFor(() => expect(calls).toEqual([`follow ${phone.device}`, `template ${phone.device} view_only`, `unfollow ${phone.device}`]));
  });

  it("says in plain words why a device may not be followed", async () => {
    const client = memory_client([entry_for("REFUSES", "standard")]);
    render(<><AccessDialog name="Desk" device="REFUSES" options={{ client, scopes }} data_name="tasks" on_close={() => {}} /><Toasts /></>);
    fireEvent.click(await screen.findByRole("switch", { name: "Follow this device" }));
    await screen.findByText(/two devices may not follow each other/);
  });

  it("shows which followed device introduced an entry, its choices still made here", async () => {
    const calls: string[] = [];
    const client = memory_client([{ ...entry_for(phone.device, "standard"), introduced_by: ["DESK234567ABCDEF"], set_by: ["DESK234567ABCDEF"] }], calls);
    const names: Record<string, string> = { DESK234567ABCDEF: "Desk" };
    render(<AccessDialog name="Pixel 8" device={phone.device} options={{ client, scopes }} data_name="tasks" name_of={(id) => names[id]} on_close={() => {}} />);
    await screen.findByText("Introduced by Desk");
    screen.getByText(/It is removed here when Desk removes it\./);
    expect(screen.queryByText(/Set by/)).toBeNull();
    await waitFor(() => expect((screen.getByRole("radio", { name: /Standard/ }) as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("radio", { name: /Full access/ }));
    await waitFor(() => expect(calls).toEqual([`template ${phone.device} full_access`]));
  });

  it("marks a followed device's row with a chip beside its name", async () => {
    const client = memory_client([{ ...entry_for(phone.device, "full_access"), followed: true }]);
    render(<SyncSettings device={device_with(() => ({ ...off, peers: [phone] }))} data_name="tasks" permissions={{ client, scopes }} />);
    await screen.findByText("Followed");
  });
});

describe("pinging a device", () => {
  // A device that answers each ping as told, after one look that finds it still waiting.
  function answering(state: "done" | "ran_out" | "refused" | "never"): { client: RequestClient; asked: string[] } {
    const asked: string[] = [];
    let looks = 0;
    const view = (now: RequestView["state"]): RequestView => ({ id: "r1", from_device: "ME", to_device: phone.device, command: "ping", scope: "ping", asked_at: 0, expires_at: 15_000, state: now, answered_at: null });
    return {
      asked,
      client: {
        ask_device: async (device, command) => (asked.push(`${command} ${device}`), view("waiting")),
        get_request: async () => (state === "never" || (looks += 1) < 2 ? view("waiting") : view(state)),
      },
    };
  }

  for (const [state, shown] of [["done", /^Answered in \d+\.\d s$/], ["ran_out", /^No answer$/], ["refused", /^Not allowed on Pixel 8$/], ["never", /^Asking…$/]] as const) {
    it(`shows ${String(shown)} under the device's name when the ping is ${state}`, async () => {
      const { client, asked } = answering(state);
      render(<AccessDialog name="Pixel 8" device={phone.device} options={{ client: memory_client([entry_for(phone.device, "standard")]), scopes }} data_name="tasks" on_close={() => {}} requests={client} />);
      fireEvent.click(await screen.findByRole("button", { name: "Ping" }));
      await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(shown));
      expect(asked).toEqual([`ping ${phone.device}`]);
      expect((screen.getByRole("button", { name: "Ping" }) as HTMLButtonElement).disabled).toBe(state === "never");
    });
  }

  it("shows no Ping button where the page cannot ask", async () => {
    render(<AccessDialog name="Pixel 8" device={phone.device} options={{ client: memory_client([entry_for(phone.device, "standard")]), scopes }} data_name="tasks" on_close={() => {}} />);
    await screen.findByRole("radio", { name: /Standard/ });
    expect(screen.queryByRole("button", { name: "Ping" })).toBeNull();
  });
});
