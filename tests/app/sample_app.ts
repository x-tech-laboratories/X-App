// A small X-app the base app's tests run: notes with a title and a text, their history kept, and one setting of its own.

import { create_history } from "../../src/history.ts";
import type { SqlDatabase } from "../../src/sql.ts";
import { current_caller } from "../../src/caller.ts";
import { define_app, define_feature, type HostTable } from "../../src/app/define.ts";

// ============================================================================
// Notes
// ============================================================================

interface Note {
  id: string;
  title: string;
}

export const note_history = create_history<Note>({
  name: "note",
  item_table: "notes",
  watches: [{ table: "notes", item_columns: ["id"] }],
  read: (database, id) => (database.prepare("SELECT id, title FROM notes WHERE id = ?").get(id) as Note | undefined) ?? null,
  apply: (database, id, note) => void database.prepare("INSERT INTO notes (id, title) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET title = excluded.title").run(id, note.title),
});

let next_note = 0;

// How often the notes feature heard the database open and a write finish, for the hooks' tests.
export const notes_hooks = { opened: 0, writes: 0 };

export const notes_feature = define_feature({
  id: "notes",
  migrations: ["CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL)"],
  tables: [{ name: "notes", key_columns: ["id"] }],
  methods: {
    list_notes: (database: SqlDatabase): Note[] => database.prepare("SELECT id, title FROM notes ORDER BY title").all() as unknown as Note[],
    add_note: (database: SqlDatabase, title: string): string => {
      const id = `note-${++next_note}`;
      database.prepare("INSERT INTO notes (id, title) VALUES (?, ?)").run(id, title);
      return id;
    },
    rename_note: async (database: SqlDatabase, id: string, title: string): Promise<void> => {
      database.prepare("UPDATE notes SET title = ? WHERE id = ?").run(title, id);
    },
    clear_notes: (database: SqlDatabase): void => void database.prepare("DELETE FROM notes").run(),
    get_note_caller: (_database: SqlDatabase): string => current_caller(),
  },
  api: {
    list_notes: { description: "Every note, by title.", params: [] },
    add_note: { description: "Adds a note and gives its id.", params: [{ name: "title", schema: { type: "string" } }] },
    rename_note: { description: "Renames a note.", params: [{ name: "id", schema: { type: "string" } }, { name: "title", schema: { type: "string" } }] },
    clear_notes: { description: "Removes every note.", params: [], page_only: true },
    get_note_caller: { description: "Who is making this call.", params: [] },
  },
  settings: { "notes.sort": { default: "title" }, "notes.locked": { default: false, user_only: true } },
  histories: [note_history],
  // A note named "rename me" is renamed on opening, as an upgrade might change rows.
  on_open: (database) => {
    notes_hooks.opened++;
    database.prepare("UPDATE notes SET title = 'Renamed on opening' WHERE title = 'rename me'").run();
  },
  after_write: () => void notes_hooks.writes++,
});

// How many notes there are, for the count on the app's icon.
export const note_count_feature = define_feature({
  id: "note_count",
  migrations: [],
  tables: [],
  methods: {
    get_note_count: (database: SqlDatabase): number => (database.prepare("SELECT count(*) AS notes FROM notes").get() as { notes: number }).notes,
    get_note_count_with: (database: SqlDatabase, text: string): number => (database.prepare("SELECT count(*) AS notes FROM notes WHERE title LIKE ?").get(`%${text}%`) as { notes: number }).notes,
  },
  api: {
    get_note_count: { description: "How many notes there are.", params: [] },
    get_note_count_with: { description: "How many notes have the text in their title.", params: [{ name: "text", schema: { type: "string" } }] },
  },
});

// ============================================================================
// App
// ============================================================================

export const sample_app_options = {
  id: "x-sample",
  name: "X-Sample",
  env_prefix: "X_SAMPLE",
  version: "1.2.3",
  summary: "Serves X-Sample as a web app and syncs its devices.",
  instructions: "X-Sample holds notes.",
  // Each call as its own tool, so the tests reach them by name; app_server tests the search listing apps get by default.
  mcp_listing: "all" as const,
  data_name: "notes",
  database_file: "sample.db",
  backup_prefix: "sample",
  // The sync port is no X-Tech app's, so a device linked to a real app never reaches a test's node.
  ports: { server: 7790, peer: 17791 },
  server_example: "https://notes.example.org",
  features: [notes_feature],
  settings: { currency: { default: "USD" } },
} as const;

export const sample_app = define_app(sample_app_options);

// The same app with a count on its icon.
export const sample_app_with_count = define_app({ ...sample_app_options, features: [notes_feature, note_count_feature], icon_count: "get_note_count" });

// The same app serving its own MCP endpoint from the desktop daemon.
export const sample_app_with_mcp = define_app({ ...sample_app_options, local_mcp: { default_port: 7792 } });

// The same app with tables its hosts answer themselves: files every host keeps for an admin, jobs only a desktop runs,
// a status anyone signed in reads, and keys kept to this computer's own window; other devices may connect to its
// daemon, and its phone keeps no data.
export const sample_tables: Record<string, HostTable> = {
  files: {
    hosts: ["server", "desktop"],
    api: {
      list_files: { description: "Lists the files.", params: [] },
      add_file: { description: "Adds a file.", params: [{ name: "name", schema: { type: "string" } }] },
      clear_files: { description: "Clears the files, only from the page.", params: [], page_only: true },
    },
  },
  jobs: { hosts: ["desktop"], api: { start_job: { description: "Starts a job.", params: [{ name: "program", schema: { type: "string" } }] } } },
  status: { hosts: ["server", "desktop"], network: "any", api: { get_status: { description: "Says how the host is.", params: [] } } },
  keys: { hosts: ["desktop"], network: "none", api: { get_key: { description: "Gives this computer's key.", params: [] } } },
};

export const sample_app_with_tables = define_app({
  ...sample_app_options,
  host_tables: sample_tables,
  remote_access: true,
  phone: "portal",
  local_mcp: { default_port: 7793 },
  desktop_settings: { notify_done: { default: true, label: "Tell when a job is done" } },
  link_scheme: "x-sample",
});

// What answers the tables in tests: files kept in memory, jobs refusing from elsewhere a program other than "echo".
export function sample_table_services() {
  const files: string[] = [];
  const start_job = (program: string) => `started ${program}`;
  return {
    files,
    tables: {
      files: { methods: { list_files: () => [...files], add_file: (name: string) => void files.push(name), clear_files: () => void files.splice(0) } },
      jobs: {
        methods: { start_job },
        elsewhere: {
          start_job: (program: string) => {
            if (program !== "echo") throw new Error(`${program} is started only from this computer`);
            return start_job(program);
          },
        },
      },
      status: { methods: { get_status: () => "fine" } },
      keys: { methods: { get_key: () => "key-1" } },
    },
  };
}
