// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NodeRuntimeState, PhoneDaemonPlugin, RuntimeInstallEvent } from "../src/phone_daemon.ts";
import { daemon_failed_text, prepare_phone_daemon, RuntimeScreen, runtime_text, start_phone_daemon_answered } from "../src/app/web/phone_runtime_screen.tsx";
import { start_failed_text } from "../src/app/web/start_failed_screen.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const missing: NodeRuntimeState = { state: "not_installed", detail: "", version_code: -1, min_version_code: 14, node_version: null, declared: true };
const usable: NodeRuntimeState = { ...missing, state: "ok", version_code: 14, node_version: "v24.22.1" };

// The plugin with a runtime state the test changes, and its install events set off by the test. The install resolves once the download is handed to Android's installer; null keeps it downloading.
function fake(state: NodeRuntimeState, install: Awaited<ReturnType<PhoneDaemonPlugin["install_runtime"]>> | null = { result: "confirming" }) {
  let now = state;
  let listener: ((event: RuntimeInstallEvent) => void) | null = null;
  const plugin: PhoneDaemonPlugin = {
    runtime_state: async () => now,
    install_runtime: vi.fn(() => (install ? Promise.resolve(install) : new Promise<never>(() => {}))),
    start: vi.fn(async () => undefined),
    stop: async () => undefined,
    get_state: async () => ({ running: false, start_at_boot: true }),
    get_daemon: async () => Promise.reject(new Error("not listening")),
    addListener: async (_event, given) => ((listener = given), { remove: async () => undefined }),
  };
  let resume: (() => void) | null = null;
  const foreground = { addListener: (_event: "resume", given: () => void) => void (resume = given) };
  return { plugin, foreground, set: (next: NodeRuntimeState) => void (now = next), resume: () => resume?.(), listens: () => resume !== null, event: (event: RuntimeInstallEvent) => listener?.(event) };
}

describe("the runtime screen", () => {
  it("offers only Install, with one line of text, for a missing runtime", () => {
    const { plugin, foreground } = fake(missing);
    render(<RuntimeScreen name="X-Control" state={missing} plugin={plugin} foreground={foreground} on_ready={() => {}} />);
    expect(screen.getByRole("heading").textContent).toBe(runtime_text.install_title);
    expect(screen.getByText(runtime_text.line("X-Control"))).toBeTruthy();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Install"]);
  });

  it("offers Update for one too old", () => {
    const { plugin, foreground } = fake(missing);
    render(<RuntimeScreen name="X-Control" state={{ ...missing, state: "too_old", version_code: 10 }} plugin={plugin} foreground={foreground} on_ready={() => {}} />);
    expect(screen.getByRole("heading").textContent).toBe(runtime_text.update_title);
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Update"]);
  });

  it("tells the user to allow installs when Android has not let the app install apps", async () => {
    const { plugin, foreground } = fake(missing, { result: "needs_permission" });
    render(<RuntimeScreen name="X-Control" state={missing} plugin={plugin} foreground={foreground} on_ready={() => {}} />);
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByText(runtime_text.allow("X-Control"))).toBeTruthy();
    expect(plugin.install_runtime).toHaveBeenCalledOnce();
  });

  it("shows the download's progress, then goes on once the app comes back with the runtime installed", async () => {
    const fakes = fake(missing, null);
    const ready = vi.fn();
    render(<RuntimeScreen name="X-Control" state={missing} plugin={fakes.plugin} foreground={fakes.foreground} on_ready={ready} />);
    fireEvent.click(screen.getByRole("button"));
    await act(async () => fakes.event({ status: "downloading", received: 50, total: 200 }));
    expect(screen.getByRole("button").textContent).toBe(runtime_text.downloading(25));
    fakes.set(usable);
    await act(async () => fakes.resume());
    expect(ready).toHaveBeenCalledOnce();
  });

  it("says when the install failed", async () => {
    const fakes = fake(missing);
    render(<RuntimeScreen name="X-Control" state={missing} plugin={fakes.plugin} foreground={fakes.foreground} on_ready={() => {}} />);
    await act(async () => fakes.event({ status: "failed", message: "signatures do not match" }));
    expect(screen.getByText(runtime_text.failed("signatures do not match"))).toBeTruthy();
  });
});

describe("prepare_phone_daemon", () => {
  it("starts the daemon at once when the runtime is usable", async () => {
    const { plugin, foreground } = fake(usable);
    const root = document.createElement("div");
    const check = await prepare_phone_daemon({ name: "X-Control", root, foreground, plugin });
    expect(plugin.start).toHaveBeenCalledWith({ title: "X-Control" });
    expect(check).toEqual({ answered: false, error: "not listening" });
    expect(root.textContent).toBe("");
  });

  it("shows the runtime screen first and starts the daemon once the runtime is installed", async () => {
    const fakes = fake(missing);
    const root = document.createElement("div");
    document.body.append(root);
    const prepared = prepare_phone_daemon({ name: "X-Control", root, foreground: fakes.foreground, plugin: fakes.plugin });
    await screen.findByText(runtime_text.install_title);
    // The screen is drawn a moment before it listens, and a resume in between would be lost.
    await vi.waitFor(() => expect(fakes.listens()).toBe(true));
    expect(fakes.plugin.start).not.toHaveBeenCalled();
    fakes.set(usable);
    await act(async () => fakes.resume());
    await prepared;
    expect(fakes.plugin.start).toHaveBeenCalledOnce();
    expect(root.textContent).toBe("");
    root.remove();
  });

  it("skips the daemon when the app's manifest does not declare it", async () => {
    const { plugin, foreground } = fake({ ...usable, declared: false });
    const check = await prepare_phone_daemon({ name: "X-Control", root: document.createElement("div"), foreground, plugin });
    expect(check.answered).toBe(false);
    expect(plugin.start).not.toHaveBeenCalled();
  });
});

describe("start_phone_daemon_answered", () => {
  const handshake = { port: 4000, token: "t", pid: 1, started_at: 0, runtime_version_code: 14, node_version: "v24" };
  const healthy = (async () => new Response(JSON.stringify({ ok: true }))) as typeof fetch;

  function start(fakes: ReturnType<typeof fake>) {
    const root = document.createElement("div");
    document.body.append(root);
    const done = vi.fn();
    const started = start_phone_daemon_answered({ name: "X-Control", root, foreground: fakes.foreground, plugin: fakes.plugin, fetch: healthy }).then(done);
    return { root, done, started };
  }

  it("shows the reason and the end of the daemon's log, and starts it again on Try again until it answers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fakes = fake(usable);
    fakes.plugin.get_state = async () => ({ running: false, start_at_boot: true, last_exit: { code: 1, at: 0, log: "an older line" }, log: "Error: no such table" });
    const { root, done, started } = start(fakes);
    expect(await screen.findByText(daemon_failed_text.title("X-Control"))).toBeTruthy();
    expect(screen.getByText("not listening")).toBeTruthy();
    expect(await screen.findByText("Error: no such table")).toBeTruthy();

    fakes.plugin.get_daemon = async () => Promise.reject(new Error("still not listening"));
    fireEvent.click(screen.getByRole("button", { name: start_failed_text.try_again }));
    expect(await screen.findByText("still not listening")).toBeTruthy();
    expect(done).not.toHaveBeenCalled();

    fakes.plugin.get_daemon = async () => handshake;
    fireEvent.click(await screen.findByRole("button", { name: start_failed_text.try_again }));
    await act(async () => started);
    expect(fakes.plugin.start).toHaveBeenCalledTimes(3);
    expect(done).toHaveBeenCalledWith({ answered: true, port: 4000, health: { ok: true } });
    expect(root.textContent).toBe("");
    root.remove();
  });

  it("draws nothing for a daemon that answers", async () => {
    const fakes = fake(usable);
    fakes.plugin.get_daemon = async () => handshake;
    const { root, done, started } = start(fakes);
    await started;
    expect(done).toHaveBeenCalledOnce();
    expect(root.textContent).toBe("");
    root.remove();
  });

  it("says why when the manifest does not declare the daemon, or the plugin itself fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const undeclared = start(fake({ ...usable, declared: false }));
    expect(await screen.findByText(/declares no daemon service/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByRole("button", { name: start_failed_text.try_again })).toBeTruthy();
    undeclared.root.remove();
    const fakes = fake(usable);
    fakes.plugin.runtime_state = async () => Promise.reject(new Error("not implemented"));
    const broken = start(fakes);
    expect(await screen.findByText("not implemented")).toBeTruthy();
    broken.root.remove();
  });
});
