// Signing in with the owner's password: its hash comes from the accounts file, the right password opens a session the
// server keeps, and every API path but the open ones needs it. An address gets a few tries before it waits, passwords
// are hashed off the main thread a few at a time, and a restart signs everyone out.

// ── Imports ──────────────────────────────────────────────────────────────────

import { randomBytes } from "node:crypto";

import fastify_cookie from "@fastify/cookie";
import fastify_rate_limit from "@fastify/rate-limit";
import fastify_session from "@fastify/session";
import type { FastifyInstance } from "fastify";

import { too_many_tries_text } from "./attempt_limit.ts";
import { PasswordHashesBusy, shared_password_hashes, type PasswordHashSlots } from "./passwords.ts";
import { register_sign_in_guard } from "./sign_in.ts";

declare module "fastify" {
  interface Session {
    // Whether the session is signed in.
    signed_in?: boolean;
  }
}

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface PasswordSignInOptions {
  // The owner's password hash, such as `load_owner_password(...).hash`.
  password_hash: string;
  // The session cookie's name, such as "x_nix_session".
  cookie_name: string;
  // How long a session lasts; twelve hours unless set.
  lifetime_in_milliseconds?: number;
  // Where the login, logout and me routes live, and the paths that need a session; "/api" unless set.
  api_prefix?: string;
  // Paths reached without signing in, such as a health check, an agent socket or a webhook.
  open_paths?: Iterable<string>;
  // How many tries one address gets in the window before it waits; 5 in "5 minutes" unless set.
  tries_allowed?: number;
  try_window?: string;
  // Where the password hashes run; the process's `shared_password_hashes` unless set.
  password_hashes?: PasswordHashSlots;
}

// ── Settings ─────────────────────────────────────────────────────────────────

const default_lifetime_in_milliseconds = 12 * 60 * 60 * 1000;

// ── Registration ─────────────────────────────────────────────────────────────

// POST <prefix>/login takes { password }, POST <prefix>/logout ends the session, GET <prefix>/me says the owner is in.
export async function register_password_sign_in(app: FastifyInstance, options: PasswordSignInOptions): Promise<void> {
  const prefix = options.api_prefix ?? "/api";
  const login_path = `${prefix}/login`;
  const password_hashes = options.password_hashes ?? shared_password_hashes;

  await app.register(fastify_cookie);
  await app.register(fastify_session, {
    secret: randomBytes(32).toString("hex"),
    cookieName: options.cookie_name,
    saveUninitialized: false,
    cookie: { path: "/", httpOnly: true, sameSite: "strict", secure: "auto", maxAge: options.lifetime_in_milliseconds ?? default_lifetime_in_milliseconds },
  });
  await app.register(fastify_rate_limit, {
    global: false,
    errorResponseBuilder: () => Object.assign(new Error(too_many_tries_text), { statusCode: 429 }),
  });

  // The page loads without a session and signs in itself, so only API calls are turned away.
  register_sign_in_guard(app, {
    is_signed_in: (request) => request.session.signed_in === true,
    api_prefix: `${prefix}/`,
    login_path: null,
    refusal: "json",
    refusal_text: "Sign in first.",
    open_paths: [login_path, ...(options.open_paths ?? [])],
  });

  app.post<{ Body: { password?: unknown } }>(login_path, {
    config: { rateLimit: { max: options.tries_allowed ?? 5, timeWindow: options.try_window ?? "5 minutes" } },
  }, async (request, reply) => {
    const password = request.body?.password;
    let matches = false;
    try {
      matches = typeof password === "string" && await password_hashes.verify(password, options.password_hash);
    } catch (error) {
      if (!(error instanceof PasswordHashesBusy)) throw error;
      return reply.code(429).header("retry-after", String(error.retry_after_seconds)).send({ error: error.message });
    }
    if (!matches) return reply.code(401).send({ error: "Wrong password." });
    // A fresh session id at login, so one handed out before it cannot ride along.
    await request.session.regenerate();
    request.session.signed_in = true;
    return reply.code(204).send();
  });

  app.post(`${prefix}/logout`, async (request, reply) => {
    await request.session.destroy();
    return reply.code(204).send();
  });

  app.get(`${prefix}/me`, async () => ({ logged_in: true }));
}
