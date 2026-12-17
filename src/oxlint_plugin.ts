// The `x-app` oxlint plugin: the Application Standard's rules that read code but that oxlint's own rules cannot state.
// X-App's preset (config/oxlint.json) loads it and scopes each rule to the files it is for; each rule's name follows
// the rule it enforces in X-App's conformance plan (docs/conformance-plan.md).

// ── Shapes ───────────────────────────────────────────────────────────────────

// The parts of oxlint's ESTree nodes and rule context the rules read.
interface Node {
  type: string;
  [key: string]: unknown;
}
interface Location {
  start: { line: number; column: number };
  end: { line: number; column: number };
}
interface Comment {
  value: string;
  loc: Location;
}
interface Context {
  filename: string;
  sourceCode: { getAllComments(): Comment[] };
  report(report: { node: Node; messageId: string } | { loc: Location; messageId: string }): void;
}
interface Rule {
  meta: { type: "problem" | "suggestion"; docs: { description: string }; messages: Record<string, string> };
  create(context: Context): Record<string, (node: Node) => void>;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const name_of = (node: unknown): string | undefined => {
  const each = node as Node | undefined;
  if (each?.type === "Identifier") return each.name as string;
  if (each?.type === "Literal" && typeof each.value === "string") return each.value;
  return undefined;
};

const is_false = (node: unknown): boolean => (node as Node | undefined)?.type === "Literal" && (node as Node).value === false;
const is_true = (node: unknown): boolean => (node as Node | undefined)?.type === "Literal" && (node as Node).value === true;

// The name a call is made by: `f(...)` gives f, `a.b.f(...)` gives f.
const callee_name = (node: Node): string | undefined => {
  const callee = node.callee as Node;
  return callee.type === "MemberExpression" ? name_of(callee.property) : name_of(callee);
};

// Every text a string literal, a template's fixed parts or JSX text holds, with the node holding it.
const texts = (report: (node: Node, text: string) => void): Record<string, (node: Node) => void> => ({
  Literal: (node) => {
    if (typeof node.value === "string") report(node, node.value);
  },
  TemplateElement: (node) => report(node, (node.value as { cooked?: string; raw: string }).cooked ?? (node.value as { raw: string }).raw),
  JSXText: (node) => report(node, node.value as string),
});

// ── Rules ────────────────────────────────────────────────────────────────────

// security/tls-checks: certificate checks stay on.
const no_insecure_tls: Rule = {
  meta: { type: "problem", docs: { description: "Never turn TLS certificate checks off" }, messages: { off: "Turns TLS certificate checks off: trust the certificate instead (X-App's trust-on-first-use)" } },
  create: (context) => ({
    Property: (node) => {
      const key = name_of(node.key);
      if ((key === "rejectUnauthorized" || key === "strictSSL") && is_false(node.value)) context.report({ node, messageId: "off" });
    },
    MemberExpression: (node) => {
      if (name_of(node.property) === "NODE_TLS_REJECT_UNAUTHORIZED") context.report({ node, messageId: "off" });
    },
  }),
};

// code/no-ui-classes: components are functions.
const no_class_component: Rule = {
  meta: { type: "suggestion", docs: { description: "Components are functions, not classes" }, messages: { class: "A class component: write it as a function component" } },
  create: (context) => {
    const check = (node: Node) => {
      const parent = node.superClass as Node | null;
      const name = parent?.type === "MemberExpression" ? name_of(parent.property) : name_of(parent);
      if (name === "Component" || name === "PureComponent") context.report({ node, messageId: "class" });
    };
    return { ClassDeclaration: check, ClassExpression: check };
  },
};

// code/todo-names-issue: a to-do comment names its issue, as the leftovers change check asks of added lines.
const todo_issue: Rule = {
  meta: { type: "suggestion", docs: { description: "A TODO names its issue" }, messages: { todo: "A TODO without an issue: name it (#123) or open one" } },
  create: (context) => ({
    Program: () => {
      for (const comment of context.sourceCode.getAllComments()) {
        if (/\b(?:TODO|FIXME|XXX)\b/.test(comment.value) && !/#\d+|\/issues\/\d+/.test(comment.value)) context.report({ loc: comment.loc, messageId: "todo" });
      }
    },
  }),
};

// tests/jsdom-line: a rendered test names its environment on its first line, jsdom unless it renders on the server.
const jsdom_pragma: Rule = {
  meta: { type: "suggestion", docs: { description: "A rendered test starts with the jsdom line" }, messages: { missing: "Start the test with `// @vitest-environment jsdom`" } },
  create: (context) => ({
    Program: (node) => {
      const first = context.sourceCode.getAllComments()[0];
      if (!first || first.loc.start.line !== 1 || !/@vitest-environment\s+\w/.test(first.value)) context.report({ node, messageId: "missing" });
    },
  }),
};

// tests/query-by-role: tests find what a person sees, never a class.
const class_selector = /(?:^|[\s>+~,(])[\w-]*\.[A-Za-z_-]/;
const no_class_query: Rule = {
  meta: { type: "suggestion", docs: { description: "Tests query by role and text, never by class" }, messages: { class: "Queries by class: use getByRole or getByText" } },
  create: (context) => ({
    CallExpression: (node) => {
      const name = callee_name(node);
      if (name === "getElementsByClassName") return context.report({ node, messageId: "class" });
      if (name !== "querySelector" && name !== "querySelectorAll") return;
      const selector = (node.arguments as Node[])[0];
      const first = selector?.type === "TemplateLiteral" ? (selector.quasis as Node[])[0] : undefined;
      const text = selector?.type === "Literal" ? selector.value : (first?.value as { raw: string } | undefined)?.raw;
      if (typeof text === "string" && class_selector.test(text.replace(/\[[^\]]*\]/g, ""))) context.report({ node, messageId: "class" });
    },
  }),
};

// accounts/words: "Sign in" and "Sign out", never "Log in".
const sign_in_words: Rule = {
  meta: { type: "suggestion", docs: { description: "Say Sign in and Sign out, never Log in" }, messages: { words: "Say \"Sign in\" / \"Sign out\", not \"Log in\" / \"Log out\"" } },
  create: (context) => texts((node, text) => {
    if (/(?<![\w/.-])log[ -](?:in|out)(?![\w/.-])/i.test(text) || /(?<![\w/.-])Log(?:in|out)(?![\w/.-])/.test(text)) context.report({ node, messageId: "words" });
  }),
};

// style/no-theme-switch: the page follows Halon's theme and never sets its own.
const no_own_theme: Rule = {
  meta: { type: "suggestion", docs: { description: "No theme switch of the app's own" }, messages: { theme: "Sets or follows the theme itself: Halon does that" } },
  create: (context) => ({
    ...texts((node, text) => {
      if (/prefers-color-scheme/.test(text) || text === "data-theme") context.report({ node, messageId: "theme" });
    }),
    AssignmentExpression: (node) => {
      const left = node.left as Node;
      if (left.type !== "MemberExpression") return;
      const property = name_of(left.property);
      const owner = left.object as Node;
      if (property === "colorScheme" || (property === "theme" && owner.type === "MemberExpression" && name_of(owner.property) === "dataset")) context.report({ node, messageId: "theme" });
    },
  }),
};

// data/no-autoincrement: ids every device can make, so no counting keys.
const no_autoincrement: Rule = {
  meta: { type: "problem", docs: { description: "Ids every device can make, never auto-increment" }, messages: { counting: "An auto-incrementing key: two devices would make the same id; use a random id" } },
  create: (context) => ({
    Property: (node) => {
      if (name_of(node.key)?.toLowerCase() === "autoincrement" && is_true(node.value)) context.report({ node, messageId: "counting" });
    },
    CallExpression: (node) => {
      if (["serial", "smallserial", "bigserial", "autoincrement", "generatedAlwaysAsIdentity", "generatedByDefaultAsIdentity"].includes(callee_name(node) ?? "")) context.report({ node, messageId: "counting" });
    },
  }),
};

// code/snake-case: names this file makes are snake_case; imported and destructured names come from other code.
const camel_case = /^[a-z][a-z0-9]*[A-Z]/;
const naming: Rule = {
  meta: { type: "suggestion", docs: { description: "Functions and variables are snake_case" }, messages: { camel: "A camelCase name: write it in snake_case" } },
  create: (context) => {
    const check = (node: unknown) => {
      const each = node as Node | undefined;
      if (each?.type === "Identifier" && camel_case.test(each.name as string)) context.report({ node: each, messageId: "camel" });
    };
    const params = (node: Node) => (node.params as Node[]).forEach((param) => check(param.type === "AssignmentPattern" ? param.left : param));
    return {
      VariableDeclarator: (node) => check(node.id),
      FunctionDeclaration: (node) => (check(node.id), params(node)),
      FunctionExpression: params,
      ArrowFunctionExpression: params,
    };
  },
};

// layout/page-bundle: the page imports only types from the stores, so stores, migrations and Drizzle stay out of its bundle.
const store_source = /(?:^|\/)(?:store|stores|schema|migrations)(?:\/|\.tsx?$|$)|(?:^|\/)server\/|^drizzle-orm|^@x-tech-laboratories\/x-app\/(?:server|store|db)/;
const web_imports_types_only: Rule = {
  meta: { type: "problem", docs: { description: "The page imports only types from the stores" }, messages: { value: "Imports a value from a store or the server into the page: import only types, or move it to a plain file" } },
  create: (context) => ({
    ImportDeclaration: (node) => {
      if (node.importKind === "type" || !store_source.test((node.source as Node).value as string)) return;
      const specifiers = node.specifiers as Node[];
      if (specifiers.length > 0 && specifiers.every((each) => each.importKind === "type")) return;
      context.report({ node, messageId: "value" });
    },
  }),
};

// tests/no-network: tests reach no host but this one.
const outside_host = /^(?:https?|wss?):\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$))/;
const no_network_in_tests: Rule = {
  meta: { type: "suggestion", docs: { description: "Tests use no network" }, messages: { network: "Reaches a host outside this machine: serve it from the test instead" } },
  create: (context) => ({
    CallExpression: (node) => {
      const name = callee_name(node);
      if (!["fetch", "request", "get", "connect", "WebSocket"].includes(name ?? "")) return;
      const first = (node.arguments as Node[])[0];
      const quasi = first?.type === "TemplateLiteral" ? (first.quasis as Node[])[0] : undefined;
      const text = first?.type === "Literal" ? first.value : (quasi?.value as { raw: string } | undefined)?.raw;
      if (typeof text === "string" && outside_host.test(text)) context.report({ node, messageId: "network" });
    },
    NewExpression: (node) => {
      const first = (node.arguments as Node[])[0];
      if (name_of(node.callee) === "WebSocket" && first?.type === "Literal" && typeof first.value === "string" && outside_host.test(first.value)) context.report({ node, messageId: "network" });
    },
  }),
};

// i18n/text: the page's words come from the message catalogue, not from JSX.
const no_literal_jsx_text: Rule = {
  meta: { type: "suggestion", docs: { description: "Page text is translatable" }, messages: { literal: "Literal text in JSX: take it from the message catalogue" } },
  create: (context) => ({
    JSXText: (node) => {
      if (/\p{L}/u.test(node.value as string)) context.report({ node, messageId: "literal" });
    },
  }),
};

// ── Plugin ───────────────────────────────────────────────────────────────────

export const rules = {
  "no-insecure-tls": no_insecure_tls,
  "no-class-component": no_class_component,
  "todo-issue": todo_issue,
  "jsdom-pragma": jsdom_pragma,
  "no-class-query": no_class_query,
  "sign-in-words": sign_in_words,
  "no-own-theme": no_own_theme,
  "no-autoincrement": no_autoincrement,
  naming,
  "web-imports-types-only": web_imports_types_only,
  "no-network-in-tests": no_network_in_tests,
  "no-literal-jsx-text": no_literal_jsx_text,
};

// oxlint loads a plugin from its default export.
export default { meta: { name: "x-app" }, rules };
