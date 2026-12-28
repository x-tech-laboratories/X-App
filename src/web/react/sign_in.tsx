// Signing in on the page: the form every app with a sign-in shows (the owner's password, the second factor when asked
// for, "Keep me signed in" and single sign-on), and how the page is signed in, lost whenever a request anywhere
// throws LoginNeeded. It pairs with server/account_sign_in through web/accounts.

import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { SignInRefused, type AccountsClient, type Me, type SignInInfo } from "../accounts.ts";
import { describe_call_error } from "../errors.ts";
import { current_route } from "../router.ts";
import { LoginNeeded } from "../states.ts";

// ── Account ──────────────────────────────────────────────────────────────────

// Checking until the first answer, then the sign-in form, or signed in.
export type AccountState = { state: "checking" } | { state: "signed_out" } | { state: "signed_in"; me: Me };

export interface UseAccount {
  account: AccountState;
  // Asks the server again, such as after signing in or changing the second factor.
  refresh: () => Promise<void>;
  // Signs out on the server and shows the form.
  sign_out: () => Promise<void>;
}

export function use_account(client: AccountsClient): UseAccount {
  const [account, set_account] = useState<AccountState>({ state: "checking" });

  const refresh = async () => {
    try {
      set_account({ state: "signed_in", me: await client.me() });
    } catch (error) {
      if (!(error instanceof LoginNeeded)) throw error;
      set_account({ state: "signed_out" });
    }
  };

  useEffect(() => {
    void refresh();
    const lapsed = (event: PromiseRejectionEvent) => {
      if (!(event.reason instanceof LoginNeeded)) return;
      event.preventDefault();
      set_account({ state: "signed_out" });
    };
    window.addEventListener("unhandledrejection", lapsed);
    return () => window.removeEventListener("unhandledrejection", lapsed);
  }, [client]);

  const sign_out = async () => {
    await client.sign_out().catch(() => {});
    set_account({ state: "signed_out" });
  };

  return { account, refresh, sign_out };
}

// ── Return address ───────────────────────────────────────────────────────────

const return_address_key = "x-app-sign-in-return";
// As long as the server keeps a single sign-on waiting (server/oidc).
const return_address_lifetime_in_milliseconds = 10 * 60 * 1000;

// The page's address in the app, such as "#/settings", without an error single sign-on sent back in it.
function address_in_app(): string {
  const [path, ...search] = location.hash.split("?");
  const query = new URLSearchParams(search.join("?"));
  if (!query.has("sign_in_error")) return location.hash;
  query.delete("sign_in_error");
  return query.size > 0 ? `${path}?${query}` : path;
}

// Keeps the page's address in this tab while single sign-on leaves the page, since the server never sees what follows "#".
function keep_return_address(): void {
  try {
    sessionStorage.setItem(return_address_key, JSON.stringify({ address: address_in_app(), kept_at: Date.now() }));
  } catch {
    // In a browser that keeps nothing for the page, signing in ends at the app's first page.
  }
}

// Drops the kept address once the single sign-on it was kept for is given up.
function forget_return_address(): void {
  try {
    sessionStorage.removeItem(return_address_key);
  } catch {
    // A browser that keeps nothing for the page has nothing to drop.
  }
}

// The kept address, given once, or null when there is none or it is too old.
function take_return_address(): string | null {
  try {
    const kept = sessionStorage.getItem(return_address_key);
    sessionStorage.removeItem(return_address_key);
    if (kept === null) return null;
    const { address, kept_at } = JSON.parse(kept) as { address: string; kept_at: number };
    return Date.now() - kept_at < return_address_lifetime_in_milliseconds ? address : null;
  } catch {
    return null;
  }
}

// Puts the kept address back once single sign-on returns to the app's first page, along with the error it may bring.
export function restore_return_address(): void {
  const address = take_return_address();
  const is_back_from_sign_in = ["", "#/"].includes(address_in_app());
  // Only an address after "#" is put back, which cannot lead off the page.
  if (!is_back_from_sign_in || !address?.startsWith("#/")) return;
  const error = current_route().query.get("sign_in_error");
  if (error === null) {
    history.replaceState(null, "", address);
    return;
  }
  const [path, ...search] = address.split("?");
  // The error comes first, since a route's query is read only up to a second "?".
  const query = [new URLSearchParams({ sign_in_error: error }).toString(), ...(search.length > 0 ? [search.join("?")] : [])].join("&");
  history.replaceState(null, "", `${path}?${query}`);
}

// ── Form ─────────────────────────────────────────────────────────────────────

interface SignInFormProps {
  client: AccountsClient;
  // The app's name over the form, and in the tab's title while it shows.
  title: string;
  icon?: string;
  // Runs once signed in, such as the account's refresh.
  on_signed_in: () => void | Promise<void>;
}

export function SignInForm({ client, title, icon, on_signed_in }: SignInFormProps) {
  const password = useRef<HTMLInputElement>(null);
  const code = useRef<HTMLInputElement>(null);
  const [remember, set_remember] = useState(false);
  const [asks_code, set_asks_code] = useState(false);
  // An error single sign-on sent back in the address.
  const [message, set_message] = useState(() => current_route().query.get("sign_in_error") ?? "");
  const [busy, set_busy] = useState(false);
  const [info, set_info] = useState<SignInInfo | null>(null);

  useEffect(() => {
    document.title = `Sign in · ${title}`;
    password.current?.focus();
    client.info().then(set_info, () => {});
  }, [client, title]);

  useEffect(() => {
    if (asks_code) code.current?.focus();
  }, [asks_code]);

  // The browser's Back button can show this page again as it was left, with the single sign-on given up.
  useEffect(() => {
    const shown_again = (event: PageTransitionEvent) => {
      if (event.persisted) forget_return_address();
    };
    window.addEventListener("pageshow", shown_again);
    return () => window.removeEventListener("pageshow", shown_again);
  }, []);

  const leave_for_single_sign_on = (event: MouseEvent<HTMLAnchorElement>) => {
    // A click with one of these keys opens another tab or window, or saves the link, and this page stays.
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    keep_return_address();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    set_busy(true);
    set_message("");
    try {
      await client.sign_in({ password: password.current!.value, code: asks_code ? code.current!.value : undefined, remember });
      forget_return_address();
      if (location.hash.includes("sign_in_error=")) history.replaceState(null, "", address_in_app());
      await on_signed_in();
    } catch (error) {
      // The server asks for the second factor only once the password is right.
      if (error instanceof SignInRefused && error.code_needed && !asks_code) {
        set_asks_code(true);
      } else {
        set_message(describe_call_error(error));
        (asks_code ? code : password).current?.select();
      }
      set_busy(false);
    }
  };

  const passwords = info?.password !== false;

  return (
    <form className="login" onSubmit={(event) => void submit(event)}>
      <div className="login-brand">{icon && <img src={icon} alt="" width={96} height={96} />}<h1>{title}</h1></div>
      {passwords && <>
        <label className="field">
          <span className="field-label">Password</span>
          <input ref={password} type="password" name="password" autoComplete="current-password" required />
        </label>
        <label className="field" hidden={!asks_code}>
          <span className="field-label">Code from your authenticator app, or a recovery code</span>
          <input ref={code} type="text" name="one-time-code" autoComplete="one-time-code" inputMode="numeric" />
        </label>
      </>}
      <label className="check">
        <input type="checkbox" checked={remember} onChange={(event) => set_remember(event.currentTarget.checked)} /> Keep me signed in
      </label>
      {passwords && <button type="submit" className="accent solid" disabled={busy}>Sign in</button>}
      <p className="tone-bad" role="alert">{message}</p>
      {info?.oidc && <>
        {passwords && <p className="muted small">or</p>}
        <a className={passwords ? "button" : "button accent solid"} href={`${info.oidc.start}?remember=${remember ? 1 : 0}`} onClick={leave_for_single_sign_on}>{`Sign in with ${info.oidc.label}`}</a>
      </>}
    </form>
  );
}
