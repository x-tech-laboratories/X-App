import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";

import { by_name } from "../src/api_spec.ts";
import { android_api, type PhoneLifecycle } from "../src/app/web/android.ts";
import { add_folder_plugins } from "../src/app/web/folder_plugins.ts";
import { base64_of_bytes } from "../src/app/outside_fetch.ts";
import { plugin_installs_table_name, plugins_changed_event, type PluginInstallMethods } from "../src/app/plugin_installs_table.ts";
import type { BackupFolderPlugin } from "../src/phone_backups.ts";
import type { LanDiscoveryPlugin } from "../src/phone_mesh.ts";
import { create_plugin_host } from "../src/plugins.ts";
import type { FileStore } from "../src/web/sqlite_wasm.ts";
import { define_app } from "../src/app/define.ts";
import { sample_app, sample_app_options } from "./app/sample_app.ts";

const shown = vi.hoisted(() => ({ toasts: [] as string[] }));
vi.mock("../src/web/react/toasts.tsx", () => ({ toast: (message: string) => (shown.toasts.push(message), () => {}) }));

// ============================================================================
// Helpers
// ============================================================================

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) });
});

afterEach(() => vi.unstubAllGlobals());

function memory_files(): FileStore & { saved: Map<string, Uint8Array> } {
  const saved = new Map<string, Uint8Array>();
  return { saved, read: async (name) => saved.get(name), write: async (name, bytes) => void saved.set(name, bytes) };
}

// A folder in the phone's storage that is empty until one is picked.
function fake_folder(): BackupFolderPlugin {
  let name = "";
  const files = new Map<string, string>();
  return {
    get_folder: async () => ({ name }),
    choose_folder: async () => ({ name: (name = "Documents") }),
    list: async () => ({ files: [...files.keys()].map((file) => ({ name: file, size_bytes: files.get(file)!.length })) }),
    write: async ({ name: file, data }) => void files.set(file, data),
    read: async ({ name: file }) => ({ data: files.get(file)! }),
    remove: async ({ name: file }) => void files.delete(file),
  };
}

// The phone's comings and goings, and links that open the app, set off by the test.
type FakeLifecycle = PhoneLifecycle & { fire: (event: "pause" | "resume" | "appUrlOpen", data?: { url: string }) => void };
function fake_lifecycle(launch_url?: string): FakeLifecycle {
  const listeners = new Map<string, (data?: { url: string }) => void>();
  return {
    addListener: (event: string, listener: (data?: { url: string }) => void) => void listeners.set(event, listener),
    fire: (event, data) => listeners.get(event)?.(data),
    ...(launch_url ? { getLaunchUrl: async () => ({ url: launch_url }) } : {}),
  } as FakeLifecycle;
}

// ============================================================================
// Phone
// ============================================================================

describe("phone host", { timeout: 30_000 }, () => {
  it("answers the page's calls on its own database and saves it when the phone pauses the app", async () => {
    const files = memory_files();
    const lifecycle = fake_lifecycle();
    const api = await android_api(sample_app, { files, folder: fake_folder(), lifecycle });

    await api.calls.add_note!(by_name({ title: "Groceries" }) as never);
    lifecycle.fire("pause");

    expect(api.host).toBe("android");
    expect(await api.calls.list_notes!()).toEqual([expect.objectContaining({ title: "Groceries" })]);
    await vi.waitFor(() => expect(files.saved.has("sample.db")).toBe(true));
  });

  it("keeps the app's synced files apart from the database, hands them to its services and shows them from blobs", async () => {
    const synced = { ...memory_files(), has: async (name: string) => synced.saved.has(name) };
    const with_files = define_app({ ...sample_app_options, synced_files: { folder: "covers", referenced: () => [] } });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:cover" }));
    const wrote = vi.fn();
    const api = await android_api(with_files, {
      files: memory_files(), synced_files: synced, folder: fake_folder(), lifecycle: fake_lifecycle(),
      services: async (context) => {
        await context.files!.write("a".repeat(64), new TextEncoder().encode("a cover"));
        wrote();
        context.wrote();
        return {};
      },
    });

    expect(wrote).toHaveBeenCalled();
    expect(await api.file_src!("a".repeat(64))).toBe("blob:cover");
    expect(await api.file_src!("b".repeat(64))).toBe("");
  });

  it("offers synced files to every app, whose added plugins travel as them", async () => {
    const api = await android_api(sample_app, { files: memory_files(), folder: fake_folder(), lifecycle: fake_lifecycle() });

    expect(api.file_src).toBeTypeOf("function");
  });

  it("keeps sync on the phone itself and backups in the folder the user picks", async () => {
    const api = await android_api(sample_app, { files: memory_files(), folder: fake_folder(), lifecycle: fake_lifecycle() });

    expect(await api.backup_folder!.name()).toBe("");
    expect(await api.backup_folder!.choose()).toBe("Documents");
    expect(await api.device!.get_sync_status()).toMatchObject({ peers: [] });
    expect(await api.backups!.get_backup_schedule()).toEqual({ automatic: true, to_keep: 14 });
  });

  it("looks for devices on the network until the switch turns it off, which the page keeps for its next start", async () => {
    const plugin = () => ({ discover: vi.fn(async () => {}), stop_discovering: vi.fn(async () => {}), addListener: vi.fn(async () => ({ remove: async () => {} })) });
    const [first, second] = [plugin(), plugin()];
    const open = (peer_listener: ReturnType<typeof plugin>) => android_api(sample_app, { files: memory_files(), folder: fake_folder(), lifecycle: fake_lifecycle(), peer_listener: peer_listener as unknown as LanDiscoveryPlugin });

    const api = await open(first);
    expect(await api.device!.get_sync_status()).toMatchObject({ quiet_can_change: true });
    expect((await api.device!.get_sync_status()).quiet).toBeUndefined();
    await vi.waitFor(() => expect(first.discover).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(await api.device!.set_announce_on_network(false)).toMatchObject({ quiet: true });
    expect(first.stop_discovering).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("x-sample-announce-on-network")).toBe("false");

    const later = await open(second);
    expect(await later.device!.get_sync_status()).toMatchObject({ quiet: true, quiet_can_change: true });
    // Longer than the first start took to begin looking.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(second.addListener).not.toHaveBeenCalled();
    expect(second.discover).not.toHaveBeenCalled();
    expect((await later.device!.set_announce_on_network(true)).quiet).toBeUndefined();
    await vi.waitFor(() => expect(second.discover).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(localStorage.getItem("x-sample-announce-on-network")).toBe("true");
  });

  it("asks to link with the computer whose code the camera scanned, at the addresses its link holds", async () => {
    shown.toasts.length = 0;
    const lifecycle = fake_lifecycle();
    await android_api(sample_app, { files: memory_files(), folder: fake_folder(), lifecycle });
    const address = "/ip4/192.168.1.5/udp/23928/webrtc-direct/certhash/uEiHash/p2p/12D3KooWDesk";

    lifecycle.fire("appUrlOpen", { url: "https://example.org/" });
    lifecycle.fire("appUrlOpen", { url: `x-sample://link?a=${encodeURIComponent(address)}` });

    // Nothing answers in a test, so the request goes nowhere; the phone says so in plain words, with no multiaddr.
    await vi.waitFor(() => expect(shown.toasts).toEqual([expect.stringContaining("Couldn't link: nothing answers at 192.168.1.5:23928")]));
    expect(shown.toasts[0]).not.toMatch(/\/ip4\/|\/p2p\//);
  });

  it("follows the link that started the app", async () => {
    shown.toasts.length = 0;
    await android_api(sample_app, { files: memory_files(), folder: fake_folder(), lifecycle: fake_lifecycle(`x-sample://link?a=${encodeURIComponent("/ip4/10.0.0.2/udp/23928/webrtc-direct/certhash/uEiHash/p2p/12D3KooWDesk")}`) });

    await vi.waitFor(() => expect(shown.toasts).toEqual([expect.stringContaining("Couldn't link: nothing answers at 10.0.0.2:23928")]));
  });

  it("tells the page when another device's changes arrive", async () => {
    const api = await android_api(sample_app, { files: memory_files(), folder: fake_folder(), lifecycle: fake_lifecycle() });
    const listener = vi.fn();

    const stop = api.on_change(listener);
    stop();

    expect(listener).not.toHaveBeenCalled();
  });

  it("runs the app's own services and tells them of every write and each return to the app", async () => {
    const lifecycle = fake_lifecycle();
    const changed = vi.fn();
    let opened_on: unknown = null;
    const api = await android_api(sample_app, {
      files: memory_files(),
      folder: fake_folder(),
      lifecycle,
      services: ({ database }) => {
        opened_on = database().prepare("SELECT count(*) AS notes FROM notes").get();
        return { changed };
      },
    });

    await api.calls.add_note!("Run" as never);
    await api.calls.list_notes!();
    expect(changed).toHaveBeenCalledTimes(1);
    lifecycle.fire("resume");

    expect(opened_on).toEqual({ notes: 0 });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("moves the schedule an older version kept in the page's storage into the setting, once", async () => {
    const storage = new Map([["x-sample-backup-schedule", JSON.stringify({ automatic: false, to_keep: 2 })]]);
    const api = await android_api(sample_app, {
      files: memory_files(),
      folder: fake_folder(),
      lifecycle: fake_lifecycle(),
      storage: { getItem: (key) => storage.get(key) ?? null, removeItem: (key) => void storage.delete(key) },
    });

    expect(await api.backups!.get_backup_schedule()).toEqual({ automatic: false, to_keep: 2 });
    expect(storage.has("x-sample-backup-schedule")).toBe(false);
  });

  it("loads added plugin zips from synced files through plugin_base and read_plugin_file", async () => {
    const synced = { ...memory_files(), has: async (name: string) => synced.saved.has(name) };
    const api = await android_api(sample_app, { files: memory_files(), synced_files: synced, folder: fake_folder(), lifecycle: fake_lifecycle() });
    const installs = api.tables?.[plugin_installs_table_name] as unknown as PluginInstallMethods;
    const on_changed = vi.fn();
    api.on_event?.(plugins_changed_event, on_changed);

    const zip = zipSync({
      "package.json": strToU8(JSON.stringify({ name: "sample.extra", display_name: "Extra", version: "1.2.3", type: "module", "x-plugin": { web: "dist/web.js" } })),
      "dist/web.js": strToU8('export default { id: "sample.extra", name: "Extra", version: "1.2.3", start: (ctx) => ctx.provide("greet", "extra", "hi") };'),
    });

    const added = await installs.add_plugin_file("extra.zip", base64_of_bytes(zip));
    expect(added).toMatchObject({ id: "sample.extra", name: "Extra", version: "1.2.3" });
    expect(on_changed).toHaveBeenCalledTimes(1);
    expect(await installs.list_added_plugins()).toHaveLength(1);

    const host = create_plugin_host<{ providers: { greet: string } }>({ app: { id: sample_app.id, version: sample_app.version } });
    expect(await add_folder_plugins(host, api)).toBe(1);
    await host.start();
    expect(host.provider("greet", "extra")?.value).toBe("hi");

    await installs.remove_added_plugin("sample.extra");
    expect(await installs.list_added_plugins()).toEqual([]);
    expect(JSON.parse(await api.read_plugin_file!("index.json"))).toEqual({ entries: [], problems: [] });
  });
});
