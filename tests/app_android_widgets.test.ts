import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

import { widget_sizes } from "../src/app/widgets.ts";
import { apply_home_widgets, apply_shared_text, widget_cells, widgets_of_app, type HomeWidgetSpec } from "../src/app_android.ts";

const stock_manifest = '<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application\n        android:allowBackup="true">\n    </application>\n</manifest>\n';
const pad: HomeWidgetSpec = { id: "pad", name: 'Pad & "more"', sizes: ["tall", "fill"], places: ["sidebar", "home_screen"] };

function android_app(): { app: string; main: string } {
  const app = mkdtempSync(join(tmpdir(), "widgets-"));
  const main = join(app, "android", "app", "src", "main");
  mkdirSync(main, { recursive: true });
  writeFileSync(join(main, "AndroidManifest.xml"), stock_manifest);
  return { app, main };
}

test("each home-screen widget gets its receiver, class and size once, and leaves the manifest when dropped", () => {
  const { app, main } = android_app();
  const manifest = () => readFileSync(join(main, "AndroidManifest.xml"), "utf8");

  expect(apply_home_widgets(app, [pad, { ...pad, id: "side", places: ["sidebar"] }])).toBe(true);
  expect(manifest()).toContain('<receiver android:name="com.xtechlaboratories.xlibs.widgets.Widget_pad" android:exported="false" android:label="Pad &amp; &quot;more&quot;">');
  expect(manifest()).toContain('android:resource="@xml/x_app_widget_pad"');
  expect(manifest()).toContain("android.permission.BIND_REMOTEVIEWS");
  expect(manifest()).toContain("com.xtechlaboratories.xlibs.HomeWidgetTap");
  expect(manifest()).not.toContain("Widget_side");
  expect(readFileSync(join(main, "java", "com", "xtechlaboratories", "xlibs", "widgets", "Widget_pad.java"), "utf8")).toContain('super("pad")');
  expect(readFileSync(join(main, "res", "xml", "x_app_widget_pad.xml"), "utf8")).toContain('android:targetCellHeight="4"');

  expect(apply_home_widgets(app, [pad])).toBe(false);
  expect(apply_home_widgets(app, [])).toBe(true);
  expect(manifest()).toBe(stock_manifest);
});

test("an app with no home-screen widget keeps its manifest as it was", () => {
  const { app, main } = android_app();
  expect(apply_home_widgets(app, [{ ...pad, places: ["glass"] }])).toBe(false);
  expect(existsSync(join(main, "res"))).toBe(false);
});

test("the app is in the Share menu for text while it takes any, beside its widgets", () => {
  const { app, main } = android_app();
  const manifest = () => readFileSync(join(main, "AndroidManifest.xml"), "utf8");

  expect(apply_shared_text(app, null)).toBe(false);
  expect(apply_shared_text(app, "x-pad://pad/add?text=")).toBe(true);
  expect(apply_shared_text(app, "x-pad://pad/add?text=")).toBe(false);
  expect(manifest()).toContain('android:name="com.xtechlaboratories.xlibs.SHARED_TEXT_LINK" android:value="x-pad://pad/add?text="');
  expect(manifest()).toContain("android.intent.action.SEND");
  apply_home_widgets(app, [pad]);
  expect(manifest()).toContain("xlibs.SharedText");

  apply_home_widgets(app, []);
  expect(apply_shared_text(app, null)).toBe(true);
  expect(manifest()).toBe(stock_manifest);
});

test("every size a widget may have has its cells", () => {
  expect(Object.keys(widget_cells)).toEqual([...widget_sizes]);
});

test("the widgets come from the app's own src/app.ts, and an app without one has none", async () => {
  const { app } = android_app();
  expect(await widgets_of_app(app)).toEqual([]);
  mkdirSync(join(app, "src"));
  writeFileSync(join(app, "src", "pad.ts"), `export const name: string = "Pad";\n`);
  writeFileSync(join(app, "src", "app.ts"), `import { name } from "./pad.ts";\nexport const app = { widgets: [{ id: "pad", name, sizes: ["tall"], places: ["home_screen"] }] };\n`);
  expect(await widgets_of_app(app)).toEqual([{ id: "pad", name: "Pad", sizes: ["tall"], places: ["home_screen"] }]);
});

// Android reads no CSS, so its copy of Halon's colours is held to the tokens here.
test("the widgets' colours are Halon's, light and dark", () => {
  const css = readFileSync(createRequire(import.meta.url).resolve("@x-tech-laboratories/halon/halon-tokens.css"), "utf8");
  const tokens = { surface: "--surface-default", heading: "--text-heading", text: "--text-body", quiet: "--text-tertiary", control: "--border-control", accent: "--accent" };
  const [light, dark] = [css.slice(0, css.indexOf("@media (prefers-color-scheme: dark)")), css.slice(css.indexOf(':root[data-theme="dark"]'))];
  for (const [folder, scheme] of [["values", light!], ["values-night", dark!]] as const) {
    const xml = readFileSync(new URL(`../android/src/main/res/${folder}/x_app_widget_colors.xml`, import.meta.url), "utf8");
    for (const [name, token] of Object.entries(tokens)) expect(xml).toContain(`<color name="x_app_widget_${name}">${new RegExp(`${token}: (#[0-9a-f]{6});`).exec(scheme)![1]}</color>`);
  }
});
