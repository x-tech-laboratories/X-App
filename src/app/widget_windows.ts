// An app's widgets on a desktop that runs the app's main process in a worker of its own, as X-DE does: the app says which
// widgets it offers, and the desktop answers with the windows it wants, each laid over the widget's slot in its sidebar.

import type { BrowserWindowLike } from "../electron/window.ts";
import { widget_route, type WidgetPlace, type WidgetSize, type WidgetSpec } from "./widgets.ts";

// ── What they tell each other ────────────────────────────────────────────────

// Asks an app to start with no window of its own, only for its widgets.
export const widgets_argument = "--widgets";

export interface WidgetWindowSpec {
  // The placed widget's id on the desktop, which the same window keeps while the widget moves.
  id: string;
  // The app's own id for the widget, as define_app names it.
  widget: string;
  place: WidgetPlace;
  size: WidgetSize;
  width: number;
  height: number;
  // Where the window goes, in the desktop's own terms, which the app passes on unread; null while the widget is out of view.
  shell: Record<string, unknown> | null;
}

// From the app, once it is ready for windows.
export interface WidgetsOffered {
  // The app's own name, such as "X-Pad", for the desktop's list of widgets to add.
  app_name: string;
  widgets_offered: readonly Omit<WidgetSpec, "shows">[];
}

// From the desktop: every widget window it wants now, or the app's main window, for an app already running without one.
export interface WidgetsWanted {
  widget_windows?: WidgetWindowSpec[];
  open_app?: true;
}

// The part of a worker's port to the desktop the app uses.
export interface WidgetPortLike {
  postMessage(message: WidgetsOffered): void;
  on(event: "message", listener: (message: unknown) => void): unknown;
  unref?(): void;
}

// ── Windows ──────────────────────────────────────────────────────────────────

export interface WidgetWindowLike extends BrowserWindowLike {
  hide(): void;
  close(): void;
  setSize(width: number, height: number): void;
  // WPE-Node's own: moves the window in place.
  setWpeNodeShell?(shell: Record<string, unknown>): void;
}

export interface WidgetWindowOpening {
  route: string;
  width: number;
  height: number;
  shell: Record<string, unknown>;
  // Whether the widget is still in view once its page is ready.
  is_shown: () => boolean;
}

export interface WidgetWindows<Window> {
  // Whether the window is a widget's rather than one of the app's own.
  has(window: Window): boolean;
  arrange(wanted: readonly WidgetWindowSpec[]): void;
}

// Keeps one window for each widget the desktop wants: opened when first in view, moved and hidden in place, and closed once the widget is taken away.
export function create_widget_windows<Window extends WidgetWindowLike>(widgets: readonly WidgetSpec[], open: (opening: WidgetWindowOpening) => Window): WidgetWindows<Window> {
  const shown = new Map<string, { window: Window; spec: WidgetWindowSpec }>();

  function arrange_one(spec: WidgetWindowSpec): void {
    const widget = widgets.find((each) => each.id === spec.widget);
    if (!widget) return;
    const known = shown.get(spec.id);
    if (!known) {
      if (!spec.shell) return;
      const entry = { spec } as { window: Window; spec: WidgetWindowSpec };
      shown.set(spec.id, entry);
      entry.window = open({ route: widget_route(widget, spec.place, spec.size), width: spec.width, height: spec.height, shell: spec.shell, is_shown: () => entry.spec.shell !== null });
      entry.window.on("closed", () => {
        if (shown.get(spec.id) === entry) shown.delete(spec.id);
      });
      return;
    }

    const { window, spec: before } = known;
    known.spec = spec;
    if (!spec.shell) {
      if (before.shell) window.hide();
      return;
    }
    if (spec.width !== before.width || spec.height !== before.height) window.setSize(spec.width, spec.height);
    window.setWpeNodeShell?.(spec.shell);
    if (!before.shell) window.show();
  }

  return {
    has: (window) => [...shown.values()].some((each) => each.window === window),
    arrange(wanted) {
      const ids = new Set(wanted.map((spec) => spec.id));
      for (const [id, { window }] of shown) {
        if (ids.has(id)) continue;
        shown.delete(id);
        window.close();
      }
      for (const spec of wanted) arrange_one(spec);
    },
  };
}
