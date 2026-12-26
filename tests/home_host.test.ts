// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";

import { define_app } from "../src/app/define.ts";
import { single_entity_feature } from "../src/app/single_entity.ts";
import { answer_home_host, type HomeWidget } from "../src/app/web/home_screen.ts";
import { open_wasm_database, type FileStore } from "../src/web/sqlite_wasm.ts";
import { sample_app_options } from "./app/sample_app.ts";

afterEach(() => vi.unstubAllGlobals());

const pad = single_entity_feature({ name: "pad", label: "Pad", table: "pads", fields: { text: { type: "markdown", hint: "" } }, text_field: "text", migrations: ["CREATE TABLE pads (id TEXT PRIMARY KEY, text TEXT NOT NULL DEFAULT '')"], link_scheme: "x-sample" });
const options = { ...sample_app_options, features: [pad], widgets: [{ id: "pad", name: "Pad", sizes: ["fill"], places: ["home_screen"], shows: { entity: pad.entity } }] } as const;
const app = define_app(options);

// The browser's locks, which jsdom has not: held says whether a page of the app is open.
const locks = (held: boolean) => vi.stubGlobal("navigator", { locks: { request: async (_name: string, _options: object, run: (lock: object | null) => unknown) => run(held ? null : {}) } });

async function phone(text: string) {
  const saved = new Map<string, Uint8Array>();
  const files: FileStore & { has: (name: string) => Promise<boolean> } = { read: async (name) => saved.get(name), write: async (name, bytes) => void saved.set(name, bytes), has: async (name) => saved.has(name) };
  const open = () => open_wasm_database({ files, file_name: app.database_file });
  const database = await open();
  app.open_store(database.connection);
  app.bind_methods(() => database.connection, () => undefined).update_pad({ text });
  await database.save_now();
  const shown: Record<string, HomeWidget>[] = [];
  const host = { edits: () => JSON.stringify([{ id: 7, widget: "pad", tick: "0:Milk", done: true }]), forget: vi.fn(), set: (widgets: string) => void shown.push(JSON.parse(widgets) as Record<string, HomeWidget>), finished: vi.fn() };
  const read = async () => app.bind_methods(((kept) => () => kept.connection)(await open()), () => undefined).get_pad().text;
  return { files, host, shown, read };
}

test("a tick made while the app is closed is saved into the phone's copy before it is forgotten", async () => {
  locks(false);
  const { files, host, shown, read } = await phone("- [ ] Milk");
  await answer_home_host(app, host, files);
  expect(await read()).toBe("- [x] Milk");
  expect(shown.at(-1)!.pad!.rows).toEqual([{ html: "Milk", done: true, tick: "0:Milk" }]);
  expect(host.forget).toHaveBeenCalledWith(7);
  expect(host.finished).toHaveBeenCalledOnce();
});

test("it waits where a page has the copy open, or a daemon keeps the data", async () => {
  const { files, host, read } = await phone("- [ ] Milk");
  locks(true);
  await answer_home_host(app, host, files);
  locks(false);
  await answer_home_host(define_app({ ...options, phone: "daemon" }), host, files);
  expect(await read()).toBe("- [ ] Milk");
  expect(host.forget).not.toHaveBeenCalled();
  expect(host.finished).toHaveBeenCalledTimes(2);
});
