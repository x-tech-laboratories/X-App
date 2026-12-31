import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

const script = fileURLToPath(new URL("../.github/actions/app-release/app_name.sh", import.meta.url));

// What app_name.sh prints in a folder holding these JSON files.
function name_with(files: Record<string, object>): string {
  const folder = mkdtempSync(join(tmpdir(), "x-app-name-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(folder, name), JSON.stringify(content));
  return execFileSync(script, [], { cwd: folder, encoding: "utf8" }).trim();
}

const package_json = { "package.json": { name: "x-notes" } };

test("a release is titled by the app's name in capacitor.config.json, then in app.json, then by the package's name", () => {
  const app_json = { "app.json": { display_name: "X-Notes" } };
  expect(name_with({ ...package_json, ...app_json, "capacitor.config.json": { appName: "X-Notes Phone" } })).toBe("X-Notes Phone");
  expect(name_with({ ...package_json, ...app_json })).toBe("X-Notes");
  expect(name_with({ ...package_json, "app.json": { id: "x-notes" } })).toBe("x-notes");
  expect(name_with(package_json)).toBe("x-notes");
});
