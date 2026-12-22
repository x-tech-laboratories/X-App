// A grid of cards the reader arranges: each card is dragged by its handle or moved with the arrow keys on it, and
// resized from its corner or with Shift and the arrow keys; cards float up to fill the gaps, and a phone shows them in
// a column in the same order. Built on react-grid-layout (MIT), chosen over Gridstack because it is React through and
// through, keeps the layout as plain data the app saves, and covers dragging, resizing and compacting feature by
// feature; X-App adds the keyboard path, the phone layout, placing new cards and Halon's markup.

import { useCallback, useState, type KeyboardEvent, type ReactNode } from "react";
import ReactGridLayout, { moveElement, useContainerWidth, verticalCompactor, type Layout, type LayoutItem } from "react-grid-layout";
import { DragIcon, Icon } from "./icons.tsx";
import { use_phone } from "./phone.ts";

// ── Places ───────────────────────────────────────────────────────────────────

// Where a card sits, in grid cells: its column and row from the top left, its width and its height.
export interface CardPlace {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CardSize {
  w: number;
  h: number;
}

// Per-card grid dimensions: its starting size and the smallest and largest it may be resized to.
export interface CardSizing {
  default?: CardSize;
  min?: CardSize;
  max?: CardSize;
}

// Compatible sizes on a 12-column grid that tile together cleanly without awkward gaps.
export const card_sizes = {
  compact: { default: { w: 3, h: 2 }, min: { w: 3, h: 2 } },
  third: { default: { w: 4, h: 3 }, min: { w: 3, h: 2 } },
  wide: { default: { w: 6, h: 2 }, min: { w: 4, h: 2 } },
  half: { default: { w: 6, h: 4 }, min: { w: 4, h: 3 } },
  tall: { default: { w: 4, h: 6 }, min: { w: 3, h: 4 } },
  full: { default: { w: 12, h: 4 }, min: { w: 6, h: 3 } },
} as const satisfies Record<string, CardSizing>;

export interface CardBreakpoint {
  min_width: number;
  columns: number;
}

// Responsive column counts by container width: 12 on wide screens, 6 on medium, 1 on narrow.
export const default_card_breakpoints: readonly CardBreakpoint[] = [
  { min_width: 1024, columns: 12 },
  { min_width: 640, columns: 6 },
  { min_width: 0, columns: 1 },
];

// The column count for a measured grid width, or the fallback when no breakpoints are given.
export function columns_for_width(width: number, fallback: number, breakpoints?: readonly CardBreakpoint[]): number {
  if (!breakpoints || breakpoints.length === 0 || width <= 0) return fallback;
  const sorted = [...breakpoints].sort((first, second) => second.min_width - first.min_width);
  return sorted.find((point) => width >= point.min_width)?.columns ?? fallback;
}

function clamp_card(w: number, h: number, columns: number, sizing?: CardSizing): CardSize {
  const min_w = Math.max(1, Math.min(sizing?.min?.w ?? 1, columns));
  const max_w = Math.max(min_w, Math.min(sizing?.max?.w ?? columns, columns));
  const min_h = Math.max(1, sizing?.min?.h ?? 1);
  const max_h = sizing?.max?.h !== undefined ? Math.max(min_h, sizing.max.h) : Infinity;
  return {
    w: Math.max(min_w, Math.min(Math.round(w), max_w)),
    h: Math.max(min_h, Math.min(Math.round(h), max_h)),
  };
}

function as_layout(places: CardPlace[]): LayoutItem[] {
  return places.map(({ id, x, y, w, h }) => ({ i: id, x, y, w, h }));
}

function as_places(layout: Layout): CardPlace[] {
  return layout.map(({ i, x, y, w, h }) => ({ id: i, x, y, w, h }));
}

// Cards in reading order: by row, then column.
function by_reading_order(first: CardPlace, second: CardPlace): number {
  return first.y - second.y || first.x - second.x;
}

// Every card's place: the saved ones kept within the columns and each card's bounds, cards without one packed in rows
// below them by their own default sizes, and all of them floated up to fill the gaps; dropped cards are left out.
export function place_cards(
  ids: string[],
  saved: CardPlace[],
  columns: number,
  default_size: CardSize,
  sizing_of?: (id: string) => CardSizing | undefined,
): CardPlace[] {
  const wanted = new Set(ids);
  const kept = saved
    .filter((place) => wanted.has(place.id))
    .map((place) => {
      const clamped = clamp_card(place.w, place.h, columns, sizing_of?.(place.id));
      return { id: place.id, w: clamped.w, h: clamped.h, x: Math.max(0, Math.min(Math.round(place.x), columns - clamped.w)), y: Math.max(0, Math.round(place.y)) };
    });
  const placed = new Set(kept.map((place) => place.id));
  let cursor_x = 0;
  let cursor_y = kept.reduce((lowest, place) => Math.max(lowest, place.y + place.h), 0);
  let row_height = 0;
  const added: CardPlace[] = [];
  for (const id of ids) {
    if (placed.has(id)) continue;
    const sizing = sizing_of?.(id);
    const chosen = sizing?.default ?? default_size;
    const clamped = clamp_card(chosen.w, chosen.h, columns, sizing);
    if (cursor_x > 0 && cursor_x + clamped.w > columns) {
      cursor_x = 0;
      cursor_y += row_height;
      row_height = 0;
    }
    added.push({ id, x: cursor_x, y: cursor_y, w: clamped.w, h: clamped.h });
    cursor_x += clamped.w;
    row_height = Math.max(row_height, clamped.h);
  }
  return as_places(verticalCompactor.compact(as_layout([...kept, ...added]), columns)).sort(by_reading_order);
}

export interface CardStep {
  // Cells to move by, across and down.
  x?: number;
  y?: number;
  // Cells to grow by, wider and taller.
  w?: number;
  h?: number;
}

// The places after one card moves or grows by a step, others moving out of its way and everything floating up.
export function step_card(places: CardPlace[], id: string, step: CardStep, columns: number, min_size: CardSize, max_size?: CardSize): CardPlace[] {
  const layout = as_layout(places);
  const card = layout.find((item) => item.i === id);
  if (!card) return places;
  let next: Layout;
  if (step.w || step.h) {
    const min_w = Math.max(1, Math.min(min_size.w, columns));
    const max_w = Math.min(columns - card.x, max_size?.w ?? columns);
    const w = Math.max(min_w, Math.min(card.w + (step.w ?? 0), Math.max(min_w, max_w)));
    const min_h = Math.max(1, min_size.h);
    const max_h = max_size?.h !== undefined ? Math.max(min_h, max_size.h) : Infinity;
    const h = Math.max(min_h, Math.min(card.h + (step.h ?? 0), max_h));
    next = layout.map((item) => (item.i === id ? { ...item, w, h } : item));
  } else {
    const x = Math.max(0, Math.min(card.x + (step.x ?? 0), columns - card.w));
    // Moving up a row needs to jump the card above, which floating up would otherwise undo.
    const above = (step.y ?? 0) < 0 ? layout.filter((item) => item.i !== id && item.y + item.h <= card.y && item.x < card.x + card.w && card.x < item.x + item.w) : [];
    const y = above.length ? Math.max(...above.map((item) => item.y)) : Math.max(0, card.y + (step.y ?? 0) * (step.y && step.y > 0 ? card.h : 1));
    next = moveElement(layout, card, x, y, true, false, "vertical", columns);
  }
  return as_places(verticalCompactor.compact(next, columns)).sort(by_reading_order);
}

// What an arrow key does to a card: move it, or with Shift grow or shrink it.
export function step_of_key(key: string, shift: boolean): CardStep | null {
  const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
  if (!delta) return null;
  const [across, down] = delta as [number, number];
  return shift ? { w: across, h: down } : { x: across, y: down };
}

// ── Saved layout ─────────────────────────────────────────────────────────────

function read_places(storage_key: string, storage: Pick<Storage, "getItem"> | undefined): CardPlace[] {
  try {
    const raw = storage?.getItem(storage_key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CardPlace =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as CardPlace).id === "string" &&
        typeof (item as CardPlace).x === "number" &&
        typeof (item as CardPlace).y === "number" &&
        typeof (item as CardPlace).w === "number" &&
        typeof (item as CardPlace).h === "number",
    );
  } catch {
    return [];
  }
}

// Keeps a CardGrid's layout in localStorage, with a reset back to each card's default size and order.
export function use_card_layout(storage_key: string, storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">): {
  places: CardPlace[];
  set_places: (next: CardPlace[]) => void;
  reset: () => void;
} {
  const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  const [places, set_state] = useState<CardPlace[]>(() => read_places(storage_key, store));
  const set_places = useCallback(
    (next: CardPlace[]) => {
      set_state(next);
      try {
        store?.setItem(storage_key, JSON.stringify(next));
      } catch {
        // Storage may be full or unavailable.
      }
    },
    [storage_key, store],
  );
  const reset = useCallback(() => {
    set_state([]);
    try {
      store?.removeItem(storage_key);
    } catch {
      // Storage may be unavailable.
    }
  }, [storage_key, store]);
  return { places, set_places, reset };
}

// ── Card chrome ──────────────────────────────────────────────────────────────

// A card inside a CardGrid: a pinned title row (with room for the drag handle) over a scrollable body.
export function GridCard({ title, tools, children }: { title: string; tools?: ReactNode; children: ReactNode }) {
  return (
    <article className="dashboard-card" aria-label={title}>
      <div className="dashboard-card-head">
        <h3 className="dashboard-card-title" title={title}>{title}</h3>
        {tools}
      </div>
      <div className="dashboard-card-body">{children}</div>
    </article>
  );
}

// ── Grid ─────────────────────────────────────────────────────────────────────

interface CardGridProps<Item> {
  items: Item[];
  id_of: (item: Item) => string;
  // A card's plain name, for its handle's label.
  name_of: (item: Item) => string;
  render_card: (item: Item) => ReactNode;
  // The grid's name for screen readers, such as "Items".
  label: string;
  // The places saved; cards without one are placed after them.
  places: CardPlace[];
  // Called once a card has been moved or resized, with every card's place.
  on_places_change: (places: CardPlace[]) => void;
  columns?: number;
  // Optional width-based column counts (such as default_card_breakpoints).
  breakpoints?: readonly CardBreakpoint[];
  // A row's height in pixels.
  row_height?: number;
  default_size?: CardSize;
  min_size?: CardSize;
  // Per-card default, minimum, and maximum sizes; falls back to default_size and min_size.
  size_of?: (item: Item) => CardSizing | undefined;
  // False shows the cards where they are, with no handles.
  editable?: boolean;
  // A fixed width in pixels instead of the space the grid is given, such as in tests.
  width?: number;
}

const handle_class = "card-grid-handle";

export function CardGrid<Item>({
  items, id_of, name_of, render_card, label, places, on_places_change,
  columns = 12, breakpoints, row_height = 40, default_size = { w: 4, h: 4 }, min_size = { w: 2, h: 2 }, size_of, editable = true, width: fixed_width,
}: CardGridProps<Item>) {
  const phone = use_phone();
  const { width: measured, containerRef: container, mounted } = useContainerWidth();
  const width = fixed_width ?? measured;
  const effective_columns = columns_for_width(width, columns, breakpoints);
  const by_id = new Map(items.map((item) => [id_of(item), item]));
  const sizing_of = size_of ? (id: string) => {
    const item = by_id.get(id);
    return item ? size_of(item) : undefined;
  } : undefined;
  const arranged = place_cards(items.map(id_of), places, effective_columns, default_size, sizing_of);

  const on_key = (event: KeyboardEvent<HTMLButtonElement>, id: string) => {
    const step = step_of_key(event.key, event.shiftKey);
    if (!step) return;
    event.preventDefault();
    const sizing = sizing_of?.(id);
    on_places_change(step_card(arranged, id, step, effective_columns, sizing?.min ?? min_size, sizing?.max));
  };

  if (phone || effective_columns <= 1) {
    return (
      <ul className="card-grid is-phone" aria-label={label}>
        {arranged.map((place) => (
          <li key={place.id} className="card-grid-item">
            <div className="card-grid-body">{render_card(by_id.get(place.id)!)}</div>
          </li>
        ))}
      </ul>
    );
  }

  const changed = (layout: Layout) => on_places_change(as_places(layout).sort(by_reading_order));
  return (
    <div ref={container} className="card-grid" role="list" aria-label={label}>
      {(mounted || fixed_width !== undefined) && (
        <ReactGridLayout
          width={width}
          layout={as_layout(arranged).map((item) => {
            const sizing = sizing_of?.(item.i);
            const min = sizing?.min ?? min_size;
            return {
              ...item,
              minW: Math.min(min.w, effective_columns),
              minH: min.h,
              ...(sizing?.max?.w !== undefined ? { maxW: Math.min(sizing.max.w, effective_columns) } : {}),
              ...(sizing?.max?.h !== undefined ? { maxH: sizing.max.h } : {}),
            };
          })}
          gridConfig={{ cols: effective_columns, rowHeight: row_height }}
          dragConfig={{ enabled: editable, handle: `.${handle_class}` }}
          resizeConfig={{ enabled: editable, handles: ["se"] }}
          compactor={verticalCompactor}
          onDragStop={changed}
          onResizeStop={changed}
        >
          {arranged.map((place) => {
            const item = by_id.get(place.id)!;
            const name = name_of(item);
            return (
              <div key={place.id} className="card-grid-item" role="listitem">
                {editable && (
                  <button
                    type="button"
                    className={handle_class}
                    aria-label={`Move ${name}`}
                    title="Drag to move, or use the arrow keys; Shift and the arrows resize"
                    onKeyDown={(event) => on_key(event, place.id)}
                  >
                    <Icon icon={DragIcon} />
                  </button>
                )}
                <div className="card-grid-body">{render_card(item)}</div>
              </div>
            );
          })}
        </ReactGridLayout>
      )}
    </div>
  );
}
