// Signing in on the page: the owner's password form, and the session the page keeps, checked once at start and lost
// whenever a request anywhere throws LoginNeeded. It pairs with server/password_sign_in.
// Deprecated: no app uses it any more; web/react/sign_in's SignInForm and use_account take its place.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { describe_call_error } from "../errors.ts";
import { LoginNeeded } from "../states.ts";

// ── Session ──────────────────────────────────────────────────────────────────

// Deprecated, use web/react/sign_in's AccountState: checking until the first answer, then the login form, or open.
export type Session = { state: "checking" } | { state: "login" } | { state: "open" };

// Deprecated, use web/react/sign_in's use_account: the session as the check finds it, back to the login on a LoginNeeded.
export function use_session(check: () => Promise<unknown>): [Session, (session: Session) => void] {
  const [session, set_session] = useState<Session>({ state: "checking" });

  useEffect(() => {
    // Only LoginNeeded asks for a login; a server that is down shows its own failures in the views.
    check().then(
      () => set_session({ state: "open" }),
      (error) => set_session(error instanceof LoginNeeded ? { state: "login" } : { state: "open" }),
    );
    const lapsed = (event: PromiseRejectionEvent) => {
      if (!(event.reason instanceof LoginNeeded)) return;
      event.preventDefault();
      set_session({ state: "login" });
    };
    window.addEventListener("unhandledrejection", lapsed);
    return () => window.removeEventListener("unhandledrejection", lapsed);
  }, []);

  return [session, set_session];
}

// ── Form ─────────────────────────────────────────────────────────────────────

interface LoginFormProps {
  // The app's name over the form, and in the tab's title while it shows.
  title: string;
  icon?: string;
  // Signs in with the owner's password, throwing what went wrong.
  log_in: (password: string) => Promise<void>;
  on_login: () => void;
}

// Deprecated, use web/react/sign_in's SignInForm.
export function LoginForm({ title, icon, log_in, on_login }: LoginFormProps) {
  const password = useRef<HTMLInputElement>(null);
  const [message, set_message] = useState("");
  const [busy, set_busy] = useState(false);

  useEffect(() => {
    document.title = `Sign in · ${title}`;
    password.current?.focus();
  }, [title]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    set_busy(true);
    set_message("");
    try {
      await log_in(password.current!.value);
      on_login();
    } catch (error) {
      set_message(describe_call_error(error));
      password.current?.select();
      set_busy(false);
    }
  };

  return (
    <form className="login" onSubmit={(event) => void submit(event)}>
      <div className="login-brand">{icon && <img src={icon} alt="" width={96} height={96} />}<h1>{title}</h1></div>
      <label className="field">
        <span className="field-label">Password</span>
        <input ref={password} type="password" name="password" autoComplete="current-password" required />
      </label>
      <button type="submit" className="accent solid" disabled={busy}>Sign in</button>
      <p className="tone-bad" role="alert">{message}</p>
    </form>
  );
}
