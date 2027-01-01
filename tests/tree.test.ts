import { describe, expect, test } from "vitest";

import {
  branch_levels, by_position, can_drop, children_of, level_count, open_to_level, shown_level_count, in_tree_order, item_by_id, move_for_drop, move_for_key, moves_for_drop, nest, path_names, placement_at, position_for_drop, subtree_ids, with_ancestors,
  type TreeItem,
} from "../src/web/tree.ts";

// root a (1) holds b (1) and c (2); c holds d (1); root e (2)
const items: TreeItem[] = [
  { id: "a", parent_id: null, position: 1 },
  { id: "b", parent_id: "a", position: 1 },
  { id: "c", parent_id: "a", position: 2 },
  { id: "d", parent_id: "c", position: 1 },
  { id: "e", parent_id: null, position: 2 },
];
const item = (id: string) => items.find((each) => each.id === id)!;

// ── Shape ────────────────────────────────────────────────────────────────────

describe("tree shape", () => {
  test("finds children and whole subtrees", () => {
    expect(children_of("a", items).map((each) => each.id)).toEqual(["b", "c"]);
    expect([...subtree_ids("a", items)].sort()).toEqual(["a", "b", "c", "d"]);
  });

  test("sorts by position", () => {
    expect([item("e"), item("a")].sort(by_position).map((each) => each.id)).toEqual(["a", "e"]);
  });

  test("nests shown rows under their nearest shown ancestor", () => {
    const shown = items.filter((each) => each.id !== "c");

    const roots = nest(shown, items);

    expect(roots.map((node) => node.item.id)).toEqual(["a", "e"]);
    expect(roots[0]!.children.map((node) => node.item.id)).toEqual(["b", "d"]);
  });

  test("puts a row whose parent is missing at the top", () => {
    expect(nest([{ id: "x", parent_id: "gone", position: 1 }]).map((node) => node.item.id)).toEqual(["x"]);
  });
});

// ── Order and paths ──────────────────────────────────────────────────────────

describe("tree order and paths", () => {
  const ids = (list: TreeItem[]) => list.map((each) => each.id);
  const name_of = (each: TreeItem) => each.id.toUpperCase();

  test("lists each item before the items below it, siblings by position", () => {
    expect(ids(in_tree_order([...items].reverse()))).toEqual(["a", "b", "c", "d", "e"]);
  });

  test("reverses each set of siblings when asked", () => {
    expect(ids(in_tree_order(items, true))).toEqual(["e", "a", "c", "d", "b"]);
  });

  test("keeps items caught in a loop, at the end", () => {
    const looped: TreeItem[] = [...items, { id: "x", parent_id: "y", position: 1 }, { id: "y", parent_id: "x", position: 2 }];

    expect(ids(in_tree_order(looped))).toEqual(["a", "b", "c", "d", "e", "x", "y"]);
  });

  test("names the path from the top down to an item", () => {
    expect(path_names(item("d"), items, name_of)).toEqual(["A", "C", "D"]);
    expect(path_names(item("e"), items, name_of)).toEqual(["E"]);
  });

  test("stops at a missing parent or a loop", () => {
    const orphan = { id: "o", parent_id: "gone", position: 1 };
    const looped: TreeItem[] = [{ id: "x", parent_id: "y", position: 1 }, { id: "y", parent_id: "x", position: 1 }];

    expect(path_names(orphan, [...items, orphan], name_of)).toEqual(["O"]);
    expect(path_names(looped[0]!, looped, name_of)).toEqual(["Y", "X"]);
  });
});

// ── Dropping ─────────────────────────────────────────────────────────────────

describe("dropping", () => {
  test("splits a row into before, inside and after", () => {
    expect(placement_at(0.1, true)).toBe("before");
    expect(placement_at(0.5, true)).toBe("inside");
    expect(placement_at(0.9, true)).toBe("after");
    expect(placement_at(0.4, false)).toBe("before");
    expect(placement_at(0.6, false)).toBe("after");
  });

  test("refuses a drop into the dragged row's own subtree", () => {
    expect(can_drop("a", "d", items)).toBe(false);
    expect(can_drop("d", "a", items)).toBe(true);
  });

  test("drops between two siblings at the midpoint", () => {
    expect(move_for_drop(item("e"), item("c"), "before", items)).toEqual({ parent_id: "a", position: 1.5, place: 1 });
  });

  test("drops past the last sibling one step further", () => {
    expect(move_for_drop(item("e"), item("c"), "after", items)).toEqual({ parent_id: "a", position: 3, place: 2 });
  });

  test("drops inside after the last child", () => {
    expect(move_for_drop(item("e"), item("a"), "inside", items)).toEqual({ parent_id: "a", position: 3, place: 2 });
  });

  test("keeps a flat list's order around the dragged item", () => {
    expect(position_for_drop(item("a"), item("e"), "after", [item("a"), item("e")])).toBe(3);
  });

  test("moves several rows in a run between the target and its neighbour", () => {
    expect(moves_for_drop([item("d"), item("e")], item("b"), "after", items)).toEqual([
      { parent_id: "a", position: 1 + 1 / 3, place: 1 },
      { parent_id: "a", position: 1 + 2 / 3, place: 2 },
    ]);
  });
});

// ── Whole places ─────────────────────────────────────────────────────────────

describe("the whole place a drop gives", () => {
  const row = (id: string, position: number): TreeItem => ({ id, parent_id: null, position });

  test("counts the siblings without the dragged row, so moving down lands where it was dropped", () => {
    const rows = [row("a", 0), row("b", 1), row("c", 2), row("d", 3)];

    expect(move_for_drop(rows[0]!, rows[2]!, "after", rows).place).toBe(2);
    expect(move_for_drop(rows[0]!, rows[2]!, "before", rows).place).toBe(1);
    expect(move_for_drop(rows[3]!, rows[1]!, "before", rows).place).toBe(1);
    expect(move_for_drop(rows[1]!, rows[1]!, "after", rows).place).toBe(0);
  });

  test("tells siblings with the same position apart by id, as an entity lists them", () => {
    const rows = [row("c", 0), row("a", 0), row("b", 0), row("d", 1)];

    expect(move_for_drop(rows[3]!, rows[1]!, "after", rows).place).toBe(1);
    expect(move_for_drop(rows[3]!, rows[2]!, "after", rows).place).toBe(2);
    expect(move_for_drop(rows[3]!, rows[0]!, "before", rows).place).toBe(2);
    expect(moves_for_drop([rows[0]!, rows[3]!], rows[1]!, "after", rows).map((move) => move.place)).toEqual([1, 2]);
  });

  test("counts the dragged rows still waiting before the landing point, for moves made one at a time", () => {
    const rows = [row("a", 0), row("b", 1), row("c", 2), row("d", 3)];
    const under_d = [...rows.slice(0, 3), row("d", 3), { id: "e", parent_id: "d", position: 0 }, { id: "f", parent_id: "d", position: 1 }];

    expect(moves_for_drop([rows[0]!, rows[2]!], rows[3]!, "after", rows).map((move) => move.place)).toEqual([3, 3]);
    expect(moves_for_drop([rows[0]!, rows[1]!], rows[3]!, "before", rows).map((move) => move.place)).toEqual([2, 2]);
    expect(moves_for_drop([rows[2]!, rows[3]!], rows[0]!, "before", rows).map((move) => move.place)).toEqual([0, 1]);
    expect(moves_for_drop([under_d[4]!, under_d[0]!, under_d[5]!], under_d[3]!, "inside", under_d).map((move) => move.place)).toEqual([1, 2, 2]);
  });
});

// ── Keyboard moves ───────────────────────────────────────────────────────────

describe("keyboard moves", () => {
  test("moves up and down past a sibling", () => {
    expect(move_for_key(item("c"), "up", items)).toEqual({ parent_id: "a", position: 0, place: 0 });
    expect(move_for_key(item("b"), "down", items)).toEqual({ parent_id: "a", position: 3, place: 1 });
    expect(move_for_key(item("b"), "up", items)).toBeNull();
  });

  test("indents into the sibling above and outdents after the parent", () => {
    expect(move_for_key(item("c"), "indent", items)).toEqual({ parent_id: "b", position: 2, place: 0 });
    expect(move_for_key(item("d"), "outdent", items)).toEqual({ parent_id: "a", position: 3, place: 2 });
    expect(move_for_key(item("a"), "outdent", items)).toBeNull();
  });
});

// ── List order ───────────────────────────────────────────────────────────────

describe("dropping by list order", () => {
  // Shown in the order x, y, z, though z sits between x and y by position.
  const listed: TreeItem[] = [
    { id: "x", parent_id: null, position: 1 },
    { id: "y", parent_id: null, position: 5 },
    { id: "z", parent_id: null, position: 3 },
    { id: "w", parent_id: null, position: 9 },
  ];
  const [x, , , w] = listed as [TreeItem, TreeItem, TreeItem, TreeItem];

  test("orders siblings by position unless told to keep the list's order", () => {
    expect(position_for_drop(w, x, "after", listed)).toBe(2);
    expect(position_for_drop(w, x, "after", listed, { by_list_order: true })).toBe(3);
    expect(move_for_drop(w, x, "after", listed, { by_list_order: true })).toEqual({ parent_id: null, position: 3, place: 1 });
    expect(moves_for_drop([w], x, "after", listed, { by_list_order: true })).toEqual([{ parent_id: null, position: 3, place: 1 }]);
  });
});

// ── Lookups ──────────────────────────────────────────────────────────────────

describe("tree lookups", () => {
  test("finds an item by id, and none for a missing or empty id", () => {
    expect(item_by_id(items, "c")).toBe(item("c"));
    expect(item_by_id(items, "z")).toBeUndefined();
    expect(item_by_id(items, null)).toBeUndefined();
  });

  test("gives the item and every item above it, nearest first, stopping at a loop", () => {
    expect(with_ancestors(item("d"), items).map((each) => each.id)).toEqual(["d", "c", "a"]);
    const looped: TreeItem[] = [
      { id: "x", parent_id: "y", position: 1 },
      { id: "y", parent_id: "x", position: 1 },
    ];
    expect(with_ancestors(looped[0]!, looped).map((each) => each.id)).toEqual(["x", "y"]);
  });

  test("sees items added to a list after it was first looked up", () => {
    const growing: TreeItem[] = [{ id: "p", parent_id: null, position: 1 }];
    expect([...subtree_ids("p", growing)]).toEqual(["p"]);

    growing.push({ id: "q", parent_id: "p", position: 1 });
    expect([...subtree_ids("p", growing)]).toEqual(["p", "q"]);
    expect(item_by_id(growing, "q")?.id).toBe("q");
  });
});

describe("tree levels", () => {
  interface Node { id: string; children: Node[] }
  const node = (id: string, ...children: Node[]): Node => ({ id, children });
  const tree = [node("project", node("phase", node("step"), node("plan", node("detail")))), node("loner"), node("chore", node("part"))];
  const levels = branch_levels(tree, (each) => each.children, (each) => each.id);

  test("each branch has its level, leaves have none", () => {
    expect([...levels]).toEqual([["project", 1], ["phase", 2], ["plan", 3], ["chore", 1]]);
    expect(level_count(levels)).toBe(4);
    expect(level_count(new Map())).toBe(1);
    expect(level_count(new Map(), false)).toBe(0);
  });

  test("opening to a level leaves open every branch above it", () => {
    expect(open_to_level(levels, 1)).toEqual([]);
    expect(open_to_level(levels, 2)).toEqual(["project", "chore"]);
    expect(open_to_level(levels, 4)).toEqual(["project", "phase", "plan", "chore"]);
  });

  test("the levels shown are read back from the open branches", () => {
    for (const shown of [1, 2, 3, 4]) expect(shown_level_count(levels, open_to_level(levels, shown))).toBe(shown);
    expect(shown_level_count(levels, ["project"])).toBeNull();
    expect(shown_level_count(levels, ["project", "chore", "plan"])).toBeNull();
  });
});
