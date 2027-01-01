// A page listing one of a manifest's records: its table, its form in a dialog, each row's history and deleting it, all
// from the record's fields, so the app writes no view.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useMemo } from "react";

import type { EntityCall } from "../../entity.ts";
import type { ListedEntity } from "../entity_widgets.ts";
import { entity_records, is_editable, type FieldOverride } from "../../web/react/entity_views.tsx";
import { PageHeading } from "../../web/react/layout.tsx";
import { SpecRecords } from "../../web/react/spec_form.tsx";
import { Loaded } from "../../web/react/states.tsx";
import { HistoryButton } from "./item_history.tsx";
import { calls, use_data } from "./page.ts";

// ── Page ─────────────────────────────────────────────────────────────────────

type Row = Record<string, unknown> & { id: string };
type RecordCalls = Record<string, (...args: unknown[]) => Promise<unknown>>;

const record_calls = (): RecordCalls => calls() as unknown as RecordCalls;

// Adds a record: the fields add_ takes first, then the rest that are set.
export async function add_record(entity: ListedEntity, add_with: readonly string[], values: Readonly<Record<string, unknown>>): Promise<void> {
  const id = await record_calls()[`add_${entity.name}`]!(...add_with.map((key) => values[key]));
  const rest = Object.fromEntries(Object.entries(values).filter(([key]) => !add_with.includes(key)));
  if (Object.keys(rest).length > 0) await record_calls()[entity.call_names.update]!(id, rest);
}

export interface RecordsPageProps {
  entity: ListedEntity;
  // The fields add_ takes, in order.
  add_with: readonly string[];
  // The calls the record offers, all unless set; a button whose call it lacks is left out.
  calls?: readonly EntityCall[];
  // False for a record another one's history keeps.
  has_history?: boolean;
  // The records its links are picked from, by the link's field.
  links?: Readonly<Record<string, ListedEntity>>;
  title: string;
  subtitle?: string | undefined;
}

const no_links = {};

// What each link is picked from: every record of the kind it points at, by its title.
async function read_link_choices(entity: ListedEntity, links: Readonly<Record<string, ListedEntity>>): Promise<Record<string, FieldOverride>> {
  const read = async ([key, target]: [string, ListedEntity]): Promise<[string, FieldOverride]> => {
    const rows = (await record_calls()[target.call_names.list]!()) as Row[];
    const none = entity.fields[key]!.nullable ? [["", "None"]] : [];
    return [key, { options: [...none, ...rows.map((row) => [row.id, target.title_of(row)])], placeholder: `Choose a ${target.label.toLowerCase()}`, searchable: rows.length > 10 }];
  };
  return Object.fromEntries(await Promise.all(Object.entries(links).map(read)));
}

export function RecordsPage({ entity, add_with, calls: offered = ["list", "get", "add", "update", "remove"], has_history = true, links = no_links, title, subtitle }: RecordsPageProps) {
  if (entity.key) throw new Error(`${entity.label} has a key: a page shows only records with an id.`);
  const stored = use_data(async () => {
    const [rows, choices] = await Promise.all([record_calls()[entity.call_names.list]!() as Promise<Row[]>, read_link_choices(entity, links)]);
    // The choices as text too, so the columns are made again only when a choice changed.
    return { rows, choices: JSON.stringify(choices) };
  }, [entity, links]);
  const choices = stored.data?.choices ?? "{}";
  const { form, ...drawn } = useMemo(() => entity_records<Row>(entity, { fields: JSON.parse(choices) as Record<string, FieldOverride> }), [entity, choices]);
  const can_edit = offered.includes("update");
  // A field add_ needs that no form may set, or an id it takes, is given only by a command.
  const can_add = can_edit && offered.includes("add") && !entity.given_id && add_with.every((key) => entity.fields[key] && is_editable(entity.fields[key]));

  async function save(row: Row, changes: Partial<Row>, adding: boolean): Promise<void> {
    if (!adding) return void (await record_calls()[entity.call_names.update]!(row.id, changes));
    await add_record(entity, add_with, { ...Object.fromEntries(add_with.map((key) => [key, row[key]])), ...changes });
  }

  return (
    <>
      <PageHeading title={title} {...(subtitle ? { subtitle } : {})} />
      <Loaded resource={stored}>
        {({ rows }) => (
          <SpecRecords<Row>
            {...drawn}
            rows={rows}
            row_key={(row) => row.id}
            row_label={(row) => entity.title_of(row)}
            {...(can_edit ? { form, on_save: save } : {})}
            {...(can_add ? { new_row: () => ({ id: "" }) } : {})}
            can_save={(row) => add_with.every((key) => row[key] !== undefined && row[key] !== "")}
            {...(has_history ? { row_actions: (row: Row) => <HistoryButton kind={entity.name} item_id={row.id} name={entity.title_of(row)} /> } : {})}
            {...(offered.includes("remove") ? { on_remove: (row: Row) => void record_calls()[`remove_${entity.name}`]!(row.id) } : {})}
            search
          />
        )}
      </Loaded>
    </>
  );
}
