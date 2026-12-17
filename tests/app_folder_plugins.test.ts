// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { add_folder_plugins } from "../src/app/web/folder_plugins.ts";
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
