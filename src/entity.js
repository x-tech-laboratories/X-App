// One kind of record described as data: its table, its fields and their types. From it come the table's SQL, a check
// that the live table matches, the migration that adds a new field, the calls that list, read, add, change and remove
// records, what those calls take for programs, the synced table and the versions kept.
import { is_day } from "./dates.js";
import { create_history } from "./history.js";
import { round_money } from "./money.js";
// The SQL each type is stored as; a test freezes it, so a new X-App cannot quietly change an app's schema.
export function column_sql(field) {
    switch (field.type) {
        case "text":
        case "markdown":
            return "TEXT NOT NULL DEFAULT ''";
        case "number":
        case "money":
            return "REAL NOT NULL DEFAULT 0";
        case "boolean":
            return "INTEGER NOT NULL DEFAULT 0";
        case "choice":
            return `TEXT NOT NULL DEFAULT '${(field.options?.[0] ?? "").replaceAll("'", "''")}'`;
        case "date":
        case "link":
            return field.nullable ? "TEXT" : "TEXT NOT NULL";
    }
}
// A field's value as stored, or undefined when the value is not one the field takes, so the change is left out.
function accepted(database, field, value) {
    switch (field.type) {
        case "text":
        case "markdown":
            return typeof value === "string" ? value : undefined;
        case "number":
            return typeof value === "number" && Number.isFinite(value) ? value : undefined;
        case "money":
            return round_money(value, typeof field.places === "function" ? field.places(database) : (field.places ?? 2));
        case "boolean":
            return value ? 1 : 0;
        case "choice":
            return field.options?.includes(value) ? value : undefined;
        case "date":
            if (value === null && field.nullable)
                return null;
            return is_day(value) ? value : undefined;
        case "link":
            if (!value)
                return field.nullable ? null : undefined;
            return typeof value === "string" ? value : undefined;
    }
}
function field_schema(field) {
    const type = { text: "string", markdown: "string", number: "number", money: "number", boolean: "boolean", choice: "string", date: "string", link: "string" }[field.type];
    return {
        type: field.nullable ? [type, "null"] : type,
        description: field.hint,
        ...(field.type === "date" ? { format: "date" } : {}),
        ...(field.type === "choice" ? { enum: field.options } : {}),
    };
}
function sentence_case(key) {
    const words = key.replaceAll("_", " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
}
export function define_entity(options) {
    const { name, plural, label, table, fields } = options;
    const keys = Object.keys(fields);
    const column_of = (key) => fields[key].column ?? key;
    const select = ["id", ...keys.map((key) => (column_of(key) === key ? key : `${column_of(key)} AS ${key}`))].join(", ");
    const label_of = (key) => fields[key].label ?? sentence_case(key);
    // ── Schema ──
    const create_sql = `CREATE TABLE ${table} (\n  id TEXT PRIMARY KEY,\n${keys.map((key) => `  ${column_of(key)} ${column_sql(fields[key])}`).join(",\n")}\n)`;
    // What differs between the live table and the definition; none means the entity adopts the table as it is.
    function schema_problems(database) {
        const live = new Map(database.prepare(`PRAGMA table_info(${table})`).all().map((row) => {
            const column = row;
            return [column.name, column];
        }));
        if (live.size === 0)
            return [`There is no table ${table}`];
        const problems = [];
        for (const key of keys) {
            const column = live.get(column_of(key));
            if (!column) {
                problems.push(`${table} has no column ${column_of(key)}`);
                continue;
            }
            const sql = `${column.type}${column.notnull ? " NOT NULL" : ""}${column.dflt_value === null ? "" : ` DEFAULT ${column.dflt_value}`}`;
            if (sql !== column_sql(fields[key]))
                problems.push(`${table}.${column.name} is ${sql}, not ${column_sql(fields[key])}`);
        }
        return problems;
    }
    // ── Calls ──
    function find(database, id) {
        const row = database.prepare(`SELECT ${select} FROM ${table} WHERE id = ?`).get(id);
        return row ? { ...row } : null;
    }
    function check_link(database, key, value) {
        const field = fields[key];
        if (!field.must_exist || value === null)
            return;
        if (!database.prepare(`SELECT 1 FROM ${field.to} WHERE id = ?`).get(value))
            throw new Error(`No ${label_of(key).replace(/ id$/i, "").toLowerCase()} ${String(value)}`);
    }
    const list = (database, where = {}) => {
        const named = Object.entries(where).filter(([key]) => key in fields);
        const filter = named.length === 0 ? "" : ` WHERE ${named.map(([key]) => `${column_of(key)} IS ?`).join(" AND ")}`;
        return database.prepare(`SELECT ${select} FROM ${table}${filter} ORDER BY ${options.order}`).all(...named.map(([, value]) => value)).map((row) => ({ ...row }));
    };
    const get = (database, id) => {
        const row = find(database, id);
        if (!row)
            throw new Error(`No ${label.toLowerCase()} ${id}`);
        return row;
    };
    // The fields add_ takes must each be a value the field takes; the rest start as their columns' defaults.
    const add = (database, ...values) => {
        const id = crypto.randomUUID();
        const columns = ["id"];
        const stored = [id];
        options.add_with.forEach((key, index) => {
            const value = accepted(database, fields[key], values[index]);
            if (value === undefined)
                throw new Error(fields[key].type === "date" ? `Not a day: ${String(values[index])}` : `Not a ${label_of(key).toLowerCase()}: ${String(values[index])}`);
            check_link(database, key, value);
            columns.push(column_of(key));
            stored.push(value);
        });
        database.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...stored);
        return id;
    };
    // Only the fields given change, so two devices changing different fields of one record both keep theirs.
    const update = (database, id, changes) => {
        const columns = [];
        for (const [key, value] of Object.entries(changes)) {
            const field = fields[key];
            if (!field || value === undefined)
                continue;
            if (field.writable === false)
                throw new Error(`${label_of(key)} is not changed this way`);
            const stored = accepted(database, field, value);
            if (stored === undefined)
                continue;
            check_link(database, key, stored);
            columns.push([column_of(key), stored]);
        }
        if (columns.length === 0)
            return;
        database.prepare(`UPDATE ${table} SET ${columns.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`).run(...columns.map(([, value]) => value), id);
    };
    const remove = (database, id) => {
        database.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    };
    const by_call = { list, get, add, update, remove };
    const call_names = { list: `list_${plural}`, get: `get_${name}`, add: `add_${name}`, update: `update_${name}`, remove: `remove_${name}` };
    // ── API ──
    const id_param = { name: "id", schema: { type: "string", description: `The ${label.toLowerCase()}'s id.` } };
    const writable = keys.filter((key) => fields[key].writable !== false);
    const specs = {
        list: {
            description: `Lists the ${plural.replaceAll("_", " ")}, those whose fields equal the values given.`,
            params: [{ name: "where", optional: true, schema: { type: "object", description: "Fields and the value each must have.", properties: Object.fromEntries(keys.map((key) => [key, field_schema(fields[key])])) } }],
        },
        get: { description: `Gives one ${label.toLowerCase()}.`, params: [id_param] },
        add: {
            description: `Adds a ${label.toLowerCase()}; set its other fields with ${call_names.update}. Gives back its id.`,
            params: options.add_with.map((key) => ({ name: key, schema: field_schema(fields[key]) })),
        },
        update: {
            description: `Changes a ${label.toLowerCase()}'s ${writable.map((key) => label_of(key).toLowerCase()).join(", ")}.`,
            params: [id_param, { name: "changes", schema: { type: "object", description: "Only the fields given change; a value the field does not take is ignored.", properties: Object.fromEntries(writable.map((key) => [key, field_schema(fields[key])])) } }],
        },
        remove: { description: `Deletes a ${label.toLowerCase()}.`, params: [id_param], destructive: true },
    };
    const methods = {};
    const api = {};
    for (const call of Object.keys(by_call)) {
        methods[call_names[call]] = by_call[call];
        api[call_names[call]] = specs[call];
    }
    for (const [alias, call] of Object.entries(options.aliases ?? {})) {
        methods[alias] = by_call[call];
        api[alias] = { ...specs[call], description: `${specs[call].description} The older name of ${call_names[call]}.` };
    }
    // ── Sync and history ──
    const synced_table = { name: table, key_columns: ["id"] };
    const all_columns = ["id", ...keys.map(column_of)];
    const history = options.history
        ? create_history({
            name,
            item_table: table,
            watches: [{ table, item_columns: ["id"] }],
            read: find,
            apply: (database, _id, row) => {
                const values = ["id", ...keys].map((key) => (row[key] ?? null));
                database.prepare(`INSERT OR REPLACE INTO ${table} (${all_columns.join(", ")}) VALUES (${all_columns.map(() => "?").join(", ")})`).run(...values);
            },
        })
        : null;
    return {
        name,
        plural,
        label,
        table,
        fields,
        keys,
        label_of,
        create_sql,
        schema_problems,
        call_names,
        methods,
        api,
        synced_table,
        history,
        // The record's name on screen, from its title field.
        title_of: (row) => {
            const title = keys.find((key) => fields[key].title);
            return (title && String(row[title] ?? "")) || label;
        },
    };
}
// ── Migrations ───────────────────────────────────────────────────────────────
// The migration step from one version of an entity to the next, written at development time and committed like a
// hand-written one. Only new fields are written here; a removed, renamed or retyped field needs a written step.
export function entity_migration(before, after) {
    if (before.table !== after.table)
        throw new Error(`${before.table} became ${after.table}: write that migration by hand`);
    const column = (field, key) => field.column ?? key;
    const steps = [];
    for (const [key, field] of Object.entries(before.fields)) {
        const now = after.fields[key];
        if (!now)
            throw new Error(`${key} was removed: write that migration by hand`);
        if (column(now, key) !== column(field, key) || column_sql(now) !== column_sql(field))
            throw new Error(`${key} changed its column: write that migration by hand`);
    }
    for (const [key, field] of Object.entries(after.fields)) {
        if (key in before.fields)
            continue;
        if (column_sql(field) === "TEXT NOT NULL")
            throw new Error(`${key} needs a value for the records already there: make it nullable or write that migration by hand`);
        steps.push(`ALTER TABLE ${after.table} ADD COLUMN ${column(field, key)} ${column_sql(field)};`);
    }
    return steps.join("\n");
}
