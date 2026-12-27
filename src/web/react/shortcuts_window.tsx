// The window that lists every keyboard shortcut on the page, built from what use_shortcuts registered.

import { Fragment, useDeferredValue, useState, type ReactNode } from "react";

import { i18n } from "../../message_catalogue.ts";
import { Dialog } from "./dialog.tsx";
import { use_language } from "./language.ts";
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

// The words in the active language, which an app's own labels go over.
function catalogue_labels(): ShortcutsLabels {
  return {
    title: i18n._("Keyboard shortcuts"),
    close: i18n._("Close"),
    or: i18n._("or"),
    general: i18n._("General"),
    undescribed: i18n._("No description"),
    show: i18n._("Show keyboard shortcuts"),
  };
}

// ── What it lists ────────────────────────────────────────────────────────────

export interface ShortcutGroup {
  name: string;
  rows: { label: string; keys: string[] }[];
}

// Grouped in the order first met, with keys that do the same on one row, such as Ctrl+K and "/" for search.
export function shortcut_groups(shortcuts: readonly ListedShortcut[], apple?: boolean, words = catalogue_labels()): ShortcutGroup[] {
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
  // The deferred count draws the window once more after a change, when the page behind it has registered its new labels.
  useDeferredValue(use_language());
  const groups = shortcut_groups(registered_shortcuts(), undefined, words);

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
  use_language();
  const words = { ...catalogue_labels(), ...labels };
  const [is_open, set_is_open] = useState(false);
  const open = (): void => set_is_open(true);
  use_shortcuts([
    { keys: "?", label: words.show, run: open },
    { keys: "mod+/", label: words.show, when: "always", run: open },
  ]);
  return { open, window: is_open && <ShortcutsWindow words={words} on_close={() => set_is_open(false)} /> };
}

// The sidebar row that opens it.
export function ShortcutsRow({ label, on_open }: { label?: string; on_open: () => void }) {
  use_language();
  return (
    <button type="button" className="tree-row" onClick={on_open}>
      <span className="tree-label">
        <svg className="line-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" /></svg>
        <span>{label ?? i18n._("Keyboard shortcuts")}</span>
      </span>
    </button>
  );
}
