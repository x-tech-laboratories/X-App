// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NodeRuntimeState, PhoneDaemonPlugin, RuntimeInstallEvent } from "../src/phone_daemon.ts";
import { prepare_phone_daemon, RuntimeScreen, runtime_text } from "../src/app/web/phone_runtime_screen.tsx";

afterEach(cleanup);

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
