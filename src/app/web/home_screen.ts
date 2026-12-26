// The page's side of an Android home screen: it follows the links that open the app's items, and, where the page keeps
// the data, keeps the home screen's widgets current (home_widgets). An app's own daemon on the phone does that itself.

// ── Imports ──────────────────────────────────────────────────────────────────

import { registerPlugin } from "@capacitor/core";

import { on_page_leave } from "../../web/autosave.ts";
import { keep_home_widgets, type HomeScreen, type HomeWidgetsApp } from "../home_widgets.ts";
import { route_of_link } from "../links.ts";
import type { PhoneLifecycle } from "./android.ts";
import { calls, data_watch } from "./page.ts";

// ── Plugin ───────────────────────────────────────────────────────────────────

export interface HomeWidgetsPlugin extends HomeScreen {
  // A tick was changed on the home screen while this page is open.
  addListener: (event: "edited", listener: () => void) => unknown;
}

export const home_widgets_plugin = registerPlugin<HomeWidgetsPlugin>("XLibsHomeWidgets");

export interface HomeScreenOptions {
  lifecycle: Pick<PhoneLifecycle, "addListener" | "getLaunchUrl">;
  plugin?: HomeWidgetsPlugin;
}

// ── Start ────────────────────────────────────────────────────────────────────

// Follows links to the app's items, as a widget's tap and a notice open them, and keeps the home screen's widgets current.
export async function start_home_screen(app: HomeWidgetsApp & { phone?: "device" | "portal" | "daemon" }, { lifecycle, plugin = home_widgets_plugin }: HomeScreenOptions): Promise<void> {
  const scheme = app.link_scheme ?? app.id;
  const follow = (url: string): void => {
    const route = route_of_link(scheme, url);
    if (route) location.hash = route;
  };
  lifecycle.addListener("appUrlOpen", (event) => follow(event.url));
  // The page loaded again by itself is already somewhere, and the link that first started the app is old by then.
  const launch = location.hash === "" ? await lifecycle.getLaunchUrl?.().catch(() => undefined) : undefined;
  if (launch?.url) follow(launch.url);

  const keeper = app.phone === "daemon" ? null : keep_home_widgets(app, calls, plugin);
  if (!keeper) return;
  const send_now = (): void => {
    keeper.change(null);
    void keeper.flush();
  };
  data_watch.subscribe(() => keeper.change(null));
  // Handed over at once as the app goes to the background.
  on_page_leave(keeper.leave);
  plugin.addListener("edited", send_now);
  send_now();
}
