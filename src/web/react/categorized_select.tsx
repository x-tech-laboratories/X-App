// A select of items offered under their categories: one heading per category that holds any, as its path with chevrons,
// each item under each of its categories, and the uncategorised last.

import { useMemo } from "react";
import { category_separator, shown_separator, type PlacedCategory } from "../../categories.ts";
import { Select, type OptionGroup } from "./controls.tsx";

export interface Categorized {
  id: string;
  name: string;
  // The item's categories as "/" paths or category ids matching PlacedCategory.id.
  categories: readonly string[];
}

export interface CategorizedGroupsOptions<Item extends Categorized> {
  // The option's text, the item's name unless set.
  label_of?: (item: Item) => string;
  exclude?: ReadonlySet<string>;
  uncategorized_label?: string;
}

const name_of = (item: Categorized): string => item.name;

// A category path as a heading, such as "Protein › Meat".
export function shown_category(path: string): string {
  return path.split(category_separator).join(shown_separator);
}

// The items as option groups, by name within each, the categories in the order given and those holding none left out.
// Accepts either "/" path strings or PlacedCategory rows (matched by id and labelled by path).
export function categorized_groups<Item extends Categorized>(
  items: readonly Item[],
  categories: readonly (string | PlacedCategory)[],
  { label_of = name_of, exclude, uncategorized_label = "Uncategorized" }: CategorizedGroupsOptions<Item> = {},
): OptionGroup<string>[] {
  const available = items.filter((item) => !exclude?.has(item.id)).sort((first, second) => first.name.localeCompare(second.name));
  const option = (item: Item): [string, string] => [item.id, label_of(item)];
  const grouped = categories
    .map((category) => {
      const key = typeof category === "string" ? category : category.id;
      const label = typeof category === "string" ? shown_category(category) : category.path.join(shown_separator);
      return { label, options: available.filter((item) => item.categories.includes(key)).map(option) };
    })
    .filter((group) => group.options.length > 0);
  const loose = available.filter((item) => item.categories.length === 0);
  return loose.length ? [...grouped, { label: uncategorized_label, options: loose.map(option) }] : grouped;
}

interface CategorizedSelectProps<Item extends Categorized> extends CategorizedGroupsOptions<Item> {
  label: string;
  items: readonly Item[];
  // Every category path or PlacedCategory in the order the headings take.
  categories: readonly (string | PlacedCategory)[];
  // The picked item's id, "" for none.
  value: string;
  // The first option, for no item.
  placeholder: string;
  // Shown instead of the placeholder when nothing is left to pick.
  empty_label?: string;
  on_change: (id: string) => void;
  id?: string;
  searchable?: boolean;
}

export function CategorizedSelect<Item extends Categorized>({ label, items, categories, value, placeholder, empty_label, label_of, exclude, uncategorized_label, on_change, id, searchable }: CategorizedSelectProps<Item>) {
  const groups = useMemo(() => categorized_groups(items, categories, { label_of, exclude, uncategorized_label }), [items, categories, label_of, exclude, uncategorized_label]);
  return <Select id={id} label={label} bare searchable={searchable} options={[["", groups.length === 0 && empty_label ? empty_label : placeholder]]} groups={groups} value={value} on_change={on_change} />;
}
