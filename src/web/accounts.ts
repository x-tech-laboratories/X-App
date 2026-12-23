// The page's side of server/account_sign_in: signing in and out with the owner's password, and the owner's account,
// tokens and preferences. A desktop or phone app gives the server's address and signs in as a device to get a token of its own.

// ── Imports ──────────────────────────────────────────────────────────────────

import { ApiError, create_api, type ApiOptions, type CallOptions } from "./api.ts";
import type { PermissionTemplate, WrittenGrant } from "../permissions.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// How the owner is signed in, as /api/me answers.
export interface Me {
  via: "session" | "token" | "proxy";
  read_only: boolean;
  // The scope of the token asking, by id, or null.
  scope?: string | null;
  totp_enabled: boolean;
  // Where the password comes from: the accounts file, the page, or none for a token from the config.
  source: "declared" | "page" | "config";
  has_password: boolean;
  // Whether the app requires a second factor the owner has not set up, so they may only read until they do.
  second_factor_needed?: boolean;
  // The most days a token may last, or null when tokens may last forever.
  longest_token_days?: number | null;
}

export interface SignInInfo {
  app_name: string;
  // The single sign-on provider's button and where it starts, or null when there is none.
  oidc: { label: string; start: string } | null;
  // False when the password no longer signs in, so the form offers single sign-on alone; an older server leaves it out.
  password?: boolean;
}

export interface AccountSession {
  id: number;
  // Whether "Keep me signed in" was ticked.
  remember: boolean;
  // What signed in, such as "Firefox on Linux".
  label: string;
  created_epoch: number;
  last_seen_epoch: number;
  expires_epoch: number | null;
  // Whether it is the session asking.
  current: boolean;
}

export interface AccountToken {
  id: number;
  name: string;
  // "device" for one the device sign-in made, which may sync what only the owner's own devices may change.
  kind?: "device" | "program";
  read_only: boolean;
  // The app's token scope it is kept to, by id, or null for a full or read-only token.
  scope?: string | null;
  created_epoch: number;
  last_used_epoch: number | null;
  // When it stops working, or null for never.
  expires_epoch?: number | null;
  // What it may do on the daemon it was made on; an older server leaves it out.
  access?: AccountTokenAccess;
}

// A token's template, or null for Custom, and each of its grants, as docs/permissions.md writes them.
export interface AccountTokenAccess {
  template: PermissionTemplate | null;
  grants: WrittenGrant[];
}

// What a new token may do, or a change to an existing one's: a template, every grant, one grant set, or one removed.
export type AccountTokenAccessChange = { template: PermissionTemplate } | { grants: string[] } | { grant: string } | { remove: string };

// A narrower kind of token the app offers: it reads, and may make the calls named.
export interface AccountTokenScope {
  id: string;
  label: string;
  hint: string;
  calls: string[];
}

// One of the owner's preferences: its value and when it changed, or a null value and time when none is kept.
export interface AccountPref<Value = unknown> {
  key: string;
  value: Value | null;
  changed_epoch: number | null;
}

// A refused sign-in, saying whether the password was right and only the code is missing or wrong.
export class SignInRefused extends ApiError {
  code_needed: boolean;

  constructor(message: string, status: number | null, code_needed: boolean) {
    super(message, status);
    this.code_needed = code_needed;
  }
}

export interface SignInFields {
  password: string;
  // The code from an authenticator app, or a recovery code, once the server asks for it.
  code?: string;
  // Whether "Keep me signed in" is ticked.
  remember?: boolean;
}

export interface AccountsClientOptions extends Omit<ApiOptions, "open_paths"> {
  // Where the account routes live, such as "/api", or a server's address and path from a desktop or phone app.
  base?: string;
}

export type AccountsClient = ReturnType<typeof create_accounts_client>;

// ── Client ───────────────────────────────────────────────────────────────────

export function create_accounts_client(options: AccountsClientOptions = {}) {
  const base = (options.base ?? "/api").replace(/\/+$/, "");
  const login_path = `${base}/login`;
  const api = create_api({ login_needed_text: "Sign in first.", ...options, open_paths: [login_path, `${base}/auth/info`] });
  const fetch_function = options.fetch ?? fetch;
  const segment = (value: string | number) => encodeURIComponent(String(value));

  // Posts the sign-in, telling a wrong password from a missing second factor.
  async function post_sign_in<Answer>(body: object): Promise<Answer> {
    let response: Response;
    try {
      response = await fetch_function(login_path, { method: "POST", headers: { "content-type": "application/json", ...options.headers?.() }, body: JSON.stringify(body) });
    } catch (error) {
      throw new ApiError(`The server did not answer: ${(error as Error).message}`, null);
    }
    if (response.status === 204) return undefined as Answer;
    const answer = await response.json().catch(() => ({})) as { error?: string; code_needed?: boolean };
    if (!response.ok) throw new SignInRefused(answer.error ?? `${response.status} ${response.statusText}`, response.status, answer.code_needed === true);
    return answer as Answer;
  }

  return {
    info: () => api<SignInInfo>(`${base}/auth/info`),
    sign_in: (fields: SignInFields) => post_sign_in<void>(fields),
    // Signs a desktop or phone app in under the device's name, handing back the token it sends from then on.
    sign_in_device: (fields: SignInFields & { device: string }) => post_sign_in<{ token: string; id: number }>(fields),
    sign_out: () => api<void>(`${base}/logout`, "POST"),
    me: () => api<Me>(`${base}/me`),

    change_password: (current: string, next: string) => api<void>(`${base}/account/password`, "PUT", { current, next }),
    start_totp: () => api<{ secret: string; uri: string }>(`${base}/account/totp/start`, "POST", {}),
    confirm_totp: (code: string) => api<{ recovery_codes: string[] }>(`${base}/account/totp/confirm`, "POST", { code }),
    disable_totp: (code: string) => api<void>(`${base}/account/totp/disable`, "POST", { code }),
    sessions: () => api<AccountSession[]>(`${base}/account/sessions`),
    close_session: (id: number) => api<void>(`${base}/account/sessions/${segment(id)}`, "DELETE"),
    close_other_sessions: () => api<void>(`${base}/account/sessions`, "DELETE"),
    own_tokens: () => api<AccountToken[]>(`${base}/account/tokens`),
    // A scope, by id, keeps the token to reading and that scope's calls; days sets how long it lasts, or the server's longest when null.
    create_token: (name: string, read_only: boolean, scope: string | null = null, days: number | null = null) =>
      api<{ token: string; id: number; expires_epoch?: number | null }>(`${base}/account/tokens`, "POST", { name, read_only, ...(scope === null ? {} : { scope }), ...(days === null ? {} : { days }) }),
    // A token that may do what the access says, View only unless given; read_only tells a server without grants the nearest.
    make_token: (name: string, access: { template: PermissionTemplate } | { grants: string[] } | null = null, days: number | null = null) =>
      api<{ token: string; id: number; expires_epoch?: number | null }>(`${base}/account/tokens`, "POST", { name, ...(access ?? {}), read_only: !(access && "template" in access && access.template === "full_access"), ...(days === null ? {} : { days }) }),
    set_token_access: (id: number, change: AccountTokenAccessChange) => api<AccountTokenAccess>(`${base}/account/tokens/${segment(id)}/access`, "PUT", change),
    token_scopes: () => api<AccountTokenScope[]>(`${base}/account/token_scopes`),
    delete_own_token: (id: number) => api<void>(`${base}/account/tokens/${segment(id)}`, "DELETE"),
    // The owner's preferences, by a key the app allows; `keepalive` lets a last save outlive the page.
    pref: <Value = unknown>(key: string) => api<AccountPref<Value>>(`${base}/account/prefs/${segment(key)}`),
    set_pref: <Value = unknown>(key: string, value: Value, call: CallOptions = {}) => api<AccountPref<Value>>(`${base}/account/prefs/${segment(key)}`, "PUT", { value }, call),
  };
}
