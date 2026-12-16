// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { FormRow, FormSection } from "../src/web/react/layout.tsx";
import { LoginForm, use_session, type Session } from "../src/web/react/login.tsx";
import { LoginNeeded } from "../src/web/states.ts";

afterEach(cleanup);

function fill(password: string) {
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.submit(screen.getByRole("button", { name: "Sign in" }).closest("form")!);
}

test("the login form asks only for the owner's password and says when it signed in", async () => {
  const tries: string[] = [];
  let signed_in = false;
  render(<LoginForm title="X-Test" log_in={async (password) => void tries.push(password)} on_login={() => (signed_in = true)} />);

  expect(screen.queryByLabelText("User name")).toBeNull();
  fill("right");

  await waitFor(() => expect(signed_in).toBe(true));
  expect(tries).toEqual(["right"]);
  expect(document.title).toBe("Sign in · X-Test");
});

test("the login form says why signing in failed", async () => {
  render(<LoginForm title="X-Test" log_in={async () => { throw new Error("Wrong password."); }} on_login={() => {}} />);

  fill("wrong");

  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Wrong password."));
});

function SessionProbe({ check, seen }: { check: () => Promise<unknown>; seen: Session[] }) {
  const [session] = use_session(check);
  seen.push(session);
  return <p>{session.state}</p>;
}

test("the session opens once the check answers, and a LoginNeeded asks for a login", async () => {
  const seen: Session[] = [];
  render(<SessionProbe check={async () => ({ logged_in: true })} seen={seen} />);

  await waitFor(() => expect(seen.at(-1)).toEqual({ state: "open" }));
  await act(async () => {
    window.dispatchEvent(Object.assign(new Event("unhandledrejection", { cancelable: true }), { reason: new LoginNeeded("Sign in first.") }));
  });

  expect(seen.at(-1)).toEqual({ state: "login" });
});

test("a check that needs a login starts at the login", async () => {
  const seen: Session[] = [];
  render(<SessionProbe check={async () => { throw new LoginNeeded("Sign in first."); }} seen={seen} />);

  await waitFor(() => expect(seen.at(-1)).toEqual({ state: "login" }));
});

test("a form row's label names its control and shows its hint", () => {
  render(<div className="form-rows"><FormRow label="SSH port" id="port" hint="22 unless set."><input id="port" /></FormRow></div>);

  expect(screen.getByLabelText("SSH port").id).toBe("port");
  expect(screen.getByText("22 unless set.").className).toBe("setting-hint");
  expect(document.querySelector(".setting-row > .setting-text > label.setting-label")).toBeTruthy();
});

test("a form section puts its heading over a card of rows, and a wide row takes the whole width", () => {
  render(<FormSection heading="Serving"><FormRow label="Other units" id="units" wide><table id="units" /></FormRow></FormSection>);

  expect(screen.getByRole("heading", { name: "Serving" }).className).toBe("settings-heading");
  expect(document.querySelector(".form-section > .form-section-card > .setting-row.list")).toBeTruthy();
});
