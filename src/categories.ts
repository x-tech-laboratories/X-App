// Categories that nest by path: "Protein/Meat/Poultry" is Poultry inside Meat inside Protein, and the path is the
// category's whole identity. Items carry a list of such paths; an item tagged with a path is in each of its parents too
// when filtering, and renaming or deleting a category takes its subtree with it.

// ── Names ────────────────────────────────────────────────────────────────────

export const category_separator = "/";

// Each segment trimmed and empty ones dropped, so " A / /B " is "A/B"; anything not text is "".
export function normalize_category_name(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.split(category_separator).map((segment) => segment.trim()).filter(Boolean).join(category_separator);
}

// A list of paths normalized, the first of those alike ignoring case kept, and sorted, which also puts every parent
// straight before its children.
export function normalize_categories(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const by_lower = new Map<string, string>();
  for (const tag of raw) {
    const name = normalize_category_name(tag);
    if (name && !by_lower.has(name.toLowerCase())) by_lower.set(name.toLowerCase(), name);
  }
  return [...by_lower.values()].sort((first, second) => first.localeCompare(second));
}

export function category_depth(name: string): number {
  return name.split(category_separator).length - 1;
}

export function category_leaf(name: string): string {
  return name.split(category_separator).at(-1) ?? name;
}

// "A/B/C" belongs to "A" and "A/B" too.
export function category_ancestors(name: string): string[] {
  const segments = name.split(category_separator);
  return segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join(category_separator));
}

// The category itself or one below it.
export function is_in_category(tag: string, category: string): boolean {
  return tag === category || tag.startsWith(`${category}${category_separator}`);
}

// Every category named anywhere, such as kept ones and those on items, with every parent their paths imply.
export function all_categories(named: string[]): string[] {
  return normalize_categories(named.flatMap((name) => [name, ...category_ancestors(name)]));
}

// ── Changes ──────────────────────────────────────────────────────────────────

// Renames a category in a list of paths, moving its subtree with it; a name already in the list merges with it.
export function rename_in_categories(categories: string[], from: string, to: string): string[] {
  const target = normalize_category_name(to);
  if (!target) return normalize_categories(categories);
  return normalize_categories(categories.map((tag) => (is_in_category(tag, from) ? target + tag.slice(from.length) : tag)));
}

// Drops a category and its subtree from a list of paths.
export function drop_from_categories(categories: string[], name: string): string[] {
  return categories.filter((tag) => !is_in_category(tag, name));
}

// ── Items ────────────────────────────────────────────────────────────────────

// The items in a category or any below it; null gives the items with no category.
export function filter_by_category<Item>(items: Item[], categories_of: (item: Item) => string[], category: string | null): Item[] {
  if (category === null) return items.filter((item) => categories_of(item).length === 0);
  return items.filter((item) => categories_of(item).some((tag) => is_in_category(tag, category)));
}

export interface CategoryGroup<Item> {
  // null for the items with no category.
  category: string | null;
  depth: number;
  // Those tagged with this very category, so an item shows under each category it names but not under the parents.
  items: Item[];
}

// One group per category in the order given, kept when it or one below it holds an item so the tree around a filled
// category still shows; the items with no category last, when there are any.
export function group_by_category<Item>(items: Item[], categories: string[], categories_of: (item: Item) => string[]): CategoryGroup<Item>[] {
  const groups: CategoryGroup<Item>[] = categories
    .filter((category) => items.some((item) => categories_of(item).some((tag) => is_in_category(tag, category))))
    .map((category) => ({ category, depth: category_depth(category), items: items.filter((item) => categories_of(item).includes(category)) }));
  const loose = items.filter((item) => categories_of(item).length === 0);
  if (loose.length) groups.push({ category: null, depth: 0, items: loose });
  return groups;
}

// ── ID-based category trees ──────────────────────────────────────────────────

// A category kept in a table with id, parent, name, sibling order, and optional group, colour and icon metadata.
export interface Category {
  id: string;
  // Null at the top of the tree.
  parent_id: string | null;
  name: string;
  // Its place among its siblings.
  position: number;
  // Optional group id for multi-group tag trees (such as X-Tasks).
  group_id?: string;
  // Optional #rrggbb colour and icon/emoji shown beside the category's name.
  color?: string | null;
  icon?: string | null;
}

export type PlacedCategory<Item extends Category = Category> = Item & {
  // The names from the top of the tree down to this one.
  path: string[];
};

export type CategoryScope = "subtags" | "own";
export type CategoryMatch = "all" | "any";

export const shown_separator = " › ";
export const uncategorized = "(uncategorized)";

// Trims one category name segment; anything not text is "".
export function trim_category_name(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

// A typed path's names, without the blanks between doubled slashes.
export function split_category_path(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return raw.split(category_separator).map((name) => name.trim()).filter(Boolean);
}

export function normalize_category_path(raw: unknown): string {
  return split_category_path(raw).join(category_separator);
}

// Category ids or typed paths, each once, in the order given.
export function normalize_category_refs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((ref): ref is string => typeof ref === "string").map((ref) => ref.trim()).filter(Boolean))];
}

function tree_order<Item extends Category>(categories: readonly Item[]): Item[] {
  const by_id = new Map(categories.map((item) => [item.id, item]));
  const by_parent = new Map<string | null, Item[]>();
  for (const item of categories) {
    const parent = item.parent_id !== null && by_id.has(item.parent_id) ? item.parent_id : null;
    const list = by_parent.get(parent) ?? [];
    list.push(item);
    by_parent.set(parent, list);
  }
  const ordered: Item[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null) => {
    const siblings = [...(by_parent.get(parent) ?? [])].sort((first, second) => first.position - second.position || first.name.localeCompare(second.name));
    for (const item of siblings) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      ordered.push(item);
      walk(item.id);
    }
  };
  walk(null);
  return ordered;
}

function ancestor_names(category: Category, categories: readonly Category[]): string[] {
  const by_id = new Map(categories.map((item) => [item.id, item]));
  const names: string[] = [];
  const seen = new Set<string>();
  let current: Category | undefined = category;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    names.unshift(current.name);
    current = current.parent_id === null ? undefined : by_id.get(current.parent_id);
  }
  return names;
}

// Every category in tree order, siblings by position and then by name, each with its path.
export function placed_categories<Item extends Category>(categories: readonly Item[]): PlacedCategory<Item>[] {
  return tree_order(categories).map((category) => ({ ...category, path: ancestor_names(category, categories) }));
}

// The names down to a category; an id naming none, such as a path still to be made, is read as a typed path.
export function category_path(id: string, categories: readonly Category[]): string[] {
  const category = categories.find((item) => item.id === id);
  return category ? ancestor_names(category, categories) : split_category_path(id);
}

export function category_path_text(id: string, categories: readonly Category[]): string {
  return category_path(id, categories).join(shown_separator);
}

// The category and every one below it.
export function category_subtree(id: string, categories: readonly Category[]): Set<string> {
  const result = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const item of categories) {
      if (item.parent_id !== null && result.has(item.parent_id) && !result.has(item.id)) {
        result.add(item.id);
        grew = true;
      }
    }
  }
  return result;
}

// Whether any of an item's category ids is the one given, or (when scope is "subtags") sits below it.
export function has_category_id(item_categories: readonly string[], id: string, categories: readonly Category[], scope: CategoryScope = "subtags"): boolean {
  if (scope === "own") return item_categories.includes(id);
  const subtree = category_subtree(id, categories);
  return item_categories.some((item_category) => subtree.has(item_category));
}

// Filters items by one or more selected category ids, supporting subtags vs own scope and all vs any match.
export function filter_by_category_ids<Item>(
  items: readonly Item[],
  categories_of: (item: Item) => readonly string[],
  selected_ids: readonly string[],
  categories: readonly Category[],
  { scope = "subtags", match = "all" }: { scope?: CategoryScope; match?: CategoryMatch } = {},
): Item[] {
  if (selected_ids.length === 0) return [...items];
  const sets = selected_ids.map((id) => (scope === "own" ? new Set([id]) : category_subtree(id, categories)));
  return items.filter((item) => {
    const held = categories_of(item);
    return match === "all"
      ? sets.every((set) => held.some((id) => set.has(id)))
      : sets.some((set) => held.some((id) => set.has(id)));
  });
}

export function children_of_category<Item extends Category>(parent_id: string | null, categories: readonly Item[], group_id?: string): Item[] {
  return placed_categories(categories).filter((category) => category.parent_id === parent_id && (group_id === undefined || category.group_id === group_id));
}

// After every sibling under the parent (and group, when given).
export function next_category_position(parent_id: string | null, categories: readonly Category[], group_id?: string): number {
  const siblings = categories.filter((category) => category.parent_id === parent_id && (group_id === undefined || category.group_id === group_id));
  return Math.max(-1, ...siblings.map((category) => category.position)) + 1;
}

export function sibling_named<Item extends Category>(name: string, parent_id: string | null, categories: readonly Item[], except_id?: string, group_id?: string): Item | undefined {
  const lower = name.toLocaleLowerCase();
  return categories.find(
    (category) =>
      category.parent_id === parent_id &&
      category.id !== except_id &&
      (group_id === undefined || category.group_id === group_id) &&
      category.name.toLocaleLowerCase() === lower,
  );
}

// The category a typed path names, matching names whatever their case, and the categories to add for the steps missing.
export function find_category_path(path: string, categories: readonly Category[], make_id: () => string, group_id?: string): { id: string; added: Category[] } | null {
  const names = split_category_path(path);
  const known = [...categories];
  const added: Category[] = [];
  let parent_id: string | null = null;
  for (const name of names) {
    let step: Category | undefined = sibling_named(name, parent_id, known, undefined, group_id);
    if (!step) {
      step = {
        id: make_id(),
        parent_id,
        name,
        position: next_category_position(parent_id, known, group_id),
        ...(group_id !== undefined ? { group_id } : {}),
      };
      known.push(step);
      added.push(step);
    }
    parent_id = step.id;
  }
  return parent_id === null ? null : { id: parent_id, added };
}

// Each category id kept, and each typed path found or added, once each.
export function resolve_category_refs(refs: unknown, categories: readonly Category[], make_id: () => string, group_id?: string): { ids: string[]; added: Category[] } {
  const known = [...categories];
  const added: Category[] = [];
  const ids: string[] = [];
  for (const ref of normalize_category_refs(refs)) {
    let id = known.some((category) => category.id === ref) ? ref : null;
    if (id === null) {
      const found = find_category_path(ref, known, make_id, group_id);
      if (!found) continue;
      known.push(...found.added);
      added.push(...found.added);
      id = found.id;
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return { ids, added };
}

// Item lists name each category once, and only those that still exist.
export function known_category_ids(ids: readonly string[], categories: readonly Category[]): string[] {
  return ids.filter((id, index) => ids.indexOf(id) === index && categories.some((category) => category.id === id));
}

// Each id as a typed path, for files read elsewhere.
export function category_paths_of(ids: readonly string[], categories: readonly Category[]): string[] {
  return ids.map((id) => category_path(id, categories).join(category_separator));
}
