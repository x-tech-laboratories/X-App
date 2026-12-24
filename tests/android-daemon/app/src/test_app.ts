// The emulator test app, shared by its page and its daemon: notes with a title, kept by the app's own daemon on the phone.
import { define_app, define_feature } from "../../../../src/app/define.ts";
import type { SqlDatabase } from "../../../../src/sql.ts";

interface Note {
  id: string;
  title: string;
}

const notes = define_feature({
  id: "notes",
  migrations: ["CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL)"],
  tables: [{ name: "notes", key_columns: ["id"] }],
  methods: {
    list_notes: (database: SqlDatabase): Note[] => database.prepare("SELECT id, title FROM notes ORDER BY title").all() as unknown as Note[],
    add_note: (database: SqlDatabase, title: string): string => {
      const id = crypto.randomUUID();
      database.prepare("INSERT INTO notes (id, title) VALUES (?, ?)").run(id, title);
      return id;
    },
  },
  api: {
    list_notes: { description: "Lists the notes.", params: [] },
    add_note: { description: "Adds a note.", params: [{ name: "title", schema: { type: "string" } }] },
  },
});

export const test_app = define_app({
  id: "x-app-daemon-test",
  name: "X-App daemon test",
  env_prefix: "X_APP_DAEMON_TEST",
  version: "0.0.1",
  summary: "The phone daemon's emulator test.",
  instructions: "Holds notes.",
  data_name: "notes",
  database_file: "notes.db",
  backup_prefix: "notes",
  ports: { server: 7795, peer: 27795 },
  server_example: "https://notes.example.org",
  phone: "daemon",
  features: [notes],
});
