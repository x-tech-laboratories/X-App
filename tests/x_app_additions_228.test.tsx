// @vitest-environment jsdom
import { DatabaseSync } from "node:sqlite";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { define_app, define_entities } from "../src/app/manifest.ts";
import { build_app } from "../src/app/manifest_app.ts";
import { set_page_api } from "../src/app/web/page.ts";
import { SyncedImage } from "../src/app/web/pictures.ts";
import { category_feature_methods, read_categories } from "../src/category_store.ts";
import { entity_data_set, entity_data_source, run_card, type ChartCard } from "../src/dashboard.ts";
import { check_picture } from "../src/sync_files.ts";
import { plain_text } from "../src/web/markdown_text.ts";
import { SparkCard } from "../src/web/react/charts.tsx";

afterEach(() => {
  cleanup();
});

describe("plain_text", () => {
  it("strips markdown syntax into clean single-line text", () => {
    const md = "# Title\n\n- [x] **Bold** and `code` with [a link](https://example.com)\n```ts\nconst x = 1;\n```\n";
    expect(plain_text(md)).toBe("Title Bold and code with a link const x = 1;");
  });
});

describe("check_picture", () => {
  it("accepts undefined, 64-char sha256 hashes, and valid data URLs under limit", () => {
    const hash = "a".repeat(64);
    expect(check_picture(undefined, 1000)).toBeUndefined();
    expect(check_picture(hash, 1000)).toBe(hash);
    const data = "data:image/webp;base64,AAAA";
    expect(check_picture(data, 1000)).toBe(data);
  });

  it("rejects non-image strings and oversized data URLs", () => {
    expect(() => check_picture("not-a-picture", 1000, "photo")).toThrow(/photo/);
    expect(() => check_picture("data:image/webp;base64," + "A".repeat(200), 100, "photo")).toThrow(/too large/);
  });
});

describe("entity_data_set and entity_data_source", () => {
  it("derives chartable fields and loads DataRows from an EntitySpec", async () => {
    const records = define_entities({
      workout: {
        label: "Workout",
        fields: {
          date: { type: "date", hint: "Day." },
          name: { type: "text", title: true, hint: "Name." },
          sets: { type: "integer", hint: "Sets." },
          done: { type: "boolean", hint: "Done." },
          notes: { type: "markdown", hint: "Notes." },
        },
      },
    });
    const set = entity_data_set("workout", records.workout);
    expect(set.time_field).toBe("date");
    expect(set.fields.map((field) => `${field.id}:${field.kind}`)).toEqual(["date:time", "name:text", "sets:number", "done:text"]);

    const source = entity_data_source("workout", records.workout, async () => [
      { id: "1", date: "2026-11-10", name: "Push", sets: 12, done: true, notes: "# ignored" },
      { id: "2", date: "2026-11-11", name: "Pull", sets: 15, done: false, notes: "" },
    ]);
    const rows = await source.load();
    expect(rows[0]).toEqual({ date: "2026-11-10", name: "Push", sets: 12, done: "true" });

    const card: ChartCard = {
      id: "c1",
      kind: "chart",
      title: "Total sets",
      data_set: "workout",
      filter: null,
      period: null,
      group_by: null,
      bucket: null,
      split_by: null,
      measure: "sum",
      measure_field: "sets",
      sort: "group",
      descending: false,
      limit: null,
      view: "number",
    };
    const result = run_card(source, rows, card, Date.now());
    expect(result.total).toBe(27);
  });
});

describe("category_feature_methods", () => {
  it("generates add, rename, move, delete methods and ApiSpec", () => {
    const table = sqliteTable("cats", {
      id: text("id").primaryKey(),
      parent_id: text("parent_id"),
      name: text("name").notNull(),
      position: integer("position").notNull().default(0),
    });
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE cats (id TEXT PRIMARY KEY, parent_id TEXT, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0)");
    const retagged: string[][] = [];
    const { methods, api } = category_feature_methods("tag", table, () => (change) => retagged.push(change(["a"])), { noun: "tag" });

    const id = methods.add_tag(db, "Strength");
    methods.rename_tag(db, id, "Lifting");
    expect(read_categories(db, table).map((row) => row.name)).toEqual(["Lifting"]);
    methods.delete_tag(db, id);
    expect(read_categories(db, table)).toEqual([]);
    expect(api.delete_tag.destructive).toBe(true);
    expect(retagged.length).toBeGreaterThan(0);
  });
});

describe("hybrid history, item_fields, and automatic synced_file collection", () => {
  it("merges extra_history_kinds, respects history/item hooks, and collects synced_file hashes", () => {
    const records = define_entities({
      photo: {
        label: "Photo",
        table: "photos",
        fields: {
          date: { type: "date", hint: "Day." },
          picture: { type: "text", synced_file: true, hint: "Photo hash." },
        },
        history_name_of: (snap) => `Photo ${String(snap.photos?.[0]?.date ?? "")}`,
        history_summary: () => "custom summary",
        item_fields: (row) => ({ title: `Snap ${String(row.date)}`, snippet: "my snippet", detail: { date: String(row.date) } }),
      },
      tag: {
        label: "Tag",
        table: "tags",
        fields: { name: { type: "text", title: true, hint: "Name." } },
        history: false,
        item: false,
      },
    });
    const manifest = define_app({
      id: "demo",
      name: "Demo",
      description: "Demo app",
      summary: "Demo summary",
      instructions: "Demo instructions",
      data_name: "demo data",
      server_example: "https://demo.example.org",
      ports: { server: 7800, sync: 23999 },
      entities: records,
      synced_files: { folder: "photos" },
      extra_history_kinds: [
        {
          kind: "goal",
          label: "Goal",
          item_table: "goals",
          item_key: "key",
          levels: [{ table: "goals", column: "key" }],
          watches: [{ table: "goals", item_columns: ["key"] }],
          name_of: (snap) => `Goal ${String(snap.goals?.[0]?.key ?? "")}`,
          summary: () => "goal summary",
        },
      ],
      pages: { photo: { label: "Photos", shows: "photo" } },
    });
    const app = build_app(manifest, { version: "1.0.0", migrations: [] });
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE photos (id TEXT PRIMARY KEY, date TEXT NOT NULL DEFAULT '', picture TEXT NOT NULL DEFAULT '')");
    db.exec("CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '')");
    db.exec("CREATE TABLE goals (key TEXT PRIMARY KEY, value REAL NOT NULL DEFAULT 0)");
    app.open_store(db);

    const hash = "b".repeat(64);
    db.prepare("INSERT INTO photos (id, date, picture) VALUES (?, ?, ?)").run("p1", "2026-11-10", hash);
    expect(app.histories_by_kind.has("photo")).toBe(true);
    expect(app.histories_by_kind.has("goal")).toBe(true);
    expect(app.histories_by_kind.has("tag")).toBe(false);
    expect(app.synced_files?.referenced(db)).toContain(hash);
  });
});

describe("SyncedImage and SparkCard", () => {
  it("renders SyncedImage for data URLs and SparkCard with title, value, and delta", () => {
    set_page_api({ host: "web", calls: {} as never, device: null, backups: null, on_change: () => () => undefined });
    render(
      <div>
        <SyncedImage value="data:image/png;base64,AA==" alt="Preview" />
        <SparkCard title="Weight" value="80.5 kg" delta=" -1.5 kg in 30 days" points={[[1, 82], [2, 80.5]]} />
      </div>,
    );
    expect(screen.getByAltText("Preview").getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(screen.getAllByText("Weight").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("80.5 kg")).toBeTruthy();
  });
});
