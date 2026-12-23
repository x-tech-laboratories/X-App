// What this device allows each of your other devices: the word a device's row shows, and the device's Access dialog,
// with a choice from No access to Full access or Custom (whose levels per domain and per kept-apart scope open in
// place), and what the other device allows this one. The words for the choices are kept in one table, access_choices.
// On screen a grant is never named: a device "may" do things. The dialog also follows a device, and an entry taken from
// a followed device shows who set it, its choices fixed here. See docs/permissions.md.

import { Fragment, useEffect, useId, useState } from "react";
import { permission_domains, permission_levels, type DevicePermissions, type PermissionDomain, type PermissionLevel, type PermissionScopes, type PermissionTemplate, type WrittenGrant } from "../../permissions.ts";
import { describe_call_error } from "../errors.ts";
import { Select, Switch } from "./controls.tsx";
import { Dialog } from "./dialog.tsx";
import { SettingRow } from "./layout.tsx";
import { toast } from "./toasts.tsx";
import { ask_and_follow, type RequestClient } from "../requests.ts";

// The calls the dialog makes, as every app's page answers them.
export interface DevicePermissionsClient {
  list_device_permissions: () => Promise<DevicePermissions[]>;
  set_device_template: (device: string, template: PermissionTemplate) => Promise<DevicePermissions>;
  set_device_grant: (device: string, grant: string) => Promise<DevicePermissions>;
  remove_device_grant: (device: string, grant: string) => Promise<DevicePermissions>;
  unlist_device: (device: string) => Promise<DevicePermissions>;
  follow_device: (device: string) => Promise<DevicePermissions>;
  unfollow_device: (device: string) => Promise<DevicePermissions>;
}

// The calls and the app's scopes, which Custom lists under their domains.
export interface DevicePermissionsOptions {
  client: DevicePermissionsClient;
  scopes: PermissionScopes;
}

// What a device may do here: no access for a device not listed, a template, or Custom for any other set.
export type AccessChoice = "no_access" | PermissionTemplate | "custom";

// Every choice with its name and its one sentence, from the least a device may do to the most, Custom last.
// A choice's sentence is shown whole, not cut at two lines as a row's hint is.
const whole_sentence = { display: "block" } as const;

export const access_choices: readonly { id: AccessChoice; label: string; sentence: (data_name: string) => string }[] = [
  { id: "no_access", label: "No access", sentence: () => "Gets nothing from this device until you choose." },
  { id: "view_only", label: "View only", sentence: (data_name) => `Sees your ${data_name} and what was done, and changes nothing.` },
  { id: "execute_only", label: "Execute only", sentence: () => "Does the work it is asked and keeps its own records; sees nothing else and asks nothing. For a server." },
  { id: "standard", label: "Standard", sentence: (data_name) => `Changes your ${data_name} and asks for everyday actions; no settings, secrets or sensitive actions. For a phone or anything that can be lost.` },
  { id: "full_access", label: "Full access", sentence: () => "May do everything here, including changing what your other devices may do." },
  { id: "custom", label: "Custom", sentence: () => "May do what you choose below, part by part." },
];

const choice = (id: AccessChoice) => access_choices.find((each) => each.id === id)!;

const domain_text: Record<PermissionDomain, { label: string; hint: (data_name: string) => string }> = {
  data: { label: "Data", hint: (data_name) => `The ${data_name} this device keeps.` },
  commands: { label: "Commands", hint: () => "Work it asks this device to do." },
  secrets: { label: "Secrets", hint: () => "Keys and passwords this device keeps." },
  devices: { label: "Devices", hint: () => "This device's list of devices and what it allows each." },
};

const level_options: [PermissionLevel, string][] = permission_levels.map((level) => [level, level === "none" ? "None" : level.charAt(0).toUpperCase() + level.slice(1)]);

// The choice an entry stands for.
export function choice_of(entry: Pick<DevicePermissions, "template" | "listed"> | undefined): AccessChoice {
  if (!entry?.listed) return "no_access";
  return entry.template ?? "custom";
}

// The word a device's row shows for what it may do here.
export function access_label(entry: Pick<DevicePermissions, "template" | "listed"> | undefined): string {
  return choice(choice_of(entry)).label;
}

// One sentence on what a choice lets the device do here.
export function choice_description(id: AccessChoice, data_name: string): string {
  return choice(id).sentence(data_name);
}

// What that device allows this one, from the list it published.
export function allows_text(entry: Pick<DevicePermissions, "allows_this_device"> | undefined): string {
  const theirs = entry?.allows_this_device;
  if (!theirs) return "Not known yet";
  return choice(theirs.template ?? "custom").label;
}

function error_toast(error: unknown): void {
  toast(describe_call_error(error), { tone: "bad" });
}

// ── Custom ───────────────────────────────────────────────────────────────────

// The level a holder has for a domain's ordinary part, or for one scope named by its grants.
function level_in(grants: readonly WrittenGrant[], domain: PermissionDomain, scope?: string): PermissionLevel {
  return grants.find((grant) => grant.domain === domain && grant.scope === scope)?.level ?? "none";
}

// The scopes a domain shows under it: the ones the app keeps apart, and any its grants name.
export function scopes_shown(scopes: PermissionScopes, grants: readonly WrittenGrant[], domain: PermissionDomain): { id: string; label: string }[] {
  const declared = scopes[domain] ?? {};
  const named = grants.filter((grant) => grant.domain === domain && grant.scope !== undefined).map((grant) => grant.scope!);
  const ids = [...new Set([...Object.keys(declared).filter((id) => declared[id]!.sensitive === true), ...named])];
  return ids.map((id) => ({ id, label: declared[id]?.label ?? id.replaceAll("_", " ") }));
}

// ── The Access dialog ────────────────────────────────────────────────────────

const done_text = "Done";
const may_do_here = "What it may do on this device";
const may_do_there = "What this device may do on it";
const followed_note = "It has Full access while you follow it.";
const follow_text = { label: "Follow this device", sentence: "Take the list of devices and what each may do from it. It gets Full access here." };

// Who set an entry taken from followed devices, and how to change it here, by their names.
export function set_by_text(names: readonly string[]): { set_by: string; change: string } {
  const named = names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
  return { set_by: `Set by ${named}`, change: `Stop following ${named} to change it here.` };
}

// An entry for a device this device does not list.
function unlisted(device: string): DevicePermissions {
  return { device, listed: false, template: null, grants: [], allows_this_device: null, followed: false, set_by: [] };
}

export interface AccessSectionsProps {
  name: string;
  device: string;
  options: DevicePermissionsOptions;
  data_name: string;
  // Told of each change, so the row shows it at once.
  on_change?: (entry: DevicePermissions) => void;
  // A device's name by its id, for the followed devices that set an entry; the id is shown without it.
  name_of?: (device: string) => string | undefined;
  // A token is revoked rather than given No access, follows nothing and is allowed nothing elsewhere; a device unless set.
  holder_kind?: "device" | "token";
}

export interface AccessDialogProps extends AccessSectionsProps {
  on_close: () => void;
  // Asks the device to answer, for the Ping button under its name; no button unless set.
  requests?: RequestClient;
}

// One device's access in its own dialog, opened from its row.
export function AccessDialog({ on_close, requests, ...props }: AccessDialogProps) {
  return (
    <Dialog title={props.name} on_close={on_close} buttons={<button type="button" className="accent" onClick={on_close}>{done_text}</button>}>
      {requests && <PingRow client={requests} device={props.device} name={props.name} />}
      <AccessSections {...props} />
    </Dialog>
  );
}

export const ping_text = {
  button: "Ping",
  asking: "Asking…",
  answered: (seconds: string) => `Answered in ${seconds} s`,
  no_answer: "No answer",
  refused: (name: string) => `Not allowed on ${name}`,
};

type PingShown = { step: "idle" } | { step: "asking" } | { step: "answered"; ms: number } | { step: "no_answer" } | { step: "refused" } | { step: "failed"; reason: string };

// Asks the device to answer and says how it went: how long it took, that it did not answer in time, or that it refused.
export function PingRow({ client, device, name }: { client: RequestClient; device: string; name: string }) {
  const [shown, set_shown] = useState<PingShown>({ step: "idle" });

  async function ping(): Promise<void> {
    set_shown({ step: "asking" });
    try {
      const { view, took_ms } = await ask_and_follow(client, device, "ping");
      if (view?.state === "done") set_shown({ step: "answered", ms: took_ms });
      else if (view?.state === "refused") set_shown({ step: "refused" });
      else if (view?.state === "failed") set_shown({ step: "failed", reason: view.reason ?? "" });
      else set_shown({ step: "no_answer" });
    } catch (error) {
      set_shown({ step: "failed", reason: describe_call_error(error) });
    }
  }

  const text = { idle: "", asking: ping_text.asking, answered: shown.step === "answered" ? ping_text.answered((shown.ms / 1000).toFixed(1)) : "", no_answer: ping_text.no_answer, refused: ping_text.refused(name), failed: shown.step === "failed" ? shown.reason : "" }[shown.step];
  const tone = { idle: "", asking: "", answered: "tone-good", no_answer: "tone-warn", refused: "tone-bad", failed: "tone-bad" }[shown.step];
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-5)", marginBlockEnd: "var(--space-6)" }}>
      <button type="button" disabled={shown.step === "asking"} onClick={() => void ping()}>{ping_text.button}</button>
      <span className={tone || "setting-hint"} role="status">{text}</span>
    </div>
  );
}

// One device's access, a choice saved at once with Custom's levels in place; its own dialog and the link dialog show it.
export function AccessSections({ name, device, options, data_name, on_change, name_of, holder_kind = "device" }: AccessSectionsProps) {
  const is_token = holder_kind === "token";
  const [entry, set_entry] = useState<DevicePermissions | null>(null);
  const [custom_open, set_custom_open] = useState(false);
  const [busy, set_busy] = useState(false);
  const group = useId();

  useEffect(() => {
    void options.client.list_device_permissions().then((entries) => set_entry(entries.find((each) => each.device === device) ?? unlisted(device)), error_toast);
  }, [options, device]);

  async function save(work: () => Promise<DevicePermissions>): Promise<void> {
    set_busy(true);
    try {
      const next = await work();
      set_entry(next);
      on_change?.(next);
    } catch (error) {
      error_toast(error);
    } finally {
      set_busy(false);
    }
  }

  function pick(id: AccessChoice): void {
    if (id === "custom") return set_custom_open(true);
    set_custom_open(false);
    void save(() => (id === "no_access" ? options.client.unlist_device(device) : options.client.set_device_template(device, id)));
  }

  function change(domain: PermissionDomain, scope: string | undefined, level: PermissionLevel): void {
    const named = `${domain}${scope ? `.${scope}` : ""}`;
    void save(() => (level === "none" ? options.client.remove_device_grant(device, named) : options.client.set_device_grant(device, `${named}:${level}`)));
  }

  const picked: AccessChoice = custom_open ? "custom" : choice_of(entry ?? undefined);
  // An entry a followed device set is shown, not changed, here.
  const named = entry && entry.set_by.length > 0 ? set_by_text(entry.set_by.map((id) => name_of?.(id) ?? id)) : null;
  // A followed device keeps Full access, shown as its one choice like an entry a followed device set.
  const set_by = entry?.followed ? { set_by: "", change: followed_note } : named;
  const fixed = !entry || busy || set_by !== null;
  return (
    <>
      <h3 className="settings-heading">{may_do_here}</h3>
      {set_by && <p className="setting-hint" role="note">{set_by.set_by && <><strong>{set_by.set_by}</strong>. </>}{set_by.change}</p>}
      {set_by && (
        <div className="setting-row">
          <span className="setting-text">
            <span className="setting-label">{choice(picked).label}</span>
            <span className="setting-hint" style={whole_sentence}>{choice(picked).sentence(data_name)}</span>
          </span>
        </div>
      )}
      {!set_by && <div role="radiogroup" aria-label={may_do_here}>
        {access_choices.filter((each) => !is_token || each.id !== "no_access").map((each) => (
          <label key={each.id} className="setting-row" style={{ gridTemplateColumns: "auto minmax(0, 1fr)", alignItems: "start", cursor: "pointer" }}>
            <input type="radio" name={group} value={each.id} checked={picked === each.id} disabled={fixed} onChange={() => pick(each.id)} style={{ marginBlockStart: "0.2em" }} />
            <span className="setting-text">
              <span className="setting-label">{each.label}</span>
              <span className="setting-hint" style={whole_sentence}>{each.sentence(data_name)}</span>
            </span>
          </label>
        ))}
      </div>}
      {picked === "custom" && entry && (
        <div className="access-custom" style={{ paddingInlineStart: "var(--space-6)" }}>
          {permission_domains.map((domain) => (
            <Fragment key={domain}>
              <SettingRow label={domain_text[domain].label} hint={domain_text[domain].hint(data_name)}>
                <Select bare label={`${domain_text[domain].label} for ${name}`} options={level_options} value={level_in(entry.grants, domain)} disabled={fixed} on_change={(level) => change(domain, undefined, level)} />
              </SettingRow>
              {scopes_shown(options.scopes, entry.grants, domain).map((scope) => (
                <SettingRow key={scope.id} label={`${domain_text[domain].label}: ${scope.label}`} hint={`Kept apart from the rest of ${domain_text[domain].label}: allowed only here, or by Manage on it.`}>
                  <Select bare label={`${scope.label} for ${name}`} options={level_options} value={level_in(entry.grants, domain, scope.id)} disabled={fixed} on_change={(level) => change(domain, scope.id, level)} />
                </SettingRow>
              ))}
            </Fragment>
          ))}
        </div>
      )}
      {entry && !is_token && (
        <SettingRow label={follow_text.label} hint={follow_text.sentence}>
          <Switch label={follow_text.label} checked={entry.followed} disabled={busy} on_change={(on) => save(() => (on ? options.client.follow_device(device) : options.client.unfollow_device(device)))} />
        </SettingRow>
      )}
      {!is_token && <h3 className="settings-heading" style={{ marginBlockStart: "var(--space-5)" }}>{may_do_there}</h3>}
      {!is_token && <p className="setting-hint">{entry ? allows_text(entry) : ""}</p>}
    </>
  );
}
