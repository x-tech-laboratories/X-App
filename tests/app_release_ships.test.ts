import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../.github/actions/app-release/ships.sh", import.meta.url));

// Runs ships.sh with a stand-in gh that answers the latest release's tag and the files changed since it.
function ships(options: { files?: string[]; release?: string; event?: string; ref_type?: string }): string {
  const folder = mkdtempSync(join(tmpdir(), "x-app-ships-"));
  const files = options.files ?? [];
  const release = options.release ?? "v1.0.0.4";
  writeFileSync(
    join(folder, "gh"),
    [
      "#!/usr/bin/env bash",
      `if [ "$1" = release ]; then ${release ? `echo ${release}` : "exit 1"}; exit 0; fi`,
      `if [ ${files.length} -ge 300 ]; then exit 5; fi`,
      `printf '%s\\n' ${files.map((file) => `'${file}'`).join(" ")}`,
    ].join("\n"),
  );
  chmodSync(join(folder, "gh"), 0o755);
  return execFileSync("bash", [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${folder}:${process.env.PATH}`,
      GITHUB_EVENT_NAME: options.event ?? "push",
      GITHUB_REF_TYPE: options.ref_type ?? "branch",
      GITHUB_REPOSITORY: "example/app",
      GITHUB_SHA: "abc123",
    },
  }).trim();
}

describe("whether a push ships", () => {
  it("ships nothing when only docs, tests, CI, Nix files or Markdown changed", () => {
    expect(ships({ files: ["docs/guide.md", "tests/a.test.ts", ".github/workflows/ci.yml", "nix/flake.lock", "README.md", "src/notes.md"] })).toBe("false");
  });

  it("ships when anything else changed", () => {
    expect(ships({ files: ["docs/guide.md", "src/app.ts"] })).toBe("true");
    expect(ships({ files: ["package-lock.json"] })).toBe("true");
  });

  it("ships when there is no release yet, the lookup fails, or the event is not a push to a branch", () => {
    expect(ships({ files: ["docs/a.md"], release: "" })).toBe("true");
    expect(ships({ files: ["docs/a.md"], release: "nix-cache" })).toBe("true");
    expect(ships({ files: Array.from({ length: 300 }, (_, index) => `docs/${index}.md`) })).toBe("true");
    expect(ships({ files: ["docs/a.md"], event: "workflow_dispatch" })).toBe("true");
    expect(ships({ files: ["docs/a.md"], ref_type: "tag" })).toBe("true");
  });
});
