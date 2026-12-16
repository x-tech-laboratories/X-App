import { describe, expect, it } from "vitest";

import type { PageApi } from "../src/app/protocol.ts";
import { page_plugin_storage, set_page_api } from "../src/app/web/page.ts";
import { create_plugin_host, define_plugin } from "../src/plugins.ts";

describe("the page's plugin storage", () => {
  it("keeps on/off and settings in the synced plugins setting through the settings calls", async () => {
    const settings: Record<string, unknown> = { plugins: { "x-sample.a": { enabled: false } } };
    const calls = {
      get_settings: async () => settings,
      set_setting: async (key: string, value: unknown) => void (settings[key] = value),
    };
    set_page_api({ host: "desktop", calls: calls as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
    const host = create_plugin_host({ app: { id: "x-sample", version: "1.0.0" }, storage: page_plugin_storage() });
    await host.add(define_plugin({ id: "x-sample.a", name: "A", version: "1.0.0", start: () => undefined }));
    await host.start();
    expect(host.list()[0]?.state).toBe("off");
    await host.enable("x-sample.a");
    expect(settings.plugins).toMatchObject({ "x-sample.a": { enabled: true } });
  });
});
