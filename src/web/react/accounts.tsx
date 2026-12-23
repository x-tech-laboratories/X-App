// The account page every app with a sign-in shows: "Your account" with the owner's password, second factor, sessions
// and tokens. An install has one owner, so there is no list of users.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { AccountSession, AccountsClient, AccountToken, AccountTokenAccess, AccountTokenAccessChange, AccountTokenScope, Me } from "../accounts.ts";
import { base_permission_scopes, format_grant, read_grant, template_grants, template_of, type DevicePermissions, type PermissionScopes } from "../../permissions.ts";
import { access_label, AccessSections, type DevicePermissionsClient, type DevicePermissionsOptions } from "./device_permissions.tsx";
import { ApiError } from "../api.ts";
import { age, stamp } from "../format.ts";
import { Chip } from "./badges.tsx";
import { confirm_dialog, Dialog, open_dialog } from "./dialog.tsx";
import { Facts, FormRow, PageHeading, Section } from "./layout.tsx";
import { Empty, Loaded, use_resource } from "./states.tsx";
import { DataTable } from "./table.tsx";
import { Age } from "./time.tsx";
import { CopyButton } from "./copy_button.tsx";
import { toast } from "./toasts.tsx";

// ── Your account ─────────────────────────────────────────────────────────────

interface AccountViewProps {
  client: AccountsClient;
  // Runs after a change the rest of the page shows, such as turning the second factor on.
  on_change?: () => void;
  // The app's permission scopes, which a token's Custom access lists; X-App's own unless set.
  scopes?: PermissionScopes;
  // The data in plain words, such as "notes", for the access choices' sentences; "data" unless set.
  data_name?: string;
}

// What the token dialogs need beside the client.
interface TokenSetting {
  scopes: PermissionScopes;
  data_name: string;
}

export function AccountView({ client, on_change, scopes = base_permission_scopes, data_name = "data" }: AccountViewProps) {
  const me = use_resource(client.me, [client]);
  const refresh = () => {
    void me.reload(true);
    on_change?.();
  };
  return (
    <div className="page">
      <PageHeading title="Your account" />
      <div className="stack">
        <Loaded resource={me} lines={4}>{(who) => <AccountPanels client={client} who={who} refresh={refresh} setting={{ scopes, data_name }} />}</Loaded>
      </div>
    </div>
  );
}

function AccountPanels({ client, who, refresh, setting }: { client: AccountsClient; who: Me; refresh: () => void; setting: TokenSetting }) {
  return <>
    <Section title="You">
      <Facts rows={[
        ["Signed in through", who.via === "proxy" ? "the reverse proxy" : who.via === "token" ? "a token" : "this page"],
      ]} />
    </Section>
    <Section title="Password">
      {who.source === "declared"
        ? <p className="muted">Your password is in the accounts file this server is set up with; change it there with npm run hash-password.</p>
        : <PasswordForm client={client} />}
    </Section>
    {who.second_factor_needed && <p className="tone-bad" role="alert">This app needs a second factor. Until you set one up below, you can only look around.</p>}
    <Section title="Second factor"><TotpPanel key={String(who.totp_enabled)} client={client} enabled={who.totp_enabled} refresh={refresh} /></Section>
    <Section title="Where you are signed in"><SessionsPanel client={client} /></Section>
    <Section title="Tokens"><OwnTokensPanel client={client} longest_days={who.longest_token_days ?? null} setting={setting} /></Section>
  </>;
}

function PasswordForm({ client }: { client: AccountsClient }) {
  const [current, set_current] = useState("");
  const [next, set_next] = useState("");
  const [repeat, set_repeat] = useState("");
  const [message, set_message] = useState<{ text: string; tone: "good" | "bad" } | null>(null);

  async function save(): Promise<void> {
    if (next !== repeat) {
      set_message({ text: "The two new passwords differ.", tone: "bad" });
      return;
    }
    try {
      await client.change_password(current, next);
      set_current("");
      set_next("");
      set_repeat("");
      set_message({ text: "Changed. Your other sessions were signed out.", tone: "good" });
    } catch (error) {
      set_message({ text: refusal_of(error), tone: "bad" });
    }
  }

  return (
    <div className="form-rows">
      <FormRow label="Current password" id="current-password">
        <input id="current-password" type="password" autoComplete="current-password" value={current} onChange={(event) => set_current(event.currentTarget.value)} />
      </FormRow>
      <FormRow label="New password" id="new-password">
        <input id="new-password" type="password" autoComplete="new-password" value={next} onChange={(event) => set_next(event.currentTarget.value)} />
      </FormRow>
      <FormRow label="New password again" id="new-password-again">
        <input id="new-password-again" type="password" autoComplete="new-password" value={repeat} onChange={(event) => set_repeat(event.currentTarget.value)} />
      </FormRow>
      <div>
        <button className="accent solid" onClick={() => void save()}>Change password</button>
        <p className={message ? `small tone-${message.tone}` : "small"} role="status">{message?.text ?? ""}</p>
      </div>
    </div>
  );
}

function TotpPanel({ client, enabled, refresh }: { client: AccountsClient; enabled: boolean; refresh: () => void }) {
  const [code, set_code] = useState("");
  const [message, set_message] = useState("");
  const [setup, set_setup] = useState<{ secret: string; uri: string } | null>(null);

  const code_field = (
    <input id="totp-code" type="text" inputMode="numeric" autoComplete="one-time-code" autoFocus={setup !== null} value={code}
      onChange={(event) => set_code(event.currentTarget.value)} />
  );

  async function turn_off(): Promise<void> {
    try {
      await client.disable_totp(code);
      toast("Second factor turned off.", { tone: "warn" });
      refresh();
    } catch (error) {
      set_message(refusal_of(error));
    }
  }

  async function confirm(): Promise<void> {
    try {
      const { recovery_codes } = await client.confirm_totp(code);
      refresh();
      show_once("Your recovery codes", "Each signs you in once if you lose your phone. Keep them somewhere safe; they are not shown again.", recovery_codes);
    } catch (error) {
      set_message(refusal_of(error));
    }
  }

  if (enabled) {
    return (
      <div className="stack">
        <p>On. Signing in asks for a code from your authenticator app, or one of your recovery codes.</p>
        <FormRow label="Code to turn it off" id="totp-code">{code_field}</FormRow>
        <div><button className="danger" onClick={() => void turn_off()}>Turn off</button></div>
        <p className="tone-bad small" role="alert">{message}</p>
      </div>
    );
  }
  return (
    <div className="stack">
      <p className="muted">Off. A second factor asks for a code from your phone after the password.</p>
      {setup === null
        ? <div><button className="accent solid" onClick={() => void client.start_totp().then(set_setup)}>Set up</button></div>
        : <>
          <p>Add this key to your authenticator app (such as Aegis, 2FAS or a password manager), or open the link on the phone that has it:</p>
          <pre className="output secret-once">{setup.secret.match(/.{1,4}/g)!.join(" ")}</pre>
          <p><a href={setup.uri}>Open in an authenticator app</a></p>
          <FormRow label="Code it shows now" id="totp-code">{code_field}</FormRow>
          <div><button className="accent solid" onClick={() => void confirm()}>Confirm</button></div>
          <p className="tone-bad small" role="alert">{message}</p>
        </>}
    </div>
  );
}

// ── Sessions ─────────────────────────────────────────────────────────────────

function SessionsPanel({ client }: { client: AccountsClient }) {
  const sessions = use_resource(client.sessions, [client]);
  const refresh = () => sessions.reload(true);
  const others = (sessions.data ?? []).filter((session) => !session.current).length;
  return (
    <div className="stack">
      <Loaded resource={sessions} lines={2}>{(rows) => (
        <DataTable<AccountSession> rows={rows} row_key={(session) => session.id} caption="Sessions" columns={[
          { label: "Device", cell: (session) => <>{session.label}{session.current && <span className="muted small"> (this one)</span>}</> },
          { label: "Signed in", cell: (session) => <span title={stamp(session.created_epoch)}>{age(session.created_epoch)}</span> },
          { label: "Last seen", cell: (session) => <Age epoch={session.last_seen_epoch} /> },
          { label: "Ends", cell: (session) => session_end_text(session) },
          {
            id: "actions", label: "", class: "actions-cell", cell: (session) => !session.current && (
              <button onClick={() => void client.close_session(session.id).then(refresh)}>Sign out</button>
            ),
          },
        ]} />
      )}</Loaded>
      {others > 0 && <div><button className="danger" onClick={() => void client.close_other_sessions().then(refresh)}>Sign out everywhere else</button></div>}
    </div>
  );
}

function session_end_text(session: AccountSession): string {
  if (session.expires_epoch !== null) return stamp(session.expires_epoch);
  return session.remember ? "when signed out" : "when the browser closes";
}

// ── Tokens ───────────────────────────────────────────────────────────────────

// The app's token scopes; none from a server that offers none or predates them.
function use_token_scopes(client: AccountsClient): AccountTokenScope[] {
  const [scopes, set_scopes] = useState<AccountTokenScope[]>([]);
  useEffect(() => {
    let live = true;
    client.token_scopes?.().then((found) => live && set_scopes(found), () => undefined);
    return () => {
      live = false;
    };
  }, [client]);
  return scopes;
}

function OwnTokensPanel({ client, longest_days, setting }: { client: AccountsClient; longest_days: number | null; setting: TokenSetting }) {
  const tokens = use_resource(client.own_tokens, [client]);
  const scopes = use_token_scopes(client);
  const refresh = () => void tokens.reload(true);
  return (
    <div className="stack">
      <p className="muted small">A token acts for you in a device or script, sent as Authorization: Bearer &lt;token&gt;. Phones and desktop apps get one when they sign in.</p>
      <div><button onClick={() => token_dialog(client, refresh, longest_days, setting)}>Create token</button></div>
      <Loaded resource={tokens} lines={2}>{(rows) => <TokensTable tokens={rows} scopes={scopes} revoke={(token) => client.delete_own_token(token.id)} refresh={refresh} client={client} setting={setting} />}</Loaded>
    </div>
  );
}

// What a token's chip says: device for a device's; from an older server without grants, its scope's name or read only.
function token_chip(token: AccountToken, scopes: AccountTokenScope[]): string | null {
  if (token.kind === "device") return "device";
  if (token.access) return null;
  if (token.scope) return scopes.find((scope) => scope.id === token.scope)?.label ?? token.scope;
  return token.read_only ? "read only" : null;
}

interface TokensTableProps {
  tokens: AccountToken[];
  scopes: AccountTokenScope[];
  revoke: (token: AccountToken) => Promise<void>;
  refresh: () => void;
  client: AccountsClient;
  setting: TokenSetting;
}

function TokensTable({ tokens, scopes, revoke, refresh, client, setting }: TokensTableProps) {
  if (tokens.length === 0) return <Empty title="No tokens." />;
  const with_access = tokens.some((token) => token.access !== undefined);
  return (
    <DataTable<AccountToken> rows={tokens} row_key={(token) => token.id} caption="Tokens" columns={[
      { label: "Name", cell: (token) => <span>{token.name}{token_chip(token, scopes) !== null && <> <Chip>{token_chip(token, scopes)}</Chip></>}</span> },
      ...(with_access ? [{ label: "May", cell: (token: AccountToken) => (token.access ? access_label({ listed: true, template: token.access.template }) : "") }] : []),
      { label: "Created", cell: (token) => <span title={stamp(token.created_epoch)}>{age(token.created_epoch)}</span> },
      { label: "Last used", cell: (token) => token.last_used_epoch ? <Age epoch={token.last_used_epoch} /> : <span className="muted">never</span> },
      { label: "Expires", cell: (token) => token.expires_epoch ? <span title={stamp(token.expires_epoch)}>{token_expiry(token.expires_epoch)}</span> : <span className="muted">never</span> },
      {
        id: "actions", label: "", class: "actions-cell", cell: (token) => (<div style={{ display: "inline-flex", gap: "var(--space-3)" }}>
          {token.access && <button onClick={() => token_access_dialog(client, token, token.access!, refresh, setting)}>{access_text}</button>}
          <button className="danger" onClick={() => confirm_dialog({
            title: `Revoke ${token.name}?`,
            message: "Whatever uses it is refused from now on, and a device using it has to sign in again.",
            confirm_label: "Revoke",
            danger: true,
            run: async () => {
              await revoke(token);
              refresh();
            },
          })}>Revoke</button>
        </div>),
      },
    ]} />
  );
}

// When a token stops working, in words: its date, or that it has.
function token_expiry(epoch: number): string {
  return epoch * 1000 <= Date.now() ? "expired" : new Date(epoch * 1000).toLocaleDateString();
}

// ── A token's access ─────────────────────────────────────────────────────────

const access_text = "Access";
const done_text = "Done";

// The key the Access sections know a token by, which no device id takes.
const token_key = "token";

// A token's access in the shape a device's entry has, so the device dialog's sections show it.
function token_entry(access: AccountTokenAccess): DevicePermissions {
  return { device: token_key, listed: true, template: access.template, grants: access.grants, allows_this_device: null, followed: false, set_by: [] };
}

const not_for_tokens = async (): Promise<DevicePermissions> => {
  throw new Error("A token is revoked rather than unlisted, and follows nothing.");
};

// The Access sections' calls for a token, each change made by apply and the access it answers shown.
function token_client(start: AccountTokenAccess, apply: (change: AccountTokenAccessChange, current: AccountTokenAccess) => Promise<AccountTokenAccess>): DevicePermissionsClient {
  let current = start;
  const save = async (change: AccountTokenAccessChange) => token_entry((current = await apply(change, current)));
  return {
    list_device_permissions: async () => [token_entry(current)],
    set_device_template: (_token, template) => save({ template }),
    set_device_grant: (_token, grant) => save({ grant }),
    remove_device_grant: (_token, grant) => save({ remove: grant }),
    unlist_device: not_for_tokens,
    follow_device: not_for_tokens,
    unfollow_device: not_for_tokens,
  };
}

// A change worked out here, for a token not made yet, as the server would make it.
function changed_access(current: AccountTokenAccess, change: AccountTokenAccessChange): AccountTokenAccess {
  const key = (grant: { domain: string; scope?: string }) => `${grant.domain}.${grant.scope ?? ""}`;
  const now = current.grants.map(({ grant: _written, ...grant }) => grant);
  const next = "template" in change
    ? template_grants(change.template)
    : "grants" in change
      ? change.grants.map(read_grant)
      : "grant" in change
        ? [...now.filter((grant) => key(grant) !== key(read_grant(change.grant))), read_grant(change.grant)]
        : now.filter((grant) => key(grant) !== key(read_grant(change.remove.includes(":") ? change.remove : `${change.remove}:none`)));
  return { template: template_of(next), grants: next.map((grant) => ({ grant: format_grant(grant), ...grant })) };
}

// A new token's access, View only until chosen otherwise.
export const new_token_access: AccountTokenAccess = changed_access({ template: null, grants: [] }, { template: "view_only" });

// One token's access in its own dialog, opened from its row and saved at once.
function token_access_dialog(client: AccountsClient, token: AccountToken, access: AccountTokenAccess, refresh: () => void, setting: TokenSetting): void {
  const options: DevicePermissionsOptions = { client: token_client(access, (change) => client.set_token_access(token.id, change)), scopes: setting.scopes };
  open_dialog((close) => {
    const done = () => {
      close();
      refresh();
    };
    return (
      <Dialog title={token.name} on_close={done} buttons={<button type="button" className="accent" onClick={done}>{done_text}</button>}>
        <AccessSections name={token.name} device={token_key} options={options} data_name={setting.data_name} holder_kind="token" />
      </Dialog>
    );
  });
}

function token_dialog(client: AccountsClient, refresh: () => void, longest_days: number | null, setting: TokenSetting): void {
  open_dialog((close) => <TokenDialog client={client} refresh={refresh} close={close} longest_days={longest_days} setting={setting} />);
}

function TokenDialog({ client, refresh, close, longest_days, setting }: { client: AccountsClient; refresh: () => void; close: () => void; longest_days: number | null; setting: TokenSetting }) {
  const [name, set_name] = useState("");
  const [days_text, set_days_text] = useState("");
  const [message, set_message] = useState("");
  // The choice is kept here until the token is made with it.
  const [access, set_access] = useState(new_token_access);
  const options = useMemo<DevicePermissionsOptions>(() => ({
    client: token_client(new_token_access, async (change, current) => {
      const next = changed_access(current, change);
      set_access(next);
      return next;
    }),
    scopes: setting.scopes,
  }), [setting.scopes]);

  async function create(): Promise<void> {
    try {
      const days = days_text.trim() === "" ? null : Number(days_text);
      const { token } = await client.make_token(name, access.template ? { template: access.template } : { grants: access.grants.map((grant) => grant.grant) }, days);
      close();
      refresh();
      show_once("Your new token", "Copy it now: the server keeps only a fingerprint of it and cannot show it again.", [token]);
    } catch (error) {
      set_message(refusal_of(error));
    }
  }

  return (
    <Dialog title="Create a token" on_close={close} buttons={<>
      <button onClick={close}>Cancel</button>
      <button className="accent solid" onClick={() => void create()}>Create</button>
    </>}>
      <div className="form-rows">
        <FormRow label="Name" id="token-name">
          <input id="token-name" type="text" placeholder="such as what will use it" autoFocus value={name} onChange={(event) => set_name(event.currentTarget.value)} />
        </FormRow>
        <FormRow label="Lasts" id="token-days" hint={longest_days === null ? "Days until it stops working; empty for never." : `Days until it stops working, at most ${longest_days}; empty for ${longest_days}.`}>
          <input id="token-days" type="number" min={1} max={longest_days ?? undefined} step={1} value={days_text} onChange={(event) => set_days_text(event.currentTarget.value)} />
        </FormRow>
        <p className="tone-bad small" role="alert">{message}</p>
      </div>
      <AccessSections name={name || "the new token"} device={token_key} options={options} data_name={setting.data_name} holder_kind="token" />
    </Dialog>
  );
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// A secret the server hands out once, with a button to copy it.
export function show_once(title: string, note: ReactNode, lines: string[]): void {
  const text = lines.join("\n");
  open_dialog((close) => (
    <Dialog title={title} on_close={close} buttons={<>
      <CopyButton text={text} />
      <button className="accent solid" onClick={close}>I have saved it</button>
    </>}>
      <div><p>{note}</p><pre className="output secret-once">{text}</pre></div>
    </Dialog>
  ));
}

// The server's words for a refusal, passing on anything else, such as a lapsed session.
function refusal_of(error: unknown): string {
  if (!(error instanceof ApiError)) throw error;
  return error.message;
}
