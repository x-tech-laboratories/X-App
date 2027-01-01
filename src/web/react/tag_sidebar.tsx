// Reusable X-Tasks-style Tag/Filter Group sidebar built on X-App's Tree and Halon's .tree-heading separators:
// supports nested tags, dynamic rule badges, live counts, inline quick-add, multi-select, drag-and-drop, and
// right-click context menus.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useState, type FormEvent } from "react";
import { Chip, Chips, ColorDot } from "./badges.tsx";
import { AddIcon, Icon } from "./icons.tsx";
import { Avatar } from "./media.tsx";
import { open_context_menu, type MenuItem } from "./menus.tsx";
import { use_pref } from "./prefs.ts";
import type { TableColumn } from "./table.tsx";
import { Tree, type DropPlacement, type PlacedMove } from "./tree.tsx";

// ── Types ────────────────────────────────────────────────────────────────────

export interface SidebarTagGroup {
  id: string;
  name: string;
  position: number;
  is_rule?: boolean;
}

export interface SidebarTag {
  id: string;
  group_id: string;
  parent_id: string | null;
  name: string;
  color: string | null;
  icon: string | null;
  // A small square picture in place of the colour dot, such as a channel's avatar; its first letter while it has none.
  picture?: string | null;
  position: number;
  is_rule?: boolean;
}

export interface TagSpot {
  group_id: string;
  parent_id: string | null;
}

type SidebarRow<Group extends SidebarTagGroup, Tag extends SidebarTag> =
  | { id: string; parent_id: null; position: number; kind: "group"; group: Group }
  | { id: string; parent_id: string; position: number; kind: "tag"; tag: Tag };

export interface TagSidebarProps<Group extends SidebarTagGroup, Tag extends SidebarTag> {
  groups: readonly Group[];
  tags: readonly Tag[];
  selected_ids: ReadonlySet<string>;
  counts?: ReadonlyMap<string, number>;
  collapsed_pref: string;
  label?: string;
  tree_label?: string;
  new_group_label?: string;
  on_select_tag: (tag: Tag, multi: boolean) => void;
  on_add_group: () => void;
  on_edit_group: (group: Group) => void;
  on_delete_group: (group: Group) => void;
  // position is a sort key between the neighbours; place is the whole place from 0 among the other groups, as an entity's move_ takes it.
  on_move_group: (group: Group, position: number, place: number) => void;
  on_quick_add_tag: (spot: TagSpot, name: string) => void;
  on_add_rule_tag?: (spot: TagSpot) => void;
  on_edit_tag: (tag: Tag) => void;
  on_delete_tag: (tag: Tag) => void;
  // place is the whole place from 0 among the tags it lands beside, those of the group under the same tag.
  on_move_tag: (tag: Tag, parent_id: string | null, position: number, group_id: string, place: number) => void;
}

function is_string_list(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

// ── Component ────────────────────────────────────────────────────────────────

export function TagSidebar<Group extends SidebarTagGroup, Tag extends SidebarTag>({
  groups,
  tags,
  selected_ids,
  counts,
  collapsed_pref,
  label = "Filters and tags",
  tree_label = "Tags",
  new_group_label = "New group",
  on_select_tag,
  on_add_group,
  on_edit_group,
  on_delete_group,
  on_move_group,
  on_quick_add_tag,
  on_add_rule_tag,
  on_edit_tag,
  on_delete_tag,
  on_move_tag,
}: TagSidebarProps<Group, Tag>) {
  const [collapsed, set_collapsed] = use_pref<string[]>(collapsed_pref, [], is_string_list);
  const [new_spot, set_new_spot] = useState<TagSpot | null>(null);
  const [new_name, set_new_name] = useState("");

  const rows: SidebarRow<Group, Tag>[] = [
    ...groups.map((group): SidebarRow<Group, Tag> => ({ id: group.id, parent_id: null, position: group.position, kind: "group", group })),
    ...tags.map((tag): SidebarRow<Group, Tag> => ({ id: tag.id, parent_id: tag.parent_id ?? tag.group_id, position: tag.position, kind: "tag", tag })),
  ];

  const open_id = (id: string) => {
    if (collapsed.includes(id)) set_collapsed(collapsed.filter((each) => each !== id));
  };

  const add_tag_at = (spot: TagSpot) => {
    const group = groups.find((each) => each.id === spot.group_id);
    open_id(spot.parent_id ?? spot.group_id);
    if (group?.is_rule && on_add_rule_tag) {
      on_add_rule_tag(spot);
      return;
    }
    set_new_spot(spot);
    set_new_name("");
  };

  const stop_new = () => {
    set_new_spot(null);
    set_new_name("");
  };

  const submit_new = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = new_name.trim();
    if (trimmed && new_spot) on_quick_add_tag(new_spot, trimmed);
    stop_new();
  };

  const new_item = new_spot
    ? {
        parent_id: new_spot.parent_id ?? new_spot.group_id,
        form: (
          <form onSubmit={submit_new}>
            <input
              value={new_name}
              onChange={(event) => set_new_name(event.target.value)}
              onKeyDown={(event) => event.key === "Escape" && stop_new()}
              onBlur={stop_new}
              placeholder="New tag"
              aria-label="New tag"
              autoFocus
            />
          </form>
        ),
      }
    : undefined;

  const can_drop = (dragged: SidebarRow<Group, Tag>, target: SidebarRow<Group, Tag>, placement: DropPlacement): boolean => {
    if (dragged.kind === "group") return target.kind === "group" && placement !== "inside";
    if (target.kind === "group") return placement === "inside";
    return true;
  };

  const on_move = (row: SidebarRow<Group, Tag>, move: PlacedMove) => {
    if (row.kind === "group") {
      on_move_group(row.group, move.position, move.place);
      return;
    }
    const target_group_id = move.parent_id;
    if (target_group_id && groups.some((group) => group.id === target_group_id)) {
      on_move_tag(row.tag, null, move.position, target_group_id, move.place);
      return;
    }
    const parent_tag = tags.find((tag) => tag.id === move.parent_id);
    on_move_tag(row.tag, parent_tag ? parent_tag.id : null, move.position, parent_tag?.group_id ?? row.tag.group_id, move.place);
  };

  const select_row = (row: SidebarRow<Group, Tag>) => {
    if (row.kind === "tag") {
      on_select_tag(row.tag, false);
      return;
    }
    const next = new Set(collapsed);
    if (next.has(row.id)) next.delete(row.id);
    else next.add(row.id);
    set_collapsed([...next]);
  };

  return (
    <nav className="tag-sidebar" aria-label={label}>
      <Tree<SidebarRow<Group, Tag>>
        items={rows}
        label={tree_label}
        row_class={(row) => (row.kind === "group" ? "tree-heading" : undefined)}
        render_item={(row) =>
          row.kind === "group" ? (
            row.group.name
          ) : (
            <span
              className="tag-sidebar-tag"
              onClick={(event) => {
                if (event.ctrlKey || event.metaKey) {
                  event.stopPropagation();
                  on_select_tag(row.tag, true);
                }
              }}
            >
              {row.tag.picture !== undefined ? <Avatar src={row.tag.picture} name={row.tag.name} size="small" /> : row.tag.color && <ColorDot color={row.tag.color} />}
              {row.tag.icon && <span>{row.tag.icon}</span>}
              <span>{row.tag.name}</span>
            </span>
          )
        }
        render_extra={(row) => {
          const spot: TagSpot = row.kind === "group" ? { group_id: row.group.id, parent_id: null } : { group_id: row.tag.group_id, parent_id: row.tag.id };
          const count = row.kind === "tag" ? (counts?.get(row.tag.id) ?? 0) : 0;
          const name = row.kind === "group" ? row.group.name : row.tag.name;
          return (
            <>
              {row.kind === "tag" && row.tag.is_rule && (
                <span className="muted" title="Rule tag: matches automatically">
                  ƒ
                </span>
              )}
              {count > 0 && <span>{count}</span>}
              <button
                type="button"
                className="icon hover-reveal no-room"
                aria-label={row.kind === "group" ? `Add a tag to ${name}` : `Add a tag inside ${name}`}
                onClick={(event) => {
                  event.stopPropagation();
                  add_tag_at(spot);
                }}
              >
                +
              </button>
            </>
          );
        }}
        name_of={(row) => (row.kind === "group" ? row.group.name : row.tag.name)}
        collapsed={new Set(collapsed)}
        on_collapsed_change={(next) => set_collapsed([...next])}
        selected_ids={selected_ids}
        on_select={select_row}
        on_activate={(row) => {
          if (row.kind === "group") on_edit_group(row.group);
          else on_edit_tag(row.tag);
        }}
        allow_inside
        can_drop={can_drop}
        on_move={on_move}
        new_item={new_item}
        on_context_menu={(event, row) => {
          if (row.kind === "tag") {
            const tag = row.tag;
            const items: MenuItem[] = [
              { label: "Edit tag…", run: () => on_edit_tag(tag) },
              { label: "Add sub-tag", run: () => add_tag_at({ group_id: tag.group_id, parent_id: tag.id }) },
              { label: "Delete tag", run: () => on_delete_tag(tag), danger: true, separator_before: true },
            ];
            open_context_menu(event, items);
            return;
          }
          const group = row.group;
          const index = groups.findIndex((each) => each.id === group.id);
          const above = groups[index - 1];
          const below = groups[index + 1];
          const above_two = groups[index - 2];
          const below_two = groups[index + 2];
          const items: MenuItem[] = [
            { label: "Edit group…", run: () => on_edit_group(group) },
            { label: group.is_rule ? "Add rule tag…" : "Add tag", run: () => add_tag_at({ group_id: group.id, parent_id: null }) },
            ...(above ? [{ label: "Move up", run: () => on_move_group(group, above_two ? (above.position + above_two.position) / 2 : above.position - 1, index - 1) }] : []),
            ...(below ? [{ label: "Move down", run: () => on_move_group(group, below_two ? (below.position + below_two.position) / 2 : below.position + 1, index + 1) }] : []),
            { label: "Delete group", run: () => on_delete_group(group), danger: true, separator_before: true },
          ];
          open_context_menu(event, items);
        }}
      />

      <div className="sidebar-add-group">
        <button type="button" className="sidebar-add-group-button" onClick={on_add_group}>
          <Icon icon={AddIcon} /> {new_group_label}
        </button>
      </div>
    </nav>
  );
}

// ── Table columns per tag group ──────────────────────────────────────────────

export interface TagGroupColumnTag {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
}

export interface TagGroupColumnsOptions<Row, Group extends { id: string; name: string }> {
  groups: readonly Group[];
  tags_for: (row: Row, group: Group) => readonly TagGroupColumnTag[];
  id_prefix?: string;
  width?: number;
  min_width?: number;
  max_width?: number;
  movable?: boolean;
}

// Builds one sortable, movable, resizable DataTable column per tag group, rendering matching tags as inline chips.
export function tag_group_columns<Row, Group extends { id: string; name: string }>({
  groups,
  tags_for,
  id_prefix = "group:",
  width = 140,
  min_width = 80,
  max_width = 480,
  movable = true,
}: TagGroupColumnsOptions<Row, Group>): TableColumn<Row>[] {
  return groups.map((group) => ({
    id: `${id_prefix}${group.id}`,
    label: group.name,
    width,
    min_width,
    max_width,
    movable,
    sort: (row) => tags_for(row, group).map((tag) => tag.name).join(", ").toLowerCase(),
    text: (row) => tags_for(row, group).map((tag) => tag.name).join(", "),
    cell: (row) => {
      const matched = tags_for(row, group);
      if (matched.length === 0) return null;
      return (
        <Chips inline>
          {matched.map((tag) => (
            <Chip key={tag.id}>
              {tag.color && <ColorDot color={tag.color} />}
              {tag.icon ? `${tag.icon} ` : ""}
              {tag.name}
            </Chip>
          ))}
        </Chips>
      );
    },
  }));
}
