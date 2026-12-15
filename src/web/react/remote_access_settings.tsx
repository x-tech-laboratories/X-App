// "Let other web UIs reach this daemon": whether this computer's daemon serves its web UI on the network, where, the
// https certificate a browser or the phone app checks on first use (the daemon's own unless the user gives one), and the
// owner password they sign in with, for Daemon settings on the desktop. Always https; sync between devices uses none of it.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useId, useState, type FormEvent } from "react";

import type { RemoteAccessClient, RemoteAccessSettings as Settings, RemoteAccessStatus } from "../../remote_access_protocol.ts";
import { StatusPill } from "./badges.tsx";
import { Switch } from "./controls.tsx";
import { CopyButton } from "./copy_button.tsx";
import { Dialog, open_dialog } from "./dialog.tsx";
import { FormRow, SettingRow } from "./layout.tsx";
import { attempt_value as attempt, show_error } from "./toasts.tsx";

const controls = { justifyContent: "flex-end" } as const;

// ── Section ──────────────────────────────────────────────────────────────────

export function RemoteAccessSettings({ remote }: { remote: RemoteAccessClient }) {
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

  // An address or port typed is saved once the field is left, and the daemon listens again with it.
  const save_if_changed = (): void => {
    if (JSON.stringify(draft) !== JSON.stringify(status.settings)) void save(draft);
  };

  async function set_owner_password(): Promise<void> {
    const saved = await attempt(() => remote.set_remote_password(password), "Web UIs sign in with the new password.");
    if (!saved) return;
    set_status(saved);
    set_password("");
  }

  const own = status.settings.certificate_file === "";
  const fingerprint = status.fingerprint ?? "";
  const certificate_hint = fingerprint === ""
    ? (own ? "Made by this daemon the first time it listens. A browser or phone asks to trust it then, by its fingerprint." : `Your own, from ${status.settings.certificate_file}.`)
    : <>{own ? "Made by this daemon. A browser or phone asks to trust it the first time; check it shows this fingerprint: " : `Your own, from ${status.settings.certificate_file}. Its fingerprint: `}<span className="path" style={{ fontFamily: "var(--font-family-monospace)", overflowWrap: "anywhere" }}>{fingerprint}</span></>;
  const state = status.listening ? <StatusPill tone="good" label={`Listening on ${status.listening}`} /> : status.problem ? <StatusPill tone="bad" label={status.problem} /> : <StatusPill label="Off" />;
  const own_certificate = () => open_dialog((close) => <CertificateFilesDialog settings={status.settings} on_close={close} on_save={(files) => save({ ...draft, ...files }).then(close)} />);

  return (
    <>
      <SettingRow label="Let other web UIs reach this daemon" as_label>
        <Switch label="Let other web UIs reach this daemon" checked={status.settings.enabled} on_change={(on) => void save({ ...draft, enabled: on })} />
      </SettingRow>
      <SettingRow label="State">{state}</SettingRow>
      <SettingRow label="Address" hint="Where to listen: 0.0.0.0 for every network, or one address." as_label>
        <input type="text" spellCheck={false} placeholder="0.0.0.0" value={draft.host} onChange={(event) => set_draft({ ...draft, host: event.currentTarget.value })} onBlur={save_if_changed} />
      </SettingRow>
      <SettingRow label="Port" as_label>
        <input type="number" min={1} max={65535} value={draft.port} onChange={(event) => set_draft({ ...draft, port: Number(event.currentTarget.value) })} onBlur={save_if_changed} />
      </SettingRow>
      <SettingRow label="Certificate" hint={certificate_hint}>
        <span className="inline-row" style={controls}>
          {fingerprint !== "" && <CopyButton text={fingerprint} label="Copy" title="Copy the fingerprint" />}
          <button type="button" onClick={own_certificate}>{own ? "Use your own…" : "Change…"}</button>
        </span>
      </SettingRow>
      <form onSubmit={(event: FormEvent) => { event.preventDefault(); void set_owner_password(); }}>
        <SettingRow label="Owner password" hint={`${status.has_password ? "Set. Web UIs sign in with it." : "Not set yet. Web UIs sign in with it."} At least 10 characters.`} as_label>
          <span style={{ display: "flex", gap: "var(--space-3)", minWidth: 0 }}>
            <input type="password" autoComplete="new-password" style={{ flex: "1 1 auto", minWidth: 0 }} value={password} onChange={(event) => set_password(event.currentTarget.value)} />
            <button type="submit" style={{ flex: "none" }} disabled={password === ""}>{status.has_password ? "Change" : "Set"}</button>
          </span>
        </SettingRow>
      </form>
    </>
  );
}

// The user's own certificate and key, as PEM files, or the daemon's own again.
function CertificateFilesDialog({ settings, on_close, on_save }: { settings: Settings; on_close: () => void; on_save: (files: Pick<Settings, "certificate_file" | "key_file">) => Promise<void> }) {
  const [certificate_file, set_certificate_file] = useState(settings.certificate_file);
  const [key_file, set_key_file] = useState(settings.key_file);
  const ids = { certificate: useId(), key: useId() };
  return (
    <Dialog
      title="Use your own certificate"
      subtitle="Such as one from your own certificate authority, which browsers then trust without asking."
      on_close={on_close}
      form={{ on_submit: () => void on_save({ certificate_file, key_file }), submit_label: "Save", submit_disabled: certificate_file.trim() === "" || key_file.trim() === "" }}
      buttons={<>
        {settings.certificate_file !== "" && <button type="button" onClick={() => void on_save({ certificate_file: "", key_file: "" })}>Use the daemon's own</button>}
        <button type="button" onClick={on_close}>Cancel</button>
      </>}
    >
      <div className="form-rows">
        <FormRow label="Certificate file" id={ids.certificate} hint="A PEM file, the full chain.">
          <input id={ids.certificate} type="text" spellCheck={false} placeholder="/path/to/cert.pem" value={certificate_file} onChange={(event) => set_certificate_file(event.currentTarget.value)} />
        </FormRow>
        <FormRow label="Key file" id={ids.key} hint="Its private key, as a PEM file.">
          <input id={ids.key} type="text" spellCheck={false} placeholder="/path/to/key.pem" value={key_file} onChange={(event) => set_key_file(event.currentTarget.value)} />
        </FormRow>
      </div>
    </Dialog>
  );
}
