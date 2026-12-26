// A widget that shows an entity, drawn on the page with the entity's default views: its records as a table whose rows
// open their form, or for the one record single_entity keeps, its text saving itself.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useMemo } from "react";

import { entity_columns, entity_form_spec, entity_words } from "../../web/react/entity_views.tsx";
import { SpecRecords } from "../../web/react/spec_form.tsx";
import { Loaded } from "../../web/react/states.tsx";
import { is_single, read_widget_records, shown_entity, type EntityWidget, type ListedEntity, type WidgetRecord } from "../entity_widgets.ts";
import { calls, use_data } from "./page.ts";
import { text_widget } from "./text_page.tsx";

// ── Views ────────────────────────────────────────────────────────────────────

function RecordsWidget({ widget, entity }: { widget: EntityWidget; entity: ListedEntity }) {
  const records = use_data((api) => read_widget_records(widget, api), [widget]);
  const views = useMemo(() => ({ ...entity_words(entity), columns: entity_columns<WidgetRecord>(shown_entity(widget)), form: entity_form_spec<WidgetRecord>(entity) }), [widget, entity]);
  const update = (record: WidgetRecord, changes: Partial<WidgetRecord>) => (calls() as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[entity.call_names.update]!(record.id, changes);
  // The widget has already picked and ordered its records, and its room is small, so the table has no control row.
  return (
    <Loaded resource={records}>
      {(rows) => <SpecRecords<WidgetRecord> {...views} rows={rows} row_key={(row) => row.id} row_label={entity.title_of} {...(widget.empty ? { empty: widget.empty } : {})} toolbar={false} manual_sorting on_save={update} />}
    </Loaded>
  );
}

// On a phone the widget's page opens to be written in, so its text takes the focus.
export function EntityWidgetView({ widget, autofocus = false }: { widget: EntityWidget; autofocus?: boolean }) {
  const { entity, empty } = widget;
  if (!is_single(entity)) return <RecordsWidget widget={widget} entity={entity} />;
  return text_widget({ name: entity.name, label: entity.label, field: entity.text_field, ...(empty ? { placeholder: empty } : {}) }, autofocus)();
}
