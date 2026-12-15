// Links such as x-notes://note/<id>, which open the desktop app on that page from a notification or any other program,
// in the scheme the app names.

// ── Links ────────────────────────────────────────────────────────────────────

// The link to a page, given its route such as "#/note/<id>".
export function app_link(scheme: string, route: string): string {
  return `${scheme}://${route.replace(/^#?\/?/, "")}`;
}

// The page's route a link names, such as "#/note/<id>", or null when the text is not one of the app's links.
export function route_of_link(scheme: string, text: string): string | null {
  const prefix = `${scheme.toLowerCase()}://`;
  if (!text.toLowerCase().startsWith(prefix)) return null;
  const path = text.slice(prefix.length).replace(/\/+$/, "");
  return /^[a-z0-9/_-]*$/i.test(path) ? `#/${path}` : null;
}

// ── Linking a phone ──────────────────────────────────────────────────────────

// The link a computer's "Show a code for a phone" draws as a QR code, such as
// x-notes://link?a=%2Fip4%2F192.168.1.5%2Fudp%2F23928%2Fwebrtc-direct%2F…: the computer's WebRTC-Direct addresses with
// their certificate hash, which a phone needs and cannot be typed. The phone's camera opens the app on it.
export function device_link(scheme: string, addresses: readonly string[]): string {
  return `${scheme}://link?a=${encodeURIComponent(addresses.join(","))}`;
}

// The addresses a device link carries, or null when the text is not one of the app's device links. Only multiaddrs are
// kept, so a link can name nothing else to dial.
export function addresses_of_device_link(scheme: string, text: string): string[] | null {
  const prefix = `${scheme.toLowerCase()}://link?`;
  if (!text.toLowerCase().startsWith(prefix)) return null;
  const list = new URLSearchParams(text.slice(prefix.length)).get("a") ?? "";
  const addresses = list.split(",").map((each) => each.trim()).filter((each) => /^\/(?:ip4|ip6|dns|dns4|dns6)\/[^/]+\/(?:tcp|udp)\/\d+\//.test(each));
  return addresses.length > 0 ? addresses : null;
}

// What following a device link needs of the device: whether it is in a group, and the two ways of asking to link.
export interface DeviceLinkTarget {
  in_group: () => boolean;
  start_linking: (address: string) => Promise<unknown>;
  invite_device: (address: string) => Promise<unknown>;
}

// Asks to link with the device a scanned link names, trying each of its addresses in turn, or invites it from a device
// in a group already, as Link a device does. Null when the text is no device link; otherwise whether it worked, and why
// not, in the last address's error.
export async function follow_device_link(scheme: string, text: string, device: DeviceLinkTarget): Promise<{ linked: boolean; error: unknown } | null> {
  const addresses = addresses_of_device_link(scheme, text);
  if (!addresses) return null;
  let error: unknown = null;
  for (const address of addresses) {
    try {
      await (device.in_group() ? device.invite_device(address) : device.start_linking(address));
      return { linked: true, error: null };
    } catch (failure) {
      error = failure;
    }
  }
  return { linked: false, error };
}
