// A server's own GitHub App, in place of personal tokens: one App the server holds, either named by its environment
// (an App that already exists: its id and the file holding its private key, under whatever names the app reads them)
// or made from the page through GitHub's manifest flow, whose id and private key the app keeps through a
// `GithubAppStorage` (`file_app_storage` keeps them as two files in a folder). The browser carries the manifest and the
// one-time code, so a server GitHub cannot reach still works. The server signs a JWT with the App's key and trades it
// for an installation token, good for an hour, whenever it needs to call GitHub, keeping each until shortly before it
// expires. Whether such a token also reads public repositories the App is not installed on GitHub does not document, so
// an app may name a public repository to try it on, and the answer is shown in Settings.
//
// GitHub's installation tokens are opaque strings of no fixed length or alphabet (today `ghs_` and a JWT, about 520
// characters): nothing here assumes either.

// ── Imports ──────────────────────────────────────────────────────────────────

import { createSign, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { GithubAppSource, GithubAppView, GithubInstallation, ManifestStart, PublicRead } from "../github_app_protocol.ts";

export type { GithubAppSource, GithubAppView, GithubInstallation, ManifestStart, PublicRead } from "../github_app_protocol.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface GithubAppCredentials {
  app_id: string;
  private_key: string;
  source: GithubAppSource;
}

// A page-made App as the storage keeps it: GitHub's id, slug and page for it, and its private key.
export interface StoredGithubApp {
  id: number;
  slug: string;
  html_url: string;
  pem: string;
}

// Where a page-made App is kept. `read` answers null when none is; `read_key` may be called often, `read` too.
export interface GithubAppStorage {
  // The App without its key, or null; read without touching the key, so `connected` stays cheap.
  read(): Omit<StoredGithubApp, "pem"> | null;
  read_key(): string;
  write(app: StoredGithubApp): void;
  remove(): void;
}

// The App the page asks GitHub to make. `redirect_path` is where GitHub sends the browser back with the one-time code,
// `setup_path` where it sends them after installing, both on the page's own origin.
export interface GithubAppManifest {
  name: string;
  redirect_path: string;
  setup_path: string;
  permissions: Record<string, "read" | "write">;
  events?: string[];
}

export interface GithubAppOptions {
  // The App the environment names, or null.
  environment: { app_id: string; key_file: string } | null;
  // How the environment names it, for messages, such as "X_TASKS_GITHUB_APP_ID".
  environment_name?: string;
  // Where a page-made App is kept.
  storage: GithubAppStorage;
  // The App the page makes.
  manifest: GithubAppManifest;
  // A public repository no one installs their App on, such as { owner: "NixOS", name: "nixpkgs" }, to try whether
  // installation tokens read beyond their installations; none leaves `public_read` null.
  probe_repository?: { owner: string; name: string } | null;
  fetcher?: typeof fetch;
  now?: () => number;
}

// GitHub's API root, and the header every call sends.
const api = "https://api.github.com";
const api_version = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };

// How long a probe's answer stands, and how long a manifest's state may wait for GitHub to send the browser back.
const probe_lifetime_in_seconds = 600;
const manifest_lifetime_in_seconds = 3600;

// How long the App's installations, and the installation found on a repository, are known before GitHub is asked again.
const installations_lifetime_in_seconds = 300;

// An installation token is renewed this long before GitHub says it expires, unless the caller needs it longer.
const token_margin_in_seconds = 300;

// The longest an installation token can be asked to last: GitHub gives each one an hour.
const token_lifetime_in_seconds = 3600;

// GitHub's longest App name.
const longest_name = 34;

// ── Errors ───────────────────────────────────────────────────────────────────

export class GithubAppError extends Error {}

// ── JWT ──────────────────────────────────────────────────────────────────────

// A JWT the App signs, back-dated a minute for clock drift and good for nine, under GitHub's ten-minute limit.
export function app_jwt(app_id: string, private_key: string, now: number): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: app_id })}`;
  return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(private_key, "base64url")}`;
}

// ── Manifest ─────────────────────────────────────────────────────────────────

// The manifest for an origin: a private App with no webhook, its name cut to GitHub's 34 characters, `metadata: read`
// always asked for as GitHub requires.
export function app_manifest(manifest: GithubAppManifest, origin: string): Record<string, unknown> {
  return {
    name: manifest.name.slice(0, longest_name),
    url: origin,
    redirect_url: `${origin}${manifest.redirect_path}`,
    setup_url: `${origin}${manifest.setup_path}`,
    public: false,
    default_permissions: { ...manifest.permissions, metadata: manifest.permissions.metadata ?? "read" },
    default_events: manifest.events ?? [],
  };
}

// Where the browser posts the manifest: the person's own account, or an organisation they administer.
export function manifest_action(organization: string | null, state: string): string {
  const where = organization === null ? "https://github.com/settings/apps/new" : `https://github.com/organizations/${encodeURIComponent(organization)}/settings/apps/new`;
  return `${where}?state=${encodeURIComponent(state)}`;
}

// Whether an origin the page sends may be GitHub's way back: https, or plain http to this computer only.
export function usable_origin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.origin !== origin) return false;
    return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  } catch {
    return false;
  }
}

// `owner/name` as a path, each part encoded.
export function repository_path(repository: string): string {
  return repository.split("/").map(encodeURIComponent).join("/");
}

// ── Storage ──────────────────────────────────────────────────────────────────

// A page-made App kept in a folder, as `github-app.json` (id, slug, page) and `github-app.pem`, both readable by the
// server's user alone.
export function file_app_storage(folder: string, names: { app: string; key: string } = { app: "github-app.json", key: "github-app.pem" }): GithubAppStorage {
  const app_path = join(folder, names.app);
  const key_path = join(folder, names.key);
  return {
    read: () => (existsSync(app_path) ? (JSON.parse(readFileSync(app_path, "utf8")) as Omit<StoredGithubApp, "pem">) : null),
    read_key: () => read_key(key_path),
    write: ({ id, slug, html_url, pem }) => {
      writeFileSync(key_path, pem, { mode: 0o600 });
      writeFileSync(app_path, JSON.stringify({ id, slug, html_url }), { mode: 0o600 });
    },
    remove: () => {
      rmSync(key_path, { force: true });
      rmSync(app_path, { force: true });
    },
  };
}

// ── App ──────────────────────────────────────────────────────────────────────

export class GithubApp {
  protected readonly options: GithubAppOptions;
  protected readonly fetcher: typeof fetch;
  protected readonly now: () => number;
  // Manifest states handed out and not yet used, with when each was made.
  private readonly states = new Map<string, number>();
  // Installation tokens by installation id, with when each must be renewed.
  private readonly tokens = new Map<number, { token: string; expires_epoch: number }>();
  private probe: PublicRead | null = null;
  // The installations last listed, and the installation found on each repository, null where there is none, with when each was asked.
  private listed: { installations: GithubInstallation[]; epoch: number } | null = null;
  private readonly repositories = new Map<string, { installation: number | null; epoch: number }>();

  constructor(options: GithubAppOptions) {
    this.options = options;
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  private get environment_name(): string {
    return this.options.environment_name ?? "its environment";
  }

  // The App the server holds: the environment's when it names one, else the one made on the page, else null.
  credentials(): GithubAppCredentials | null {
    const environment = this.options.environment;
    if (environment !== null) return { app_id: environment.app_id, private_key: read_key(environment.key_file), source: "environment" };
    const stored = this.options.storage.read();
    return stored === null ? null : { app_id: String(stored.id), private_key: this.options.storage.read_key(), source: "page" };
  }

  // Whether the server holds an App, read without asking GitHub or reading its key.
  connected(): boolean {
    return this.options.environment !== null || this.options.storage.read() !== null;
  }

  // ── Calls ──

  // A call to GitHub's API, as the App (`bearer: "app"`), with a token, or with none; GitHub's refusal is thrown as a
  // GithubAppError naming the status and the start of its answer.
  async request<Answer>(path: string, init: { method?: string; bearer?: string; body?: unknown } = {}): Promise<Answer> {
    const bearer = init.bearer === "app" ? this.jwt() : init.bearer;
    const answer = await this.fetcher(`${api}${path}`, {
      method: init.method ?? "GET",
      headers: { ...api_version, "content-type": "application/json", ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    if (!answer.ok) throw new GithubAppError(`GitHub answered ${answer.status} to ${init.method ?? "GET"} ${path}: ${(await answer.text()).slice(0, 300)}`);
    return (await answer.json()) as Answer;
  }

  // The App's JWT, good for nine minutes.
  jwt(): string {
    const credentials = this.credentials();
    if (credentials === null) throw new GithubAppError("No GitHub App is connected");
    try {
      return app_jwt(credentials.app_id, credentials.private_key, this.now());
    } catch (error) {
      throw new GithubAppError(`The GitHub App's private key cannot sign: ${(error as Error).message}`);
    }
  }

  // An installation token, from the cache while it has more than a few minutes left, or `lasting` seconds when asked,
  // up to the hour GitHub gives each token.
  async installation_token(installation_id: number, lasting = token_margin_in_seconds): Promise<string> {
    const kept = this.tokens.get(installation_id);
    const needed = Math.min(Math.max(lasting, token_margin_in_seconds), token_lifetime_in_seconds - token_margin_in_seconds);
    if (kept !== undefined && kept.expires_epoch - this.now() > needed) return kept.token;
    const taken = await this.request<{ token: string; expires_at: string }>(`/app/installations/${installation_id}/access_tokens`, { method: "POST", bearer: "app" });
    const expires = Math.floor(Date.parse(taken.expires_at) / 1000);
    this.tokens.set(installation_id, { token: taken.token, expires_epoch: Number.isNaN(expires) ? this.now() + token_lifetime_in_seconds : expires });
    return taken.token;
  }

  // A token for an account the App is installed on, such as a repository's owner; null when it is not installed there.
  async token_for(owner: string): Promise<string | null> {
    const installation = (await this.installations()).find((candidate) => candidate.account.toLowerCase() === owner.toLowerCase());
    return installation === undefined ? null : this.installation_token(installation.id);
  }

  // The App's installation on a repository, such as "someone/config", or null when it is not installed there; kept
  // for five minutes.
  async installation_on(repository: string): Promise<number | null> {
    const known = this.repositories.get(repository.toLowerCase());
    if (known !== undefined && this.now() - known.epoch < installations_lifetime_in_seconds) return known.installation;
    const answer = await this.fetcher(`${api}/repos/${repository_path(repository)}/installation`, { headers: { ...api_version, authorization: `Bearer ${this.jwt()}` } });
    if (!answer.ok && answer.status !== 404) throw new GithubAppError(`GitHub answered ${answer.status} to GET /repos/${repository}/installation: ${(await answer.text()).slice(0, 300)}`);
    const installation = answer.ok ? ((await answer.json()) as { id: number }).id : null;
    this.repositories.set(repository.toLowerCase(), { installation, epoch: this.now() });
    return installation;
  }

  // A token for a repository when the App is installed on it, null when it is not.
  async repository_token(repository: string, lasting = token_margin_in_seconds): Promise<string | null> {
    const installation = await this.installation_on(repository);
    return installation === null ? null : this.installation_token(installation, lasting);
  }

  // The App's installations, as `installations` lists them, kept for five minutes.
  async known_installations(): Promise<GithubInstallation[]> {
    if (this.listed !== null && this.now() - this.listed.epoch < installations_lifetime_in_seconds) return this.listed.installations;
    const installations = await this.installations();
    this.listed = { installations, epoch: this.now() };
    return installations;
  }

  // Where the App is installed, asked of GitHub each time.
  async installations(): Promise<GithubInstallation[]> {
    const found = await this.request<{ id: number; account: { login: string } | null; repository_selection: string; html_url: string }[]>("/app/installations?per_page=100", { bearer: "app" });
    return found.map((installation) => ({
      id: installation.id,
      account: installation.account?.login ?? "",
      repository_selection: installation.repository_selection === "all" ? "all" : "selected",
      html_url: installation.html_url,
    }));
  }

  // Whether an installation token reads the probe repository, tried with the first installation's token and kept for
  // ten minutes; null with no probe repository or no installation.
  async public_read(installations: GithubInstallation[]): Promise<PublicRead | null> {
    const probe_repository = this.options.probe_repository ?? null;
    if (probe_repository === null) return null;
    if (this.probe !== null && this.now() - this.probe.checked_epoch < probe_lifetime_in_seconds) return this.probe;
    const first = installations[0];
    if (first === undefined) return null;
    const query = `query { repository(owner: ${JSON.stringify(probe_repository.owner)}, name: ${JSON.stringify(probe_repository.name)}) { defaultBranchRef { name target { oid } } } }`;
    let probe: PublicRead;
    try {
      const token = await this.installation_token(first.id);
      const answer = await this.request<{ data?: { repository: { defaultBranchRef: { name: string; target: { oid: string } } | null } | null }; errors?: { message: string }[] }>(
        "/graphql", { method: "POST", bearer: token, body: { query } },
      );
      const head = answer.data?.repository?.defaultBranchRef ?? null;
      probe = head === null
        ? { works: false, detail: answer.errors?.map((error) => error.message).join("; ") || "GitHub answered without the repository", checked_epoch: this.now() }
        : { works: true, detail: `${probe_repository.owner}/${probe_repository.name} ${head.name} is at ${head.target.oid.slice(0, 12)}`, checked_epoch: this.now() };
    } catch (error) {
      probe = { works: false, detail: (error as Error).message, checked_epoch: this.now() };
    }
    this.probe = probe;
    return probe;
  }

  // What the page shows: the App, where it is installed, and whether its tokens read public repositories.
  async view(): Promise<GithubAppView> {
    let credentials: GithubAppCredentials | null;
    try {
      credentials = this.credentials();
    } catch (error) {
      return { connected: false, source: this.options.environment === null ? null : "environment", app: null, installations: [], public_read: null, error: (error as Error).message };
    }
    if (credentials === null) return { connected: false, source: null, app: null, installations: [], public_read: null, error: null };
    try {
      const app = await this.request<{ name: string; slug: string; html_url: string; owner: { login: string } | null }>("/app", { bearer: "app" });
      const installations = await this.installations();
      return {
        connected: true,
        source: credentials.source,
        app: { id: credentials.app_id, name: app.name, slug: app.slug, html_url: app.html_url, owner: app.owner?.login ?? null, install_url: `${app.html_url}/installations/new` },
        installations,
        public_read: await this.public_read(installations),
        error: null,
      };
    } catch (error) {
      return { connected: false, source: credentials.source, app: null, installations: [], public_read: null, error: (error as Error).message };
    }
  }

  // ── Making one from the page ──

  // Starts the manifest flow: where the browser posts the manifest, with a state GitHub hands back.
  start_manifest(origin: string, organization: string | null): ManifestStart {
    if (this.options.environment !== null) throw new GithubAppError(`The server's environment names its GitHub App (${this.environment_name}), so the page cannot make another`);
    if (!usable_origin(origin)) throw new GithubAppError(`GitHub can only send the browser back to an https address, not ${origin}`);
    for (const [state, made] of this.states) if (this.now() - made >= manifest_lifetime_in_seconds) this.states.delete(state);
    const state = randomBytes(24).toString("base64url");
    this.states.set(state, this.now());
    return { action: manifest_action(organization, state), manifest: JSON.stringify(app_manifest(this.options.manifest, origin)) };
  }

  // Finishes it: trades GitHub's one-time code for the App's id and key, keeps them, and answers where to install it.
  async finish_manifest(code: string, state: string): Promise<string> {
    const made = this.states.get(state);
    this.states.delete(state);
    if (made === undefined || this.now() - made >= manifest_lifetime_in_seconds) throw new GithubAppError("This GitHub App was not asked for from this server, or the request is over an hour old; start again from Settings");
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(code)) throw new GithubAppError("GitHub sent back no usable code");
    const conversion = await this.request<StoredGithubApp>(`/app-manifests/${code}/conversions`, { method: "POST" });
    this.options.storage.write({ id: conversion.id, slug: conversion.slug, html_url: conversion.html_url, pem: conversion.pem });
    this.forget();
    return `${conversion.html_url}/installations/new`;
  }

  // Forgets the App made on the page; it stays on GitHub until deleted there.
  disconnect(): void {
    if (this.options.environment !== null) throw new GithubAppError(`The server's environment names its GitHub App; remove ${this.environment_name} to disconnect it`);
    this.options.storage.remove();
    this.forget();
  }

  // Forgets every token and answer kept from the App the server held before.
  private forget(): void {
    this.tokens.clear();
    this.probe = null;
    this.listed = null;
    this.repositories.clear();
  }
}

function read_key(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    throw new GithubAppError(`The GitHub App's private key ${path} cannot be read: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`);
  }
}
