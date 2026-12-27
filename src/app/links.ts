// Links such as x-notes://note/<id>, which open the desktop app on that page from a notification or any other program,
// in the scheme the app names, and the link a computer's code for a phone holds.

import { addresses_of_device_link } from "../sync_protocol.ts";

export { addresses_of_device_link, device_link } from "../sync_protocol.ts";

// ── Links ────────────────────────────────────────────────────────────────────

// The link to a page, given its route such as "#/note/<id>".
export function app_link(scheme: string, route: string): string {
  return `${scheme}://${route.replace(/^#?\/?/, "")}`;
}

// What encodeURIComponent leaves as it is, the "/" between parts, and a well-formed escape, so any item_link reads back.
const link_path = /^(?:[a-z0-9/_.!~*'()-]|%[0-9a-f]{2})*$/i;
// What a link that adds something says it adds, such as pad/add?text=Buy%20milk; the page asks before it does.
const add_link = /^([^/?]+\/add)\?((?:[a-z0-9/_.!~*'()=&+:@,;$?-]|%[0-9a-f]{2})+)$/i;

// The page's route a link names, such as "#/note/<id>", or null when the text is not one of the app's links.
export function route_of_link(scheme: string, text: string): string | null {
  const prefix = `${scheme.toLowerCase()}://`;
  if (!text.toLowerCase().startsWith(prefix)) return null;
  const adds = add_link.exec(text.slice(prefix.length));
  if (adds) return link_path.test(adds[1]!) ? `#/${adds[1]}?${adds[2]}` : null;
  const path = text.slice(prefix.length).replace(/\/+$/, "");
  if (!link_path.test(path)) return null;
  // The page's router decodes each part, so an escape that is no UTF-8 would stop it.
  try {
    path.split("/").forEach((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  return `#/${path}`;
}

// ── Linking a phone ──────────────────────────────────────────────────────────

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
