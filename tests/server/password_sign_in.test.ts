import fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { hash_password, PasswordHashSlots, verify_password_async, type PasswordHasher } from "../../src/server/passwords.ts";
import { register_password_sign_in } from "../../src/server/password_sign_in.ts";
import { register_error_replies } from "../../src/server/replies.ts";

let app: FastifyInstance;

async function build(options: { tries_allowed?: number; password_hashes?: PasswordHashSlots } = {}): Promise<FastifyInstance> {
  app = fastify();
  register_error_replies(app, { format: "json" });
  await register_password_sign_in(app, {
    password_hash: hash_password("right"), cookie_name: "x_test_session", open_paths: ["/api/health"], ...options,
  });
  app.get("/api/things", async () => ({ things: [] }));
  app.get("/api/health", async () => ({ ok: true }));
  app.get("/", async () => "page");
  return app;
}

function log_in(password: string, remoteAddress = "127.0.0.1") {
  return app.inject({ method: "POST", url: "/api/login", payload: { password }, remoteAddress });
}

function session_cookie(response: Awaited<ReturnType<typeof log_in>>): string {
  return String(response.headers["set-cookie"]).split(";")[0];
}

afterEach(async () => {
  await app?.close();
});

describe("password sign-in", () => {
  it("refuses API calls without a session as JSON, and leaves the page and open paths alone", async () => {
    await build();

    const call = await app.inject({ method: "GET", url: "/api/things" });

    expect(call.statusCode).toBe(401);
    expect(call.json()).toEqual({ error: "Sign in first." });
    expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/" })).statusCode).toBe(200);
  });

  it("opens a session for the owner's password, with no name asked", async () => {
    await build();

    const login = await log_in("right");
    const cookie = session_cookie(login);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });

    expect(login.statusCode).toBe(204);
    expect(me.json()).toEqual({ logged_in: true });
    expect((await app.inject({ method: "GET", url: "/api/things", headers: { cookie } })).statusCode).toBe(200);
  });

  it("refuses a wrong password", async () => {
    await build();

    const wrong = await log_in("wrong");

    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual({ error: "Wrong password." });
  });

  it("ends the session at logout", async () => {
    await build();
    const cookie = session_cookie(await log_in("right"));

    await app.inject({ method: "POST", url: "/api/logout", headers: { cookie } });

    expect((await app.inject({ method: "GET", url: "/api/things", headers: { cookie } })).statusCode).toBe(401);
  });

  it("makes an address wait after too many tries", async () => {
    await build({ tries_allowed: 2 });

    await log_in("wrong");
    await log_in("wrong");
    const third = await log_in("right");

    expect(third.statusCode).toBe(429);
    expect(third.json()).toEqual({ error: "Too many tries; wait a few minutes." });
  });

  it("counts tries per address", async () => {
    await build({ tries_allowed: 3 });

    const statuses = [];
    for (let index = 0; index < 4; index += 1) statuses.push((await log_in("wrong", "10.0.0.1")).statusCode);

    expect(statuses).toEqual([401, 401, 401, 429]);
    expect((await log_in("wrong", "10.0.0.2")).statusCode).toBe(401);
  });

  it("answers 429 with Retry-After when every password slot is taken", async () => {
    const finishers: Array<() => void> = [];
    const hasher: PasswordHasher = {
      hash: async () => "unused",
      verify: async (given, stored) => {
        await new Promise<void>((finish) => finishers.push(finish));
        return verify_password_async(given, stored);
      },
    };
    await build({ password_hashes: new PasswordHashSlots({ at_once: 1, waiting: 0, hasher }) });

    const running = log_in("right");
    while (finishers.length === 0) await new Promise((settle) => setTimeout(settle, 5));
    const refused = await log_in("wrong", "10.0.0.3");
    finishers.shift()!();

    expect(refused.statusCode).toBe(429);
    expect(refused.headers["retry-after"]).toBe("1");
    expect(refused.json()).toEqual({ error: "The server is busy checking passwords; try again in a moment." });
    expect((await running).statusCode).toBe(204);
  });
});
