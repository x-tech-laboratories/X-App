// The account page every app with a sign-in shows: "Your account" with the owner's password, second factor, sessions
// and tokens. An install has one owner, so there is no list of users.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useState, type ReactNode } from "react";
import type { AccountSession, AccountsClient, AccountToken, AccountTokenScope, Me } from "../accounts.ts";
import { ApiError } from "../api.ts";
import { age, stamp } from "../format.ts";
import { Chip } from "./badges.tsx";
import { Select } from "./controls.tsx";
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
}

export function AccountView({ client, on_change }: AccountViewProps) {
  const me = use_resource(client.me, [client]);
  const refresh = () => {
    void me.reload(true);
    on_change?.();
  };
  return (
    <div className="page">
      <PageHeading title="Your account" />
      <div className="stack">
        <Loaded resource={me} lines={4}>{(who) => <AccountPanels client={client} who={who} refresh={refresh} />}</Loaded>
      </div>
    </div>
  );
}

function AccountPanels({ client, who, refresh }: { client: AccountsClient; who: Me; refresh: () => void }) {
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
    <Section title="Tokens"><OwnTokensPanel client={client} longest_days={who.longest_token_days ?? null} /></Section>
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

function OwnTokensPanel({ client, longest_days }: { client: AccountsClient; longest_days: number | null }) {
  const tokens = use_resource(client.own_tokens, [client]);
  const scopes = use_token_scopes(client);
  const refresh = () => void tokens.reload(true);
  return (
    <div className="stack">
      <p className="muted small">A token acts for you in a device or script, sent as Authorization: Bearer &lt;token&gt;. Phones and desktop apps get one when they sign in.</p>
      <div><button onClick={() => token_dialog(client, refresh, longest_days)}>Create token</button></div>
      <Loaded resource={tokens} lines={2}>{(rows) => <TokensTable tokens={rows} scopes={scopes} revoke={(token) => client.delete_own_token(token.id)} refresh={refresh} />}</Loaded>
    </div>
  );
}

// What a token may do, as its chip says: its scope's name, read only, device for a device's, or nothing for a program's full token.
function token_chip(token: AccountToken, scopes: AccountTokenScope[]): string | null {
  if (token.kind === "device") return "device";
  if (token.scope) return scopes.find((scope) => scope.id === token.scope)?.label ?? token.scope;
  return token.read_only ? "read only" : null;
}

interface TokensTableProps {
  tokens: AccountToken[];
  scopes: AccountTokenScope[];
  revoke: (token: AccountToken) => Promise<void>;
  refresh: () => void;
}

function TokensTable({ tokens, scopes, revoke, refresh }: TokensTableProps) {
  if (tokens.length === 0) return <Empty title="No tokens." />;
  return (
    <DataTable<AccountToken> rows={tokens} row_key={(token) => token.id} caption="Tokens" columns={[
      { label: "Name", cell: (token) => <>{token.name}{token_chip(token, scopes) !== null && <> <Chip>{token_chip(token, scopes)}</Chip></>}</> },
      { label: "Created", cell: (token) => <span title={stamp(token.created_epoch)}>{age(token.created_epoch)}</span> },
      { label: "Last used", cell: (token) => token.last_used_epoch ? <Age epoch={token.last_used_epoch} /> : <span className="muted">never</span> },
      { label: "Expires", cell: (token) => token.expires_epoch ? <span title={stamp(token.expires_epoch)}>{token_expiry(token.expires_epoch)}</span> : <span className="muted">never</span> },
      {
        id: "actions", label: "", class: "actions-cell", cell: (token) => (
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
        ),
      },
    ]} />
  );
}

// When a token stops working, in words: its date, or that it has.
function token_expiry(epoch: number): string {
  return epoch * 1000 <= Date.now() ? "expired" : new Date(epoch * 1000).toLocaleDateString();
}

function token_dialog(client: AccountsClient, refresh: () => void, longest_days: number | null = null): void {
  open_dialog((close) => <TokenDialog client={client} refresh={refresh} close={close} longest_days={longest_days} />);
}

// What the token form offers when the app has scopes: reading only, each scope, or everything.
const read_choice = ":read";
const full_choice = ":full";

function TokenDialog({ client, refresh, close, longest_days }: { client: AccountsClient; refresh: () => void; close: () => void; longest_days: number | null }) {
  const scopes = use_token_scopes(client);
  const [name, set_name] = useState("");
  const [days_text, set_days_text] = useState("");
  const [read_only, set_read_only] = useState(true);
  const [choice, set_choice] = useState(read_choice);
  const [message, set_message] = useState("");
  const chosen_scope = scopes.find((scope) => scope.id === choice) ?? null;

  async function create(): Promise<void> {
    try {
      const days = days_text.trim() === "" ? null : Number(days_text);
      const { token } = scopes.length === 0
        ? await client.create_token(name, read_only, null, days)
        : await client.create_token(name, choice !== full_choice, chosen_scope?.id ?? null, days);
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
        {scopes.length === 0 ? (
          <label className="check">
            <input type="checkbox" checked={read_only} onChange={(event) => set_read_only(event.currentTarget.checked)} /> Read only
          </label>
        ) : (
          <FormRow label="May" id="token-scope" hint={chosen_scope ? chosen_scope.hint || `Read, and ${chosen_scope.calls.join(", ")}.` : choice === full_choice ? "Everything you can do, except manage your account." : "Read, and change nothing."}>
            <Select<string> id="token-scope" label="May" bare options={[[read_choice, "Only read"], ...scopes.map((scope): [string, string] => [scope.id, scope.label]), [full_choice, "Everything"]]} value={choice} on_change={set_choice} />
          </FormRow>
        )}
        <FormRow label="Lasts" id="token-days" hint={longest_days === null ? "Days until it stops working; empty for never." : `Days until it stops working, at most ${longest_days}; empty for ${longest_days}.`}>
          <input id="token-days" type="number" min={1} max={longest_days ?? undefined} step={1} value={days_text} onChange={(event) => set_days_text(event.currentTarget.value)} />
        </FormRow>
        <p className="tone-bad small" role="alert">{message}</p>
      </div>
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
