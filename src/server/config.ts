// A server's settings from the command line and the environment: the address and port, the web folder, the app's own
// options, and the secret browsers sign in with, read from a file or a variable. Without a secret the server may only
// listen on this machine. A secret may also be printed by a command, such as a password manager's, so a setting names
// the program and never holds the secret.

// ── Imports ──────────────────────────────────────────────────────────────────

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface ConfigOption {
  // The environment variable in full; the prefix and the option's name in capitals unless set.
  variable?: string;
  // The command-line flag without its dashes; the option's name with dashes unless set.
  flag?: string;
  // What the usage text says the option is.
  help: string;
  // What the usage text shows as the value, such as "<file>"; "<value>" unless set.
  placeholder?: string;
  default?: string;
  required?: boolean;
}

export interface ServerConfigSpec<Name extends string = never> {
  // The command the usage text names.
  program: string;
  // The usage text's one line about the server.
  summary: string;
  // The start of every variable, such as "X_TASKS".
  env_prefix: string;
  default_port: number;
  // The app's own options.
  options?: Record<Name, ConfigOption>;
  // Changes to host, port and web_folder, such as a plain HOST variable.
  built_in?: Partial<Record<BuiltInName, Partial<ConfigOption>>>;
  // The web folder when none is given; without it there is no web folder option.
  web_folder_default?: string;
  // What the secret is called, such as "token" for X_TASKS_TOKEN and X_TASKS_TOKEN_FILE; false reads no secret.
  secret?: string | false;
  // The command line and environment read; the process's own unless set.
  argv?: string[];
  env?: Record<string, string | undefined>;
  // Whether --help prints the usage text and exits; off makes it throw HelpRequested instead.
  exit_on_help?: boolean;
}

export interface ServerConfig<Name extends string = never> {
  host: string;
  port: number;
  web_folder: string;
  // The secret, or "" when none is set.
  secret: string;
  // The app's own options, by name.
  values: Record<Name, string | undefined>;
  usage: string;
}

type BuiltInName = "host" | "port" | "web_folder";

export class HelpRequested extends Error {
  readonly usage: string;

  constructor(usage: string) {
    super(usage);
    this.usage = usage;
  }
}

// ── Settings ─────────────────────────────────────────────────────────────────

export const loopback_hosts = ["127.0.0.1", "::1", "localhost"];

export function is_loopback(host: string): boolean {
  return loopback_hosts.includes(host);
}

// ── Secrets ──────────────────────────────────────────────────────────────────

// The file's text without its final newline; an unreadable or empty file is an error.
export function read_secret_file(path: string): string {
  let secret: string;
  try {
    secret = readFileSync(path, "utf8").replace(/\r?\n$/, "");
  } catch (error) {
    throw new Error(`Could not read the secret at ${path}: ${(error as Error).message}`);
  }
  if (secret.trim() === "") throw new Error(`The secret at ${path} is empty`);
  return secret.trim();
}

// ── Secret commands ──────────────────────────────────────────────────────────

const secret_timeout_ms = 10_000;
export const max_secret_chars = 1024;

export type SecretReader = (command: string[]) => Promise<string>;

export interface SecretCommandWords {
  // What the command is called in a refusal, such as "API key command".
  what?: string;
  // What it prints, such as "key".
  secret?: string;
}

// A command line split into words as a shell would, with single and double quotes and backslashes, but nothing expanded.
export function command_words(line: string, words_for: SecretCommandWords = {}): string[] {
  const words: string[] = [];
  let word = "";
  let has_word = false;
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
    } else if (char === "\\" && index + 1 < line.length && (quote === null || /["\\$`]/.test(line[index + 1]!))) {
      word += line[(index += 1)];
      has_word = true;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      has_word = true;
    } else if (/\s/.test(char)) {
      if (has_word) words.push(word);
      word = "";
      has_word = false;
    } else {
      word += char;
      has_word = true;
    }
  }
  if (quote) throw new Error(`The ${words_for.what ?? "secret command"} has a quote that is never closed.`);
  if (has_word) words.push(word);
  return words;
}

// A reader of the first line a program prints, run without a shell; a failure, an empty line or an overlong one is
// refused in words that never hold what it printed.
export function secret_command_reader(words_for: SecretCommandWords = {}): SecretReader {
  const what = words_for.what ?? "secret command";
  const secret_word = words_for.secret ?? "secret";
  return ([program, ...args]) =>
    new Promise((resolve, reject) => {
      if (!program) return reject(new Error(`The ${what} is empty.`));
      execFile(program, args, { timeout: secret_timeout_ms, maxBuffer: max_secret_chars * 4, encoding: "utf8" }, (error, stdout) => {
        if (error) return reject(new Error(`The ${what} ${program} failed${typeof error.code === "number" ? ` with exit code ${error.code}` : ""}.`));
        const secret = stdout.split("\n")[0]!.replace(/\r$/, "");
        if (!secret || secret.length > max_secret_chars) return reject(new Error(`The ${what} ${program} printed no usable ${secret_word}.`));
        resolve(secret);
      });
    });
}

export const read_secret_command: SecretReader = secret_command_reader();

// The secret a setting's command line prints, or "" when no command is set.
export async function secret_from_command(command_line: string, read: SecretReader = read_secret_command, words_for: SecretCommandWords = {}): Promise<string> {
  const words = command_words(command_line.trim(), words_for);
  return words.length === 0 ? "" : read(words);
// A new random secret, such as a webhook's, written to a file only its owner may read, replacing any before it; the
// caller gives it out only when asked, through read_secret_file.
export function create_secret_file(path: string, bytes = 32): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${randomBytes(bytes).toString("hex")}\n`, { mode: 0o600 });
  // A file that was there before keeps its old mode through writeFileSync, so it is tightened too.
  chmodSync(path, 0o600);
// Whether the file holds a secret, without reading it out.
export function has_secret_file(path: string): boolean {
  return existsSync(path) && readFileSync(path, "utf8").trim() !== "";
}

// ── Reading ──────────────────────────────────────────────────────────────────

function capitals(name: string): string {
  return name.replaceAll("-", "_").toUpperCase();
}

function usage_text(program: string, summary: string, options: Record<string, Required<Pick<ConfigOption, "variable" | "flag" | "help" | "placeholder">> & ConfigOption>, secret_note: string): string {
  const entries = Object.values(options);
  const synopsis = entries
    .map((option) => (option.required ? `--${option.flag} ${option.placeholder}` : `[--${option.flag} ${option.placeholder}]`))
    .join(" ");
  const flag_width = Math.max(...entries.map((option) => option.flag.length)) + 2;
  const variable_width = Math.max(...entries.map((option) => option.variable.length));
  const rows = entries.map((option) => {
    const suffix = option.default === undefined ? "" : ` (default ${option.default})`;
    return `  ${`--${option.flag}`.padEnd(flag_width)}  ${option.variable.padEnd(variable_width)}  ${option.help}${suffix}`;
  });
  return `Usage: ${program} ${synopsis}\n\n${summary} Every option can also be set in the environment:\n${rows.join("\n")}${secret_note}`;
}

export function read_server_config<Name extends string = never>(spec: ServerConfigSpec<Name>): ServerConfig<Name> {
  const { env_prefix, argv = process.argv.slice(2), env = process.env, exit_on_help = true } = spec;
  const secret_name = spec.secret === undefined ? "token" : spec.secret;
  const own = (spec.options ?? {}) as Record<string, ConfigOption>;
  const changes = spec.built_in ?? {};

  const built_in: Record<string, ConfigOption> = {
    host: { help: "the address to listen on", placeholder: "<address>", default: "127.0.0.1", ...changes.host },
    port: { help: "the port to listen on", placeholder: "<number>", default: String(spec.default_port), ...changes.port },
  };
  if (spec.web_folder_default !== undefined) {
    built_in.web_folder = { help: "the built web page", placeholder: "<folder>", default: spec.web_folder_default, ...changes.web_folder };
  }

  const options = Object.fromEntries(
    Object.entries({ ...own, ...built_in }).map(([name, option]) => [name, {
      ...option,
      variable: option.variable ?? `${env_prefix}_${capitals(name)}`,
      flag: option.flag ?? name.replaceAll("_", "-"),
      placeholder: option.placeholder ?? "<value>",
    }]),
  );
  const secret_note = secret_name === false ? "" : `\n\nThe ${secret_name} browsers sign in with is read from the file named by ${env_prefix}_${capitals(secret_name)}_FILE,\nor from ${env_prefix}_${capitals(secret_name)}. Without one the server only listens on this machine.`;
  const usage = usage_text(spec.program, spec.summary, options, secret_note);

  const { values: flags } = parseArgs({
    args: argv,
    options: { ...Object.fromEntries(Object.values(options).map((option) => [option.flag, { type: "string" as const }])), help: { type: "boolean" as const } },
  }) as { values: Record<string, string | boolean | undefined> };
  if (flags.help) {
    if (!exit_on_help) throw new HelpRequested(usage);
    console.log(usage);
    process.exit(0);
  }

  const value_of = (name: string): string | undefined => {
    const option = options[name];
    return (flags[option.flag] as string | undefined) ?? env[option.variable] ?? option.default;
  };
  for (const [name, option] of Object.entries(options)) {
    if (option.required && value_of(name) === undefined) throw new Error(`no ${option.flag} given\n\n${usage}`);
  }

  const port_text = value_of("port")!;
  const port = Number(port_text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`not a port: ${port_text}`);

  let secret = "";
  if (secret_name !== false) {
    const secret_file = env[`${env_prefix}_${capitals(secret_name)}_FILE`];
    secret = secret_file ? read_secret_file(secret_file) : (env[`${env_prefix}_${capitals(secret_name)}`] ?? "").trim();
  }

  const host = value_of("host")!;
  if (secret_name !== false && secret === "" && !is_loopback(host)) {
    throw new Error(`listening on ${host} needs a ${secret_name}; set ${env_prefix}_${capitals(secret_name)}_FILE or ${env_prefix}_${capitals(secret_name)}`);
  }

  return {
    host,
    port,
    web_folder: "web_folder" in options ? value_of("web_folder")! : "",
    secret,
    values: Object.fromEntries(Object.keys(own).map((name) => [name, value_of(name)])) as Record<Name, string | undefined>,
    usage,
  };
}
