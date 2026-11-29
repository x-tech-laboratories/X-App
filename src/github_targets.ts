// GitHub's webhook deliveries as any part of an app reads them, the same in a page, a phone and Node: the events that
// name what changed, the repository and the pull requests, branches and issues a payload names, and a delivery's id.
// server/github_webhook receives them.

// ── Shapes ───────────────────────────────────────────────────────────────────

// The events that name pull requests, branches or issues, for the app to tick on GitHub.
export const github_target_events = ["pull_request", "check_suite", "check_run", "status", "workflow_run", "issues", "issue_comment"] as const;

export interface WebhookTargets {
  // As owner/name.
  repository: string;
  pull_requests: number[];
  branches: string[];
  issues: number[];
}

const repository_pattern = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const branch_pattern = /^[A-Za-z0-9._/-]{1,255}$/;
const delivery_pattern = /^[A-Za-z0-9-]{1,100}$/;
const most_targets = 50;

// ── Reading payloads ─────────────────────────────────────────────────────────

type Fields = Record<string, unknown>;

function fields_of(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {};
}

function number_of(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value < 2 ** 31 ? value : null;
}

function branch_of(value: unknown): string | null {
  return typeof value === "string" && branch_pattern.test(value) && !value.includes("..") && !value.startsWith("-") ? value : null;
}

// The pull request numbers in a list such as check_suite.pull_requests, left out where they are not plain numbers.
function numbers_in(list: unknown): number[] {
  return (Array.isArray(list) ? list : []).map((entry) => number_of(fields_of(entry).number)).filter((number): number is number => number !== null);
}

// Whether a name is a repository as owner/name.
export function is_repository_name(name: string): boolean {
  return repository_pattern.test(name);
}

// The repository a payload names as owner/name, or null when it names none that looks like one.
export function repository_of(payload: unknown): string | null {
  const name = fields_of(fields_of(payload).repository).full_name;
  return typeof name === "string" && repository_pattern.test(name) ? name : null;
}

// The delivery id as GitHub sends it, or "" when it is missing or not an id.
export function delivery_id_of(header: unknown): string {
  return typeof header === "string" && delivery_pattern.test(header) ? header : "";
}

// The repository and the pull requests, branches and issues a delivery names, or null; nothing else in it is kept.
export function targets_of(event: string, payload: unknown): WebhookTargets | null {
  const repository = repository_of(payload);
  if (repository === null) return null;
  const values = fields_of(payload);
  const pull_requests: (number | null)[] = [];
  const branches: (string | null)[] = [];
  const issues: (number | null)[] = [];
  if (event === "ping") {
    // Only says the hook works.
  } else if (event === "pull_request") {
    const pull = fields_of(values.pull_request);
    const head = fields_of(pull.head);
    pull_requests.push(number_of(pull.number) ?? number_of(values.number));
    // A fork's branch is not one of the repository's own, so only a branch of the same repository counts.
    if (fields_of(head.repo).full_name === repository) branches.push(branch_of(head.ref));
  } else if (event === "check_suite" || event === "workflow_run") {
    const suite = fields_of(values[event]);
    branches.push(branch_of(suite.head_branch));
    pull_requests.push(...numbers_in(suite.pull_requests));
  } else if (event === "check_run") {
    const run = fields_of(values.check_run);
    branches.push(branch_of(fields_of(run.check_suite).head_branch));
    pull_requests.push(...numbers_in(run.pull_requests));
  } else if (event === "status") {
    branches.push(...(Array.isArray(values.branches) ? values.branches : []).map((branch) => branch_of(fields_of(branch).name)));
  } else if (event === "issues" || event === "issue_comment") {
    issues.push(number_of(fields_of(values.issue).number));
  } else return null;
  const kept = <Value>(list: (Value | null)[]): Value[] => [...new Set(list.filter((value): value is Value => value !== null))].slice(0, most_targets);
  return { repository, pull_requests: kept(pull_requests), branches: kept(branches), issues: kept(issues) };
}

// A delivery's targets as stored, each list left empty where the stored text is damaged.
export function read_targets(repository: string, stored: string): WebhookTargets {
  let fields: Fields = {};
  try {
    fields = fields_of(JSON.parse(stored));
  } catch {
    fields = {};
  }
  const numbers = (value: unknown) => (Array.isArray(value) ? value.map(number_of).filter((number): number is number => number !== null) : []);
  const names = Array.isArray(fields.branches) ? fields.branches.map(branch_of).filter((branch): branch is string => branch !== null) : [];
  return { repository, pull_requests: numbers(fields.pull_requests), branches: names, issues: numbers(fields.issues) };
}
