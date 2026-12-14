// The pieces every list's rows share: the Actions column of Edit, History and Delete, and the confirm before deleting.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { ReactNode } from "react";

import { cx } from "../dom.ts";
import { confirm_dialog } from "./dialog.tsx";
import { DeleteIcon, EditIcon, Icon, type IconGlyph } from "./icons.tsx";
import type { TableColumn } from "./table.tsx";

// ── Deleting ─────────────────────────────────────────────────────────────────

// Asks before deleting, with a red Delete that runs the call.
export function confirm_delete(title: string, message: ReactNode, run: () => Promise<unknown>): void {
  confirm_dialog({ title, message, confirm_label: "Delete", danger: true, run: async () => void (await run()) });
}

// ── Actions ──────────────────────────────────────────────────────────────────

export interface RowActionsOptions<Row> {
  // The row's name, which each button's label carries, such as "Edit Oats".
  name: (row: Row) => string;
  edit?: (row: Row) => void;
  // The row's own buttons after Edit, such as Rename and Move.
  buttons?: (row: Row) => ReactNode;
  // The row's History button, such as app/web/item_history's HistoryButton.
  history?: (row: Row) => ReactNode;
  // Buttons after History in place of Delete, such as ones that move the row.
  trailing?: (row: Row) => ReactNode;
  remove?: (row: Row) => void;
  // The delete button's word, "Delete" unless set.
  remove_text?: string;
  width?: number;
  hideable?: boolean;
}

// One of a row's actions as an icon, its word shown on hover and its label, naming the row, read by screen readers.
export function RowActionButton({ icon, label, title, danger = false, on_click }: { icon: IconGlyph; label: string; title: string; danger?: boolean; on_click: () => void }) {
  return (
    <button type="button" className={cx("icon", danger && "danger")} aria-label={label} title={title} onClick={on_click}>
      <Icon icon={icon} />
    </button>
  );
}

// A row's buttons in the same order and with the same labels in every list, as icons: Edit, the app's own, History, then
// Delete; handed to DataTable's row_actions, which draws them in the table's one Actions column.
export function RowActionButtons<Row>({ row, name, edit, buttons, history, trailing, remove, remove_text = "Delete" }: Omit<RowActionsOptions<Row>, "width" | "hideable"> & { row: Row }) {
  return (
    <>
      {edit && <RowActionButton icon={EditIcon} label={`Edit ${name(row)}`} title="Edit" on_click={() => edit(row)} />}
      {buttons?.(row)}
      {history?.(row)}
      {trailing?.(row)}
      {remove && <RowActionButton icon={DeleteIcon} label={`${remove_text} ${name(row)}`} title={remove_text} danger on_click={() => remove(row)} />}
    </>
  );
}

// A table's last column with each row's buttons, for a table that builds its own columns; DataTable's row_actions draws the same column itself.
export function row_actions_column<Row>({ width, hideable, ...options }: RowActionsOptions<Row>): TableColumn<Row> {
  return {
    label: "Actions",
    id: "actions",
    header: <span className="visually-hidden">Actions</span>,
    class: "actions-cell",
    ...(width !== undefined ? { width } : {}),
    ...(hideable !== undefined ? { hideable } : {}),
    cell: (row) => (
      <div className="row-actions">
        <RowActionButtons row={row} {...options} />
      </div>
    ),
  };
}
