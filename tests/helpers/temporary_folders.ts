// Gives each test file a temporary folder of its own, removed once the file's tests end: the folders the file makes
// with tmpdir(), and those of the programs it runs, go in it (TMPDIR), so the suite leaves nothing behind in the
// shared /tmp, where the folders its tests left had grown to thousands.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// The system's temporary folder, kept so that a file run after another in the same worker makes its folder there
// rather than in the one the earlier file removed.
const system_folder = (process.env.X_APP_TESTS_SYSTEM_TMPDIR ??= tmpdir());
const parent = mkdtempSync(join(system_folder, "x-app-test-"));
process.env.TMPDIR = parent;

afterAll(() => rmSync(parent, { recursive: true, force: true }));
