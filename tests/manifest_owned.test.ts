// Entities that are part of another, calls an entity keeps to the app's own commands, and history an older version named
// or shaped its own way.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { create_history } from "../src/history.ts";
import { define_app, type Manifest, type Entities } from "../src/app/manifest.ts";
import { manifest_findings } from "../src/app/manifest_checks.ts";
import { build_app } from "../src/app/manifest_app.ts";

type Calls = Record<string, (...args: unknown[]) => unknown>;
type Change = { id: string; kind: string; item_id: string; item_name: string; change: string };

const link = (to: string) => ({ type: "link", to, on_delete: "cascade", hint: "" }) as const;
const title = { type: "text", required: true, title: true, hint: "" } as const;

const records = {
  workout: { label: "Workout", add_with: ["name"], fields: { name: title } },
  exercise: { label: "Exercise", add_with: ["workout_id", "name"], part_of: "workout_id", fields: { workout_id: link("workouts"), name: title } },
  set: { label: "Set", add_with: ["exercise_id", "reps"], part_of: "exercise_id", fields: { exercise_id: link("exercises"), reps: { type: "integer", hint: "" } } },
} as const satisfies Entities;

const statements = [
  "CREATE TABLE workouts (id text PRIMARY KEY NOT NULL, name text NOT NULL)",
  "CREATE TABLE exercises (id text PRIMARY KEY NOT NULL, workout_id text NOT NULL REFERENCES workouts(id) ON DELETE CASCADE, name text NOT NULL)",
  "CREATE TABLE sets (id text PRIMARY KEY NOT NULL, exercise_id text NOT NULL REFERENCES exercises(id) ON DELETE CASCADE, reps integer DEFAULT 0 NOT NULL)",
];

const make = (kept: Entities, more: Partial<Manifest> = {}): Manifest => ({
  ...define_app({ id: "x-gym", name: "X-Gym", description: "", summary: "", instructions: "", data_name: "workouts", ports: { server: 7800, sync: 27801 }, server_example: "", entities: kept, pages: {} }),
  ...more,
});

function opened(manifest: Manifest, steps = statements, database = new DatabaseSync(":memory:")) {
  const app = build_app(manifest, { version: "1.0.0", migrations: [{ name: "1", statements: steps }] });
  app.open_store(database);
  return { app, database, calls: app.bind_methods(() => database, () => undefined) as unknown as Calls };
}

describe("part_of", () => {
  it("keeps a part's changes in its owner's history, however deep, and brings all of it back", async () => {
    const { calls } = opened(make(records));
    const workout = calls.add_workout!("Push day") as string;
    const exercise = calls.add_exercise!(workout, "Bench press") as string;
    const set = calls.add_set!(exercise, 8) as string;
    calls.update_set!(set, { reps: 10 });
    const changes = calls.list_recent_changes!(10) as Change[];
    expect(new Set(changes.map((change) => `${change.kind} ${change.item_id}`))).toEqual(new Set([`workout ${workout}`]));
    expect(changes.length).toBeGreaterThan(1);
    expect(await calls.list_item_kinds!()).toHaveLength(1);

    calls.remove_workout!(workout);
    expect(calls.list_sets!()).toEqual([]);
    const before = (calls.list_item_history!("workout", workout) as Change[]).find((change) => change.change !== "deleted")!;
    calls.restore_item_version!("workout", before.id);
    expect(calls.list_exercises!()).toEqual([{ id: exercise, workout_id: workout, name: "Bench press" }]);
    expect(calls.list_sets!()).toEqual([{ id: set, exercise_id: exercise, reps: 10 }]);
  });

  it("refuses a link that does not delete with its owner, and a record that is part of itself", () => {
    const loose = { ...records, exercise: { ...records.exercise, fields: { ...records.exercise.fields, workout_id: { type: "link", to: "workouts", hint: "" } } } } as const;
    expect(() => opened(make(loose))).toThrow('exercise is part_of workout_id, which must be its link to another record\'s table with on_delete: "cascade"');
    const round = { line: { label: "Line", part_of: "parent_id", fields: { parent_id: { ...link("lines"), nullable: true } } } } as const;
    expect(() => opened(make(round))).toThrow("line is part of itself");
  });
});

describe("a record under another of its kind", () => {
  it("comes back with the one it was deleted with", () => {
    const { calls } = opened(make({ line: { label: "Line", add_with: ["name", "parent_id"], fields: { name: title, parent_id: { ...link("lines"), nullable: true } } } }), ["CREATE TABLE lines (id text PRIMARY KEY NOT NULL, name text NOT NULL, parent_id text REFERENCES lines(id) ON DELETE CASCADE)"]);
    const parent = calls.add_line!("Home", null) as string;
    calls.add_line!("Rent", parent);
    calls.remove_line!(parent);
    expect(calls.list_lines!()).toEqual([]);
    const last = (calls.list_item_history!("line", parent) as Change[]).find((change) => change.change !== "deleted")!;
    calls.restore_item_version!("line", last.id);
    expect((calls.list_lines!() as { name: string }[]).map((line) => line.name).toSorted()).toEqual(["Home", "Rent"]);
  });
});

describe("calls and aliases", () => {
  const photo = { photo: { label: "Photo", add_with: ["day"], calls: ["list", "remove"], aliases: { delete_photo: "remove" }, fields: { day: title } } } as const satisfies Entities;
  const steps = ["CREATE TABLE photos (id text PRIMARY KEY NOT NULL, day text NOT NULL)"];

  it("offers only the calls named, with every one there for a command that takes a left out call's name", () => {
    const heard: unknown[] = [];
    const manifest = make(photo, { commands: () => ({ add_photo: { does: "Adds a photo.", takes: { day: "text" }, run: ({ entities: kept }: { entities: { photo: { add: (day: string) => string; get: (id: string) => unknown } } }, { day }: { day: string }) => (heard.push(day), kept.photo.get(kept.photo.add(day))) } }) as never });
    const { app, calls } = opened(manifest, steps);
    const made = calls.add_photo!("2026-12-27") as { id: string };
    expect(heard).toEqual(["2026-12-27"]);
    expect(made).toMatchObject({ day: "2026-12-27" });
    expect(calls.update_photo).toBeUndefined();
    expect(Object.keys(app.api_spec).filter((name) => name.endsWith("photo") || name.endsWith("photos")).toSorted()).toEqual(["add_photo", "delete_photo", "list_photos", "remove_photo"]);
    calls.delete_photo!(made.id);
    expect(calls.list_photos!()).toEqual([]);
  });

  it("is told of a page that lists a record which does not, and of a row that is no page's", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-app-findings-"));
    try {
      writeFileSync(join(folder, "package.json"), '{ "version": "1.0.0" }');
      mkdirSync(join(folder, "migrations/1_start"), { recursive: true });
      writeFileSync(join(folder, "migrations/1_start/migration.sql"), steps[0]!);
      const manifest = make({ photo: { ...photo.photo, calls: ["remove"] } }, { pages: { photos: { label: "Photos", shows: "photo", active_as: "home" } } });
      const messages = (await manifest_findings(manifest, folder)).map((finding) => finding.message);
      expect(messages).toEqual(expect.arrayContaining(["photos shows photo, whose calls leave out list", "the page photos is active_as home, which is none of the app's pages"]));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("history from an older version", () => {
  const day = { day: { label: "Day", add_with: ["name"], history_name: "journal_day", fields: { name: { ...title, column: "title" } } } } as const satisfies Entities;
  const steps = ["CREATE TABLE days (id text PRIMARY KEY NOT NULL, title text NOT NULL)"];

  it("reads and restores versions kept under the older name, as an entity's fields alone", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(steps[0]!);
    const older = create_history<Record<string, unknown>>({ name: "journal_day", item_table: "days", watches: [{ table: "days", item_columns: ["id"] }], read: (from, id) => (from.prepare("SELECT id, title AS name FROM days WHERE id = ?").get(id) as Record<string, unknown> | undefined) ?? null, apply: () => undefined });
    older.install(database);
    database.exec("INSERT INTO days (id, title) VALUES ('a', 'Monday')");
    older.record(database);
    older.drop_triggers(database);
    const { calls } = opened(make(day), ["SELECT 1"], database);
    calls.update_day!("a", { name: "Tuesday" });
    const kept = calls.list_item_history!("day", "a") as Change[];
    expect(kept.map((change) => change.item_name)).toEqual(["Tuesday", "Monday"]);
    calls.restore_item_version!("day", kept[1]!.id);
    expect(calls.get_day!("a")).toEqual({ id: "a", name: "Monday" });
  });
});
