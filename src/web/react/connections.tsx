// Which other daemons a desktop or phone app can talk to, under Daemon settings: each daemon on another host saved
// here with Connect, Rename and Remove, and "Use another daemon…", a dialog asking for its https address and owner
// password (and the code when asked), offering to trust a daemon's own certificate on first use. This is how a web UI
// reaches a daemon, apart from sync between daemons. It pairs with `connections`.

import { useEffect, useId, useState } from "react";
import type { CertificateClient } from "../../certificate_protocol.ts";
import { connection_address, LOCAL_CONNECTION_ID, type ConnectionClient, type ConnectionSummary, type ConnectionsView } from "../../connection_protocol.ts";
import { asks_for_code } from "../../connection_protocol.ts";
import { describe_call_error } from "../errors.ts";
import { StatusPill } from "./badges.tsx";
import { offer_certificate_trust } from "./certificates.tsx";
import { confirm_dialog, Dialog, open_dialog } from "./dialog.tsx";
import { FormRow, SettingRow } from "./layout.tsx";
import { toast } from "./toasts.tsx";

export interface ConnectionSettingsProps {
  // The calls as the page reaches them, such as through Electron's preload or a phone's bridge.
  client: ConnectionClient;
  // Reads the list again whenever it calls back; returns how to stop.
  subscribe?: (listener: () => void) => () => void;
  // An example daemon address.
  placeholder?: string;
  // Asks to trust a daemon's certificate this device refuses, such as its own self-signed one, and connects again once trusted.
  certificates?: CertificateClient;
  // What the data is called, such as "tasks"; "data" unless set.
  data_name?: string;
  // What this app is, such as "window" or "app", for the words.
  here?: "window" | "app";
}

function fail(error: unknown): void {
  toast(describe_call_error(error), { tone: "bad" });
}

export function ConnectionSettings({ client, subscribe, placeholder = "https://home.example.org:7760", certificates, data_name = "data", here = "window" }: ConnectionSettingsProps) {
  const [view, set_view] = useState<ConnectionsView | null>(null);

  useEffect(() => {
    const read = () => void client.list_connections().then(set_view, fail);
    read();
    return subscribe?.(read);
  }, [client, subscribe]);

  function choose(connection: ConnectionSummary): void {
    void client.choose_connection(connection.id).then((next) => {
      set_view(next);
      toast(`Connected to ${connection.name}.`, { tone: "good" });
    }, fail);
  }

  function remove(connection: ConnectionSummary): void {
    confirm_dialog({
      title: `Remove ${connection.name}?`,
      message: `This ${here} forgets the daemon at ${connection.address} and gives back its sign-in. The daemon and its ${data_name} stay as they are.`,
      confirm_label: "Remove",
      danger: true,
      run: () => client.remove_connection(connection.id).then(set_view, fail),
    });
  }

  function rename(connection: ConnectionSummary): void {
    open_dialog((close) => <RenameDialog connection={connection} on_close={close} on_rename={(next) => client.rename_connection(connection.id, next).then(set_view)} />);
  }

  function use_another(): void {
    open_dialog((close) => <AddDaemonDialog client={client} placeholder={placeholder} data_name={data_name} here={here} {...(certificates ? { certificates } : {})} on_close={close} on_view={set_view} />);
  }

  if (!view) return null;
  const others = view.connections.filter((connection) => connection.kind === "remote");

  return (
    <>
      {others.map((connection) => (
        <SettingRow key={connection.id} label={connection.name} hint={connection.address}>
          <span className="inline-row" style={{ justifyContent: "flex-end" }}>
            {connection.id === view.current
              ? <StatusPill tone="good" label="Connected" />
              : <button type="button" onClick={() => choose(connection)}>Connect</button>}
            <button type="button" onClick={() => rename(connection)}>Rename</button>
            <button type="button" className="danger" onClick={() => remove(connection)}>Remove</button>
          </span>
        </SettingRow>
      ))}
      <SettingRow label="Use another daemon" hint={`Show another daemon's ${data_name} in this ${here}, such as one on a computer that's always on. You need its https address and owner password.`}>
        <button type="button" onClick={use_another}>Use another daemon…</button>
      </SettingRow>
    </>
  );
}

// Offers to trust the daemon's certificate when it is one this device refuses; an address that does not parse has none to offer.
async function trust_offered(typed: string, certificates: CertificateClient): Promise<boolean> {
  let address: string;
  try {
    address = connection_address(typed);
  } catch {
    return false;
  }
  return offer_certificate_trust(address, certificates, { daemon: true });
}

interface AddDaemonDialogProps {
  client: ConnectionClient;
  placeholder?: string;
  certificates?: CertificateClient;
  data_name?: string;
  here?: "window" | "app";
  on_close: () => void;
  on_view?: (view: ConnectionsView) => void;
}

// "Use another daemon…": its https address and owner password, then this window works on it.
export function AddDaemonDialog({ client, placeholder = "https://home.example.org:7760", certificates, data_name = "data", here = "window", on_close, on_view }: AddDaemonDialogProps) {
  const [address, set_address] = useState("");
  const [password, set_password] = useState("");
  const [code, set_code] = useState("");
  const [asks_code, set_asks_code] = useState(false);
  const [busy, set_busy] = useState(false);
  const ids = { address: useId(), password: useId(), code: useId() };

  async function connect(is_retry = false): Promise<void> {
    set_busy(true);
    try {
      const before = await client.list_connections();
      const added = await client.add_connection(address, { name: "", password, ...(asks_code ? { code } : {}) });
      const fresh = added.connections.find((each) => each.kind === "remote" && !before.connections.some((old) => old.id === each.id))
        ?? added.connections.find((each) => each.kind === "remote" && each.address === connection_address(address));
      const view = fresh && added.current !== fresh.id ? await client.choose_connection(fresh.id) : added;
      on_view?.(view);
      on_close();
    } catch (error) {
      if (asks_for_code(error) && !asks_code) set_asks_code(true);
      else if (!is_retry && certificates && (await trust_offered(address, certificates))) return void (await connect(true));
      else fail(error);
    } finally {
      set_busy(false);
    }
  }

  return (
    <Dialog
      title="Use another daemon"
      subtitle={`This ${here} then shows that daemon's ${data_name} instead of its own. Sync carries on as before.`}
      on_close={on_close}
      form={{ on_submit: () => void connect(), submit_label: "Connect", submit_disabled: busy || address.trim() === "" || password === "" }}
      buttons={<button type="button" onClick={on_close}>Cancel</button>}
    >
      <div className="form-rows">
        <FormRow label="Address" id={ids.address} hint="Its https address, shown in its own Daemon settings.">
          <input id={ids.address} type="text" inputMode="url" autoCapitalize="none" spellCheck={false} autoFocus placeholder={placeholder} value={address} onChange={(event) => set_address(event.currentTarget.value)} />
        </FormRow>
        <FormRow label="Owner password" id={ids.password}>
          <input id={ids.password} type="password" autoComplete="current-password" value={password} onChange={(event) => set_password(event.currentTarget.value)} />
        </FormRow>
        {asks_code && (
          <FormRow label="Code from your authenticator app, or a recovery code" id={ids.code}>
            <input id={ids.code} type="text" autoComplete="one-time-code" inputMode="numeric" autoFocus value={code} onChange={(event) => set_code(event.currentTarget.value)} />
          </FormRow>
        )}
      </div>
    </Dialog>
  );
}

// Back to this computer's own daemon, from another one.
export function use_own_daemon(client: ConnectionClient): Promise<ConnectionsView> {
  return client.choose_connection(LOCAL_CONNECTION_ID);
}

function RenameDialog({ connection, on_close, on_rename }: { connection: ConnectionSummary; on_close: () => void; on_rename: (name: string) => Promise<unknown> }) {
  const [name, set_name] = useState(connection.name);
  const id = useId();

  function submit(): void {
    void on_rename(name).then(on_close, fail);
  }

  return (
    <Dialog title={`Rename ${connection.name}`} on_close={on_close} form={{ on_submit: submit, submit_label: "Rename", submit_disabled: name.trim() === "" }} buttons={<button type="button" onClick={on_close}>Cancel</button>}>
      <div className="form-rows">
        <FormRow label="Name" id={id}>
          <input id={id} type="text" autoFocus value={name} onChange={(event) => set_name(event.currentTarget.value)} />
        </FormRow>
      </div>
    </Dialog>
  );
}
