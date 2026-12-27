// A checkout the tree checks find nothing in, for tests to take away from.

import type { Tree } from "../../src/tree_checks.ts";

const gpl = "GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n";
const icon = '<svg viewBox="0 0 64 64"><title>X-Notes</title><path d="M63 32 47.5 58.847 16.5 58.847 1 32 16.5 5.153 47.5 5.153Z"/></svg>';
export const manifest = {
  type: "module",
  license: "GPL-3.0-or-later",
  engines: { node: ">=24" },
  scripts: Object.fromEntries(["dev:server", "dev:web", "build", "start", "test", "coverage", "lint"].map((name) => [name, "x"])),
  dependencies: { "@x-tech-laboratories/x-app": "^0.210.0" },
};

// An app laid out as the standard asks, with any file replaced or added.
export function app_tree(files: Record<string, string | null> = {}): Tree {
  const all: Record<string, string | null> = {
    "package.json": JSON.stringify(manifest),
    LICENSE: gpl,
    "README.md": "# X-Notes\n\n![The notes, newest first](docs/public/assets/screenshots/notes.png)\n",
    "docs/index.md": "![The notes, newest first](/assets/screenshots/notes.png)\n",
    "docs/public/assets/screenshots/notes.png": "",
    "tsconfig.json": JSON.stringify({ references: [{ path: "config/tsconfig.web.json" }] }),
    "config.example.json": "{}",
    "src/app.ts": "",
    "src/server/main.ts": "",
    "src/web/main.tsx": "",
    "src/web/app.css": ".page { color: var(--text, #222); }\n",
    "tests/app.test.ts": "",
    "nix/flake.nix": "",
    "nix/shell.nix": "",
    "resources/icon.svg": icon,
    ".github/workflows/ci.yml": "on: [push, pull_request, merge_group]\nconcurrency:\n  cancel-in-progress: true\nif: github.event_name != 'pull_request'\npermissions:\n  contents: read\n  pull-requests: read\nuses: x-tech-laboratories/X-App/.github/actions/app-ci@main\nuses: x-tech-laboratories/X-App/.github/actions/app-nix@main\n",
    ".github/workflows/dependabot-auto-merge.yml": "",
    ".github/dependabot.yml": 'cooldown:\n  exclude: ["@x-tech-laboratories/*"]\n',
    ...files,
  };
  const present = Object.entries(all).filter(([, text]) => text !== null);
  return { paths: present.map(([path]) => path), read: (path) => present.find(([each]) => each === path)?.[1] ?? null };
}

// What makes it an app that is one object.
export const one_object = { "app.json": "{}", "src/server/main.ts": null, "src/web/main.tsx": null, "tsconfig.json": '{"extends":"@x-tech-laboratories/x-app/config/tsconfig/app.json"}' };
