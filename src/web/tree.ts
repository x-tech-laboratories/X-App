// Trees of rows that name their parent and their place among siblings, and where a dragged or keyed row lands.

export interface TreeItem {
  id: string;
  parent_id: string | null;
  position: number;
}

export interface TreeNode<Item> {
  item: Item;
  children: TreeNode<Item>[];
}

export type SidePlacement = "before" | "after";
export type DropPlacement = SidePlacement | "inside";

export interface TreeMove {
  parent_id: string | null;
  // A sort key between the neighbours it lands between, for rows that keep any number as their position.
  position: number;
}

// A drop's move with its whole place from 0 among the siblings it joins, itself left out, as an entity's move_ takes it; several are made one row at a time, in the order given.
export interface PlacedMove extends TreeMove {
  place: number;
}

// Siblings are ordered by position unless by_list_order keeps them in the order the list gives, such as one already sorted on screen.
export interface DropOptions {
  by_list_order?: boolean;
}

// ── Lookups ──────────────────────────────────────────────────────────────────

interface TreeIndex {
  length: number;
  by_id: Map<string, TreeItem>;
  child_ids: Map<string | null, string[]>;
}

// Made once per list and reused while it keeps its length; a list whose items are edited in place must be copied first.
const indexes = new WeakMap<readonly TreeItem[], TreeIndex>();

function index_of(items: readonly TreeItem[]): TreeIndex {
  const kept = indexes.get(items);
  if (kept && kept.length === items.length) return kept;
  const index: TreeIndex = { length: items.length, by_id: new Map(), child_ids: new Map() };
  for (const item of items) {
    index.by_id.set(item.id, item);
    const siblings = index.child_ids.get(item.parent_id);
    if (siblings) siblings.push(item.id);
    else index.child_ids.set(item.parent_id, [item.id]);
  }
  indexes.set(items, index);
  return index;
}

// The item with the id, found without walking the list each time.
export function item_by_id<Item extends TreeItem>(items: readonly Item[], id: string | null): Item | undefined {
  return id === null ? undefined : (index_of(items).by_id.get(id) as Item | undefined);
}

// The item and every item above it, nearest first; stops at a missing parent or a loop.
export function with_ancestors<Item extends TreeItem>(item: Item, items: readonly Item[]): Item[] {
  const chain = [item];
  const seen = new Set([item.id]);
  let parent = item_by_id(items, item.parent_id);
  while (parent && !seen.has(parent.id)) {
    chain.push(parent);
    seen.add(parent.id);
    parent = item_by_id(items, parent.parent_id);
  }
  return chain;
}

// ── Shape ────────────────────────────────────────────────────────────────────

export function by_position<Item extends { position: number }>(first: Item, second: Item): number {
  return first.position - second.position;
}

export function children_of<Item extends TreeItem>(parent_id: string | null, items: Item[]): Item[] {
  return items.filter((item) => item.parent_id === parent_id);
}

// The item itself plus everything below it, at any depth.
export function subtree_ids(item_id: string, items: readonly TreeItem[]): Set<string> {
  const { child_ids } = index_of(items);
  const ids = new Set([item_id]);

  for (const id of ids) {
    for (const child_id of child_ids.get(id) ?? []) ids.add(child_id);
  }

  return ids;
}

// ── Levels ───────────────────────────────────────────────────────────────────

// Each branch of a tree, a node with children, by its id, with the level it sits at, 1 at the top.
export function branch_levels<Node>(nodes: readonly Node[], children_of: (node: Node) => readonly Node[], id_of: (node: Node) => string, level = 1): Map<string, number> {
  const levels = new Map<string, number>();
  for (const node of nodes) {
    const children = children_of(node);
    if (children.length === 0) continue;
    levels.set(id_of(node), level);
    for (const [id, below] of branch_levels(children, children_of, id_of, level + 1)) levels.set(id, below);
  }
  return levels;
}

// How many levels the tree has: one below its deepest branch, 1 when nothing has children and 0 for no tree.
export function level_count(levels: ReadonlyMap<string, number>, has_nodes = true): number {
  if (!has_nodes) return 0;
  return Math.max(0, ...levels.values()) + 1;
}

// The branches to leave open so the tree shows its first levels and no more: every branch above the last one shown.
export function open_to_level(levels: ReadonlyMap<string, number>, shown: number): string[] {
  return [...levels].filter(([, level]) => level < shown).map(([id]) => id);
}

// The levels the open branches show, when they are exactly those above some level; null when the tree is folded some other way.
export function shown_level_count(levels: ReadonlyMap<string, number>, open_ids: Iterable<string>): number | null {
  const open = new Set(open_ids);
  let shown = 1;
  for (const [id, level] of levels) if (open.has(id)) shown = Math.max(shown, level + 1);
  for (const [id, level] of levels) if ((level < shown) !== open.has(id)) return null;
  return shown;
}

// Each shown item sits under its nearest ancestor that is also shown, or at the top when none is, in the order given.
export function nest<Item extends TreeItem>(shown: Item[], all: Item[] = shown): TreeNode<Item>[] {
  const item_by_id = new Map(all.map((item) => [item.id, item]));
  const node_by_id = new Map(shown.map((item) => [item.id, { item, children: [] as TreeNode<Item>[] }]));
  const top_nodes: TreeNode<Item>[] = [];

  for (const node of node_by_id.values()) {
    const seen = new Set([node.item.id]);
    let ancestor_id = node.item.parent_id;
    while (ancestor_id && !node_by_id.has(ancestor_id) && !seen.has(ancestor_id)) {
      seen.add(ancestor_id);
      ancestor_id = item_by_id.get(ancestor_id)?.parent_id ?? null;
    }

    if (ancestor_id && node_by_id.has(ancestor_id) && !seen.has(ancestor_id)) node_by_id.get(ancestor_id)!.children.push(node);
    else top_nodes.push(node);
  }

  return top_nodes;
}

// Every item in tree order: each followed by the items below it, siblings by position, each set of siblings reversed when asked.
export function in_tree_order<Item extends TreeItem>(items: Item[], reversed = false): Item[] {
  const sorted = [...items].sort(by_position);
  if (reversed) sorted.reverse();
  const walk = (nodes: TreeNode<Item>[]): Item[] => nodes.flatMap((node) => [node.item, ...walk(node.children)]);
  const ordered = walk(nest(sorted, items));
  const reached = new Set(ordered);
  return [...ordered, ...sorted.filter((item) => !reached.has(item))];
}

// The names from the top of the tree down to the item, such as ["Work", "Clients"]; stops at a missing parent or a loop.
export function path_names<Item extends TreeItem>(item: Item, items: Item[], name_of: (item: Item) => string): string[] {
  return with_ancestors(item, items).reverse().map(name_of);
}

// ── Dropping ─────────────────────────────────────────────────────────────────

// The top and bottom quarters of a row drop beside it and the middle drops into it, or halves when nothing drops inside.
export function placement_at(fraction_down: number, allow_inside: boolean): DropPlacement {
  if (!allow_inside) return fraction_down < 0.5 ? "before" : "after";
  if (fraction_down < 0.25) return "before";
  if (fraction_down > 0.75) return "after";
  return "inside";
}

// A row cannot drop onto itself or anything below it.
export function can_drop(dragged_id: string, target_id: string, items: TreeItem[]): boolean {
  return !subtree_ids(dragged_id, items).has(target_id);
}

// Picks a position between the neighbours at the drop point, so only the moved item changes.
function position_beside<Item extends { id: string; position: number }>(siblings: Item[], target: Item, placement: SidePlacement, options: DropOptions = {}): number {
  const sorted = options.by_list_order ? siblings : [...siblings].sort(by_position);
  const index = sorted.findIndex((sibling) => sibling.id === target.id);
  const neighbour = sorted[placement === "before" ? index - 1 : index + 1];
  if (!neighbour) return placement === "before" ? target.position - 1 : target.position + 1;
  return (target.position + neighbour.position) / 2;
}

// Siblings in the order an entity lists them: by position, then by id.
function as_listed<Item extends { id: string; position: number }>(siblings: Item[], options: DropOptions = {}): Item[] {
  return options.by_list_order ? siblings : [...siblings].sort((first, second) => by_position(first, second) || (first.id < second.id ? -1 : 1));
}

// The whole place beside the target among the siblings, in the order an entity lists them.
function place_beside<Item extends { id: string; position: number }>(siblings: Item[], target: Item, placement: SidePlacement, options: DropOptions = {}): number {
  return as_listed(siblings, options).findIndex((sibling) => sibling.id === target.id) + (placement === "after" ? 1 : 0);
}

// For a flat list, where items only move before or after each other.
export function position_for_drop<Item extends { id: string; position: number }>(dragged: Item, target: Item, placement: SidePlacement, items: Item[], options: DropOptions = {}): number {
  return position_beside(items.filter((item) => item.id !== dragged.id), target, placement, options);
}

// Inside drops after the target's last child; before and after drop among the target's siblings.
export function move_for_drop<Item extends TreeItem>(dragged: Item, target: Item, placement: DropPlacement, items: Item[], options: DropOptions = {}): PlacedMove {
  const others = items.filter((item) => item.id !== dragged.id);

  if (placement === "inside") {
    const last_child_position = Math.max(target.position, ...children_of(target.id, others).map((item) => item.position));
    return { parent_id: target.id, position: last_child_position + 1, place: children_of(target.id, others).length };
  }

  const siblings = children_of(target.parent_id, others);
  return { parent_id: target.parent_id, position: position_beside(siblings, target, placement, options), place: place_beside(siblings, target, placement, options) };
}

// Moves several items together in their order, inside the target after its last child or in a run beside it; each place is right for move_ once the moves before it are made, one row at a time.
export function moves_for_drop<Item extends TreeItem>(dragged: Item[], target: Item, placement: DropPlacement, items: Item[], options: DropOptions = {}): PlacedMove[] {
  const dragged_ids = new Set(dragged.map((item) => item.id));
  const others = items.filter((item) => !dragged_ids.has(item.id));
  const waiting = (index: number, ahead: ReadonlySet<string>): number => dragged.slice(index + 1).filter((item) => ahead.has(item.id)).length;

  if (placement === "inside") {
    const ahead = new Set(children_of(target.id, items).map((item) => item.id));
    const last_child_position = Math.max(target.position, ...children_of(target.id, others).map((item) => item.position));
    const child_count = children_of(target.id, others).length;
    return dragged.map((_, index) => ({ parent_id: target.id, position: last_child_position + index + 1, place: child_count + index + waiting(index, ahead) }));
  }

  const siblings = children_of(target.parent_id, others);
  const place = place_beside(siblings, target, placement, options);
  const listed = as_listed(children_of(target.parent_id, items), options);
  const ahead = new Set(listed.slice(0, listed.findIndex((sibling) => sibling.id === target.id)).map((item) => item.id));
  if (!options.by_list_order) siblings.sort(by_position);
  const index = siblings.findIndex((sibling) => sibling.id === target.id);
  const neighbour = siblings[placement === "before" ? index - 1 : index + 1];
  const low = placement === "before" ? (neighbour?.position ?? target.position - 1) : target.position;
  const high = placement === "before" ? target.position : (neighbour?.position ?? target.position + 1);
  return dragged.map((_, index) => ({ parent_id: target.parent_id, position: low + ((high - low) * (index + 1)) / (dragged.length + 1), place: place + index + waiting(index, ahead) }));
}

// ── Keyboard moves ───────────────────────────────────────────────────────────

export type KeyMove = "up" | "down" | "indent" | "outdent";

// Up and down pass the sibling beside it, indent goes last inside the sibling above, outdent goes after its parent; null when it cannot go that way.
export function key_drop<Item extends TreeItem>(item: Item, direction: KeyMove, items: Item[]): { target: Item; placement: DropPlacement } | null {
  const siblings = children_of(item.parent_id, items).sort(by_position);
  const index = siblings.findIndex((sibling) => sibling.id === item.id);
  const above = siblings[index - 1];
  const below = siblings[index + 1];
  const parent = items.find((each) => each.id === item.parent_id);

  if (direction === "up") return above ? { target: above, placement: "before" } : null;
  if (direction === "down") return below ? { target: below, placement: "after" } : null;
  if (direction === "indent") return above ? { target: above, placement: "inside" } : null;
  return parent ? { target: parent, placement: "after" } : null;
}

export function move_for_key<Item extends TreeItem>(item: Item, direction: KeyMove, items: Item[]): PlacedMove | null {
  const drop = key_drop(item, direction, items);
  return drop && move_for_drop(item, drop.target, drop.placement, items);
}
