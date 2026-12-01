// What an OpenSSH client config, such as ~/.ssh/config, says of one host: its real name, user, port and identity
// files, so a program connecting over SSH honours the aliases its user already set up, as ssh and asyncssh do. As
// OpenSSH reads it, the first value given for each keyword wins, and a Host line's patterns take * and ? and a !
// pattern that rules a host out. Match blocks and Include are not followed.

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface SshHostOptions {
  host_name: string | null;
  user: string | null;
  port: number | null;
  // Every IdentityFile that applies, in order, with ~ and %h, %u and %% filled in.
  identity_files: string[];
}

export interface SshConfigContext {
  // The home folder ~ stands for.
  home: string;
  // The local user, for %u.
  local_user: string;
}

// ── Patterns ─────────────────────────────────────────────────────────────────

function pattern_matches(pattern: string, host: string): boolean {
  const expression = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".");
  return new RegExp(`^${expression}$`, "i").test(host);
}

// Whether a Host line's patterns take the host: one matches and no ! pattern rules it out.
export function host_line_matches(patterns: readonly string[], host: string): boolean {
  let matched = false;
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) {
      if (pattern_matches(pattern.slice(1), host)) return false;
    } else if (pattern_matches(pattern, host)) matched = true;
  }
  return matched;
}

// ── Reading ──────────────────────────────────────────────────────────────────

// A line's keyword and its arguments, quotes kept together, or null for a blank line or a comment.
function split_line(line: string): [string, string[]] | null {
  const text = line.trim();
  if (text === "" || text.startsWith("#")) return null;
  const words = [...text.matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2]!);
  const [first = "", ...rest] = words;
  // "Keyword=value" and "Keyword = value" both name a value.
  const equals = first.indexOf("=");
  if (equals > 0) return [first.slice(0, equals).toLowerCase(), [first.slice(equals + 1), ...rest].filter((word) => word !== "")];
  return [first.toLowerCase(), rest.filter((word, index) => !(index === 0 && word === "="))];
}

function expand(path: string, host: string, context: SshConfigContext): string {
  const filled = path.replace(/%([%hu])/g, (_whole, code: string) => (code === "%" ? "%" : code === "h" ? host : context.local_user));
  return filled === "~" ? context.home : filled.startsWith("~/") ? `${context.home}/${filled.slice(2)}` : filled;
}

// What the config's text says of the host given, the first value of each keyword winning.
export function ssh_host_options(text: string, host: string, context: SshConfigContext): SshHostOptions {
  const options: SshHostOptions = { host_name: null, user: null, port: null, identity_files: [] };
  // Lines before any Host or Match line apply to every host.
  let applies = true;
  for (const line of text.split(/\r?\n/)) {
    const split = split_line(line);
    if (split === null) continue;
    const [keyword, args] = split;
    if (keyword === "host") {
      applies = host_line_matches(args, host);
      continue;
    }
    if (keyword === "match") {
      applies = false;
      continue;
    }
    if (!applies || args.length === 0) continue;
    const value = args[0]!;
    if (keyword === "hostname" && options.host_name === null) options.host_name = value.replaceAll("%h", host);
    else if (keyword === "user" && options.user === null) options.user = value;
    else if (keyword === "port" && options.port === null && /^\d+$/.test(value)) options.port = Number(value);
    else if (keyword === "identityfile" && value.toLowerCase() !== "none") options.identity_files.push(expand(value, options.host_name ?? host, context));
  }
  return options;
}
