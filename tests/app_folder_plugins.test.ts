// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { sample_app } from "./app/sample_app.ts";
import { plugin_installs_table_name } from "../src/app/plugin_installs_table.ts";
import { add_folder_plugins, add_server_side_plugins, default_plugin_host } from "../src/app/web/folder_plugins.ts";
import { create_plugin_host } from "../src/plugins.ts";

afterEach(() => vi.restoreAllMocks());

const host = () => create_plugin_host({ app: { id: "x-sample", version: "1.0.0" } });

describe("folder plugins on the page", () => {
  it("loads none where the host keeps no plugins folder, such as a phone", async () => {
    expect(await add_folder_plugins(host(), {})).toBe(0);
  });

  it("adds each plugin the folder's index names as an added plugin, and reports one that will not load", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const files: Record<string, string> = {
      "index.json": JSON.stringify({ entries: ["extra/web.js", "broken/web.js"] }),
      "extra/web.js": 'export default { id: "x-sample.extra", name: "Extra", version: "1.0.0", start() {} };',
      "broken/web.js": "export const nothing = 1;",
    };
    const page_host = host();
    const added = await add_folder_plugins(page_host, { plugin_base: "x-app-plugins://local/", read_plugin_file: async (path) => files[path] ?? "" });
    expect(added).toBe(1);
    expect(page_host.list().map((status) => [status.manifest.id, status.source])).toEqual([["x-sample.extra", "added"]]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("exports no plugin"));
  });

  it("carries on without the folder when its index cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await add_folder_plugins(host(), { plugin_base: "x-app-plugins://local/", read_plugin_file: async () => "" })).toBe(0);
  });
});

describe("the added plugins with only a server side", () => {
  it("are listed on the page by what the host says of them, beside those the page loaded itself", async () => {
    const page_host = host();
    await page_host.add({ id: "x-sample.extra", name: "Extra", version: "1.0.0", start: () => undefined }, "added");
    const list_added_plugins = async () => [
      { id: "x-sample.extra", name: "x-sample.extra", version: "1.0.0", file: "a" },
      { id: "x-sample.upper", name: "x-sample.upper", version: "1.0.0", file: "b", manifest: { id: "x-sample.upper", name: "Upper case", version: "1.0.0", kind: "export" } },
      { id: "x-sample.broken", name: "Broken", version: "1.0.0", file: "c" },
    ];
    await add_server_side_plugins(page_host, { tables: { [plugin_installs_table_name]: { list_added_plugins } } as never });
    expect(page_host.list().map(({ manifest, source }) => [manifest.name, manifest.kind, source])).toEqual([["Extra", undefined, "added"], ["Upper case", "export", "added"], ["Broken", undefined, "added"]]);
  });
});

describe("the default plugin host", () => {
  it("lists the app's import and export plugins under their kinds", async () => {
    const lines = { id: "x-sample.lines", name: "Lines", version: "1.0.0", kind: "export", start: () => { throw new Error("runs beside the data, not on the page"); } };
    const page_host = await default_plugin_host({ ...sample_app, transfer_plugins: [lines] });
    expect(page_host.kinds().map((kind) => kind.id)).toEqual(["export", "import"]);
    expect(page_host.list().map(({ manifest, source }) => [manifest.name, source])).toEqual([["Lines", "built_in"]]);
  });
});
