// "Let other devices connect": whether this computer's daemon listens on the network, where, over https or not, and
// the owner's password a phone, a browser or another computer signs in with, for Settings on the desktop.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useState, type FormEvent } from "react";

import type { RemoteAccessClient, RemoteAccessSettings as Settings, RemoteAccessStatus } from "../../remote_access_protocol.ts";
import { StatusPill } from "./badges.tsx";
import { Switch } from "./controls.tsx";
import { SettingRow } from "./layout.tsx";
import { attempt_value as attempt, show_error } from "./toasts.tsx";

// What other devices can do once signed in, for the switch's hint.
const default_reach = "Phones, browsers and other computers sign in with the owner password below and work on this computer's data with its rights.";

// ── Section ──────────────────────────────────────────────────────────────────

export function RemoteAccessSettings({ remote, reach = default_reach }: { remote: RemoteAccessClient; reach?: string }) {
  const [status, set_status] = useState<RemoteAccessStatus | null>(null);
  const [draft, set_draft] = useState<Settings | null>(null);
  const [password, set_password] = useState("");

  useEffect(() => {
    void remote.get_remote_access().then((found) => {
      set_status(found);
      set_draft(found.settings);
    }, show_error);
  }, [remote]);

  if (!status || !draft) return null;

  async function save(next: Settings): Promise<void> {
    const saved = await attempt(() => remote.set_remote_access(next));
    if (saved) {
      set_status(saved);
      set_draft(saved.settings);
    }
  }

  async function set_owner_password(): Promise<void> {
    const saved = await attempt(() => remote.set_remote_password(password), "Other devices sign in with the new password.");
    if (!saved) return;
    set_status(saved);
    set_password("");
  }

  const field = (key: "host" | "certificate_file" | "key_file", label: string, hint: string, placeholder = "") => (
    <SettingRow label={label} hint={hint} as_label>
      <input type="text" spellCheck={false} placeholder={placeholder} value={draft[key]} onChange={(event) => set_draft({ ...draft, [key]: event.currentTarget.value })} />
    </SettingRow>
  );
  const is_changed = JSON.stringify(draft) !== JSON.stringify(status.settings);
  const state = status.listening ? <StatusPill tone="good" label={`Listening on ${status.listening}`} /> : status.problem ? <StatusPill tone="bad" label={status.problem} /> : <StatusPill label="Off" />;

  return (
    <>
      <SettingRow label="Let other devices connect" hint={`${reach} Use https, a VPN or a reverse proxy; plain http sends passwords and tokens as they are.`} as_label>
        <Switch label="Let other devices connect" checked={status.settings.enabled} on_change={(on) => void save({ ...draft, enabled: on })} />
      </SettingRow>
      <SettingRow label="State">{state}</SettingRow>
      {field("host", "Address", "Where to listen: 0.0.0.0 for every network, or one address such as a VPN's.", "0.0.0.0")}
      <SettingRow label="Port" as_label>
        <input type="number" min={1} max={65535} value={draft.port} onChange={(event) => set_draft({ ...draft, port: Number(event.currentTarget.value) })} />
      </SettingRow>
      {field("certificate_file", "Certificate file", "The https certificate, as a PEM file; empty for plain http.", "/path/to/cert.pem")}
      {field("key_file", "Key file", "The certificate's private key, as a PEM file.", "/path/to/key.pem")}
      <SettingRow label="Save" hint="Listens again with these settings.">
        <button type="button" disabled={!is_changed} onClick={() => void save(draft)}>Save</button>
      </SettingRow>
      <form onSubmit={(event: FormEvent) => { event.preventDefault(); void set_owner_password(); }}>
        <SettingRow label="Owner password" hint={`${status.has_password ? "Set; a new one replaces it." : "Not set yet."} At least 10 characters.`} as_label>
          <input type="password" autoComplete="new-password" value={password} onChange={(event) => set_password(event.currentTarget.value)} />
        </SettingRow>
        <SettingRow label="Set the owner password">
          <button type="submit" disabled={password === ""}>{status.has_password ? "Change Password" : "Set Password"}</button>
        </SettingRow>
      </form>
    </>
  );
}
