// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { Dialogs } from "../src/web/react/dialog.tsx";
import { DeviceLinkPrompt, keep_link_code } from "../src/web/react/link_device.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

test("keeps the code a link carries through the sign-in, and clears it from the address", () => {
  const where = { hash: "#/link-device?code=K7QM-4XPD" };
  keep_link_code(where, sessionStorage);
  expect(sessionStorage.getItem("x-app-link-device")).toBe("K7QM-4XPD");
  expect(where.hash).toBe("#/");

  const elsewhere = { hash: "#/settings" };
  keep_link_code(elsewhere, sessionStorage);
  expect(elsewhere.hash).toBe("#/settings");
});

test("a browser that refuses the page its storage still starts, without the code", () => {
  vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  });
  const where = { hash: "#/link-device?code=K7QM-4XPD" };
  const elsewhere = { hash: "#/settings" };

  keep_link_code(where);
  keep_link_code(elsewhere);
  render(<DeviceLinkPrompt />);

  expect(where.hash).toBe("#/");
  expect(elsewhere.hash).toBe("#/settings");
});

test("asks to approve the waiting device once signed in, and approves it", async () => {
  sessionStorage.setItem("x-app-link-device", "K7QM-4XPD");
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url} ${String(init?.body ?? "")}`);
    return new Response(JSON.stringify(url.includes("pending") ? { device: "X-Tasks on phone", code: "K7QM-4XPD" } : { device: "X-Tasks on phone" }), { status: 200 });
  }));
  render(<><DeviceLinkPrompt /><Dialogs /><Toasts /></>);

  await waitFor(() => screen.getByText("Link X-Tasks on phone?"));
  expect(screen.getByText(/shows the code K7QM-4XPD/)).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Link device" }));
  await waitFor(() => screen.getByText(/finishes signing in on its own/));
  expect(calls).toEqual(["GET /api/login/device/pending?code=K7QM-4XPD ", 'POST /api/login/device/approve {"code":"K7QM-4XPD"}']);
  expect(sessionStorage.getItem("x-app-link-device")).toBeNull();
});

test("says when no device waits with the code", async () => {
  sessionStorage.setItem("x-app-link-device", "AAAA-BBBB");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "No device is waiting with that code; it may have run out." }), { status: 404 })));
  render(<><DeviceLinkPrompt /><Dialogs /><Toasts /></>);
  await waitFor(() => screen.getByText(/No device is waiting/));
});
