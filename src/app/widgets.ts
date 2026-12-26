// The widgets an app offers: small live views of its own things, declared once in define_app, which a desktop sidebar, a
// phone's lock screen or a card on Glass places where the user wants them. Each is a page of the app at
// #/widget/<id>?place=<place>&size=<size>, drawn with no sidebar or header, but on a phone's home screen,
// which only Android can draw, from the entity the widget shows.

// ── Imports ──────────────────────────────────────────────────────────────────

import { entity_widget_problem, type EntityWidget } from "./entity_widgets.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// How tall a widget is drawn: a line or two, a few lines, a long list, or all the height the widgets around it leave.
export type WidgetSize = "small" | "medium" | "tall" | "fill";

export type WidgetPlace = "sidebar" | "lock_screen" | "glass" | "home_screen";

export const widget_sizes: readonly WidgetSize[] = ["small", "medium", "tall", "fill"];

export const widget_places: readonly WidgetPlace[] = ["sidebar", "lock_screen", "glass", "home_screen"];

export interface WidgetSpec {
  // Its id within the app, such as "today", and the name the user picks it by, such as "Tasks due today".
  id: string;
  name: string;
  // The sizes it can be drawn at, the usual one first.
  sizes: readonly WidgetSize[];
  places: readonly WidgetPlace[];
  // Given only when it shows nothing private, so it may appear before the phone is unlocked; lock_screen needs it.
  lock_screen?: "safe";
  // The entity whose records it shows, which X-App then draws in every place; without it render_app's widget_views do,
  // and it cannot be on a phone's home screen.
  shows?: EntityWidget;
}

// Where a widget is drawn, as the page's route says.
export interface WidgetPlacement {
  place: WidgetPlace;
  size: WidgetSize;
}

// ── Checking ─────────────────────────────────────────────────────────────────

export function check_widgets(app: string, widgets: readonly WidgetSpec[]): void {
  const seen = new Set<string>();
  for (const widget of widgets) {
    if (!/^[a-z][a-z0-9_]*$/.test(widget.id)) throw new Error(`${app}'s widget ${widget.id} needs an id of lower case letters, digits and underscores, starting with a letter.`);
    if (seen.has(widget.id)) throw new Error(`${app} offers the widget ${widget.id} twice.`);
    seen.add(widget.id);
    if (widget.sizes.length === 0 || widget.places.length === 0) throw new Error(`${app}'s widget ${widget.id} needs at least one size and one place.`);
    if (widget.places.includes("lock_screen") && widget.lock_screen !== "safe") throw new Error(`${app}'s widget ${widget.id} names the lock screen, which only one marked lock_screen: "safe" may be on.`);
    if (widget.places.includes("home_screen") && !widget.shows) throw new Error(`${app}'s widget ${widget.id} names the home screen, which only one that shows an entity may be on.`);
    const problem = widget.shows ? entity_widget_problem(widget.shows) : null;
    if (problem) throw new Error(`${app}'s widget ${widget.id} ${problem}.`);
  }
}

// ── Routes ───────────────────────────────────────────────────────────────────

export const widget_section = "widget";

// The hash route that draws a widget, at its usual size unless one is given.
export function widget_route(widget: WidgetSpec, place: WidgetPlace, size: WidgetSize = widget.sizes[0]!): string {
  return `#/${widget_section}/${widget.id}?${new URLSearchParams({ place, size }).toString()}`;
}

// The widget a route names, or null for another route; a place or size it lacks falls back to its first.
export function widget_of_route(widgets: readonly WidgetSpec[], route: { parts: readonly string[]; query: URLSearchParams }): (WidgetPlacement & { widget: WidgetSpec }) | null {
  const [section, id, ...rest] = route.parts;
  const widget = section === widget_section && rest.length === 0 ? widgets.find((each) => each.id === id) : undefined;
  if (!widget) return null;
  const place = widget.places.find((each) => each === route.query.get("place")) ?? widget.places[0]!;
  const size = widget.sizes.find((each) => each === route.query.get("size")) ?? widget.sizes[0]!;
  return { widget, place, size };
}
