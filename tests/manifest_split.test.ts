import { parseAst } from "vite";
import { describe, expect, it } from "vitest";

import { host_of, split_commands, split_manifest, type ManifestHost } from "../src/config/manifest_split.ts";

const app = `import { hostname } from "node:os";
import * as fs from "node:fs";
import mail, { send, type_of } from "./mail.ts";
import "./effect.css";
import { Deck } from "./deck.tsx";
import { define_app } from "x-app";
const log = make_log("sync");
function make_log(name) { return (text) => fs.appendFileSync(name, text); }
function sync() { log(hostname()); return send(); }
const shared = 5;
export default define_app({
  id: "x-notes",
  entities: { task: { limit: shared } },
  commands: (command) => ({ finish: command({ does: "Finishes.", takes: { id: "text" }, run: () => mail.finish(shared) }) }),
  web: { views: { deck: () => Deck({ kind: type_of() }) } },
  daemon: { schedules: { sync: { every: "15m", run: sync } } },
  desktop: { tray: () => hostname() },
});
`;

const split = (host: ManifestHost, code = app): string => split_manifest(code, host, (text) => parseAst(text));

describe("split_manifest", () => {
  it("gives the page its views and leaves out the daemon's work with all it alone used", () => {
    const page = split("page");
    expect(page).toContain("Deck({ kind: type_of() })");
    expect(page).toContain('import { type_of } from "./mail.ts";');
    expect(page).toContain('"daemon": undefined');
    for (const gone of ["node:", "make_log", "function sync", "hostname", "mail.finish"]) expect(page).not.toContain(gone);
  });

  it("gives the daemon its work and its commands, and leaves out the views", () => {
    const daemon = split("daemon");
    expect(daemon).toContain("function sync()");
    expect(daemon).toContain("mail.finish(shared)");
    expect(daemon).toContain('import mail, { send } from "./mail.ts";');
    expect(daemon).not.toContain("Deck");
    expect(daemon).toContain('"desktop": undefined');
  });

  it("leaves an older layout's upgrade to the hosts that open the database", () => {
    const code = 'import { statSync } from "node:fs";\nexport default define_app({ id: "x", upgrade_layout: { needed: () => statSync("a") } });';
    expect(split("page", code)).not.toContain("statSync");
    expect(split("daemon", code)).toContain('statSync("a")');
  });

  it("keeps what a command says of itself where its function is left out", () => {
    expect(split("facts")).toContain('command({ does: "Finishes.", takes: { id: "text" }, "run": undefined })');
  });

  it("keeps imports there for their effect, values still used, and every line where it was", () => {
    const page = split("page");
    expect(page).toContain('import "./effect.css";');
    expect(page).toContain("const shared = 5;");
    expect(page.split("\n").findIndex((line) => line.includes('id: "x-notes"'))).toBe(app.split("\n").findIndex((line) => line.includes('id: "x-notes"')));
  });

  it("takes a part out whole wherever its code is kept", () => {
    const code = 'import { daemon } from "./daemon.ts";\nimport { define_app } from "x-app";\nexport default define_app({ id: "x-notes", daemon });\n';
    expect(split("page", code)).not.toContain("./daemon.ts");
    expect(split("daemon", code)).toContain("./daemon.ts");
  });

  it("leaves out of the page what commands in a file of their own run", () => {
    const code = `import { hostname } from "node:os";
import { records } from "./records.ts";
import { define_commands } from "x-app";
export const commands = define_commands(records, (command) => ({ host: command({ does: "Names it.", run: () => hostname() }) }));
`;
    const page = split_commands(code, (text) => parseAst(text), "src/commands.ts");
    expect(page).toContain('command({ does: "Names it.", "run": undefined })');
    expect(page).toContain("./records.ts");
    expect(page).not.toContain("node:os");
    expect(split_commands("export const define_commands = 1;", (text) => parseAst(text), "src/other.ts")).toBeNull();
  });

  it("says when the page would run something only Node has", () => {
    const code = 'import { hostname } from "node:os";\nexport default define_app({ id: "x-notes", web: { views: { host: () => hostname() } } });\n';
    expect(() => split("page", code)).toThrow("uses node:os in a part the page runs too");
    expect(split("daemon", code)).not.toContain("node:os");
  });

  it("says how a manifest it cannot read must be written", () => {
    expect(() => split("page", "export default define_app({ ...parts });")).toThrow("a spread or a computed name");
    expect(() => split("page", "export default define_app(app);")).toThrow("written out in it");
  });

  it("reads the host from the entry's import", () => {
    expect(host_of("/a/src/app.ts?x-app=page")).toBe("page");
    expect(host_of("/a/src/app.ts?x-app=page&t=1")).toBe("page");
    expect(host_of("/a/src/app.ts")).toBeNull();
    expect(host_of("/a/src/app.ts?x-app=elsewhere")).toBeNull();
  });
});
