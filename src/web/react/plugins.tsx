// The page's side of a plugin host: slots that draw what plugins put in them, their commands as shortcuts and menu items,
// and a settings section that turns each plugin on or off and edits its settings. A slot's contents are each kept behind
// react-error-boundary, chosen because React still catches render errors only in a class, which this library does not write.

import { Fragment, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ErrorBoundary } from "react-error-boundary";
import type { PluginApi, PluginHost, PluginState, PluginStatus, SettingField, SettingValue } from "../../plugins.ts";
import type { MenuItem } from "../menus.ts";
import { StateBadge, type Tone } from "./badges.tsx";
import { CommitInput, Select, Switch } from "./controls.tsx";
import { Dialog } from "./dialog.tsx";
import { SettingRow, SettingsGroup } from "./layout.tsx";
import { Empty } from "./states.tsx";
import { DataTable, type TableColumn } from "./table.tsx";
import { describe_keys, use_shortcuts } from "./shortcuts.ts";

export type { Plugin, PluginApi, PluginHost, PluginStatus } from "../../plugins.ts";

// Redraws the component whenever a plugin starts, stops or changes its settings, and returns every plugin's status.
export function use_plugins<Api extends PluginApi>(host: PluginHost<Api>): PluginStatus[] {
  useSyncExternalStore(host.watch.subscribe, host.watch.version);
  return host.list();
}

// ── Slots ────────────────────────────────────────────────────────────────────

type SlotsWithProps<Api extends PluginApi> = {
  [Slot in keyof NonNullable<Api["slots"]> & string]: NonNullable<Api["slots"]>[Slot] extends ComponentType<infer _Props> ? Slot : never;
}[keyof NonNullable<Api["slots"]> & string];

type PropsOf<Api extends PluginApi, Slot extends keyof NonNullable<Api["slots"]>> = NonNullable<Api["slots"]>[Slot] extends ComponentType<infer Props> ? Props : never;

interface PluginSlotProps<Api extends PluginApi, Slot extends SlotsWithProps<Api>> {
  host: PluginHost<Api>;
  name: Slot;
  props: PropsOf<Api, Slot>;
  // Drawn when no running plugin fills the slot.
  empty?: ReactNode;
  // Told when one plugin's part fails to draw; that part alone is left out.
  on_error?: (plugin_id: string, error: unknown) => void;
  // Draws only this plugin's part.
  plugin_id?: string;
}

// Draws each component running plugins put in the slot, in the order they started.
export function PluginSlot<Api extends PluginApi, Slot extends SlotsWithProps<Api>>({ host, name, props, empty = null, on_error, plugin_id: only }: PluginSlotProps<Api, Slot>) {
  use_plugins(host);
  const all = host.slot(name) as { plugin_id: string; value: ComponentType<PropsOf<Api, Slot>> }[];
  const parts = only === undefined ? all : all.filter((part) => part.plugin_id === only);
  if (parts.length === 0) return <>{empty}</>;
  return (
    <>
      {parts.map(({ plugin_id, value: Part }, index) => (
        <ErrorBoundary key={`${plugin_id}:${index}`} fallback={null} onError={(error) => on_error?.(plugin_id, error)}>
          <Part {...(props as PropsOf<Api, Slot> & object)} />
        </ErrorBoundary>
      ))}
    </>
  );
}

// ── Commands ─────────────────────────────────────────────────────────────────

// Binds every running plugin's command that has keys while the component is shown.
export function use_plugin_shortcuts<Api extends PluginApi>(host: PluginHost<Api>): void {
  use_plugins(host);
  use_shortcuts(host.commands().filter((command) => command.keys).map((command) => ({ keys: command.keys!, label: command.label, group: "Plugins", run: () => void command.run() })));
}

// The running plugins' commands as menu items, their keys as the hint.
export function plugin_menu_items<Api extends PluginApi>(host: PluginHost<Api>): MenuItem[] {
  return host.commands().map((command) => ({ label: command.label, hint: command.keys && describe_keys(command.keys), run: () => void command.run() }));
}

// ── Settings ─────────────────────────────────────────────────────────────────

const STATE_LABELS: Record<PluginState, [string, Tone]> = {
  running: ["On", "good"],
  off: ["Off", "none"],
  waiting: ["Waiting", "warn"],
  failed: ["Failed", "bad"],
  unsupported: ["Unsupported", "bad"],
};

// The settings page's Plugins section: a row per plugin with its version, state and on switch, then its own settings.
// A heading of null leaves it to the settings section the rows sit in; a plugin_id draws that plugin alone.
export function PluginSettings<Api extends PluginApi>({ host, heading = "Plugins", empty = "No plugins are installed.", plugin_id }: { host: PluginHost<Api>; heading?: ReactNode | null; empty?: ReactNode; plugin_id?: string }) {
  const statuses = use_plugins(host).filter(({ manifest }) => plugin_id === undefined || manifest.id === plugin_id);
  return (
    <SettingsGroup heading={heading} hint={statuses.length === 0 ? empty : undefined}>
      {statuses.map(({ manifest, state, problem }) => (
        <Fragment key={manifest.id}>
          <SettingRow
            label={<>{manifest.name} <span className="setting-hint">{manifest.version}</span> <StateBadge labels={STATE_LABELS} state={state} title={problem} /></>}
            hint={problem ?? manifest.description}
          >
            <Switch
              label={`Turn ${manifest.name} on`}
              checked={state !== "off" && state !== "unsupported"}
              disabled={state === "unsupported"}
              on_change={(on) => (on ? host.enable(manifest.id) : host.disable(manifest.id))}
            />
          </SettingRow>
          {(manifest.settings ?? []).map((field) => (
            <SettingRow key={field.key} label={field.label} hint={field.hint} as_label={field.type !== "choice"}>
              <SettingControl field={field} value={host.settings(manifest.id)[field.key] ?? field.default} on_change={(value) => void host.set_settings(manifest.id, { [field.key]: value })} />
            </SettingRow>
          ))}
        </Fragment>
      ))}
    </SettingsGroup>
  );
}

function SettingControl({ field, value, on_change }: { field: SettingField; value: SettingValue; on_change: (value: SettingValue) => void }) {
  switch (field.type) {
    case "switch":
      return <Switch label={field.label} checked={value === true} on_change={(on) => on_change(on)} />;
    case "choice":
      return <Select bare label={field.label} options={field.choices.map((choice) => [choice.value, choice.label])} value={String(value)} on_change={on_change} />;
    case "number":
      return (
        <CommitInput type="number" value={Number(value)} min={field.min} max={field.max} step={field.step}
          on_commit={(event) => { const next = event.currentTarget.valueAsNumber; if (Number.isFinite(next)) on_change(next); }} />
      );
    case "text":
      return <CommitInput type={field.secret ? "password" : "text"} autoComplete={field.secret ? "off" : undefined} value={String(value)} placeholder={field.placeholder} on_commit={(event) => on_change(event.currentTarget.value)} />;
  }
}

// ── Plugins table ────────────────────────────────────────────────────────────

const SOURCE_LABELS: Record<PluginStatus["source"], string> = { built_in: "Built in", added: "Added" };

export interface PluginsPageProps<Api extends PluginApi> {
  host: PluginHost<Api>;
  // Removes an added plugin; Remove shows only when it is given.
  on_remove?: (status: PluginStatus) => void | Promise<void>;
  // Buttons beside the search box.
  tools?: ReactNode;
  // Adds a plugin from a picked zip or a web address; given, Add plugin… opens a dialog offering what is given.
  on_add?: { file?: (bytes: Uint8Array, name: string) => Promise<unknown>; url?: (url: string) => Promise<unknown> };
  // The slot a plugin fills with its own controls, such as signing in, drawn in its dialog below its settings.
  panel?: { slot: string; props?: object };
}

// Picks a plugin's zip or takes its web address, showing why adding failed.
function AddPluginDialog({ on_add, on_close }: { on_add: NonNullable<PluginsPageProps<PluginApi>["on_add"]>; on_close: () => void }) {
  const [url, set_url] = useState("");
  const [problem, set_problem] = useState<string | null>(null);
  const [busy, set_busy] = useState(false);
  async function run(work: () => Promise<unknown>): Promise<void> {
    set_busy(true);
    set_problem(null);
    try {
      await work();
      on_close();
    } catch (error) {
      set_problem(error instanceof Error ? error.message : String(error));
    } finally {
      set_busy(false);
    }
  }
  return (
    <Dialog title="Add plugin" subtitle="A plugin is a .zip of its folder. It is added on every device you use." on_close={on_close} buttons={<button type="button" onClick={on_close}>Cancel</button>}>
      {on_add.file && (
        <SettingRow label="From a file" hint="Pick the plugin's .zip.">
          <input
            type="file"
            accept=".zip,application/zip"
            aria-label="Plugin file"
            disabled={busy}
            onChange={(event) => {
              const picked = event.currentTarget.files?.[0];
              if (picked) void run(async () => on_add.file!(new Uint8Array(await picked.arrayBuffer()), picked.name));
            }}
          />
        </SettingRow>
      )}
      {on_add.url && (
        <form className="inline-row" onSubmit={(event) => { event.preventDefault(); if (url.trim()) void run(() => on_add.url!(url.trim())); }}>
          <input aria-label="Plugin web address" type="url" placeholder="https://…/plugin.zip" value={url} onChange={(event) => set_url(event.target.value)} disabled={busy} style={{ flex: 1 }} />
          <button type="submit" className="primary" disabled={busy || !url.trim()}>Add</button>
        </form>
      )}
      {problem && <p className="error" role="alert">{problem}</p>}
    </Dialog>
  );
}

// Every plugin the app has in one table, searchable and grouped by kind, each with its kind, where it came from, its
// version and state and an on switch; a plugin opens in a dialog with its description, settings and Remove. It has no
// heading of its own, since the settings section it sits in names it.
export function PluginsPage<Api extends PluginApi>({ host, on_remove, tools, on_add, panel }: PluginsPageProps<Api>) {
  const statuses = use_plugins(host);
  const [open_id, set_open_id] = useState<string | null>(null);
  const [adding, set_adding] = useState(false);
  const kinds = new Map(host.kinds().map((kind) => [kind.id, kind.label]));
  const kind_of = (status: PluginStatus) => (status.manifest.kind ? kinds.get(status.manifest.kind) ?? status.manifest.kind : "Other");
  const is_on = (status: PluginStatus) => status.state !== "off" && status.state !== "unsupported";
  const toggle = (status: PluginStatus, on: boolean) => void (on ? host.enable(status.manifest.id) : host.disable(status.manifest.id));
  const columns: TableColumn<PluginStatus>[] = [
    {
      label: "Plugin",
      id: "name",
      cell: (status) => (
        <div>
          <strong>{status.manifest.name}</strong>
          {status.manifest.description && <div className="muted small">{status.manifest.description}</div>}
        </div>
      ),
      text: (status) => `${status.manifest.name} ${status.manifest.description ?? ""}`,
      sort: (status) => status.manifest.name.toLocaleLowerCase(),
    },
    { label: "Kind", id: "kind", cell: kind_of, text: kind_of, sort: kind_of },
    { label: "Source", id: "source", cell: (status) => SOURCE_LABELS[status.source], text: (status) => SOURCE_LABELS[status.source] },
    { label: "Version", id: "version", cell: (status) => status.manifest.version, searchable: false },
    { label: "State", id: "state", cell: (status) => <StateBadge labels={STATE_LABELS} state={status.state} title={status.problem} />, text: (status) => STATE_LABELS[status.state][0] },
    {
      label: "On",
      id: "on",
      searchable: false,
      cell: (status) => (
        <span onClick={(event) => event.stopPropagation()}>
          <Switch label={`Turn ${status.manifest.name} on`} checked={is_on(status)} disabled={status.state === "unsupported"} on_change={(on) => toggle(status, on)} />
        </span>
      ),
    },
  ];
  const open = statuses.find((status) => status.manifest.id === open_id);
  const buttons = <>{tools}{on_add && <button type="button" onClick={() => set_adding(true)}>Add plugin…</button>}</>;
  return (
    <div>
      {adding && on_add && createPortal(<AddPluginDialog on_add={on_add} on_close={() => set_adding(false)} />, document.body)}
      {statuses.length === 0 && <Empty title="No plugins yet" hint={on_add && "Add plugin… takes a plugin's .zip file or web address."} />}
      {statuses.length === 0 && <div className="inline-row" style={{ justifyContent: "center" }}>{buttons}</div>}
      {statuses.length > 0 && <DataTable
        caption="Plugins"
        columns={columns}
        rows={statuses}
        row_key={(status) => status.manifest.id}
        search
        tools={buttons}
        group_by={kinds.size > 0 ? "kind" : undefined}
        on_row_click={(status) => set_open_id(status.manifest.id)}
      />}
      {/* Outside the section's card, which would draw a dialog's own cards as part of itself. */}
      {open && createPortal(
        <Dialog
          title={open.manifest.name}
          subtitle={`${kind_of(open)} · ${SOURCE_LABELS[open.source]} · ${open.manifest.version} · ${open.manifest.id}`}
          actions={<Switch label={`Turn ${open.manifest.name} on`} checked={is_on(open)} disabled={open.state === "unsupported"} on_change={(on) => toggle(open, on)} />}
          on_close={() => set_open_id(null)}
          buttons={
            <>
              {on_remove && open.source === "added" && <button type="button" className="danger" onClick={() => void Promise.resolve(on_remove(open)).then(() => set_open_id(null))}>Remove</button>}
              <button type="button" className="primary" onClick={() => set_open_id(null)}>Done</button>
            </>
          }
        >
          {open.manifest.description && <p>{open.manifest.description}</p>}
          {open.problem && <p className="muted">{open.problem}</p>}
          {(open.manifest.settings ?? []).length > 0 && (
            <SettingsGroup heading={null}>
              {(open.manifest.settings ?? []).map((field) => (
                <SettingRow key={field.key} label={field.label} hint={field.hint} as_label={field.type !== "choice"}>
                  <SettingControl field={field} value={host.settings(open.manifest.id)[field.key] ?? field.default} on_change={(value) => void host.set_settings(open.manifest.id, { [field.key]: value })} />
                </SettingRow>
              ))}
            </SettingsGroup>
          )}
          {panel && <PluginSlot host={host as never} name={panel.slot as never} plugin_id={open.manifest.id} props={(panel.props ?? {}) as never} />}
        </Dialog>,
        document.body,
      )}
    </div>
  );
}
