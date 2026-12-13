// Settings rows drawn from the settings' specs: each key's label, hint and control come from its `show`, so an app lists
// the keys a section holds instead of writing a row, a control and its save for each one.

// ── Imports ──────────────────────────────────────────────────────────────────

import { Fragment, useState } from "react";

import type { SettingControl, SettingSpec, Settings } from "../../settings.ts";
import { CommitInput, NumberField, Segmented, Select, Switch } from "./controls.tsx";
import { SettingRow } from "./layout.tsx";
import { attempt, show_error, toast } from "./toasts.tsx";

// ── Rows ─────────────────────────────────────────────────────────────────────

export interface SettingRowsProps {
  // Every spec the app declares, or only some; a key with no `show` is left out.
  specs: Record<string, SettingSpec>;
  // The keys to draw, in order.
  keys: readonly string[];
  settings: Settings;
  set_setting: (key: string, value: unknown) => Promise<void>;
  // Work a key's change does on the page beside saving it, run at once while the user's click or key press still counts
  // as theirs, before the save: such as asking the browser to allow notifications when reminders are turned on.
  on_change?: Readonly<Record<string, (value: unknown) => void>>;
}

// The rows of the keys given, each from its spec; a failed save shows as a bad toast and a switch flips back. A row with
// `enabled_when` is disabled while the setting it names holds anything else.
export function SettingRows({ specs, keys, settings, set_setting: save_setting, on_change = {} }: SettingRowsProps) {
  const set_setting = (key: string, value: unknown) => {
    on_change[key]?.(value);
    return save_setting(key, value);
  };
  return (
    <>
      {keys.map((key) => {
        const show = specs[key]?.show;
        if (!show) return null;
        const value_of = (name: string) => (name in settings ? settings[name] : specs[name]?.default);
        const when = show.enabled_when;
        const row = <SpecRow setting={key} label={show.label} hint={show.hint} control={show.control} value={value_of(key)} fallback={specs[key]?.default} set_setting={set_setting} />;
        if (!when) return <Fragment key={key}>{row}</Fragment>;
        // A fieldset disables every control inside it, a secret's buttons included; `contents` keeps it out of the layout.
        return (
          <fieldset key={key} disabled={value_of(when.key) !== (when.equals ?? true)} style={{ display: "contents" }}>
            {row}
          </fieldset>
        );
      })}
    </>
  );
}

interface SpecRowProps {
  setting: string;
  label: string;
  hint?: string;
  control: SettingControl;
  value: unknown;
  // The spec's default, which an emptied number field goes back to.
  fallback: unknown;
  set_setting: (key: string, value: unknown) => Promise<void>;
}

function SpecRow({ setting, label, hint, control, value, fallback, set_setting }: SpecRowProps) {
  const save = (next: unknown) => attempt(set_setting(setting, next));
  switch (control.kind) {
    case "switch":
      return (
        <SettingRow label={label} hint={hint} as_label>
          <Switch label={label} checked={value === true} on_change={(on) => set_setting(setting, on)} />
        </SettingRow>
      );
    case "select":
      return (
        <SettingRow label={label} hint={hint} as_label>
          <Select
            bare
            label={label}
            searchable={control.searchable}
            options={control.choices.map((choice): [string | number, string] => [choice.value, choice.label])}
            value={value as string | number}
            on_change={save}
          />
        </SettingRow>
      );
    case "segmented":
      return (
        <SettingRow label={label} hint={hint}>
          <Segmented label={label} choices={[...control.choices]} value={String(value)} on_change={save} />
        </SettingRow>
      );
    case "number":
      return (
        <SettingRow label={label} hint={hint}>
          <NumberField bare label={label} value={typeof value === "number" ? value : null} min={control.min} max={control.max} step={control.step} unit={control.unit} on_change={(next) => { if (next !== null) save(next); else if (typeof fallback === "number") save(fallback); }} />
        </SettingRow>
      );
    case "text":
      return (
        <SettingRow label={label} hint={hint}>
          <CommitInput aria-label={label} placeholder={control.placeholder} value={typeof value === "string" ? value : ""} on_commit={(event) => save(event.currentTarget.value.trim())} />
        </SettingRow>
      );
    case "secret":
      return <SecretRow setting={setting} label={label} hint={hint} placeholder={control.placeholder} is_set={typeof value === "string" && value !== ""} set_setting={set_setting} />;
  }
}

// ── Secrets ──────────────────────────────────────────────────────────────────

interface SecretRowProps {
  setting: string;
  label: string;
  hint?: string;
  placeholder?: string;
  is_set: boolean;
  set_setting: (key: string, value: unknown) => Promise<void>;
}

// Typed in and saved with a button; one already set is never shown again, only said to be set, and can be removed.
export function SecretRow({ setting, label, hint, placeholder = "", is_set, set_setting }: SecretRowProps) {
  const [typed, set_typed] = useState("");
  const name = label.toLowerCase();

  async function save(next: string, done: string): Promise<void> {
    try {
      await set_setting(setting, next);
      set_typed("");
      toast(done, { tone: "good" });
    } catch (error) {
      show_error(error);
    }
  }

  const state = is_set ? "One is set." : "None is set yet.";
  return (
    <SettingRow label={label} hint={hint ? `${hint} ${state}` : state}>
      <form
        className="inline-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (typed.trim()) void save(typed.trim(), `Saved the ${name}.`);
        }}
      >
        <input
          type="password"
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          placeholder={is_set ? "Enter a new one to replace it" : placeholder}
          value={typed}
          onChange={(event) => set_typed(event.currentTarget.value)}
        />
        <button type="submit" aria-label={`Save the ${name}`} disabled={!typed.trim()}>
          Save
        </button>
        {is_set && (
          <button type="button" aria-label={`Remove the ${name}`} onClick={() => void save("", `Removed the ${name}.`)}>
            Remove
          </button>
        )}
      </form>
    </SettingRow>
  );
}
