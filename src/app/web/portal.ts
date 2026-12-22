// The phone's page for an app whose phone keeps no data: a window onto a daemon or server on another computer, chosen
// under Settings → Connections and signed in once as this phone. Every call goes there with the phone's token, its
// events keep the page current, and the notices that host tells of show as phone notifications where this phone's
// switch for their kind is on. Only the phone build loads it.

// ── Imports ──────────────────────────────────────────────────────────────────

import { create_connections } from "../../connections.ts";
import { notice_id, type LocalNotificationsLike } from "../../phone_notices.ts";
import { phone_certificates } from "../../phone_certificates.ts";
import { local_connection_storage } from "../../web/connection_storage.ts";
import { call_remote, follow_remote, type RemoteLink } from "../../web/remote_daemon.ts";
import type { App } from "../define.ts";
import { route_of_link } from "../links.ts";
import { data_change_of, notice_event, notice_is_on, notice_withdrawn_event, type AppNotice, type DataChange, type PageApi } from "../protocol.ts";
import { bytes_to_base64, host_tables_of, read_host_abilities } from "./hosts.ts";
import { server_fetch } from "../server_fetch.ts";
import type { PhoneLifecycle } from "./android.ts";

// ── Switches ─────────────────────────────────────────────────────────────────

// The notice switches this phone keeps, each of the app's `notify_` desktop switches at its default where unset.
export function read_notice_switches(app: Pick<App, "desktop_settings">, saved: string | null): Record<string, boolean> {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(saved ?? "{}") as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  const notice_keys = Object.entries(app.desktop_settings ?? {}).filter(([key]) => key.startsWith("notify_"));
  // Saved by kind, as notify_<kind> or by the kind alone, as an older phone kept them.
  return Object.fromEntries(notice_keys.map(([key, spec]) => {
    const value = parsed[key] ?? parsed[key.slice("notify_".length)];
    return [key, typeof value === "boolean" ? value : spec.default];
  }));
}

// ── Notices ──────────────────────────────────────────────────────────────────

// Shows notices at once without asking for exact alarms, which would open a settings screen; a tap opens the page its
// link names.
export function phone_notice_shower(plugin: LocalNotificationsLike, open_link: (url: string) => void): (notice: AppNotice) => void {
  void plugin.addListener("localNotificationActionPerformed", (action) => open_link(String((action.notification.extra as { url?: unknown } | undefined)?.url ?? "")));
  void plugin.checkPermissions().then(({ display }) => (display === "granted" || display === "denied" ? undefined : plugin.requestPermissions()));
  return (notice) =>
    void plugin.schedule({ notifications: [{ id: notice_id(notice.key), title: notice.title, body: notice.body, extra: { url: notice.url }, isExactNotification: false }] }).catch((error: unknown) => console.error("could not show a notice", error));
}

// Takes a notice the host withdrew off the screen, and out of those still to show.
export function phone_notice_withdrawer(plugin: LocalNotificationsLike): (key: string) => void {
  return (key) => {
    const notifications = [{ id: notice_id(key), title: "", body: "" }];
    void plugin.cancel({ notifications }).catch(() => undefined);
    void plugin.removeDeliveredNotifications?.({ notifications }).catch(() => undefined);
  };
}

// ── Api ──────────────────────────────────────────────────────────────────────

export interface PortalOptions {
  lifecycle: PhoneLifecycle;
  // Capacitor's local notifications, for the host's notices; none are shown without them.
  notifications?: LocalNotificationsLike;
  // The page's own storage unless a test hands in its own.
  storage?: Pick<Storage, "getItem" | "setItem">;
  fetch?: typeof fetch;
  // Starts the page again on another host, as choosing one does.
  reload?: () => void;
}

export async function portal_api(app: App, options: PortalOptions): Promise<PageApi> {
  const storage = options.storage ?? localStorage;
  const switches_key = `${app.id}-notice-kinds`;
  const connections = create_connections({ storage: local_connection_storage(`${app.id}-connections`), offers_local: false, device_name: `${app.name} on Android` });
  let client_id = "";
  const link: RemoteLink = {
    daemon: () => {
      const current = connections.current();
      return current?.kind === "remote" ? { address: current.address, token: current.token } : null;
    },
    client_id: () => client_id,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  };
  // Another host chosen, or one added first: the page starts again on it.
  connections.subscribe(() => (options.reload ?? (() => location.reload()))());

  const listeners = new Set<(change: DataChange | null) => void>();
  const named = new Map<string, Set<(data: unknown) => void>>();
  const announce = (change: DataChange | null = null): void => {
    for (const listener of listeners) listener(change);
  };
  const rpc = (path: string) => (method: string, args: unknown[]) => call_remote(link, `/api/${path}/${method}`, args);
  const { bridges } = app;
  const abilities = link.daemon() ? await read_host_abilities(() => call_remote(link, "/api/host/get_host_abilities", [])) : { admin: false, tables: [] };

  const switches = () => read_notice_switches(app, storage.getItem(switches_key));
  const open_link = (url: string): void => {
    const route = app.link_scheme ? route_of_link(app.link_scheme, url) : null;
    if (route) location.hash = route;
  };
  const show = options.notifications ? phone_notice_shower(options.notifications, open_link) : null;
  const withdraw = options.notifications ? phone_notice_withdrawer(options.notifications) : null;

  if (link.daemon()) {
    follow_remote(
      link,
      (event, data) => {
        if (event === "hello") client_id = data;
        else if (event === "changed") announce(data_change_of(data));
        else {
          const parsed: unknown = data === "" ? null : JSON.parse(data);
          if (event === notice_event && show && notice_is_on((parsed as AppNotice).kind, switches())) show(parsed as AppNotice);
          if (event === notice_withdrawn_event && withdraw && typeof parsed === "string") withdraw(parsed);
          for (const listener of named.get(event) ?? []) listener(parsed);
        }
      },
      // A reconnect may have missed changes, so the page reads again.
      { on_connect: () => announce() },
    );
    // Back from the background, the page catches up on what it missed.
    options.lifecycle.addListener("resume", () => announce());
  }

  const remote_fetch = server_fetch(link.daemon, options.fetch ?? ((input, init) => fetch(input, init)));

  return {
    host: "android",
    calls: bridges.calls.web_rpc(rpc("call")) as PageApi["calls"],
    // The element cannot send this phone's token, so it plays a link the host signs for it.
    media_src: async (path: string) => {
      const daemon = link.daemon();
      if (!daemon) throw new Error("Choose a server under Settings → Connections first.");
      const { link: signed } = (await call_remote(link, "/api/media_link", [path])) as { link: string };
      return `${daemon.address}${signed}`;
    },
    // The routes of the host this phone works on, with its token.
    fetch: remote_fetch,
    ...(app.synced_files
      ? {
          put_file: async (bytes: Uint8Array) => {
            const reply = await remote_fetch("/api/files", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ base64: bytes_to_base64(bytes) }),
            });
            if (!reply.ok) throw new Error((await reply.text()) || `Could not store file (${reply.status}).`);
            return ((await reply.json()) as { name: string }).name;
          },
        }
      : {}),
    device: null,
    // The host's backups, which only an admin there reaches.
    backups: abilities.admin ? bridges.backups.web_rpc(rpc("backups")) : null,
    connections: connections.methods,
    certificates: phone_certificates(),
    admin: abilities.admin,
    tables: host_tables_of(app, abilities, (name) => bridges.host_tables[name]!.web_rpc(rpc(name))),
    notice_switches: {
      get: async () => switches(),
      set: async (key, on) => storage.setItem(switches_key, JSON.stringify({ ...switches(), [key]: on })),
    },
    on_change: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    on_event: (event, listener) => {
      let kept = named.get(event);
      if (!kept) named.set(event, (kept = new Set()));
      kept.add(listener);
      return () => void kept.delete(listener);
    },
  };
}
