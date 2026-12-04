// Shared view and detail-navigation controls across X-apps: tree Collapse all / Expand all buttons, a Back arrow
// button for PageHeading.icon, an Escape-to-go-back hook, and a return-hash memory helper.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect } from "react";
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
