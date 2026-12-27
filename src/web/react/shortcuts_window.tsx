// The window that lists every keyboard shortcut on the page, built from what use_shortcuts registered.

import { Fragment, useState, type ReactNode } from "react";

import { Dialog } from "./dialog.tsx";
import { FormSection, SettingRow, RowsBeside } from "./layout.tsx";
import { describe_keys, registered_shortcuts, use_shortcuts, type ListedShortcut } from "./shortcuts.ts";

// ── Words ────────────────────────────────────────────────────────────────────

export interface ShortcutsLabels {
  title: string;
  close: string;
  // Between two keys that do the same.
  or: string;
  general: string;
  undescribed: string;
  show: string;
}

const english_labels: ShortcutsLabels = { title: "Keyboard shortcuts", close: "Close", or: "or", general: "General", undescribed: "No description", show: "Show keyboard shortcuts" };

// ── What it lists ────────────────────────────────────────────────────────────

export interface ShortcutGroup {
  name: string;
  rows: { label: string; keys: string[] }[];
}

// Grouped in the order first met, with keys that do the same on one row, such as Ctrl+K and "/" for search.
export function shortcut_groups(shortcuts: readonly ListedShortcut[], apple?: boolean, words = english_labels): ShortcutGroup[] {
  const groups = new Map<string, Map<string, { label: string; keys: string[] }>>();
  for (const { keys, label, group = words.general } of shortcuts) {
    const rows = groups.get(group) ?? groups.set(group, new Map()).get(group)!;
    const shown = describe_keys(keys, apple);
    // Two without a description are not known to do the same, so each keeps its own row.
    const text = label ?? `${words.undescribed} (${shown})`;
    const row = rows.get(text) ?? rows.set(text, { label: text, keys: [] }).get(text)!;
    if (!row.keys.includes(shown)) row.keys.push(shown);
  }
  return [...groups].map(([name, rows]) => ({ name, rows: [...rows.values()] }));
}

// ── The window ───────────────────────────────────────────────────────────────

function ShortcutsWindow({ words, on_close }: { words: ShortcutsLabels; on_close: () => void }) {
  // Read once as it opens, since the page behind it stays as it is.
  const [groups] = useState(() => shortcut_groups(registered_shortcuts(), undefined, words));
  return (
    <Dialog title={words.title} on_close={on_close} buttons={<button type="button" onClick={on_close}>{words.close}</button>}>
      <RowsBeside>
        {groups.map(({ name, rows }) => (
          <FormSection key={name} heading={name}>
            {rows.map(({ label, keys }) => (
              <SettingRow key={label} label={label}>
                <span className="setting-actions">{keys.map((each, index) => <Fragment key={each}>{index > 0 && <span>{words.or}</span>}<kbd>{each}</kbd></Fragment>)}</span>
              </SettingRow>
            ))}
          </FormSection>
        ))}
      </RowsBeside>
    </Dialog>
  );
}

// Opens it with "?" outside text, and with Ctrl+/ (Cmd+/ on Apple devices) also while typing; draw the window it gives.
export function use_shortcuts_window(labels?: Partial<ShortcutsLabels>): { open: () => void; window: ReactNode } {
  const words = { ...english_labels, ...labels };
  const [is_open, set_is_open] = useState(false);
  const open = (): void => set_is_open(true);
  use_shortcuts([
    { keys: "?", label: words.show, run: open },
    { keys: "mod+/", label: words.show, when: "always", run: open },
  ]);
  return { open, window: is_open && <ShortcutsWindow words={words} on_close={() => set_is_open(false)} /> };
}

// The sidebar row that opens it.
export function ShortcutsRow({ label = english_labels.title, on_open }: { label?: string; on_open: () => void }) {
  return (
    <button type="button" className="tree-row" onClick={on_open}>
      <span className="tree-label">
        <svg className="line-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" /></svg>
        <span>{label}</span>
      </span>
    </button>
  );
}
