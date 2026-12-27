import { describe, expect, it } from "vitest";

import { addresses_of_device_link, app_link, device_link, follow_device_link, route_of_link } from "../src/app/links.ts";
import { item_link } from "../src/items.ts";

it("makes a page's link in the app's scheme and reads the route back", () => {
  expect(app_link("x-notes", "#/note/n1")).toBe("x-notes://note/n1");
  expect(route_of_link("x-notes", "x-notes://note/n1/")).toBe("#/note/n1");
  expect(route_of_link("x-notes", "X-NOTES://inbox")).toBe("#/inbox");
});

it("takes no other scheme's link, and nothing that is not a plain path", () => {
  expect(route_of_link("x-notes", "https://example.org")).toBeNull();
  expect(route_of_link("x-notes", "--hidden")).toBeNull();
  expect(route_of_link("x-notes", "x-notes://note/<script>")).toBeNull();
});

it("reads a link that adds something, whatever its text holds, and no other link with values", () => {
  const text = "Milk & 2 eggs / 50% off?\n- zürich/";
  const route = route_of_link("x-pad", `x-pad://pad/add?${new URLSearchParams({ text })}`);
  expect(new URLSearchParams(route!.split("?")[1]).get("text")).toBe(text);
  expect(route_of_link("x-pad", "x-pad://pad/add?text=a/")).toBe("#/pad/add?text=a/");
  expect(route_of_link("x-pad", "x-pad://pad/remove?text=a")).toBeNull();
  expect(route_of_link("x-pad", "x-pad://pad/add?text=<b>")).toBeNull();
});

it("opens the page of an item link whatever its id holds, the id read back whole", () => {
  for (const id of ["a1", "note:2026/12", "a.b~c", "it's (draft)!", "zürich & co", "100%"]) {
    const link = item_link("x-tasks", "task", id);
    expect(app_link("x-tasks", `#/task/${encodeURIComponent(id)}`)).toBe(link);
    const route = route_of_link("x-tasks", link);
    expect(route).not.toBeNull();
    // As the page's router reads a route: split on "/", then each part decoded.
    expect(route!.replace(/^#\//, "").split("/").map(decodeURIComponent)).toEqual(["task", id]);
  }
  expect(route_of_link("x-tasks", "x-tasks://task/a%2")).toBeNull();
  expect(route_of_link("x-tasks", "x-tasks://task/a%zz")).toBeNull();
  expect(route_of_link("x-tasks", "x-tasks://task/a%C3")).toBeNull();
});

describe("a computer's code for a phone", () => {
  const webrtc = "/ip4/192.168.1.5/udp/23928/webrtc-direct/certhash/uEiHash/p2p/12D3KooWDesk";
  const second = "/ip6/fd00::5/udp/23928/webrtc-direct/certhash/uEiHash/p2p/12D3KooWDesk";

  it("is a link in the app's scheme holding the computer's addresses, read back whole", () => {
    const link = device_link("x-notes", [webrtc, second]);
    expect(link.startsWith("x-notes://link?a=%2Fip4%2F192.168.1.5")).toBe(true);
    expect(addresses_of_device_link("x-notes", link)).toEqual([webrtc, second]);
    expect(addresses_of_device_link("X-NOTES", link)).toEqual([webrtc, second]);
  });

  it("takes no other link, and keeps only multiaddrs from one", () => {
    expect(addresses_of_device_link("x-notes", "x-notes://note/n1")).toBeNull();
    expect(addresses_of_device_link("x-other", device_link("x-notes", [webrtc]))).toBeNull();
    expect(addresses_of_device_link("x-notes", `x-notes://link?a=${encodeURIComponent("https://evil.example,javascript:alert(1)")}`)).toBeNull();
    expect(addresses_of_device_link("x-notes", `x-notes://link?a=${encodeURIComponent(`https://evil.example,${webrtc}`)}`)).toEqual([webrtc]);
  });

  it("asks to link at each address in turn until one answers, or invites from a group", async () => {
    const asked: string[] = [];
    const device = (in_group: boolean) => ({
      in_group: () => in_group,
      start_linking: async (address: string) => {
        asked.push(`link ${address}`);
        if (address === webrtc) throw new Error("nothing answers");
      },
      invite_device: async (address: string) => void asked.push(`invite ${address}`),
    });

    expect(await follow_device_link("x-notes", device_link("x-notes", [webrtc, second]), device(false))).toEqual({ linked: true, error: null });
    expect(await follow_device_link("x-notes", device_link("x-notes", [webrtc]), device(true))).toEqual({ linked: true, error: null });
    expect(asked).toEqual([`link ${webrtc}`, `link ${second}`, `invite ${webrtc}`]);
    expect(await follow_device_link("x-notes", device_link("x-notes", [webrtc]), device(false))).toEqual({ linked: false, error: new Error("nothing answers") });
    expect(await follow_device_link("x-notes", "x-notes://note/n1", device(false))).toBeNull();
  });
});
