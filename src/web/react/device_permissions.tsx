// What this device allows each of your other devices, as the Sync section's device rows show it: a select of the
// templates with a sentence on the one chosen, the Custom dialog with a level per domain and per kept-apart scope, the
// line saying what the other device allows this one, and the select a link's accept step offers. On screen a grant is
// never named: a device "allows" another to do things. See docs/permissions.md.

import { useState } from "react";
import { permission_domains, permission_levels, permission_templates, type DevicePermissions, type PermissionDomain, type PermissionLevel, type PermissionScopes, type PermissionTemplate, type WrittenGrant } from "../../permissions.ts";
import { describe_call_error } from "../errors.ts";
import { Select } from "./controls.tsx";
import { Dialog } from "./dialog.tsx";
import { SettingRow } from "./layout.tsx";
import { toast } from "./toasts.tsx";

// The calls the rows make, as every app's page answers them.
export interface DevicePermissionsClient {
  list_device_permissions: () => Promise<DevicePermissions[]>;
  set_device_template: (device: string, template: PermissionTemplate) => Promise<DevicePermissions>;
  set_device_grant: (device: string, grant: string) => Promise<DevicePermissions>;
  remove_device_grant: (device: string, grant: string) => Promise<DevicePermissions>;
}

// The calls and the app's scopes, which the Custom dialog lists under their domains.
export interface DevicePermissionsOptions {
  client: DevicePermissionsClient;
  scopes: PermissionScopes;
}

// What the select shows: a template, or Custom for any other set.
export type AllowChoice = PermissionTemplate | "custom";

const template_order: PermissionTemplate[] = ["trusted", "portable", "managed", "read_only"];
const choice_options: [AllowChoice, string][] = [...template_order.map((template): [AllowChoice, string] => [template, permission_templates[template].label]), ["custom", "Custom"]];
const template_options: [PermissionTemplate, string][] = template_order.map((template) => [template, permission_templates[template].label]);

const domain_text: Record<PermissionDomain, { label: string; hint: (data_name: string) => string }> = {
  data: { label: "Data", hint: (data_name) => `The ${data_name} this device keeps.` },
  commands: { label: "Commands", hint: () => "Work it asks this device to do." },
  secrets: { label: "Secrets", hint: () => "Keys and passwords this device keeps." },
  devices: { label: "Devices", hint: () => "This device's list of devices and what it allows each." },
};

const level_options: [PermissionLevel, string][] = permission_levels.map((level) => [level, level === "none" ? "None" : level.charAt(0).toUpperCase() + level.slice(1)]);

// The choice a device's entry shows in the select.
export function choice_of(entry: Pick<DevicePermissions, "template"> | undefined): AllowChoice {
  return entry?.template ?? "custom";
}

// One sentence on what the choice lets the device do here.
export function choice_description(choice: AllowChoice, data_name: string, listed = true): string {
  if (!listed) return "May do nothing here yet.";
  switch (choice) {
    case "trusted": return "May do everything here, including change what your other devices may do.";
    case "portable": return `May change your ${data_name} and ask for everyday actions, but not settings or secrets.`;
    case "managed": return `May only change its own ${data_name} and use its own secrets, as a server that does work.`;
    case "read_only": return `May see your ${data_name} and your devices, but change nothing.`;
    case "custom": return "May do what you chose for it under Custom.";
  }
}

// The other half of the link: what that device allows this one, from the list it published.
export function allows_text(entry: Pick<DevicePermissions, "allows_this_device"> | undefined): string {
  const theirs = entry?.allows_this_device;
  if (!theirs) return "Allows this device: not known yet";
  return `Allows this device: ${theirs.template ? permission_templates[theirs.template].label : "Custom"}`;
}

function error_toast(error: unknown): void {
  toast(describe_call_error(error), { tone: "bad" });
}

// ── The select on a device's row ─────────────────────────────────────────────

export interface AllowSelectProps {
  name: string;
  entry: DevicePermissions | undefined;
  data_name: string;
  // Called with the template picked; Custom calls on_custom instead and changes nothing by itself.
  on_template: (template: PermissionTemplate) => void;
  on_custom: () => void;
}

// What this device allows another, with a sentence on the choice under it.
export function AllowSelect({ name, entry, data_name, on_template, on_custom }: AllowSelectProps) {
  const choice = choice_of(entry);
  return (
    <span className="allow-select" style={{ display: "grid", gap: "var(--space-1)", justifyItems: "start", maxWidth: "20rem" }}>
      <Select bare label={`What ${name} may do here`} options={choice_options} value={choice} on_change={(picked) => (picked === "custom" ? on_custom() : on_template(picked))} />
      <span className="setting-hint">{choice_description(choice, data_name, entry?.listed !== false)}</span>
    </span>
  );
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

const done_text = "Done";

export interface CustomDialogProps {
  name: string;
  entry: DevicePermissions;
  options: DevicePermissionsOptions;
  data_name: string;
  on_change: (entry: DevicePermissions) => void;
  on_close: () => void;
}

// Every level this device allows another, one per domain and one per scope kept apart, each saved as it changes.
export function CustomDialog({ name, entry, options, data_name, on_change, on_close }: CustomDialogProps) {
  const [current, set_current] = useState(entry);
  const [busy, set_busy] = useState(false);

  async function change(domain: PermissionDomain, scope: string | undefined, level: PermissionLevel): Promise<void> {
    const named = `${domain}${scope ? `.${scope}` : ""}`;
    set_busy(true);
    try {
      const next = level === "none" ? await options.client.remove_device_grant(current.device, named) : await options.client.set_device_grant(current.device, `${named}:${level}`);
      set_current(next);
      on_change(next);
    } catch (error) {
      error_toast(error);
    } finally {
      set_busy(false);
    }
  }

  return (
    <Dialog title={`What ${name} may do here`} subtitle="Each level includes the ones above it in the list, and Manage reaches the parts kept apart too." on_close={on_close} buttons={<button type="button" className="accent" onClick={on_close}>{done_text}</button>}>
      {permission_domains.map((domain) => (
        <div key={domain} className="allow-domain">
          <SettingRow label={domain_text[domain].label} hint={domain_text[domain].hint(data_name)}>
            <Select bare label={`${domain_text[domain].label} for ${name}`} options={level_options} value={level_in(current.grants, domain)} disabled={busy} on_change={(level) => void change(domain, undefined, level)} />
          </SettingRow>
          {scopes_shown(options.scopes, current.grants, domain).map((scope) => (
            <div key={scope.id} style={{ paddingInlineStart: "var(--space-5)" }}>
              <SettingRow label={scope.label} hint="Kept apart: allowed only here, or by Manage above.">
                <Select bare label={`${scope.label} for ${name}`} options={level_options} value={level_in(current.grants, domain, scope.id)} disabled={busy} on_change={(level) => void change(domain, scope.id, level)} />
              </SettingRow>
            </div>
          ))}
        </div>
      ))}
    </Dialog>
  );
}

// ── Linking ──────────────────────────────────────────────────────────────────

// The template this device gives a device it is linking with, Portable unless changed.
export function LinkAllowSelect({ name, value, on_change }: { name: string; value: PermissionTemplate; on_change: (template: PermissionTemplate) => void }) {
  return (
    <label className="inline-row">
      <span>{`Allow ${name}`}</span>
      <Select bare label={`Allow ${name}`} options={template_options} value={value} on_change={on_change} />
    </label>
  );
}
