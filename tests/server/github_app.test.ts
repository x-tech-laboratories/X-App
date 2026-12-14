import { createVerify, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { app_jwt, app_manifest, file_app_storage, GithubApp, GithubAppError, manifest_action, repository_path, usable_origin, type GithubAppManifest, type GithubAppOptions } from "../../src/server/github_app.ts";

// ── Setup ────────────────────────────────────────────────────────────────────

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const now = 1_800_000_000;

const manifest: GithubAppManifest = { name: "X-Tasks main", redirect_path: "/api/github/app/created", setup_path: "/#/settings", permissions: { contents: "write" } };

// A made-up GitHub: answers each call by its method and path, recording what was asked.
function fake_github(answers: Record<string, unknown>) {
  const calls: { method: string; path: string; authorization: string | null; body: unknown }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const path = url.replace("https://api.github.com", "");
    const method = init.method ?? "GET";
    const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
    calls.push({ method, path, authorization: (init.headers as Record<string, string>).authorization ?? null, body });
    const answer = answers[`${method} ${path}`];
    if (answer === undefined) return new Response("Not Found", { status: 404 });
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetcher, calls };
}

// GitHub's installation tokens are long and opaque: `ghs_`, the App's id and a JWT.
const token = `ghs_1234567_${"eyJ".padEnd(500, "x")}.sig-_`;
const app_answer = { name: "X-Tasks main", slug: "x-tasks-main", html_url: "https://github.com/apps/x-tasks-main", owner: { login: "someone" } };
const installations_answer = [{ id: 11, account: { login: "someone" }, repository_selection: "all", html_url: "https://github.com/settings/installations/11" }];
const token_answer = { token, expires_at: new Date((now + 3600) * 1000).toISOString() };
const public_answer = { data: { repository: { defaultBranchRef: { name: "master", target: { oid: "0123456789abcdef0123" } } } } };
const probe_repository = { owner: "NixOS", name: "nixpkgs" };

function temporary_folder(): string {
  return mkdtempSync(join(tmpdir(), "x-app-github-app-"));
}

function key_folder(): string {
  const folder = temporary_folder();
  writeFileSync(join(folder, "app.pem"), pem);
  return folder;
}

function environment_app(answers: Record<string, unknown>, clock = { now }, options: Partial<GithubAppOptions> = {}) {
  const folder = key_folder();
  const github = fake_github(answers);
  const app = new GithubApp({
    environment: { app_id: "1234567", key_file: join(folder, "app.pem") }, environment_name: "X_TASKS_GITHUB_APP_ID", storage: file_app_storage(folder),
    manifest, probe_repository, fetcher: github.fetcher, now: () => clock.now, ...options,
  });
  return { app, github, folder };
}

// ── JWT and manifest ─────────────────────────────────────────────────────────

describe("app_jwt", () => {
  it("signs a JWT GitHub takes: RS256, issued by the App, back-dated a minute and good for nine", () => {
    const [header, claims, signature] = app_jwt("1234567", pem, now).split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({ iat: now - 60, exp: now + 540, iss: "1234567" });
    expect(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, signature!, "base64url")).toBe(true);
  });
});

describe("the manifest", () => {
  it("asks for a private App with no webhook and the app's permissions, sent back to the page's address", () => {
    expect(app_manifest(manifest, "https://tasks.example")).toEqual({
      name: "X-Tasks main", url: "https://tasks.example", redirect_url: "https://tasks.example/api/github/app/created", setup_url: "https://tasks.example/#/settings",
      public: false, default_permissions: { contents: "write", metadata: "read" }, default_events: [],
    });
    expect(String(app_manifest({ ...manifest, name: "X-Tasks a-very-long-server-name-indeed-yes" }, "https://tasks.example").name)).toHaveLength(34);
    expect(app_manifest({ ...manifest, permissions: { metadata: "write" }, events: ["push"] }, "https://tasks.example")).toMatchObject({ default_permissions: { metadata: "write" }, default_events: ["push"] });
  });

  it("is posted under the person's account, or an organisation's", () => {
    expect(manifest_action(null, "s t")).toBe("https://github.com/settings/apps/new?state=s%20t");
    expect(manifest_action("my org", "s")).toBe("https://github.com/organizations/my%20org/settings/apps/new?state=s");
  });

  it("is sent back only to https, or plain http on this computer", () => {
    expect(usable_origin("https://tasks.example")).toBe(true);
    expect(usable_origin("http://localhost:7720")).toBe(true);
    expect(usable_origin("http://tasks.example")).toBe(false);
    expect(usable_origin("https://tasks.example/page")).toBe(false);
    expect(usable_origin("not an address")).toBe(false);
  });

  it("names a repository as a path", () => {
    expect(repository_path("some one/con fig")).toBe("some%20one/con%20fig");
  });
});

// ── An App the environment names ─────────────────────────────────────────────

describe("an App the environment names", () => {
  it("shows the App, where it is installed, and that its token read the probe repository", async () => {
    const { app, github } = environment_app({
      "GET /app": app_answer,
      "GET /app/installations?per_page=100": installations_answer,
      "POST /app/installations/11/access_tokens": token_answer,
      "POST /graphql": public_answer,
    });

    expect(await app.view()).toEqual({
      connected: true, source: "environment",
      app: { id: "1234567", name: "X-Tasks main", slug: "x-tasks-main", html_url: app_answer.html_url, owner: "someone", install_url: `${app_answer.html_url}/installations/new` },
      installations: [{ id: 11, account: "someone", repository_selection: "all", html_url: installations_answer[0]!.html_url }],
      public_read: { works: true, detail: "NixOS/nixpkgs master is at 0123456789ab", checked_epoch: now },
      error: null,
    });
    // The App's own calls carry its JWT, the query the installation's token, whole.
    expect(github.calls.find((call) => call.path === "/app")!.authorization).toMatch(/^Bearer ey/);
    expect(github.calls.find((call) => call.path === "/graphql")!.authorization).toBe(`Bearer ${token}`);
    expect(String((github.calls.find((call) => call.path === "/graphql")!.body as { query: string }).query)).toContain('repository(owner: "NixOS", name: "nixpkgs")');
  });

  it("tries no public repository unless the app names one, and lists an installation with no account as nameless", async () => {
    const { app, github } = environment_app({
      "GET /app": { ...app_answer, owner: null },
      "GET /app/installations?per_page=100": [{ ...installations_answer[0], account: null, repository_selection: "selected" }],
    }, { now }, { probe_repository: undefined });

    expect(await app.view()).toMatchObject({ connected: true, app: { owner: null }, installations: [{ account: "", repository_selection: "selected" }], public_read: null });
    expect(github.calls.some((call) => call.path === "/graphql")).toBe(false);
  });

  it("says when GitHub refuses the token a public repository it is not installed on", async () => {
    const answers = {
      "GET /app": app_answer,
      "GET /app/installations?per_page=100": installations_answer,
      "POST /app/installations/11/access_tokens": token_answer,
    };
    const refused = environment_app({ ...answers, "POST /graphql": { data: { repository: null }, errors: [{ message: "Could not resolve to a Repository." }] } });
    expect((await refused.app.view()).public_read).toEqual({ works: false, detail: "Could not resolve to a Repository.", checked_epoch: now });

    const empty = environment_app({ ...answers, "POST /graphql": {} });
    expect((await empty.app.view()).public_read).toMatchObject({ works: false, detail: "GitHub answered without the repository" });

    const failing = environment_app(answers);
    expect((await failing.app.view()).public_read).toMatchObject({ works: false, detail: "GitHub answered 404 to POST /graphql: Not Found" });
  });

  it("keeps a token until five minutes before it expires, and a probe for ten minutes", async () => {
    const clock = { now };
    const { app, github } = environment_app({
      "GET /app/installations?per_page=100": installations_answer,
      "POST /app/installations/11/access_tokens": token_answer,
      "POST /graphql": public_answer,
    }, clock);
    const minted = () => github.calls.filter((call) => call.path === "/app/installations/11/access_tokens").length;

    expect(await app.token_for("SomeOne")).toBe(token);
    expect(await app.token_for("someone-else")).toBeNull();
    clock.now = now + 3600 - 301;
    await app.token_for("someone");
    expect(minted()).toBe(1);
    clock.now = now + 3600 - 300;
    await app.token_for("someone");
    expect(minted()).toBe(2);

    const installations = await app.installations();
    await app.public_read(installations);
    await app.public_read(installations);
    expect(github.calls.filter((call) => call.path === "/graphql")).toHaveLength(1);
    expect(await app.public_read([])).not.toBeNull();
  });

  it("lasts as long as the caller asks, up to the hour GitHub gives a token, and reads an expiry it cannot parse as an hour", async () => {
    const clock = { now };
    const { app, github } = environment_app({
      "GET /repos/someone/config/installation": { id: 11 },
      "POST /app/installations/11/access_tokens": token_answer,
      "POST /app/installations/12/access_tokens": { token: "other", expires_at: "soon" },
    }, clock);
    const minted = () => github.calls.filter((call) => call.path === "/app/installations/11/access_tokens").length;

    expect(await app.repository_token("someone/config")).toBe(token);
    clock.now = now + 1200;
    await app.repository_token("someone/config");
    expect(minted()).toBe(1);
    // A run that may last two hours takes a token with as long left as GitHub gives, 55 minutes at least.
    await app.repository_token("someone/config", 7200);
    expect(minted()).toBe(2);
    expect(await app.repository_token("elsewhere/config")).toBeNull();

    await app.installation_token(12);
    clock.now = now + 1200 + 3600 - 301;
    expect(await app.installation_token(12)).toBe("other");
  });

  it("keeps the installation found on a repository and the list of installations for five minutes", async () => {
    const clock = { now };
    const { app, github } = environment_app({ "GET /repos/someone/config/installation": { id: 11 }, "GET /app/installations?per_page=100": installations_answer }, clock);

    expect(await app.installation_on("someone/config")).toBe(11);
    expect(await app.installation_on("SomeOne/Config")).toBe(11);
    expect(await app.installation_on("elsewhere/config")).toBeNull();
    await app.known_installations();
    await app.known_installations();
    expect(github.calls.filter((call) => call.path === "/repos/someone/config/installation")).toHaveLength(1);
    expect(github.calls.filter((call) => call.path.startsWith("/app/installations?"))).toHaveLength(1);
    clock.now = now + 300;
    await app.installation_on("someone/config");
    await app.known_installations();
    expect(github.calls.filter((call) => call.path === "/repos/someone/config/installation")).toHaveLength(2);
    expect(github.calls.filter((call) => call.path.startsWith("/app/installations?"))).toHaveLength(2);
  });

  it("fails with GitHub's answer when GitHub cannot say where the App is installed", async () => {
    const failing = new GithubApp({
      environment: { app_id: "1234567", key_file: join(key_folder(), "app.pem") }, storage: file_app_storage(temporary_folder()), manifest, now: () => now,
      fetcher: (async () => new Response("Bad credentials", { status: 401 })) as typeof fetch,
    });
    await expect(failing.installation_on("someone/config")).rejects.toThrow("GitHub answered 401 to GET /repos/someone/config/installation: Bad credentials");
  });

  it("is not connected, saying why, when its key cannot be read or GitHub refuses it", async () => {
    const folder = temporary_folder();
    const unreadable = new GithubApp({ environment: { app_id: "1", key_file: join(folder, "missing.pem") }, storage: file_app_storage(folder), manifest });
    expect(await unreadable.view()).toMatchObject({ connected: false, source: "environment", error: expect.stringContaining("missing.pem cannot be read: ENOENT") });

    writeFileSync(join(folder, "bad.pem"), "not a key");
    const bad = new GithubApp({ environment: { app_id: "1", key_file: join(folder, "bad.pem") }, storage: file_app_storage(folder), manifest });
    expect(await bad.view()).toMatchObject({ connected: false, error: expect.stringContaining("private key cannot sign") });

    const { app } = environment_app({});
    expect(await app.view()).toMatchObject({ connected: false, source: "environment", error: "GitHub answered 404 to GET /app: Not Found" });
  });

  it("can neither be made again nor disconnected from the page, naming how the environment names it", () => {
    const { app } = environment_app({});
    expect(() => app.start_manifest("https://tasks.example", null)).toThrow(/X_TASKS_GITHUB_APP_ID/);
    expect(() => app.disconnect()).toThrow(/remove X_TASKS_GITHUB_APP_ID/);
    const unnamed = environment_app({}, { now }, { environment_name: undefined });
    expect(() => unnamed.app.disconnect()).toThrow(GithubAppError);
    expect(() => unnamed.app.disconnect()).toThrow(/remove its environment/);
  });
});

// ── An App made on the page ──────────────────────────────────────────────────

describe("an App made on the page", () => {
  const conversion = { id: 7654321, slug: "x-tasks-main", html_url: "https://github.com/apps/x-tasks-main", pem, webhook_secret: null, client_secret: "unused" };

  function page_app(answers: Record<string, unknown> = {}) {
    const folder = temporary_folder();
    const github = fake_github({ "POST /app-manifests/the-code/conversions": conversion, ...answers });
    const clock = { now };
    const app = new GithubApp({ environment: null, storage: file_app_storage(folder), manifest, fetcher: github.fetcher, now: () => clock.now });
    return { app, folder, clock, github };
  }

  it("is none until made", async () => {
    const { app } = page_app();
    expect(app.connected()).toBe(false);
    expect(await app.view()).toEqual({ connected: false, source: null, app: null, installations: [], public_read: null, error: null });
    expect(() => app.jwt()).toThrow("No GitHub App is connected");
  });

  it("keeps the id and key GitHub hands back, readable only by the server, and goes on to install it", async () => {
    const { app, folder, github } = page_app();
    const { action, manifest: posted } = app.start_manifest("https://tasks.example", "my-org");
    const state = new URL(action).searchParams.get("state")!;
    expect(action.startsWith("https://github.com/organizations/my-org/settings/apps/new?state=")).toBe(true);
    expect(JSON.parse(posted).redirect_url).toBe("https://tasks.example/api/github/app/created");

    expect(await app.finish_manifest("the-code", state)).toBe("https://github.com/apps/x-tasks-main/installations/new");
    // The conversion is asked for with no token.
    expect(github.calls.at(-1)).toMatchObject({ method: "POST", authorization: null });

    expect(readFileSync(join(folder, "github-app.pem"), "utf8")).toBe(pem);
    expect(statSync(join(folder, "github-app.pem")).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(folder, "github-app.json"), "utf8"))).toEqual({ id: 7654321, slug: "x-tasks-main", html_url: conversion.html_url });
    expect(app.connected()).toBe(true);
    expect(app.credentials()).toEqual({ app_id: "7654321", private_key: pem, source: "page" });
    // A state is taken once.
    await expect(app.finish_manifest("the-code", state)).rejects.toThrow(/not asked for from this server/);
  });

  it("refuses a state it never handed out, one over an hour old, a bad code and an address GitHub cannot send the browser back to", async () => {
    const { app, clock } = page_app();
    await expect(app.finish_manifest("the-code", "made-up")).rejects.toThrow(/not asked for/);
    const old = new URL(app.start_manifest("https://tasks.example", null).action).searchParams.get("state")!;
    const fresh = new URL(app.start_manifest("https://tasks.example", null).action).searchParams.get("state")!;
    clock.now = now + 3600;
    await expect(app.finish_manifest("the-code", old)).rejects.toThrow(/over an hour old/);
    // Starting again sweeps out states over an hour old.
    app.start_manifest("https://tasks.example", null);
    clock.now = now;
    await expect(app.finish_manifest("bad code!", fresh)).rejects.toThrow(/not asked for/);
    const another = new URL(app.start_manifest("https://tasks.example", null).action).searchParams.get("state")!;
    await expect(app.finish_manifest("bad code!", another)).rejects.toThrow(/no usable code/);
    expect(() => app.start_manifest("http://tasks.example", null)).toThrow(/https address/);
  });

  it("forgets the App when disconnected", async () => {
    const { app, folder } = page_app();
    const state = new URL(app.start_manifest("https://tasks.example", null).action).searchParams.get("state")!;
    await app.finish_manifest("the-code", state);

    app.disconnect();

    expect(existsSync(join(folder, "github-app.pem"))).toBe(false);
    expect(existsSync(join(folder, "github-app.json"))).toBe(false);
    expect(app.credentials()).toBeNull();
  });

  it("is kept wherever the app's storage keeps it", async () => {
    let kept: { id: number; slug: string; html_url: string; pem: string } | null = null;
    const github = fake_github({ "POST /app-manifests/the-code/conversions": conversion, "GET /app/installations?per_page=100": [] });
    const app = new GithubApp({
      environment: null, manifest, fetcher: github.fetcher, now: () => now,
      storage: { read: () => kept, read_key: () => kept!.pem, write: (app) => void (kept = app), remove: () => void (kept = null) },
    });
    await app.finish_manifest("the-code", new URL(app.start_manifest("https://tasks.example", null).action).searchParams.get("state")!);
    expect(kept).toEqual({ id: 7654321, slug: "x-tasks-main", html_url: conversion.html_url, pem });
    expect(await app.installations()).toEqual([]);
    app.disconnect();
    expect(kept).toBeNull();
  });

  it("keeps its files under the names the app gives", () => {
    const folder = temporary_folder();
    const storage = file_app_storage(folder, { app: "app.json", key: "app.key" });
    storage.write({ id: 1, slug: "s", html_url: "h", pem });
    expect(existsSync(join(folder, "app.key"))).toBe(true);
    expect(storage.read()).toEqual({ id: 1, slug: "s", html_url: "h" });
    storage.remove();
    expect(storage.read()).toBeNull();
    expect(() => storage.read_key()).toThrow(/cannot be read: ENOENT/);
  });
});
