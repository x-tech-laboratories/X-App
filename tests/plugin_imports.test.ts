import { describe, expect, it, vi } from "vitest";
import { bridge_fetch_text, load_plugin_modules, rewrite_imports, share_modules } from "../src/web/plugin_imports.ts";

const shared_library = { greet: (name: string) => `hello ${name}`, default: { kind: "library" } };
share_modules({ "shared-library": shared_library });

function served(files: Record<string, string>): (url: string) => Promise<string> {
  return async (url) => {
    const text = files[url];
    if (text === undefined) throw new Error(`${url} answered 404.`);
    return text;
  };
}

describe("plugin imports", () => {
  it("points shared imports at the page's copy and relative ones at the plugin's folder", async () => {
    const source = `import lib, { greet } from "shared-library";\nimport "./style.js";\nconst later = import("../other/thing.js");\nimport.meta.url;\nimport(name);`;
    const rewritten = await rewrite_imports(source, "https://app.test/plugins/hello/dist/web.js");

    expect(rewritten).toMatch(/^import lib, \{ greet \} from "data:text\/javascript;charset=utf-8,/);
    expect(rewritten).toContain(`import "https://app.test/plugins/hello/dist/style.js";`);
    expect(rewritten).toContain(`import("https://app.test/plugins/hello/other/thing.js")`);
    expect(rewritten).toContain("import.meta.url;\nimport(name);");
  });

  it("refuses a bare import the page does not share", async () => {
    await expect(rewrite_imports(`import { thing } from "left-pad";`, "https://app.test/p.js")).rejects.toThrow("It imports left-pad, which the app does not share; bundle it into the plugin.");
  });

  it("loads each listed entry with the page's shared module, and reports those that fail", async () => {
    const fetch_text = served({
      "https://app.test/plugins/index.json": JSON.stringify({ entries: ["hello/web.js", "named/web.js", "broken/web.js"], problems: [{ name: "unbuilt", problem: "Its web entry is missing." }] }),
      "https://app.test/plugins/hello/web.js": `import lib, { greet } from "shared-library";\nexport default { id: "x.hello", name: greet("plugin") + " " + lib.kind, version: "1.0.0", start() {} };`,
      "https://app.test/plugins/named/web.js": `export const plugin = { id: "x.named", name: "Named", version: "1.0.0", start() {} };`,
      "https://app.test/plugins/broken/web.js": `import "react";`,
    });

    const { plugins, problems } = await load_plugin_modules("https://app.test/plugins/index.json", fetch_text);
    expect(plugins.map((plugin) => [plugin.id, plugin.name])).toEqual([["x.hello", "hello plugin library"], ["x.named", "Named"]]);
    expect(problems).toEqual([
      { name: "unbuilt", problem: "Its web entry is missing." },
      { name: "https://app.test/plugins/broken/web.js", problem: "It imports react, which the app does not share; bundle it into the plugin." },
    ]);
  });

  it("reads entries under a base through a bridge, and refuses what it does not have", async () => {
    const files: Record<string, string> = {
      "index.json": JSON.stringify({ entries: ["hello/web.js"] }),
      "hello/web.js": `export default { id: "x.hello", name: "Hello", version: "1.0.0", start() {} };`,
    };
    const fetch_text = bridge_fetch_text("app-plugins://folder/", (path) => files[path] ?? "");
    const { plugins } = await load_plugin_modules("app-plugins://folder/index.json", fetch_text);
    expect(plugins.map((plugin) => plugin.id)).toEqual(["x.hello"]);
    await expect(fetch_text("app-plugins://folder/gone.js")).rejects.toThrow("app-plugins://folder/gone.js is not in the plugins folder.");
    await expect(fetch_text("https://elsewhere.test/x.js")).rejects.toThrow("not in the plugins folder");
  });
});

describe("a page whose Content-Security-Policy refuses WebAssembly", () => {
  it("still finds a plugin's imports", async () => {
    const compile = vi.spyOn(WebAssembly, "compile").mockRejectedValue(new Error("refused"));
    const module = vi.spyOn(WebAssembly, "Module").mockImplementation(() => { throw new Error("refused"); });
    vi.resetModules();
    try {
      const fresh = await import("../src/web/plugin_imports.ts");
      expect(await fresh.rewrite_imports('import { a } from "./a.js"; export default a;', "https://example.org/plugins/x/web.js")).toContain('"https://example.org/plugins/x/a.js"');
    } finally {
      compile.mockRestore();
      module.mockRestore();
    }
  });
});
