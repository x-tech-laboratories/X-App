// Shared view and detail-navigation controls across X-apps: tree Collapse all / Expand all buttons, a tree level select, a Back arrow
// button for PageHeading.icon, an Escape-to-go-back hook, and a return-hash memory helper.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeftIcon, Icon } from "./icons.tsx";

// ── Tree fold buttons ────────────────────────────────────────────────────────

export interface TreeFoldButtonsProps {
  has_expanded: boolean;
  has_collapsed: boolean;
  on_collapse_all: () => void;
  on_expand_all: () => void;
  label?: string;
  collapse_title?: string;
  expand_title?: string;
}

// Equal-height Collapse all / Expand all segmented buttons for tree and hierarchical table toolbars.
export function TreeFoldButtons({
  has_expanded,
  has_collapsed,
  on_collapse_all,
  on_expand_all,
  label = "Tree",
  collapse_title = "Collapse every branch",
  expand_title = "Expand every branch",
}: TreeFoldButtonsProps) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      <button type="button" onClick={on_collapse_all} disabled={!has_expanded} title={collapse_title}>
        Collapse all
      </button>
      <button type="button" onClick={on_expand_all} disabled={!has_collapsed} title={expand_title}>
        Expand all
      </button>
    </div>
  );
}

// ── Tree level select ────────────────────────────────────────────────────────

export interface TreeLevelSelectProps {
  // How many levels the tree has, from level_count.
  levels: number;
  // The levels shown, from shown_level_count, or null when branches are folded one by one.
  value: number | null;
  on_change: (levels: number) => void;
  label?: string;
  title?: string;
}

// Opens a tree to a depth: the top level alone, the first few levels, or all of them, every deeper branch folded.
export function TreeLevelSelect({
  levels,
  value,
  on_change,
  label = "Show levels",
  title = "Open the tree to a level and fold every branch below it",
}: TreeLevelSelectProps) {
  return (
    <select value={value ?? ""} onChange={(event) => on_change(Number(event.currentTarget.value))} aria-label={label} title={title}>
      {value === null && (
        <option value="" disabled>
          Some levels
        </option>
      )}
      {Array.from({ length: levels }, (_, index) => (
        <option key={index} value={index + 1}>
          {index === 0 ? "Top level" : index + 1 === levels ? "All levels" : `${index + 1} levels`}
        </option>
      ))}
    </select>
  );
}

// ── Detail back navigation ───────────────────────────────────────────────────

export interface BackArrowButtonProps {
  on_back: () => void;
  label?: string;
  title?: string;
}

// Compact arrow-before-title button for PageHeading's icon slot on in-place detail pages.
export function BackArrowButton({ on_back, label = "Back", title = "Back (Esc)" }: BackArrowButtonProps) {
  return (
    <button type="button" className="icon" aria-label={label} title={title} onClick={on_back}>
      <Icon icon={ArrowLeftIcon} />
    </button>
  );
}

// Runs on_back when Escape is pressed outside a form field or open dialog.
export function use_escape_back(on_back: () => void): void {
  useEffect(() => {
    const on_key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (document.querySelector("dialog[open]")) return;
      on_back();
    };
    window.addEventListener("keydown", on_key);
    return () => window.removeEventListener("keydown", on_key);
  }, [on_back]);
}

export interface ReturnMemory {
  remember: (hash: string) => void;
  get: () => string;
}

// Remembers the last matching list/view hash so detail pages can step back to where the user came from.
export function create_return_memory(matches: (hash: string) => boolean, fallback: string): ReturnMemory {
  let last = fallback;
  return {
    remember: (hash: string) => {
      if (matches(hash)) last = hash;
    },
    get: () => last,
  };
}

// ── Multi-selection & bulk actions ───────────────────────────────────────────

export interface SelectionState {
  selected: ReadonlySet<string>;
  set_selected: (next: ReadonlySet<string>) => void;
  toggle: (key: string, shift?: boolean) => void;
  select_all: () => void;
  clear: () => void;
  count: number;
  all_selected: boolean;
}

// Manages multi-selection with Shift+click range selection across an ordered list of visible keys, pruning hidden keys.
export function use_selection(visible_keys: readonly string[]): SelectionState {
  const [raw, set_raw] = useState<ReadonlySet<string>>(() => new Set());
  const last_key = useRef<string | null>(null);
  const visible_set = useMemo(() => new Set(visible_keys), [visible_keys]);

  const selected = useMemo(() => {
    if (raw.size === 0) return raw;
    let changed = false;
    for (const key of raw) {
      if (!visible_set.has(key)) {
        changed = true;
        break;
      }
    }
    if (!changed) return raw;
    const next = new Set<string>();
    for (const key of raw) if (visible_set.has(key)) next.add(key);
    return next;
  }, [raw, visible_set]);

  const set_selected = useCallback((next: ReadonlySet<string>) => {
    set_raw(new Set(next));
  }, []);

  const toggle = useCallback(
    (key: string, shift = false) => {
      const anchor = last_key.current;
      last_key.current = key;
      set_raw((current) => {
        const next = new Set(current);
        if (shift && anchor) {
          const from = visible_keys.indexOf(anchor);
          const to = visible_keys.indexOf(key);
          if (from !== -1 && to !== -1) {
            const [lo, hi] = from < to ? [from, to] : [to, from];
            for (let index = lo; index <= hi; index++) next.add(visible_keys[index]!);
            return next;
          }
        }
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [visible_keys],
  );

  const select_all = useCallback(() => {
    set_raw(new Set(visible_keys));
  }, [visible_keys]);

  const clear = useCallback(() => {
    set_raw(new Set());
    last_key.current = null;
  }, []);

  return {
    selected,
    set_selected,
    toggle,
    select_all,
    clear,
    count: selected.size,
    all_selected: visible_keys.length > 0 && selected.size === visible_keys.length,
  };
}

export interface BulkActionBarProps {
  count: number;
  total?: number;
  on_select_all?: () => void;
  on_clear: () => void;
  label?: string;
  children?: ReactNode;
}

// Toolbar shown while one or more rows are selected, pairing the app's bulk actions with Select all and Clear.
export function BulkActionBar({ count, total, on_select_all, on_clear, label = "Bulk actions", children }: BulkActionBarProps) {
  if (count === 0) return null;
  const can_select_all = on_select_all !== undefined && (total === undefined || count < total);
  return (
    <div className="bulk-action-bar" role="region" aria-label={label}>
      <strong className="bulk-action-count">{count} selected</strong>
      {children}
      {can_select_all && (
        <button type="button" onClick={on_select_all}>
          Select all
        </button>
      )}
      <button type="button" onClick={on_clear}>
        Clear
      </button>
    </div>
  );
}
