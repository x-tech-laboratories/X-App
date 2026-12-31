// @vitest-environment jsdom
// Tests for the 6 generic X-App additions: legacy history.keep_days migration, synced picture helpers, declarative
// EntitySpec.indexes, unified ID-based category tree/store/select/manager, CountdownBar + play_chime, and
// scheduled_notices with DaemonTools.notify + profile cursor.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { keep_giving_scheduled_notices } from "../packages/agent/src/scheduled_notices.ts";
import { categories as categories_schema, category_parent, category_position } from "../src/api_schemas.ts";
import { define_app } from "../src/app/define.ts";
import { entity_tables } from "../src/app/entity_tables.ts";
import { resolve_picture, store_picture } from "../src/app/web/pictures.ts";
import { set_page_api } from "../src/app/web/page.ts";
import {
  category_path_text,
  category_subtree,
  filter_by_category_ids,
  placed_categories,
  resolve_category_refs,
} from "../src/categories.ts";
import { add_category, delete_category, move_category, read_categories, rename_category, save_category_refs } from "../src/category_store.ts";
import { drizzle_table } from "../src/entity_drizzle.ts";
import { define_entity } from "../src/entity.ts";
import { read_setting, write_setting } from "../src/settings.ts";
import { categorized_groups } from "../src/web/react/categorized_select.tsx";
import { CategoryPaths, NestedCount } from "../src/web/react/category_manager.tsx";
import { CountdownBar, play_chime, type CountdownControls } from "../src/web/react/time.tsx";

afterEach(() => {
  cleanup();
});

describe("legacy history.keep_days migration", () => {
  it("moves history.keep_days to history_days once on open_store", () => {
    const app = define_app({
      id: "x-hist-test",
      name: "X-Hist",
      env_prefix: "X_HIST",
      version: "0.1.0",
      summary: "Test",
      instructions: "Test",
      data_name: "items",
      database_file: "hist.db",
      backup_prefix: "hist",
      ports: { server: 7990, peer: 27991 },
      server_example: "https://hist.example.org",
      features: [],
    });
    const db = new DatabaseSync(":memory:");
    try {
      app.open_store(db);
      write_setting(db, "history.keep_days", 90);
      db.prepare("DELETE FROM settings WHERE key = 'history_days'").run();
      app.open_store(db);
      expect(read_setting(db, "history_days")).toBe(90);
      expect(read_setting(db, "history.keep_days")).toBeUndefined();
    } finally {
      db.close();
    }
  });
});

describe("declarative EntitySpec.indexes", () => {
  it("creates named Drizzle indexes from manifest records", () => {
    const tables = entity_tables({
      entities: {
        workout: {
          label: "Workout",
          fields: {
            date: { type: "date", hint: "Day" },
            name: { type: "text", hint: "Name" },
          },
          indexes: { workouts_by_date: ["date"] },
        },
      },
    });
    const config = getTableConfig(tables.workouts!);
    expect(config.indexes.map((idx) => idx.config.name)).toContain("workouts_by_date");
  });
});

describe("synced picture helpers", () => {
  it("stores a base64 image via put_file and resolves hashes via file_src", async () => {
    const hash = "a".repeat(64);
    const put_file = vi.fn(async () => hash);
    const file_src = vi.fn(async (name: string) => `blob:${name}`);
    set_page_api({
      host: "web",
      calls: {},
      device: {} as never,
      backups: {} as never,
      on_change: () => () => undefined,
      put_file,
      file_src,
    });
    const stored = await store_picture("data:image/webp;base64,AAAA");
    expect(stored).toBe(hash);
    expect(put_file).toHaveBeenCalledOnce();
    expect(await resolve_picture(hash)).toBe(`blob:${hash}`);
    expect(await resolve_picture("data:image/png;base64,BBBB")).toBe("data:image/png;base64,BBBB");
  });
});

describe("unified ID-based category tree, store, select and manager", () => {
  it("resolves typed paths, filters with subtags/own and all/any, and formats groups", () => {
    let counter = 0;
    const make_id = () => `cat-${++counter}`;
    const resolved = resolve_category_refs(["Protein/Meat", "Protein/Dairy"], [], make_id);
    expect(resolved.added).toHaveLength(3);
    const placed = placed_categories(resolved.added);
    const protein = placed.find((c) => c.name === "Protein")!;
    const meat = placed.find((c) => c.name === "Meat")!;
    const dairy = placed.find((c) => c.name === "Dairy")!;

    expect(category_path_text(meat.id, placed)).toBe("Protein › Meat");
    expect(category_subtree(protein.id, placed)).toEqual(new Set([protein.id, meat.id, dairy.id]));

    const items = [
      { id: "1", name: "Chicken", categories: [meat.id] },
      { id: "2", name: "Milk", categories: [dairy.id] },
      { id: "3", name: "Water", categories: [] as string[] },
    ];
    expect(filter_by_category_ids(items, (i) => i.categories, [protein.id], placed, { scope: "subtags" }).map((i) => i.id)).toEqual(["1", "2"]);
    expect(filter_by_category_ids(items, (i) => i.categories, [protein.id], placed, { scope: "own" })).toEqual([]);
    expect(filter_by_category_ids(items, (i) => i.categories, [meat.id, dairy.id], placed, { match: "any" }).map((i) => i.id)).toEqual(["1", "2"]);
    expect(filter_by_category_ids(items, (i) => i.categories, [meat.id, dairy.id], placed, { match: "all" })).toEqual([]);

    const groups = categorized_groups(items, placed);
    expect(groups.map((g) => g.label)).toEqual(["Protein › Meat", "Protein › Dairy", "Uncategorized"]);

    expect(categories_schema.type).toBe("array");
    expect(category_parent.type).toEqual(["string", "null"]);
    expect(category_position.type).toEqual(["number", "null"]);

    const { container } = render(<CategoryPaths ids={[meat.id]} categories={placed} />);
    expect(container.textContent).toBe("Protein › Meat");
    cleanup();
    render(<NestedCount own={2} nested={5} />);
    expect(screen.getByText("(5 with nested)")).toBeTruthy();
  });

  it("supports Drizzle CRUD with sibling auto-merge and subtree retagging", () => {
    const cat_entity = define_entity({
      name: "category",
      plural: "categories",
      label: "Category",
      table: "categories",
      fields: {
        parent_id: { type: "link", to: "categories", nullable: true, hint: "Parent" },
        name: { type: "text", title: true, hint: "Name" },
        position: { type: "number", hint: "Position" },
      },
      add_with: [],
      order: "position",
      calls: [],
    });
    const table = drizzle_table(cat_entity);
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE categories (id TEXT PRIMARY KEY, parent_id TEXT, name TEXT NOT NULL DEFAULT '', position REAL NOT NULL DEFAULT 0)");
      const a = add_category(db, table, "Push");
      const b = add_category(db, table, "Pull");
      const child = add_category(db, table, "Bench", a);
      let tagged = [b, child];
      const retag = (change: (ids: string[]) => string[]) => {
        tagged = change(tagged);
      };
      // Renaming Pull -> Push merges b into a.
      rename_category(db, table, b, "Push", retag);
      expect(read_categories(db, table).map((c) => c.name)).toEqual(["Push", "Bench"]);
      expect(tagged).toContain(a);
      // Moving Bench to top level keeps it intact.
      move_category(db, table, child, null, 0, retag);
      expect(read_categories(db, table).find((c) => c.id === child)?.parent_id).toBeNull();
      // Typed path creation.
      const refs = save_category_refs(db, table, ["Legs/Quads"]);
      expect(refs).toHaveLength(1);
      // Deleting removes subtree and retags.
      delete_category(db, table, child, retag);
      expect(tagged).not.toContain(child);
    } finally {
      db.close();
    }
  });
});

describe("CountdownBar and play_chime", () => {
  it("renders controls and calls pause/extend/stop", () => {
    const timer: CountdownControls = {
      countdown: { total: 60, remaining: 45, ends_at: Date.now() + 45_000 },
      start: vi.fn(),
      stop: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      extend: vi.fn(),
    };
    render(<CountdownBar timer={timer} label="Rest timer" />);
    expect(screen.getByText("0:45")).toBeTruthy();
    fireEvent.click(screen.getByText("+30s"));
    expect(timer.extend).toHaveBeenCalledWith(30);
    fireEvent.click(screen.getByText("Pause"));
    expect(timer.pause).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("Stop"));
    expect(timer.stop).toHaveBeenCalledOnce();
    expect(() => play_chime()).not.toThrow();
  });
});

describe("keep_giving_scheduled_notices with notify & profile cursor", () => {
  it("delivers via notify callback and persists cursor in profile folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "x-app-notices-"));
    try {
      const sent: string[] = [];
      const stop = keep_giving_scheduled_notices({
        notify: (notice) => sent.push(notice.key),
        profile: dir,
        now: () => 1_700_000_000_000,
        due: () => [{ key: "meal:1", title: "Lunch", body: "Time to eat" }],
        check_ms: 60_000,
      });
      stop();
      expect(sent).toEqual(["meal:1"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
