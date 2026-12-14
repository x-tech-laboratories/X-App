// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { GithubAppView } from "../src/github_app_protocol.ts";
import { Dialogs } from "../src/web/react/dialog.tsx";
import { GithubAppSettings } from "../src/web/react/github_app_settings.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const none: GithubAppView = { connected: false, source: null, app: null, installations: [], public_read: null, error: null };
const made: GithubAppView = {
  connected: true,
  source: "page",
  app: { id: "1", name: "X-Tasks main", slug: "x-tasks-main", html_url: "https://github.com/apps/x-tasks-main", owner: "someone", install_url: "https://github.com/apps/x-tasks-main/installations/new" },
  installations: [
    { id: 11, account: "someone", repository_selection: "all", html_url: "https://github.com/settings/installations/11" },
    { id: 12, account: "an-org", repository_selection: "selected", html_url: "https://github.com/settings/installations/12" },
  ],
  public_read: { works: true, detail: "NixOS/nixpkgs master is at 0123456789ab", checked_epoch: Math.floor(Date.now() / 1000) },
  error: null,
};

function calls() {
  return { start: vi.fn(async () => ({ action: "https://github.com/settings/apps/new?state=s", manifest: '{"name":"X-Tasks"}' })), disconnect: vi.fn(async () => {}) };
}

test("with no App, makes one by posting the manifest to GitHub from this browser, for an organisation when named", async () => {
  const submitted: HTMLFormElement[] = [];
  vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (this: HTMLFormElement) {
    submitted.push(this);
  });
  const { start, disconnect } = calls();
  render(<GithubAppSettings app={none} start={start} disconnect={disconnect} app_name="X-Tasks" />);

  expect(screen.getByText(/a private App for X-Tasks/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Organisation"), { target: { value: " my-org " } });
  await act(async () => fireEvent.click(screen.getByText("Make GitHub App")));

  expect(start).toHaveBeenCalledWith(window.location.origin, "my-org");
  expect(submitted).toHaveLength(1);
  expect(submitted[0]!.method).toBe("post");
  expect(submitted[0]!.action).toBe("https://github.com/settings/apps/new?state=s");
  expect((submitted[0]!.elements.namedItem("manifest") as HTMLInputElement).value).toBe('{"name":"X-Tasks"}');

  fireEvent.change(screen.getByLabelText("Organisation"), { target: { value: "  " } });
  await act(async () => fireEvent.click(screen.getByText("Make GitHub App")));
  expect(start).toHaveBeenLastCalledWith(window.location.origin, null);
});

test("shows why the App cannot be used, and a refused start as a toast", async () => {
  const start = vi.fn(async () => {
    throw new Error("GitHub can only send the browser back to an https address");
  });
  render(<><GithubAppSettings app={{ ...none, error: "The key cannot be read" }} start={start} disconnect={vi.fn()} app_name="X-Tasks" /><Toasts /></>);

  expect(screen.getByRole("alert").textContent).toBe("The key cannot be read");
  await act(async () => fireEvent.click(screen.getByText("Make GitHub App")));
  expect(await screen.findByText(/https address/)).toBeTruthy();
});

test("offers no making for an App the environment names", () => {
  render(<GithubAppSettings app={{ ...none, source: "environment", error: "GitHub answered 401" }} start={vi.fn()} disconnect={vi.fn()} app_name="X-Tasks" />);
  expect(screen.queryByText("Make GitHub App")).toBeNull();
});

test("shows the App, where it came from and is installed, and its public read", () => {
  render(<GithubAppSettings app={{ ...made, source: "environment" }} start={vi.fn()} disconnect={vi.fn()} app_name="X-Tasks" environment_name="X_TASKS_GITHUB_APP_ID" />);

  expect(screen.getByText("X-Tasks main").getAttribute("href")).toBe("https://github.com/apps/x-tasks-main");
  expect(screen.getByText("The server's environment (X_TASKS_GITHUB_APP_ID)")).toBeTruthy();
  expect(screen.getByText("someone (all repositories), an-org (selected repositories)")).toBeTruthy();
  expect(screen.getByText(/Read with the App's token: NixOS\/nixpkgs master/)).toBeTruthy();
  expect(screen.getByText("Install on GitHub").getAttribute("href")).toBe("https://github.com/apps/x-tasks-main/installations/new");
  expect(screen.queryByText("Disconnect")).toBeNull();
});

test("words a refused public read the app's way, says when none was tried yet, and leaves the row out when the app tries none", () => {
  const refused = { ...made, public_read: { works: false, detail: "Could not resolve", checked_epoch: 0 } };
  const { rerender } = render(<GithubAppSettings app={refused} start={vi.fn()} disconnect={vi.fn()} app_name="X-Tasks" public_read_refused="so they are read anonymously" />);
  expect(screen.getByText(/Refused, so they are read anonymously: Could not resolve/)).toBeTruthy();

  rerender(<GithubAppSettings app={refused} start={vi.fn()} disconnect={vi.fn()} app_name="X-Tasks" />);
  expect(screen.getByText(/Refused: Could not resolve/)).toBeTruthy();

  rerender(<GithubAppSettings app={{ ...made, installations: [], public_read: null }} start={vi.fn()} disconnect={vi.fn()} app_name="X-Tasks" probes_public_read />);
  expect(screen.getByText("Nowhere yet")).toBeTruthy();
  expect(screen.getByText("Not tried yet: install the App first")).toBeTruthy();

  rerender(<GithubAppSettings app={{ ...made, public_read: null }} start={vi.fn()} disconnect={vi.fn()} app_name="X-Tasks" />);
  expect(screen.queryByText("Public repositories")).toBeNull();
  expect(screen.getByText("Made on this page")).toBeTruthy();
});

test("disconnects an App made here once confirmed, showing a failure as a toast", async () => {
  const { start, disconnect } = calls();
  render(<><GithubAppSettings app={made} start={start} disconnect={disconnect} app_name="X-Tasks" /><Dialogs /><Toasts /></>);

  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  expect(await screen.findByText(/Forget X-Tasks main\?/)).toBeTruthy();
  await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Disconnect" }).at(-1)!));
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(await screen.findByText("GitHub App disconnected")).toBeTruthy();

  disconnect.mockRejectedValueOnce(new Error("Admins only"));
  fireEvent.click(screen.getAllByRole("button", { name: "Disconnect" })[0]!);
  await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Disconnect" }).at(-1)!));
  expect(await screen.findByText("Admins only")).toBeTruthy();
});
