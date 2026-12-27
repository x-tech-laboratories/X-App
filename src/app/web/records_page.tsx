// A page listing one of a manifest's records: its table, its form in a dialog, each row's history and deleting it, all
// from the record's fields, so the app writes no view.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useMemo } from "react";

import type { ListedEntity } from "../entity_widgets.ts";
import { entity_records } from "../../web/react/entity_views.tsx";
import { PageHeading } from "../../web/react/layout.tsx";
import { SpecRecords } from "../../web/react/spec_form.tsx";
import { Loaded } from "../../web/react/states.tsx";
import { HistoryButton } from "./item_history.tsx";
import { calls, use_data } from "./page.ts";

// ── Page ─────────────────────────────────────────────────────────────────────

type Row = Record<string, unknown> & { id: string };
type RecordCalls = Record<string, (...args: unknown[]) => Promise<unknown>>;

const record_calls = (): RecordCalls => calls() as unknown as RecordCalls;

export interface RecordsPageProps {
  entity: ListedEntity;
  // The fields add_ takes, in order.
  add_with: readonly string[];
  title: string;
  subtitle?: string | undefined;
}

export function RecordsPage({ entity, add_with, title, subtitle }: RecordsPageProps) {
  const stored = use_data(async () => (await record_calls()[entity.call_names.list]!()) as Row[], [entity]);
  const drawn = useMemo(() => entity_records<Row>(entity), [entity]);

  // A new record takes the fields add_ needs first, then the rest the form set.
  async function save(row: Row, changes: Partial<Row>, adding: boolean): Promise<void> {
    if (!adding) return void (await record_calls()[entity.call_names.update]!(row.id, changes));
    const id = await record_calls()[`add_${entity.name}`]!(...add_with.map((key) => row[key]));
    const rest = Object.fromEntries(Object.entries(changes).filter(([key]) => !add_with.includes(key)));
    if (Object.keys(rest).length > 0) await record_calls()[entity.call_names.update]!(id, rest);
  }

  return (
    <>
      <PageHeading title={title} {...(subtitle ? { subtitle } : {})} />
      <Loaded resource={stored}>
        {(rows) => (
          <SpecRecords<Row>
            {...drawn}
            rows={rows}
            row_key={(row) => row.id}
            row_label={(row) => entity.title_of(row)}
            new_row={() => ({ id: "" })}
            can_save={(row) => add_with.every((key) => row[key] !== undefined && row[key] !== "")}
            on_save={save}
            row_actions={(row) => <HistoryButton kind={entity.name} item_id={row.id} name={entity.title_of(row)} />}
            on_remove={(row) => void record_calls()[`remove_${entity.name}`]!(row.id)}
            search
          />
        )}
      </Loaded>
    </>
  );
}
