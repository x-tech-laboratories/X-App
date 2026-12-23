// Signing in to an app's one owner: the owner's password (with a second factor when they have one), a single sign-on
// provider or a trusted proxy's header naming the owner opens a session kept in the database, a device or program sends
// a token instead, and every API call is checked against what it needs, judged by the path as the router reads it and
// the route it matched. Whoever is signed in is the owner and may do everything; a read-only or scoped token, and a
// token at all for what only the owner at the page may do, are kept to less. Given `prefs`, the owner also keeps
// preferences on the server.
//
// "Keep me signed in" unticked gives a cookie that ends with the browser; ticked, one that lasts until the session is
// revoked. Both lifetimes can be bounded. An app can require a second factor, and until the owner sets one up they only
// read.

// ── Imports ──────────────────────────────────────────────────────────────────

import fastify_cookie, { type CookieSerializeOptions } from "@fastify/cookie";
import fastify_rate_limit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { PageOnlyCalls } from "../api_spec.ts";
import { register_account_pref_routes, type AccountPrefsOptions } from "./account_prefs.ts";
import { AccountError, type AccountStore, type TokenKind, type TokenScopeInfo } from "./account_store.ts";
import { AttemptLimit, default_address_tries_allowed, default_address_try_window_seconds, too_many_tries_text } from "./attempt_limit.ts";
import type { DeclaredToken } from "./declared_tokens.ts";
import type { MediaLinks } from "./media_links.ts";
import { default_token_template, type TokenAccess, type TokenAccessChange } from "./token_access.ts";
import { is_permission_template, type Grant } from "../permissions.ts";
import type { OidcClient } from "./oidc.ts";
import { is_under, path_of, route_of } from "./request_path.ts";
import { register_sign_in_guard } from "./sign_in.ts";

export { is_user_or_device } from "./viewers.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// Who a request came from: the owner at the page, through the proxy, or a token of theirs or the config's.
export interface Viewer {
  via: "session" | "token" | "proxy";
  // A read-only token can only make GET requests.
  read_only: boolean;
  // The session or token the request came with, or null through the proxy or a declared token.
  credential_id: number | null;
  // The config's token the request came with, with its name and the items it is limited to.
  declared?: DeclaredToken;
  // The scope of the token the request came with: read-only, plus the scope's calls.
  scope?: TokenScopeInfo;
  // What made the token the request came with: the device sign-in, or the account page or config for a program.
  token_kind?: TokenKind;
  // Whether the app requires a second factor the owner has not set up, so they may only read and set one up.
  second_factor_missing?: boolean;
  // A token's name in the daemon's list, and the grants it holds there now, as server/token_access gives them.
  holder?: string;
  grants?: Grant[];
}

// What a request asks of a token: the grants it needs, and the words naming what was asked, such as "add_note".
export interface TokenNeed {
  needs: Grant[];
  asked: string;
}

declare module "fastify" {
  interface FastifyRequest {
    viewer: Viewer | null;
  }
}

// What a request needs: nothing, or signing in.
export type Need = "open" | "any";

export interface ProxySignIn {
  // The header a trusted reverse proxy sets to the name of whoever it signed in, which must be the owner's.
  header: string;
  // The addresses that proxy connects from; the header is ignored from anywhere else.
  trusted: Set<string>;
}

export interface AccountSignInOptions {
  accounts: AccountStore;
  // The session cookie's name, such as "x_backups_session".
  cookie_name: string;
  // Where the account routes live and the paths that need signing in; "/api" unless set.
  api_prefix?: string;
  // Paths reached without signing in, such as a health check, an agent socket or a webhook.
  open_paths?: Iterable<string>;
  // Path beginnings reached without signing in, such as "/api/push/" for routes that check their own credentials.
  open_prefixes?: Iterable<string>;
  // Paths outside the API that still need signing in, such as /metrics; `needed` decides what they need.
  guarded_paths?: Iterable<string>;
  // Paths a read-only token may send any method to, as the route itself keeps such a token to reading, such as /api/mcp.
  read_only_paths?: Iterable<string>;
  // What each app route needs, from the routed path and the matched route's pattern or null; anyone signed in unless set.
  needed?: (method: string, path: string, route: string | null) => Need;
  // The call a request makes, such as "add_item" for POST /api/call/add_item, or null for a route that is no call;
  // `calls_under` reads it from a call table's path. A read-only or scoped token is let through to a call that only
  // reads, and a scoped token to its scope's calls; none is named unless set, so such tokens only GET.
  call_of?: (method: string, path: string) => string | null;
  // Whether a named call only reads; none unless set.
  is_read_only?: (call: string) => boolean;
  // The calls only the owner at the page may make, from `api_spec`'s `page_only_calls`: with `call_of`, any token,
  // a device's included, is refused them, by their marks before the body is read and by the app's rule once it is.
  page_only?: PageOnlyCalls | null;
  oidc?: OidcClient | null;
  // Whether the owner's password signs in; false leaves single sign-on and the trusted proxy as the only ways in.
  password_sign_in?: boolean;
  proxy?: ProxySignIn | null;
  // How long a session lasts with "Keep me signed in" unticked; null, the default, ends it when the browser closes.
  session_seconds?: number | null;
  // How long it lasts with the box ticked; null, the default, keeps it until it is revoked or the cookie is cleared.
  remembered_seconds?: number | null;
  // How many password tries one address gets in the window before it waits; 5 in "5 minutes" unless set.
  tries_allowed?: number;
  try_window?: string;
  // How many sign-ins and bearer tokens one address may have failing or running in the window; 20 in 300 seconds unless set.
  address_tries_allowed?: number;
  address_try_window_seconds?: number;
  // Whether the owner must set up a second factor before making changes; false, the default, leaves it to them.
  second_factor_required?: boolean;
  // The preferences the owner may keep at <api>/account/prefs/<key>; none unless set.
  prefs?: AccountPrefsOptions | null;
  // Links to media paths that carry their own sign-in, made at POST <api>/media_link for anyone signed in and let in
  // read-only on a GET of their path (server/media_links); none unless set.
  media_links?: MediaLinks | null;
  // Each token's grants, checked against what every request needs; without it a token keeps the read-only and scope rules.
  token_access?: TokenAccess | null;
  // What a request needs of a token, from the path as the router reads it and the matched route; null when nothing.
  token_needs?: (request: FastifyRequest, path: string, route: string | null) => TokenNeed | null;
}

// What a request needs of a token when the app says nothing: reading needs Data at View and anything else Data at Use.
export function default_token_need(request: FastifyRequest, path: string): TokenNeed {
  const reads = request.method === "GET" || request.method === "HEAD";
  return { needs: [{ domain: "data", level: reads ? "view" : "use" }], asked: `${request.method} ${path}` };
}

// ── Settings ─────────────────────────────────────────────────────────────────

// Browsers keep a cookie at most about this long, so a remembered one is renewed each time the page starts.
const longest_cookie_seconds = 400 * 24 * 60 * 60;

const sign_in_first = "Sign in first.";

// The call named by the path's last segment under any of the prefixes, as `server/call_table` serves them.
export function calls_under(...prefixes: string[]): (method: string, path: string) => string | null {
  return (_method, path) => {
    for (const prefix of prefixes) {
      const start = prefix.endsWith("/") ? prefix : `${prefix}/`;
      if (path.startsWith(start) && /^[\w-]+$/.test(path.slice(start.length))) return path.slice(start.length);
    }
    return null;
  };
}

// What a read-only or scoped token is told when it goes further than it may.
export function token_refusal(viewer: Pick<Viewer, "scope">, call: string | null): string {
  if (viewer.scope === undefined) return "This token can only read.";
  return `This token is kept to ${viewer.scope.label}${call === null ? "" : `, which does not include ${call}`}.`;
}

// ── Registration ─────────────────────────────────────────────────────────────

export async function register_accounts(app: FastifyInstance, options: AccountSignInOptions): Promise<void> {
  const {
    accounts, cookie_name, oidc = null, password_sign_in = true, proxy = null, needed = () => "any" as const, call_of = () => null, is_read_only = () => false,
    session_seconds = null, remembered_seconds = null, tries_allowed = 5, try_window = "5 minutes", second_factor_required = false, page_only = null, prefs = null,
    address_tries_allowed = default_address_tries_allowed, address_try_window_seconds = default_address_try_window_seconds,
    token_access = null, token_needs = default_token_need,
  } = options;
  const address_tries = new AttemptLimit({ tries_allowed: address_tries_allowed, window_seconds: address_try_window_seconds });
  const prefix = options.api_prefix ?? "/api";
  const oidc_cookie_name = `${cookie_name}_oidc`;
  const routes = {
    info: `${prefix}/auth/info`, login: `${prefix}/login`, logout: `${prefix}/logout`, me: `${prefix}/me`,
    device_start: `${prefix}/login/device/start`, device_poll: `${prefix}/login/device/poll`, device_pending: `${prefix}/login/device/pending`, device_approve: `${prefix}/login/device/approve`,
    oidc_start: `${prefix}/auth/oidc/start`, oidc_callback: `${prefix}/auth/oidc/callback`,
    account: `${prefix}/account`, prefs: `${prefix}/account/prefs`,
  };
  const open_prefixes = [...(options.open_prefixes ?? [])];
  const guarded_paths = new Set(options.guarded_paths ?? []);
  const read_only_paths = new Set(options.read_only_paths ?? []);
  const open_paths = new Set([routes.info, routes.login, routes.oidc_start, routes.oidc_callback, routes.device_start, routes.device_poll, ...(options.open_paths ?? [])]);
  // Whether the app requires a second factor the owner has not set up.
  const lacks_second_factor = () => second_factor_required && !accounts.owner().totp_enabled;
  // What the owner may still do then besides reading: sign out, and set up the second factor or a new password.
  const setup_paths = new Set([routes.logout, `${routes.account}/totp/start`, `${routes.account}/totp/confirm`, `${routes.account}/password`]);

  await app.register(fastify_cookie);
  await app.register(fastify_rate_limit, {
    global: false,
    errorResponseBuilder: () => Object.assign(new Error(too_many_tries_text), { statusCode: 429 }),
  });

  app.decorateRequest("viewer", null);

  // ── Who is asking ────────────────────────────────────────────────────────

  const session_cookie = (request: FastifyRequest, remember: boolean): CookieSerializeOptions => ({
    path: "/", httpOnly: true, sameSite: "strict", secure: is_secure(request),
    ...(remember ? { maxAge: remembered_seconds ?? longest_cookie_seconds } : {}),
  });

  // A GET of a media path with a link made for it, as the owner, reading only.
  const media_links = options.media_links ?? null;
  // Making a link only lets its path be read, so a token that only reads may make one.
  if (media_links !== null) read_only_paths.add(`${prefix}/media_link`);
  const media_viewer = (request: FastifyRequest): Viewer | null => {
    if (media_links === null || (request.method !== "GET" && request.method !== "HEAD")) return null;
    const query = request.url.indexOf("?");
    const link = query < 0 ? null : new URLSearchParams(request.url.slice(query + 1)).get("link");
    return link !== null && media_links.check(path_of(request), link) ? { via: "token", read_only: true, credential_id: null } : null;
  };

  // Whether single sign-on or the proxy named the owner, as the accounts file names them.
  const is_owner = (identity: string) => accounts.identity !== null && identity.trim().toLowerCase() === accounts.identity;

  const identify = (request: FastifyRequest): Viewer | null => {
    const secret = request.cookies[cookie_name];
    if (secret) {
      const session = accounts.session(secret);
      if (session !== null) return { via: "session", read_only: false, credential_id: session.id, ...(lacks_second_factor() ? { second_factor_missing: true } : {}) };
    }
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1]?.trim();
    if (bearer !== undefined) {
      const token = accounts.check_token(bearer);
      if (token !== null) {
        const scope = accounts.token_scope(token.scope);
        const viewer: Viewer = { via: "token", read_only: token.read_only, credential_id: token.id, token_kind: token.kind, ...(scope === null ? {} : { scope }) };
        if (token_access === null) return viewer;
        const grants = token_access.grants_of(token);
        return { ...viewer, read_only: !token_access.writes(grants), holder: token.holder, grants };
      }
      const declared = accounts.check_declared_token(bearer);
      if (declared !== null && declared.signs_in) {
        const viewer: Viewer = { via: "token", read_only: declared.read_only, credential_id: null, declared, token_kind: "program" };
        if (token_access === null) return viewer;
        const grants = token_access.declared_grants(declared);
        return { ...viewer, read_only: !token_access.writes(grants), holder: `config:${declared.name}`, grants };
      }
    }
    const media = media_viewer(request);
    if (media !== null) return media;
    if (proxy !== null && proxy.trusted.has(request.ip)) {
      const header = request.headers[proxy.header.toLowerCase()];
      if (typeof header === "string" && is_owner(header)) return { via: "proxy", read_only: false, credential_id: null };
    }
    return null;
  };

  // What a request needs, with the account routes' own needs first.
  const need_of = (request: FastifyRequest, path: string): Need => {
    const route = route_of(request);
    if (open_paths.has(path) || open_prefixes.some((open_prefix) => path.startsWith(open_prefix))) return "open";
    if (!is_under(request, path, `${prefix}/`)) return guarded_paths.has(path) ? needed(request.method, path, route) : "open";
    if (path === routes.me || path === routes.logout || is_under(request, path, `${routes.account}/`)) return "any";
    return needed(request.method, path, route);
  };

  // Added before the guard, so the guard and the routes both see who is asking.
  app.addHook("onRequest", async (request) => {
    request.viewer = identify(request);
  });

  // Every API call needs a viewer; the page loads without one and signs in itself.
  register_sign_in_guard(app, {
    is_signed_in: (request) => request.viewer !== null, api_prefix: `${prefix}/`, login_path: null, refusal: "json", refusal_text: sign_in_first, open_paths, open_prefixes, address_tries,
  });

  app.addHook("onRequest", async (request, reply) => {
    const path = path_of(request);
    const need = need_of(request, path);
    const viewer = request.viewer;
    if (need === "open") return;
    // The guard answers for the API; a guarded path outside it is turned away here.
    if (viewer === null) return is_under(request, path, `${prefix}/`) ? undefined : reply.code(401).send({ error: sign_in_first });
    // A token cannot manage the owner's account or tokens, so a lost device cannot lock its owner out, though it may reach the preferences.
    const is_pref = prefs !== null && route_of(request) === `${routes.prefs}/:key` && path.startsWith(`${routes.prefs}/`);
    if (viewer.via === "token" && is_under(request, path, `${routes.account}/`) && !is_pref) {
      return reply.code(403).send({ error: "A token cannot manage the account; sign in on the page." });
    }
    if (page_only !== null && viewer.via === "token") {
      const call = call_of(request.method, path);
      if (call !== null && page_only.is_page_only(call)) return reply.code(403).send({ error: page_only.refusal });
    }
    if (viewer.second_factor_missing && request.method !== "GET" && !setup_paths.has(path)) {
      return reply.code(403).send({ error: "Set up a second factor on your account page before making changes." });
    }
    // A token with grants is checked against what the request needs; a media link keeps to reading its one path.
    if (token_access !== null && viewer.holder !== undefined) {
      if (path === routes.logout || path === routes.me) return;
      const need = token_needs(request, path, route_of(request));
      const refused = need === null ? null : token_access.refusal(viewer.holder, viewer.grants ?? [], need.needs, need.asked);
      if (refused !== null) return reply.code(403).send({ error: refused });
      return;
    }
    if (viewer.read_only && request.method !== "GET" && path !== routes.logout && !read_only_paths.has(path)) {
      const call = call_of(request.method, path);
      const allowed = call !== null && (is_read_only(call) || viewer.scope?.calls.includes(call) === true);
      if (!allowed) return reply.code(403).send({ error: token_refusal(viewer, call) });
    }
  });

  // A call the app's rule keeps to the page for some arguments is checked once they are read.
  if (page_only !== null) {
    app.addHook("preHandler", async (request, reply) => {
      if (request.viewer?.via !== "token") return;
      const call = call_of(request.method, path_of(request));
      if (call !== null && page_only.is_page_only_request(call, request.body)) return reply.code(403).send({ error: page_only.refusal });
    });
  }

  // The routes sit in a scope of their own, so their refusals answer in their own words without changing the app's error handler.
  await app.register(async (scope) => {
    scope.setErrorHandler((error, _request, reply) => {
      const retry_after_seconds = (error as { retry_after_seconds?: number | null }).retry_after_seconds;
      if (typeof retry_after_seconds === "number") void reply.header("retry-after", String(retry_after_seconds));
      if (error instanceof AccountError) return reply.code(error.status).send({ error: error.message });
      // A refusal such as too many tries or busy password slots answers in its own words too.
      const status = (error as { statusCode?: number }).statusCode;
      if (status !== undefined && status >= 400 && status < 500) return reply.code(status).send({ error: (error as Error).message });
      return reply.send(error);
    });

    // ── Signing in ───────────────────────────────────────────────────────────

    const start_session = (request: FastifyRequest, reply: FastifyReply, remember: boolean) => {
      const lifetime = remember ? remembered_seconds : session_seconds;
      const { secret } = accounts.open_session({ remember, label: device_label(request.headers["user-agent"]), lifetime_in_seconds: lifetime });
      reply.setCookie(cookie_name, secret, session_cookie(request, remember));
    };

    scope.get(routes.info, async () => ({
      app_name: accounts.app_name, password: password_sign_in, oidc: oidc === null ? null : { label: oidc.settings.label, start: routes.oidc_start },
    }));

    // Tries count per address, both here and while they run or once they fail in the limit shared with bearer tokens.
    scope.post<{ Body: { password?: unknown; code?: unknown; remember?: unknown; device?: unknown } }>(routes.login, {
      config: { rateLimit: { max: tries_allowed, timeWindow: try_window, hook: "preHandler", keyGenerator: (request) => request.ip } },
    }, async (request, reply) => {
      if (!password_sign_in) {
        return reply.code(403).send({ error: oidc === null ? "Signing in with a password is off." : `Signing in with a password is off; sign in with ${oidc.settings.label}.` });
      }
      const address_wait = address_tries.take(request.ip);
      if (address_wait > 0) return reply.code(429).header("retry-after", String(address_wait)).send({ error: too_many_tries_text });
      const body = request.body ?? {};
      const code = typeof body.code === "string" ? body.code : undefined;
      const { owner, needs_code, retry_after_seconds } = typeof body.password === "string"
        ? await accounts.authenticate_async(body.password, code)
        : { owner: null, needs_code: false, retry_after_seconds: undefined };
      if (owner === null && !needs_code) return reply.code(401).send({ error: "Wrong password." });
      // The password was right, so this try does not count against the address, and the store's own limit counts the codes.
      address_tries.give_back(request.ip);
      if (retry_after_seconds !== undefined) {
        return reply.code(429).header("retry-after", String(retry_after_seconds)).send({ error: too_many_tries_text, code_needed: true });
      }
      if (owner === null) return reply.code(401).send({ error: code ? "That code does not match." : "Enter the code from your authenticator app.", code_needed: true });
      // A device, such as the phone app connecting to this daemon, gets a token of its own in place of a cookie.
      if (typeof body.device === "string" && body.device.trim() !== "") {
        if (lacks_second_factor()) return reply.code(403).send({ error: "Set up a second factor on the page before signing in a device." });
        return reply.code(201).send(accounts.create_token({ name: body.device, read_only: false, kind: "device" }));
      }
      start_session(request, reply, body.remember === true);
      return reply.code(204).send();
    });

    // Ends this session, or revokes the token the request came with.
    scope.post(routes.logout, async (request, reply) => {
      const viewer = request.viewer!;
      if (viewer.declared) throw new AccountError("A token from the config cannot be revoked here; remove it from the config.", 403);
      if (viewer.via === "session") accounts.close_session(viewer.credential_id!);
      if (viewer.via === "token" && viewer.credential_id !== null) {
        const holder = accounts.delete_token(viewer.credential_id);
        token_access?.forget(holder);
      }
      reply.clearCookie(cookie_name, { path: "/" });
      return reply.code(204).send();
    });

    // A link to one media path for an element that cannot send the sign-in, such as <audio>.
    if (media_links !== null) {
      scope.post(`${prefix}/media_link`, async (request, reply) => {
        const body: unknown = request.body;
        const path = Array.isArray(body) ? body[0] : (body as { path?: unknown } | null)?.path;
        if (typeof path !== "string" || !media_links.allows(path)) return reply.code(400).send({ error: `A media link is made for a path under ${media_links.prefixes.join(" or ")}.` });
        return { link: `${path}?link=${media_links.sign(path)}` };
      });
    }

    // How the owner is signed in; the page asks when it starts, which also renews a remembered cookie.
    scope.get(routes.me, async (request, reply) => {
      const viewer = request.viewer!;
      if (viewer.declared) return { via: viewer.via, read_only: viewer.read_only, totp_enabled: false, source: "config", has_password: false };
      const owner = accounts.owner();
      const secret = request.cookies[cookie_name];
      const session = viewer.via === "session" && secret ? accounts.session(secret) : null;
      if (session?.remember && secret) reply.setCookie(cookie_name, secret, session_cookie(request, true));
      return {
        via: viewer.via, read_only: viewer.read_only, totp_enabled: owner.totp_enabled, source: owner.source, has_password: owner.has_password,
        scope: viewer.scope?.id ?? null, second_factor_needed: viewer.second_factor_missing === true, longest_token_days: accounts.longest_token_days,
      };
    });

    // ── Signing a device in from the browser ─────────────────────────────────

    // A device asks to be signed in and shows a code; the owner signs in on this server's page in a browser, sees the same
    // code with the device's name, and approves it there, so the device never sees the password and single sign-on and
    // the second factor apply. The device then collects a token of its own, once, by the secret only it holds.
    const pending_devices = new Map<string, PendingDevice>();
    const forget_expired = () => {
      for (const [poll, pending] of pending_devices) if (pending.expires_at < Date.now()) pending_devices.delete(poll);
    };
    const pending_by_code = (code: unknown): PendingDevice | null => {
      forget_expired();
      const wanted = typeof code === "string" ? normalise_device_code(code) : "";
      return [...pending_devices.values()].find((pending) => pending.code === wanted) ?? null;
    };

    scope.post<{ Body: { device?: unknown } }>(routes.device_start, {
      config: { rateLimit: { max: tries_allowed, timeWindow: try_window } },
    }, async (request, reply) => {
      const device = typeof request.body?.device === "string" ? request.body.device.trim().slice(0, 120) : "";
      if (device === "") return reply.code(400).send({ error: "Name the device that is signing in." });
      forget_expired();
      if (pending_devices.size >= most_pending_devices) return reply.code(429).send({ error: too_many_tries_text });
      const pending: PendingDevice = { poll: random_text(32), code: make_device_code(), device, expires_at: Date.now() + device_sign_in_ms, token: null };
      pending_devices.set(pending.poll, pending);
      return reply.code(201).send({ poll: pending.poll, code: pending.code, link: `/#/link-device?code=${pending.code}`, expires_at: new Date(pending.expires_at).toISOString() });
    });

    scope.post<{ Body: { poll?: unknown } }>(routes.device_poll, async (request, reply) => {
      forget_expired();
      const pending = typeof request.body?.poll === "string" ? pending_devices.get(request.body.poll) : undefined;
      if (!pending) return reply.code(404).send({ error: "That sign-in ran out or was finished already; start again." });
      if (pending.token === null) return reply.code(202).send({ waiting: true });
      pending_devices.delete(pending.poll);
      return reply.code(200).send({ token: pending.token });
    });

    // Only the owner at the page approves, never a token, so a token cannot sign further devices in.
    const approver = (request: FastifyRequest): void => {
      const viewer = request.viewer!;
      if (viewer.via !== "session" && viewer.via !== "proxy") throw new AccountError("Approve a device on the page, signed in.", 403);
      if (lacks_second_factor()) throw new AccountError("Set up a second factor on the page before signing in a device.", 403);
    };

    scope.get<{ Querystring: { code?: string } }>(routes.device_pending, async (request, reply) => {
      approver(request);
      const pending = pending_by_code(request.query.code);
      if (!pending || pending.token !== null) return reply.code(404).send({ error: "No device is waiting with that code; it may have run out." });
      return { device: pending.device, code: pending.code, expires_at: new Date(pending.expires_at).toISOString() };
    });

    scope.post<{ Body: { code?: unknown } }>(routes.device_approve, async (request, reply) => {
      approver(request);
      const pending = pending_by_code(request.body?.code);
      if (!pending || pending.token !== null) return reply.code(404).send({ error: "No device is waiting with that code; it may have run out." });
      pending.token = accounts.create_token({ name: pending.device, read_only: false, kind: "device" }).token;
      return { device: pending.device };
    });

    // ── Single sign-on ───────────────────────────────────────────────────────

    if (oidc !== null) {
      // The state goes back in a cookie too, so only the browser that started a sign-in can finish it.
      const oidc_cookie: CookieSerializeOptions = { path: "/", httpOnly: true, sameSite: "lax", secure: "auto", maxAge: 600 };

      scope.get<{ Querystring: { remember?: string } }>(routes.oidc_start, async (request, reply) => {
        const url = await oidc.start();
        const state = new URL(url).searchParams.get("state")!;
        reply.setCookie(oidc_cookie_name, `${request.query.remember === "1" ? "1" : "0"}.${state}`, oidc_cookie);
        return reply.redirect(url);
      });

      scope.get<{ Querystring: { state?: string; code?: string; error?: string; error_description?: string } }>(routes.oidc_callback, async (request, reply) => {
        const fail = (message: string) => reply.redirect(`/#/?sign_in_error=${encodeURIComponent(message)}`);
        const { state = "", code = "", error, error_description } = request.query;
        const [remember, started_state] = (request.cookies[oidc_cookie_name] ?? "").split(".", 2);
        if (error) return fail(`The provider refused the sign-in: ${error_description ?? error}`);
        if (!state || state !== started_state) return fail("That sign-in was started in another browser; start again.");
        try {
          const name = (await oidc.finish(state, code)).toLowerCase();
          if (!is_owner(name)) return fail(`'${name}' is not the owner of this ${accounts.app_name}; the accounts file names who is.`);
          reply.clearCookie(oidc_cookie_name, oidc_cookie);
          start_session(request, reply, remember === "1");
          return reply.redirect("/");
        } catch (problem) {
          return fail((problem as Error).message);
        }
      });
    }

    // ── The owner's account ──────────────────────────────────────────────────

    scope.put<{ Body: { current?: unknown; next?: unknown } }>(`${routes.account}/password`, async (request) => {
      const viewer = request.viewer!;
      await accounts.change_password_async(request.body?.current, request.body?.next);
      accounts.close_sessions(viewer.via === "session" ? viewer.credential_id : null);
      return { ok: true };
    });

    scope.post(`${routes.account}/totp/start`, async () => accounts.start_totp());

    scope.post<{ Body: { code?: unknown } }>(`${routes.account}/totp/confirm`, async (request) =>
      ({ recovery_codes: accounts.confirm_totp(request.body?.code) }));

    scope.post<{ Body: { code?: unknown } }>(`${routes.account}/totp/disable`, async (request) => {
      accounts.disable_totp(request.body?.code);
      return { ok: true };
    });

    scope.get(`${routes.account}/sessions`, async (request) => {
      const viewer = request.viewer!;
      return accounts.sessions().map((session) => ({ ...session, current: viewer.via === "session" && session.id === viewer.credential_id }));
    });

    scope.delete<{ Params: { id: string } }>(`${routes.account}/sessions/:id`, async (request, reply) => {
      accounts.close_session(Number(request.params.id));
      return reply.code(204).send();
    });

    // Signs out everywhere else.
    scope.delete(`${routes.account}/sessions`, async (request, reply) => {
      const viewer = request.viewer!;
      accounts.close_sessions(viewer.via === "session" ? viewer.credential_id : null);
      return reply.code(204).send();
    });

    // Each token with what it may do, when the daemon keeps grants.
    scope.get(`${routes.account}/tokens`, async () => accounts.tokens().map((token) => (token_access === null ? token : { ...token, access: token_access.view(token) })));

    scope.get(`${routes.account}/token_scopes`, async () => accounts.token_scopes);

    // A template or grants choose what the token may do, View only unless chosen; the old read_only and scope still say.
    scope.post<{ Body: { name?: unknown; read_only?: unknown; scope?: unknown; days?: unknown; template?: unknown; grants?: unknown } }>(`${routes.account}/tokens`, async (request, reply) => {
      const body = request.body ?? {};
      const change = token_access === null ? null : access_change(body, token_access);
      const old_form = body.read_only !== undefined || body.scope !== undefined;
      const chosen: TokenAccessChange | null = change ?? (old_form || token_access === null ? null : { template: default_token_template });
      const full = chosen !== null && "template" in chosen && chosen.template === "full_access";
      const made = accounts.create_token({ name: body.name, read_only: chosen === null ? body.read_only : !full, scope: chosen === null ? body.scope : undefined, days: body.days });
      if (token_access !== null && chosen !== null) token_access.change({ holder: made.holder, read_only: !full, scope: null }, chosen);
      // A token asked for in the old form takes what that form gave, now, so a later restore cannot raise it.
      else if (token_access !== null) {
        const token = accounts.token(made.id);
        if (token !== null) token_access.adopt(token);
      }
      return reply.code(201).send(made);
    });

    // Changes what one token may do: { template }, { grant: "data:use" } or { remove: "data" }.
    scope.put<{ Params: { id: string }; Body: { template?: unknown; grant?: unknown; remove?: unknown; grants?: unknown } }>(`${routes.account}/tokens/:id/access`, async (request) => {
      if (token_access === null) throw new AccountError("This server keeps no grants for tokens.", 404);
      const token = accounts.token(Number(request.params.id));
      if (token === null) throw new AccountError("No such token.", 404);
      const change = access_change(request.body ?? {}, token_access);
      if (change === null) throw new AccountError("Send a template, a grant, a grant to remove, or grants.");
      return token_access.change(token, change);
    });

    scope.delete<{ Params: { id: string } }>(`${routes.account}/tokens/:id`, async (request, reply) => {
      const holder = accounts.delete_token(Number(request.params.id));
      token_access?.forget(holder);
      return reply.code(204).send();
    });

    if (prefs !== null) register_account_pref_routes(scope, accounts, prefs, routes.prefs);
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// The change a body asks for to what a token may do, or null when it asks none; a wrong one is refused in words.
function access_change(body: { template?: unknown; grant?: unknown; remove?: unknown; grants?: unknown }, access: TokenAccess): TokenAccessChange | null {
  try {
    if (body.template !== undefined) {
      if (!is_permission_template(body.template)) throw new Error(`${JSON.stringify(body.template)} is not a template; use view_only, execute_only, standard or full_access.`);
      return { template: body.template };
    }
    if (body.grants !== undefined) return { grants: (Array.isArray(body.grants) ? body.grants : [body.grants]).map((text) => access.read(text)) };
    if (body.grant !== undefined) return { grant: access.read(body.grant) };
    if (body.remove !== undefined) {
      const text = String(body.remove).trim();
      const { domain, scope } = access.read(text.includes(":") ? text : `${text}:none`);
      return { remove: scope === undefined ? { domain } : { domain, scope } };
    }
  } catch (error) {
    throw new AccountError((error as Error).message);
  }
  return null;
}

// ── Device sign-in ───────────────────────────────────────────────────────────

interface PendingDevice {
  // The secret the device collects its token with.
  poll: string;
  // What the device and the page both show, such as "K7QM-4XPD".
  code: string;
  device: string;
  expires_at: number;
  token: string | null;
}

const device_sign_in_ms = 10 * 60_000;
const most_pending_devices = 100;
// Letters and digits that are not mistaken for each other.
const code_letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function random_text(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}

function make_device_code(): string {
  const picked = [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => code_letters[byte % code_letters.length]).join("");
  return `${picked.slice(0, 4)}-${picked.slice(4)}`;
}

// A code as typed or carried in a link, such as "k7qm 4xpd", in the form the server made it.
export function normalise_device_code(typed: string): string {
  const letters = typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return letters.length === 8 ? `${letters.slice(0, 4)}-${letters.slice(4)}` : "";
}

// A proxy that ends TLS says so in a header, and the cookie is then kept to secure connections.
function is_secure(request: FastifyRequest): boolean {
  return request.headers["x-forwarded-proto"] === "https" || "encrypted" in request.raw.socket;
}

// The browser and system a user agent names, such as "Firefox on Linux", for the list of sessions.
export function device_label(user_agent: string | undefined): string {
  const agent = user_agent ?? "";
  const browser = [["Electron/", "the desktop app"], ["Edg/", "Edge"], ["OPR/", "Opera"], ["Firefox/", "Firefox"], ["Chrome/", "Chrome"], ["Safari/", "Safari"]]
    .find(([marker]) => agent.includes(marker!))?.[1];
  const system = [["Android", "Android"], ["iPhone", "iPhone"], ["iPad", "iPad"], ["Windows", "Windows"], ["Mac OS", "macOS"], ["CrOS", "ChromeOS"], ["Linux", "Linux"]]
    .find(([marker]) => agent.includes(marker!))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "Unknown browser";
}
