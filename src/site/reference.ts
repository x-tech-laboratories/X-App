// A site's API reference, made from a folder of TypeScript source: each module's exports with their signatures, taken
// from the source text up to each body, and the plain `//` lines written directly above them, written as Markdown
// pages under the reference's `base` and shown in the site as a mount is. It reads with the parser Vite already
// carries, and runs nothing it reads.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { parseSync } from "vite";
import { mount_at, type SiteMount, type SiteReference } from "./model.ts";

// ── What a module exports ────────────────────────────────────────────────────

export type ExportKind = "function" | "constant" | "variable" | "class" | "type" | "interface" | "enum" | "namespace" | "default" | "re-export";

export interface ReferenceExport {
  name: string;
  kind: ExportKind;
  // The declaration's text up to its body, or the whole of a type, as written.
  signature: string;
  // The `//` lines directly above it, joined.
  description?: string;
  // The heading of the section the export sits in, from a `// ── Name ──` line above it.
  section?: string;
  // For a re-export, the module it comes from, as written.
  from?: string;
}

export interface ReferenceModule {
  // The file's path under the source folder without its extension, such as "app/define".
  path: string;
  // The comment at the top of the file, before its first import or declaration.
  summary?: string;
  exports: ReferenceExport[];
}

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

interface Comment {
  type: string;
  value: string;
  start: number;
  end: number;
}

// Lines that tell a tool what to do rather than a reader what something is.
const directive = /^\s*(eslint|oxlint|prettier|@ts-|istanbul|c8 |v8 |biome-)/;
const divider = /^\s*──+\s*(.*?)\s*─*\s*$/;

function comment_text(comment: Comment): string {
  return comment.value.replace(/^ /, "").trimEnd();
}

// One paragraph from a run of `//` lines, directives and section lines left out.
function joined(lines: readonly string[]): string | undefined {
  const kept = lines.filter((line) => !directive.test(line) && !divider.test(line)).map((line) => line.trim()).filter(Boolean);
  return kept.length > 0 ? kept.join(" ") : undefined;
}

// Reads one module's source text: its leading comment and each export in the order written.
export function read_module(path: string, text: string): ReferenceModule {
  const parsed = parseSync(path, text, { lang: path.endsWith(".tsx") ? "tsx" : "ts", sourceType: "module" });
  const body = (parsed.program as unknown as { body: Node[] }).body;
  const comments = (parsed.comments as Comment[]).filter((comment) => comment.type === "Line");
  const source = (node: { start: number; end: number }) => text.slice(node.start, node.end);

  // The `//` lines that end on the line just above `start`, each on a line of its own.
  const lines_above = (start: number): Comment[] => {
    const run: Comment[] = [];
    let next = start;
    for (let index = comments.length - 1; index >= 0; index -= 1) {
      const comment = comments[index];
      if (comment.end > next) continue;
      const between = text.slice(comment.end, next);
      const line_start = text.lastIndexOf("\n", comment.start - 1) + 1;
      if (!/^[ \t]*\r?\n[ \t]*$/.test(between) || text.slice(line_start, comment.start).trim() !== "") break;
      run.unshift(comment);
      next = comment.start;
    }
    return run;
  };
  const description_of = (start: number) => joined(lines_above(start).map(comment_text));

  // The module's comment: the run of `//` lines the file opens with, unless it sits directly on an export.
  const first = body[0];
  const opening = comments.filter((comment) => comment.end <= (first?.start ?? text.length));
  let summary: string | undefined;
  if (opening.length > 0 && text.slice(0, opening[0].start).replace(/^#!.*\n?/, "").trim() === "") {
    const block: Comment[] = [opening[0]];
    for (const comment of opening.slice(1)) {
      if (!/^[ \t]*\r?\n[ \t]*$/.test(text.slice(block[block.length - 1].end, comment.start))) break;
      block.push(comment);
    }
    const on_export = first !== undefined && first.type.startsWith("Export") && /^[ \t]*\r?\n[ \t]*$/.test(text.slice(block[block.length - 1].end, first.start));
    if (!on_export) summary = joined(block.map(comment_text));
  }

  // Each `// ── Name ──` line at the top level, by where it is, for the sections exports sit in.
  const sections = comments.filter((comment) => divider.test(comment_text(comment)) && divider.exec(comment_text(comment))![1] !== "");
  const section_at = (start: number) => {
    const above = sections.filter((comment) => comment.end <= start);
    return above.length > 0 ? divider.exec(comment_text(above[above.length - 1]))![1] : undefined;
  };

  // Top-level declarations by name, for `export { name }` of one declared without `export`.
  const declared = new Map<string, Node>();
  const imported = new Map<string, string>();
  for (const statement of body) {
    if (statement.type === "ImportDeclaration") {
      for (const specifier of (statement.specifiers as { local: { name: string } }[]) ?? []) imported.set(specifier.local.name, (statement.source as { value: string }).value);
    }
    const name = declaration_name(statement);
    if (name) declared.set(name, statement);
    if (statement.type === "VariableDeclaration") for (const declarator of statement.declarations as Node[]) {
      const id = declarator.id as { name?: string };
      if (id.name) declared.set(id.name, statement);
    }
  }

  const exports: ReferenceExport[] = [];
  const add = (entry: ReferenceExport, start: number) => {
    const last = exports[exports.length - 1];
    // An overload is one export with several signatures.
    if (last && last.name === entry.name && last.kind === "function" && entry.kind === "function") {
      last.signature = `${last.signature}\n${entry.signature}`;
      last.description ??= entry.description;
      return;
    }
    const section = section_at(start);
    exports.push({ ...entry, ...(section !== undefined && { section }) });
  };

  for (const statement of body) {
    const description = description_of(statement.start);
    if (statement.type === "ExportAllDeclaration") {
      const from = (statement.source as { value: string }).value;
      const exported = statement.exported as { name?: string; value?: string } | null;
      add({ name: exported ? exported.name ?? exported.value ?? "*" : "*", kind: "re-export", signature: source(statement), from, ...(description && { description }) }, statement.start);
      continue;
    }
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration as Node;
      add({ name: "default", kind: "default", signature: `export default ${signature_of(text, declaration)}`, ...(description && { description }) }, statement.start);
      continue;
    }
    if (statement.type !== "ExportNamedDeclaration") continue;
    const declaration = statement.declaration as Node | null;
    if (declaration) {
      for (const entry of declared_exports(text, statement, declaration)) add({ ...entry, ...(description && { description }) }, statement.start);
      continue;
    }
    const from = (statement.source as { value: string } | null)?.value;
    for (const specifier of statement.specifiers as { local: { name?: string; value?: string }; exported: { name?: string; value?: string } }[]) {
      const local = specifier.local.name ?? specifier.local.value ?? "";
      const name = specifier.exported.name ?? specifier.exported.value ?? local;
      const own = from === undefined ? declared.get(local) : undefined;
      if (own) {
        const entries = declared_exports(text, own, own, local);
        const own_description = description ?? description_of(own.start);
        for (const entry of entries) add({ ...entry, name, ...(own_description && { description: own_description }) }, statement.start);
        continue;
      }
      const origin = from ?? imported.get(local);
      add({ name, kind: "re-export", signature: source(statement), ...(origin !== undefined && { from: origin }), ...(description && { description }) }, statement.start);
    }
  }
  return { path, ...(summary !== undefined && { summary }), exports };
}

function declaration_name(node: Node): string | undefined {
  const id = node.id as { name?: string } | null | undefined;
  return id?.name;
}

const kind_of: Record<string, ExportKind> = {
  FunctionDeclaration: "function",
  TSDeclareFunction: "function",
  ClassDeclaration: "class",
  TSTypeAliasDeclaration: "type",
  TSInterfaceDeclaration: "interface",
  TSEnumDeclaration: "enum",
  TSModuleDeclaration: "namespace",
};

// The exports one declaration makes, each variable of a `const` its own; `only` keeps the one of that name.
function declared_exports(text: string, statement: Node, declaration: Node, only?: string): ReferenceExport[] {
  const prefix = statement === declaration ? "" : text.slice(statement.start, declaration.start);
  if (declaration.type === "VariableDeclaration") {
    const keyword = declaration.kind as string;
    return (declaration.declarations as Node[])
      .filter((declarator) => only === undefined || (declarator.id as { name?: string }).name === only)
      .map((declarator) => ({
        name: (declarator.id as { name?: string }).name ?? text.slice((declarator.id as Node).start, (declarator.id as Node).end),
        kind: keyword === "const" ? "constant" : "variable",
        signature: `${prefix}${keyword} ${variable_signature(text, declarator)}`,
      }));
  }
  const name = declaration_name(declaration) ?? text.slice(declaration.start, declaration.end).split(/\s/)[1] ?? "";
  return [{ name, kind: kind_of[declaration.type] ?? "constant", signature: `${prefix}${signature_of(text, declaration)}` }];
}

// A one-line value shown whole; anything longer shown by its start.
const short_value = 100;

function variable_signature(text: string, declarator: Node): string {
  const id = declarator.id as Node & { typeAnnotation?: Node | null };
  const init = declarator.init as Node | null;
  const head = text.slice(id.start, id.end);
  if (!init) return head;
  if (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression") {
    const body = init.body as Node;
    return `${head} = ${text.slice(init.start, body.start).trimEnd()}${init.type === "ArrowFunctionExpression" && body.type !== "BlockStatement" ? " …" : ""}`;
  }
  const value = text.slice(init.start, init.end);
  if (!value.includes("\n") && value.length <= short_value) return `${head} = ${value}`;
  if (id.typeAnnotation) return head;
  return `${head} = ${shortened(text, init)}`;
}

// The start of a long value: a call by what it calls, an object or list by its brackets, anything else by its first line.
function shortened(text: string, node: Node): string {
  if (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression") {
    const type = node.typeAnnotation as Node;
    return `${shortened(text, node.expression as Node)} ${node.type === "TSAsExpression" ? "as" : "satisfies"} ${text.slice(type.start, type.end)}`;
  }
  if (node.type === "CallExpression" || node.type === "NewExpression") {
    const callee = node.callee as Node;
    const type_arguments = node.typeArguments as Node | null | undefined;
    return `${node.type === "NewExpression" ? "new " : ""}${text.slice(callee.start, (type_arguments ?? callee).end)}(…)`;
  }
  if (node.type === "ObjectExpression") return "{ … }";
  if (node.type === "ArrayExpression") return "[ … ]";
  return `${text.slice(node.start, node.end).split("\n")[0].trimEnd()} …`;
}

// A function up to its body, a class by its header and public members, and a type, interface or enum whole.
function signature_of(text: string, node: Node): string {
  const body = node.body as Node | null | undefined;
  if ((node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") && body) {
    return text.slice(node.start, body.start).trimEnd();
  }
  if ((node.type === "ClassDeclaration" || node.type === "ClassExpression") && body) {
    const members = (body.body as Node[]).filter(is_public_member).map((member) => `  ${member_signature(text, member)}`);
    return `${text.slice(node.start, body.start).trimEnd()} {${members.length > 0 ? `\n${members.join("\n")}\n` : ""}}`;
  }
  const whole = text.slice(node.start, node.end);
  if (/^(Type|Interface|Enum|Module|DeclareFunction)/.test(node.type.replace(/^TS/, ""))) return whole;
  return whole.includes("\n") || whole.length > short_value ? shortened(text, node) : whole;
}

function is_public_member(member: Node): boolean {
  const key = member.key as Node | undefined;
  if (member.type === "StaticBlock" || key?.type === "PrivateIdentifier") return false;
  return member.accessibility !== "private" && member.accessibility !== "protected";
}

function member_signature(text: string, member: Node): string {
  const value = member.value as Node | null | undefined;
  if (member.type === "MethodDefinition" && value?.body) return `${text.slice(member.start, (value.body as Node).start).trimEnd()};`;
  if (member.type === "PropertyDefinition" && value) return `${text.slice(member.start, value.start).replace(/\s*=\s*$/, "")};`;
  const whole = text.slice(member.start, member.end).trimEnd();
  return whole.endsWith(";") ? whole : `${whole};`;
}

// ── Reading a source folder ──────────────────────────────────────────────────

const skipped_folders = new Set(["node_modules", "dist", "coverage"]);

// Every module under the folder, by path in a steady order: TypeScript files that are neither tests nor declarations.
export function list_modules(folder: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(folder, prefix), { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory() && !skipped_folders.has(entry.name) && !entry.name.startsWith(".") && entry.name !== "__tests__") files.push(...list_modules(folder, path));
    else if (entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts") && !/\.(test|spec)\.tsx?$/.test(entry.name)) files.push(path);
  }
  return files.sort();
}

export function read_reference(folder: string): ReferenceModule[] {
  return list_modules(folder).map((file) => {
    const module = read_module(file, readFileSync(join(folder, file), "utf8"));
    return { ...module, path: file.replace(/\.tsx?$/, "") };
  });
}

// The exports written with no comment above them, re-exports left out as their comment is where they come from.
export function undocumented_exports(modules: readonly ReferenceModule[]): { module: string; name: string; kind: ExportKind }[] {
  return modules.flatMap((module) => module.exports
    .filter((entry) => entry.kind !== "re-export" && entry.description === undefined)
    .map((entry) => ({ module: module.path, name: entry.name, kind: entry.kind })));
}

// ── Pages ────────────────────────────────────────────────────────────────────

// A comment as Markdown text: angle brackets outside code escaped, and a leading list, quote or heading mark too.
function as_markdown(text: string, in_table = false): string {
  const html = (part: string) => part.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // In a table cell a bar is its character reference, and a code span holding one becomes a code element.
  const bars = (part: string) => (in_table ? part.replace(/\|/g, "&#124;") : part);
  const plain = (part: string) => bars(html(part.replace(/\\/g, "\\\\")));
  const code = (part: string) => (in_table && part.includes("|") ? `<code>${bars(html(part.slice(1, -1)))}</code>` : part);
  const escaped = text.split(/(`[^`]*`)/).map((part, index) => (index % 2 === 1 ? code(part) : plain(part))).join("");
  if (in_table) return escaped;
  return escaped.replace(/^([#>+*-]|\d+[.)])/, "\\$1");
}

function first_sentence(text: string): string {
  const match = /^(.*?[.!?])(\s|$)/.exec(text);
  return match ? match[1] : text;
}

function code_block(code: string): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}ts\n${code}\n${fence}`;
}

function frontmatter(fields: Record<string, unknown>): string {
  const lines = Object.entries(fields).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `---\n${lines.join("\n")}\n---`;
}

function import_path(reference: SiteReference, path: string): string {
  return reference.package ? `${reference.package}/${path}` : path;
}

// The page file a module is written to, beside its folder's index page and clear of a folder of the same name.
function module_file(path: string, folders: ReadonlySet<string>): string {
  const name = posix.basename(path);
  return name === "index" || name.toLowerCase() === "readme" || folders.has(path) ? `${path}.module.md` : `${path}.md`;
}

function folders_of(modules: readonly ReferenceModule[]): Set<string> {
  const folders = new Set<string>([""]);
  for (const module of modules) {
    const parts = module.path.split("/").slice(0, -1);
    for (let index = 1; index <= parts.length; index += 1) folders.add(parts.slice(0, index).join("/"));
  }
  return folders;
}

function relative_link(from_file: string, to_file: string): string {
  const link = posix.relative(posix.dirname(from_file), to_file);
  return link.startsWith(".") ? link : `./${link}`;
}

function module_page(reference: SiteReference, module: ReferenceModule, files: ReadonlyMap<string, string>): string {
  const page = files.get(module.path)!;
  const lines = [frontmatter({ title: import_path(reference, module.path), sidebar: { label: posix.basename(module.path) } }), ""];
  if (module.summary) lines.push(as_markdown(module.summary), "");
  lines.push(code_block(`import { … } from "${import_path(reference, module.path)}";`), "");
  if (module.exports.length === 0) lines.push("This module exports nothing.", "");
  const sectioned = module.exports.some((entry) => entry.section !== undefined);
  let section: string | undefined;
  for (const entry of module.exports) {
    if (sectioned && entry.section !== section && entry.section !== undefined) {
      section = entry.section;
      lines.push(`## ${as_markdown(section)}`, "");
    }
    const heading = entry.kind === "re-export" && entry.name === "*" ? `Everything from \`${entry.from}\`` : `\`${entry.name}\``;
    lines.push(`${sectioned ? "###" : "##"} ${heading}`, "", code_block(entry.signature), "");
    if (entry.description) lines.push(as_markdown(entry.description), "");
    if (entry.kind === "re-export" && entry.from) {
      const target = entry.from.startsWith(".") ? posix.join(posix.dirname(module.path), entry.from).replace(/\.(tsx?|jsx?)$/, "") : undefined;
      const file = target === undefined ? undefined : files.get(target);
      lines.push(file ? `Re-exported from [\`${import_path(reference, target!)}\`](${relative_link(page, file)}).` : `Re-exported from \`${entry.from}\`.`, "");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function folder_page(reference: SiteReference, folder: string, modules: readonly ReferenceModule[], folders: ReadonlySet<string>, files: ReadonlyMap<string, string>): string {
  const page = folder === "" ? "index.md" : `${folder}/index.md`;
  const label = reference.label ?? "Reference";
  const title = folder === "" ? label : import_path(reference, folder);
  const lines = [frontmatter({ title, ...(folder !== "" && { sidebar: { label: posix.basename(folder) } }) }), ""];
  if (folder === "") lines.push(`Each module's exports, read from the source${reference.package ? ` of \`${reference.package}\`` : ""}: their signatures and the comments written above them.`, "");
  const children = [...folders].filter((other) => other !== "" && posix.dirname(other) === (folder === "" ? "." : folder)).sort();
  if (children.length > 0) {
    lines.push("| Folder | Modules |", "| --- | --- |");
    for (const child of children) {
      const count = modules.filter((module) => module.path.startsWith(`${child}/`)).length;
      lines.push(`| [\`${posix.basename(child)}/\`](${relative_link(page, `${child}/index.md`)}) | ${count} |`);
    }
    lines.push("");
  }
  const own = modules.filter((module) => posix.dirname(module.path) === (folder === "" ? "." : folder));
  if (own.length > 0) {
    lines.push("| Module | What it is |", "| --- | --- |");
    for (const module of own) {
      const summary = module.summary ? as_markdown(first_sentence(module.summary), true) : "";
      lines.push(`| [\`${posix.basename(module.path)}\`](${relative_link(page, files.get(module.path)!)}) | ${summary} |`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

// Each module's page file under the reference's folder, by the names a page may write it with: its import path, and its path when that has a folder, as a one-word path reads as a word too.
export function module_page_files(reference: SiteReference, modules: readonly ReferenceModule[]): Map<string, string> {
  const folders = folders_of(modules);
  const files = new Map<string, string>();
  for (const module of modules) {
    const file = module_file(module.path, folders);
    if (module.path.includes("/")) files.set(module.path, file);
    if (reference.package) files.set(import_path(reference, module.path), file);
  }
  return files;
}

// Every page of the reference by its path under the reference's folder: one per module and an index per folder.
export function reference_pages(reference: SiteReference, modules: readonly ReferenceModule[]): Map<string, string> {
  const folders = folders_of(modules);
  const files = new Map(modules.map((module) => [module.path, module_file(module.path, folders)]));
  const pages = new Map<string, string>();
  for (const folder of [...folders].sort()) pages.set(folder === "" ? "index.md" : `${folder}/index.md`, folder_page(reference, folder, modules, folders, files));
  for (const module of modules) pages.set(files.get(module.path)!, module_page(reference, module, files));
  return pages;
}

// ── In the site ──────────────────────────────────────────────────────────────

export interface WrittenReference {
  // The mount the pages are shown through.
  mount: SiteMount;
  modules: ReferenceModule[];
  pages: number;
}

// Reads the source and writes the reference's pages into `folder`, replacing what was there.
export function write_reference(reference: SiteReference, root: string, folder: string): WrittenReference {
  const modules = read_reference(resolve(root, reference.source));
  const pages = reference_pages(reference, modules);
  rmSync(folder, { recursive: true, force: true });
  for (const [path, text] of pages) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  const mount: SiteMount = {
    at: reference_at(reference),
    label: reference.label ?? "Reference",
    ...(reference.translations && { translations: reference.translations }),
    source: { directory: folder },
    collapsed: reference.collapsed ?? true,
    required: true,
  };
  return { mount, modules, pages: pages.size };
}

export function reference_at(reference: SiteReference): string {
  return mount_at(reference.base ?? "reference");
}
