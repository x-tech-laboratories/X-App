// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { create_accounts_client, type Me } from "../src/web/accounts.ts";
import { AccountView } from "../src/web/react/accounts.tsx";
import { Dialogs } from "../src/web/react/dialog.tsx";
import { SignInForm, use_account } from "../src/web/react/sign_in.tsx";

afterEach(cleanup);

const me: Me = { via: "session", read_only: false, totp_enabled: false, source: "declared", has_password: true };

// A server answering each path with the reply given, keeping every request body.
function server(replies: Record<string, (body: Record<string, unknown>) => Response>, bodies: Record<string, unknown>[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    bodies.push(body);
    const reply = replies[String(input)];
    return reply ? reply(body) : new Response("", { status: 404 });
  }) as typeof fetch;
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

function fill(password: string) {
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
}

const submit = () => fireEvent.submit(screen.getByRole("button", { name: "Sign in" }).closest("form")!);

test("the form asks for the code once the password is right, and sends whether to keep the session", async () => {
  const bodies: Record<string, unknown>[] = [];
  const client = create_accounts_client({
    fetch: server({
      "/api/auth/info": () => json({ app_name: "X-Test", oidc: null }),
      "/api/login": (body) => body.code === "123456" ? new Response(null, { status: 204 }) : json({ error: "Enter the code from your authenticator app.", code_needed: true }, 401),
    }, bodies),
  });
  let signed_in = false;
  render(<SignInForm client={client} title="X-Test" on_signed_in={() => { signed_in = true; }} />);

  expect(screen.queryByLabelText("User name")).toBeNull();
  fill("secret");
  fireEvent.click(screen.getByLabelText("Keep me signed in"));
  submit();
  await waitFor(() => expect(screen.getByLabelText("Code from your authenticator app, or a recovery code").closest("label")!.hidden).toBe(false));
  fireEvent.change(screen.getByLabelText("Code from your authenticator app, or a recovery code"), { target: { value: "123456" } });
  submit();

  await waitFor(() => expect(signed_in).toBe(true));
  expect(bodies.at(-1)).toEqual({ password: "secret", code: "123456", remember: true });
  expect(document.title).toBe("Sign in · X-Test");
});

test("the form says why signing in failed and offers single sign-on", async () => {
  const client = create_accounts_client({
    fetch: server({
      "/api/auth/info": () => json({ app_name: "X-Test", oidc: { label: "Example ID", start: "/api/auth/oidc/start" } }),
      "/api/login": () => json({ error: "Wrong password." }, 401),
    }),
  });
  render(<SignInForm client={client} title="X-Test" on_signed_in={() => {}} />);

  fill("wrong");
  submit();

  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Wrong password."));
  expect(screen.getByRole("link", { name: "Sign in with Example ID" }).getAttribute("href")).toBe("/api/auth/oidc/start?remember=0");
});

test("with password sign-in off the form offers single sign-on alone", async () => {
  const client = create_accounts_client({
    fetch: server({
      "/api/auth/info": () => json({ app_name: "X-Test", password: false, oidc: { label: "Example ID", start: "/api/auth/oidc/start" } }),
    }),
  });
  render(<SignInForm client={client} title="X-Test" on_signed_in={() => {}} />);

  await waitFor(() => expect(screen.getByRole("link", { name: "Sign in with Example ID" })).toBeTruthy());
  expect(screen.queryByLabelText("User name")).toBeNull();
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
});

function AccountProbe({ client }: { client: ReturnType<typeof create_accounts_client> }) {
  const { account } = use_account(client);
  return <p>{account.state === "signed_in" ? account.me.via : account.state}</p>;
}

test("the account is signed out when the server asks for a sign-in", async () => {
  const client = create_accounts_client({ fetch: server({ "/api/me": () => json({ error: "Sign in first." }, 401) }) });

  render(<AccountProbe client={client} />);

  await waitFor(() => expect(screen.getByText("signed_out")).toBeTruthy());
});

test("the account page shows the owner's password, second factor, sessions and tokens, and no users", async () => {
  render(<><AccountView client={create_accounts_client({ fetch: account_server([], null, []) })} /><Dialogs /></>);

  await waitFor(() => expect(screen.getByText(/accounts file/)).toBeTruthy());
  expect(screen.getByRole("heading", { name: "Second factor" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Tokens" })).toBeTruthy();
  expect(screen.queryByText("Role")).toBeNull();
  expect(screen.queryByRole("button", { name: "Add user" })).toBeNull();
});

// The account page's server: the owner, no sessions, and the tokens and scopes given; a token's access answers what was set.
function account_server(tokens: unknown[], scopes: unknown[] | null, bodies: Record<string, unknown>[]): typeof fetch {
  return server({
    "/api/me": () => json(me),
    "/api/account/sessions": () => json([]),
    "/api/account/tokens": (body) => (body.name ? json({ token: "xt_new", id: 9 }, 201) : json(tokens)),
    "/api/account/tokens/4/access": (body) => json({ template: body.template ?? null, grants: [] }),
    ...(scopes === null ? {} : { "/api/account/token_scopes": () => json(scopes) }),
  }, bodies);
}

const view_only = { template: "view_only", grants: [{ grant: "data:view", domain: "data", level: "view" }, { grant: "commands:view", domain: "commands", level: "view" }, { grant: "devices:view", domain: "devices", level: "view" }] };
const scoped_token = { id: 3, name: "adder", read_only: true, scope: "add_items", created_epoch: 0, last_used_epoch: null };
const reading_token = { id: 4, name: "reader", read_only: true, scope: null, created_epoch: 0, last_used_epoch: null, access: view_only };
const device_token = { id: 5, name: "laptop", kind: "device", read_only: false, scope: null, created_epoch: 0, last_used_epoch: null, access: { template: "full_access", grants: [] } };

test("the list says what each token may do, and an older server's tokens keep their chips", async () => {
  const scopes = [{ id: "add_items", label: "Add items", hint: "Reads, and adds items.", calls: ["add_item"] }];
  render(<><AccountView client={create_accounts_client({ fetch: account_server([scoped_token, reading_token, device_token], scopes, []) })} /><Dialogs /></>);

  await waitFor(() => expect(screen.getByText("Add items")).toBeTruthy());
  expect(screen.getByText("View only")).toBeTruthy();
  expect(screen.getByText("Full access")).toBeTruthy();
  expect(screen.getByText("device")).toBeTruthy();
  expect(screen.queryByText("read only")).toBeNull();
});

test("a new token is View only unless another choice is made", async () => {
  const bodies: Record<string, unknown>[] = [];
  render(<><AccountView client={create_accounts_client({ fetch: account_server([], null, bodies) })} /><Dialogs /></>);

  await waitFor(() => expect(screen.getByRole("button", { name: "Create token" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Create token" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "reporting" } });
  await waitFor(() => expect((screen.getByRole("radio", { name: /View only/ }) as HTMLInputElement).checked).toBe(true));
  expect(screen.queryByRole("radio", { name: /No access/ })).toBeNull();
  expect(screen.queryByText("Follow this device")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() => expect(bodies.find((body) => body.name === "reporting")).toEqual({ name: "reporting", template: "view_only", read_only: true }));
  expect(await screen.findByText("xt_new")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "I have saved it" }));
});

test("the form makes the token with the choice, a template or Custom's grants", async () => {
  const bodies: Record<string, unknown>[] = [];
  render(<><AccountView client={create_accounts_client({ fetch: account_server([], null, bodies) })} /><Dialogs /></>);

  await waitFor(() => expect(screen.getByRole("button", { name: "Create token" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Create token" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "laptop" } });
  fireEvent.click(await screen.findByRole("radio", { name: /Full access/ }));
  await waitFor(() => expect((screen.getByRole("radio", { name: /Full access/ }) as HTMLInputElement).checked).toBe(true));
  fireEvent.click(screen.getByRole("radio", { name: /Custom/ }));
  fireEvent.change(await screen.findByRole("combobox", { name: "Devices for laptop" }), { target: { value: "none" } });
  await waitFor(() => expect((screen.getByRole("combobox", { name: "Devices for laptop" }) as HTMLSelectElement).value).toBe("none"));
  fireEvent.click(screen.getByRole("button", { name: "Create" }));

  await waitFor(() => expect(bodies.find((body) => body.name === "laptop")).toEqual({ name: "laptop", grants: ["data:manage", "commands:manage", "secrets:manage"], read_only: true }));
});

test("a token's Access dialog changes what it may do at once", async () => {
  const bodies: Record<string, unknown>[] = [];
  render(<><AccountView client={create_accounts_client({ fetch: account_server([reading_token], null, bodies) })} /><Dialogs /></>);

  fireEvent.click(await screen.findByRole("button", { name: "Access" }));
  await waitFor(() => expect((screen.getByRole("radio", { name: /View only/ }) as HTMLInputElement).checked).toBe(true));
  fireEvent.click(screen.getByRole("radio", { name: /Standard/ }));
  await waitFor(() => expect(bodies).toContainEqual({ template: "standard" }));
  expect(screen.queryByText("What this device may do on it")).toBeNull();
});
