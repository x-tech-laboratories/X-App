// The Vite plugin that gives each host only its own part of an app's manifest. An entry X-App writes (app_build) imports
// src/app.ts as `src/app.ts?x-app=page`; the plugin takes out of that copy the parts another host runs, then the
// imports and top-level code only they used. So one file can hold a daemon's work beside the page's, and neither build
// carries the other's.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { Plugin } from "vite";

// ── Hosts ────────────────────────────────────────────────────────────────────

export type ManifestHost = "page" | "daemon" | "server" | "window" | "preload" | "seed" | "facts";

// What each host leaves out; "facts" is what the build itself reads: names, entities and pages, with no function.
export const left_out: Readonly<Record<ManifestHost, readonly string[]>> = {
  page: ["daemon", "server", "desktop", "dev", "upgrade_layout"],
  daemon: ["web", "server", "desktop", "dev"],
  server: ["web", "desktop", "dev"],
  window: ["web", "daemon", "server", "dev", "upgrade_layout"],
  preload: ["web", "daemon", "server", "desktop", "dev", "upgrade_layout"],
  seed: ["web", "daemon", "server", "desktop"],
  facts: ["web", "daemon", "server", "desktop", "dev", "upgrade_layout"],
};

// Hosts that answer no call themselves, so a command's own function stays out of them.
const without_commands: readonly ManifestHost[] = ["page", "window", "preload", "facts"];

export const host_query = "x-app";

export function host_of(id: string): ManifestHost | null {
  const host = new URLSearchParams(id.split("?")[1] ?? "").get(host_query);
  return host !== null && Object.hasOwn(left_out, host) ? (host as ManifestHost) : null;
}

// ── The tree ─────────────────────────────────────────────────────────────────

// An ESTree node, as far as this reads one.
interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

const is_node = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";

function children_of(node: Node): Node[] {
  return Object.entries(node).flatMap(([key, value]) => (key === "parent" ? [] : Array.isArray(value) ? value.filter(is_node) : is_node(value) ? [value] : []));
}

const name_of = (node: unknown): string | null => (!is_node(node) ? null : node.type === "Identifier" ? (node.name as string) : node.type === "Literal" ? String(node.value) : null);

// Every name a piece of code reads, a property's own name aside; one that shadows another counts too, which only keeps more.
function names_in(node: Node, names = new Set<string>()): Set<string> {
  if (node.type === "Identifier" || node.type === "JSXIdentifier") names.add(node.name as string);
  for (const child of children_of(node)) {
    const is_label = (node.type === "MemberExpression" && child === node.property && !node.computed) || (node.type === "Property" && child === node.key && !node.computed && !node.shorthand);
    if (!is_label) names_in(child, names);
  }
  return names;
}

// ── Finding the manifest ─────────────────────────────────────────────────────

const properties_of = (object: Node): Node[] => (object.properties as Node[]).filter((each) => each.type === "Property");

function unwrapped(node: Node): Node {
  return node.type === "ParenthesizedExpression" ? unwrapped(node.expression as Node) : node;
}

// What a call to the named function is handed, or null where the code has no such call.
function given_to(program: Node, name: string): Node[] | null {
  if (program.type === "CallExpression" && name_of(program.callee) === name) return (program.arguments as Node[]).map(unwrapped);
  for (const child of children_of(program)) {
    const given = given_to(child, name);
    if (given) return given;
  }
  return null;
}

// The function of each command written out in the code.
function command_functions(commands: Node | undefined): Node[] {
  const found: Node[] = [];
  const look = (node: Node): void => {
    const [first] = node.type === "CallExpression" ? (node.arguments as Node[]) : [];
    const spec = first ? unwrapped(first) : null;
    const run = spec?.type === "ObjectExpression" ? properties_of(spec).find((each) => name_of(each.key) === "run") : undefined;
    if (run) found.push(run);
    else children_of(node).forEach(look);
  };
  if (commands) look(commands);
  return found;
}

// ── Cutting ──────────────────────────────────────────────────────────────────

interface Cut {
  start: number;
  end: number;
  with: string;
}

// A top-level binding: the names it makes, the names it reads, and how to take it out.
interface Binding {
  made: string[];
  reads: Set<string>;
  start: number;
  end: number;
  // Set for one name of an import, whose statement is written again with what is left.
  import?: Node;
}

function names_made(pattern: Node): string[] {
  if (pattern.type === "Identifier") return [pattern.name as string];
  if (pattern.type === "Property") return names_made(pattern.value as Node);
  if (pattern.type === "AssignmentPattern") return names_made(pattern.left as Node);
  if (pattern.type === "RestElement") return names_made(pattern.argument as Node);
  return children_of(pattern).flatMap(names_made);
}

function bindings_of(program: Node): Binding[] {
  return (program.body as Node[]).flatMap((statement): Binding[] => {
    if (statement.type === "ImportDeclaration") return (statement.specifiers as Node[]).map((each) => ({ made: names_made(each.local as Node), reads: new Set(), start: each.start, end: each.end, import: statement }));
    if (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") return [{ made: names_made(statement.id as Node), reads: names_in(statement), start: statement.start, end: statement.end }];
    // A statement that makes several is kept or taken out whole.
    if (statement.type === "VariableDeclaration") return [{ made: (statement.declarations as Node[]).flatMap((each) => names_made(each.id as Node)), reads: names_in(statement), start: statement.start, end: statement.end }];
    return [];
  });
}

// An import with only the names still used; none left takes it out whole, and one that names nothing is there for its effect.
function import_cut(code: string, statement: Node, kept: readonly Node[]): Cut {
  if (kept.length === 0) return { start: statement.start, end: statement.end, with: "" };
  const text = (node: Node): string => code.slice(node.start, node.end);
  const whole = kept.filter((each) => each.type !== "ImportSpecifier").map(text);
  const named = kept.filter((each) => each.type === "ImportSpecifier").map(text);
  return { start: statement.start, end: statement.end, with: `import ${[...whole, ...(named.length > 0 ? [`{ ${named.join(", ")} }`] : [])].join(", ")} from ${text(statement.source as Node)};` };
}

// The code with the cuts made, each leaving its line breaks so an error still names the line it was written on.
function made(code: string, cuts: readonly Cut[]): string {
  let out = code;
  for (const cut of cuts.toSorted((first, second) => second.start - first.start)) {
    const breaks = "\n".repeat(code.slice(cut.start, cut.end).split("\n").length - cut.with.split("\n").length);
    out = out.slice(0, cut.start) + cut.with + breaks + out.slice(cut.end);
  }
  return out;
}

export type ParseCode = (code: string) => unknown;

// The code without the parts named, nor the imports and top-level code only they used.
function code_without(code: string, removed: readonly Node[], is_page: boolean, parse: ParseCode, file: string): string {
  const cuts: Cut[] = removed.map((part) => ({ start: part.start, end: part.end, with: `${JSON.stringify(name_of(part.key))}: undefined` }));

  // ── What only they used ──

  // Read again after the parts went, so what a part read counts no more.
  const first_code = made(code, cuts);
  const rest = parse(first_code) as Node;
  const freed = new Set(removed.flatMap((part) => [...names_in(part)]));
  const bindings = bindings_of(rest);
  const gone = new Set<Binding>();
  const others = (rest.body as Node[]).filter((statement) => !bindings.some((each) => each.start === statement.start || each.import === statement)).map((statement) => names_in(statement));
  for (let found = true; found; ) {
    found = false;
    for (const binding of bindings) {
      if (gone.has(binding) || !binding.made.some((name) => freed.has(name))) continue;
      const is_read = binding.made.some((name) => others.some((names) => names.has(name)) || bindings.some((each) => each !== binding && !gone.has(each) && each.reads.has(name)));
      if (is_read) continue;
      gone.add(binding);
      for (const name of binding.reads) freed.add(name);
      found = true;
    }
  }

  const imports = new Set([...gone].flatMap((binding) => (binding.import ? [binding.import] : [])));
  const is_gone = (specifier: Node): boolean => [...gone].some((binding) => binding.start === specifier.start && binding.import !== undefined);
  const second = [
    ...[...gone].filter((binding) => !binding.import).map((binding): Cut => ({ start: binding.start, end: binding.end, with: "" })),
    ...[...imports].map((statement) => import_cut(first_code, statement, (statement.specifiers as Node[]).filter((each) => !is_gone(each)))),
  ];

  // ── What a page cannot have ──

  if (is_page) {
    const own = (rest.body as Node[]).find((statement) => statement.type === "ImportDeclaration" && String((statement.source as Node).value).startsWith("node:") && !(imports.has(statement) && (statement.specifiers as Node[]).every(is_gone)));
    if (own) throw new Error(`${file} uses ${String((own.source as Node).value)} in a part the page runs too, and a browser has no such module. Use it under daemon, server or desktop, or in a command.`);
  }
  return made(first_code, second);
}

// One host's copy of a manifest's code, or an error saying how the manifest must be written.
export function split_manifest(code: string, host: ManifestHost, parse: ParseCode, file = "src/app.ts"): string {
  const program = parse(code) as Node;
  const object = given_to(program, "define_app")?.[0];
  if (object?.type !== "ObjectExpression") throw new Error(`${file} needs define_app({ … }) with the app's object written out in it.`);
  if ((object.properties as Node[]).some((each) => each.type !== "Property" || each.computed)) throw new Error(`${file}'s manifest names each of its parts itself: a spread or a computed name hides from the build what each host runs.`);

  const commands = properties_of(object).find((each) => name_of(each.key) === "commands")?.value as Node | undefined;
  const removed = [...properties_of(object).filter((each) => left_out[host].includes(name_of(each.key) ?? "")), ...(without_commands.includes(host) ? command_functions(commands) : [])];
  return code_without(code, removed, host === "page", parse, file);
}

// The page's copy of commands kept in a file of their own, or null for a file with none.
export function split_commands(code: string, parse: ParseCode, file: string): string | null {
  const given = given_to(parse(code) as Node, "define_commands");
  return given && code_without(code, command_functions(given[1]), true, parse, file);
}

// ── The plugin ───────────────────────────────────────────────────────────────

export function manifest_split({ is_page = false }: { is_page?: boolean } = {}): Plugin {
  return {
    name: "x-app-manifest-split",
    // After TypeScript and JSX have become JavaScript.
    enforce: "post",
    transform(code, id) {
      const host = host_of(id);
      const file = id.split("?")[0]!;
      const parse: ParseCode = (text) => this.parse(text);
      const split = host ? split_manifest(code, host, parse, file) : is_page && code.includes("define_commands") ? split_commands(code, parse, file) : null;
      return split === null ? null : { code: split, map: null };
    },
  };
}
