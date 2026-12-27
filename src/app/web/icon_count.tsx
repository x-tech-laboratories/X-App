// The count on the icon of the app installed from its web page, which only an installed page's icon shows.

import { useEffect, useRef } from "react";

import { use_media_query } from "../../web/react/phone.ts";
import { keep_icon_count } from "../icon_count.ts";
import { calls, data_watch } from "./page.ts";

// Full screen is left out, since an ordinary tab matches it too.
const app_window_query = "(display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay)";

// Whether this is an installed page's own window, which it stays once seen, such as while it fills the screen.
function use_installed_page(): boolean {
  const is_app_window = use_media_query(app_window_query);
  const is_installed = useRef(false);
  if (is_app_window) is_installed.current = true;
  return is_installed.current;
}

export function PageIconCount({ call }: { call: string }) {
  const is_installed = use_installed_page();
  useEffect(() => {
    if (!is_installed || !("setAppBadge" in navigator)) return;
    const read = (calls() as unknown as Record<string, () => Promise<unknown>>)[call]!;
    const count = keep_icon_count({ name: call, read, show: (shown) => (shown > 0 ? navigator.setAppBadge(shown) : navigator.clearAppBadge()) });
    count.set_shown(true);
    const unsubscribe = data_watch.subscribe(() => void count.refresh());
    return () => {
      unsubscribe();
      count.stop();
    };
  }, [call, is_installed]);
  return null;
}

// Takes an earlier visit's count off the icon while nobody is signed in.
export function SignedOutIcon() {
  const is_installed = use_installed_page();
  useEffect(() => {
    if (is_installed && "clearAppBadge" in navigator) void navigator.clearAppBadge().catch(() => undefined);
  }, [is_installed]);
  return null;
}
