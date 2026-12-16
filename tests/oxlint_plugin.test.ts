import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import plugin, { rules } from "../src/oxlint_plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "tsx" } } });
type Tested = Parameters<RuleTester["run"]>[1];
const run = (name: keyof typeof rules, valid: string[], invalid: string[], filename?: string) => {
  const messageId = Object.keys(rules[name].meta.messages)[0]!;
  tester.run(name, rules[name] as unknown as Tested, {
    valid: valid.map((code) => ({ code, ...(filename ? { filename } : {}) })),
    invalid: invalid.map((code) => ({ code, errors: [{ messageId }], ...(filename ? { filename } : {}) })),
  });
};

describe("the x-app oxlint plugin", () => {
  it("is named x-app and holds every rule", () => {
    if (plugin.meta.name !== "x-app" || plugin.rules !== rules) throw new Error("not the x-app plugin");
  });
});

run("no-insecure-tls", ["connect({ rejectUnauthorized: true });", "const strictSSL = false;"], ["connect({ rejectUnauthorized: false });", "request({ strictSSL: false });", 'process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";']);

run("no-class-component", ["function Notes() { return null; }", "class Store extends Base {}"], ["class Notes extends Component {}", "const Notes = class extends React.PureComponent {};"]);

run("todo-issue", ["// TODO(#12): sync tags", "/* FIXME https://github.com/o/r/issues/4 */ x();", "// to do later"], ["// TODO sync tags", "/* FIXME */ x();"]);

run("jsdom-pragma", ["// @vitest-environment jsdom\nit();", "// @vitest-environment node\nit();"], ["it();", "import x from 'y';\n// @vitest-environment jsdom"], "tests/notes.test.tsx");

run(
  "no-class-query",
  ['screen.getByRole("button");', 'row.querySelector("[data-id=\'a.b\']");', 'document.querySelector("#main");', 'form.querySelector("input[name=title]");'],
  ['row.querySelector(".title");', 'document.querySelectorAll("li .chip");', "root.getElementsByClassName('chip');", "row.querySelector(`.cell-${name}`);"],
);

run(
  "sign-in-words",
  ['const label = "Sign in";', 'fetch("/api/login/device");', 'const route = "login";', "const a = <p>Sign out</p>;"],
  ['const label = "Log in";', "const a = <button>Log out</button>;", "document.title = `Login · ${name}`;"],
);

run(
  "no-own-theme",
  ['const css = "color: var(--text)";', "document.body.dataset.page = name;"],
  ['matchMedia("(prefers-color-scheme: dark)");', 'root.setAttribute("data-theme", "dark");', 'document.documentElement.dataset.theme = "dark";', 'root.style.colorScheme = "dark";'],
);

run(
  "no-autoincrement",
  ['const notes = table("notes", { id: text("id").primaryKey() });', "const a = { autoIncrement: false };"],
  ['const notes = table("notes", { id: integer("id").primaryKey({ autoIncrement: true }) });', 'const notes = pgTable("notes", { id: serial("id") });', 'const id = integer("id").generatedAlwaysAsIdentity();'],
);
