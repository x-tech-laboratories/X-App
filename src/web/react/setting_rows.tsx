// Settings rows drawn from the settings' specs: each key's label, hint and control come from its `show`, so an app lists
// the keys a section holds instead of writing a row, a control and its save for each one.

// ── Imports ──────────────────────────────────────────────────────────────────

import { Fragment, useEffect, useState } from "react";

import type { SettingChoice, SettingControl, SettingSpec, Settings } from "../../settings.ts";
import { CommitInput, is_segmented, NumberField, Segmented, Select, Switch } from "./controls.tsx";
import { SettingRow } from "./layout.tsx";
import { attempt, show_error, toast } from "./toasts.tsx";

// ── Live parts ───────────────────────────────────────────────────────────────

// What a row takes from the page as it runs, over its spec: words or choices worked out from other settings or loaded
// from the app, such as a hint with today's use, a list of engines or a unit that follows another setting.
export interface LiveShow {
  label?: string;
  hint?: string;
  // In place of the spec's choices, for a select or segmented control.
  choices?: readonly SettingChoice[];
  // A number's unit and bounds, in the unit shown.
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  // Shown while nothing is stored, in place of the spec's default, such as the body weight's unit for the lifted one.
  default?: unknown;
  // A number shown in another unit than it is stored in: from the stored value to the one shown, and back.
  to_shown?: (stored: number) => number;
  to_stored?: (shown: number) => number;
}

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
  // A key's live parts worked out from the settings on each draw, such as a unit that follows another setting.
  derive?: Readonly<Record<string, (settings: Settings) => LiveShow>>;
  // A key's live parts loaded from the app, once drawn and again whenever the settings change, such as the engines to
  // pick from or a hint with today's use; the row shows its spec until they come.
  load?: Readonly<Record<string, (settings: Settings) => Promise<LiveShow>>>;
}

// The rows of the keys given, each from its spec and its live parts; a failed save shows as a bad toast and a switch
// flips back. A row with `enabled_when` is disabled while the setting it names holds anything else.
export function SettingRows({ specs, keys, settings, set_setting: save_setting, on_change = {}, derive = {}, load = {} }: SettingRowsProps) {
  const set_setting = (key: string, value: unknown) => {
    on_change[key]?.(value);
    return save_setting(key, value);
  };
  const loaded = use_loaded(keys, load, settings);
  return (
    <>
      {keys.map((key) => {
        const show = specs[key]?.show;
        if (!show) return null;
        const live: LiveShow = { ...loaded[key], ...derive[key]?.(settings) };
        const fallback = "default" in live ? live.default : specs[key]?.default;
        const value = key in settings ? settings[key] : fallback;
        const value_of = (name: string) => (name in settings ? settings[name] : specs[name]?.default);
        const when = show.enabled_when;
        const row = <SpecRow setting={key} label={live.label ?? show.label} hint={live.hint ?? show.hint} control={with_live(show.control, live)} live={live} value={value} fallback={fallback} set_setting={set_setting} />;
        if (!when) return <Fragment key={key}>{row}</Fragment>;
        // A fieldset disables every control inside it, a secret's field included; `contents` keeps it out of the layout.
        return (
          <fieldset key={key} disabled={value_of(when.key) !== (when.equals ?? true)} style={{ display: "contents" }}>
            {row}
          </fieldset>
        );
      })}
    </>
  );
}

// Each loaded key's live parts, asked for again when the settings change; a late answer for older settings is dropped.
function use_loaded(keys: readonly string[], load: Readonly<Record<string, (settings: Settings) => Promise<LiveShow>>>, settings: Settings): Record<string, LiveShow> {
  const [loaded, set_loaded] = useState<Record<string, LiveShow>>({});
  const wanted = keys.filter((key) => load[key]);
  useEffect(() => {
    let current = true;
    for (const key of wanted) {
      load[key]!(settings).then(
        (live) => current && set_loaded((before) => ({ ...before, [key]: live })),
        (error: unknown) => current && show_error(error),
      );
    }
    return () => {
      current = false;
    };
    // The loaders are read fresh each time; only the settings and the keys loaded ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings, wanted.join("\n")]);
  return loaded;
}

// The spec's control with the live choices, unit and bounds put in.
function with_live(control: SettingControl, live: LiveShow): SettingControl {
  if ((control.kind === "select" || control.kind === "segmented") && live.choices) return { ...control, choices: live.choices } as SettingControl;
  if (control.kind === "number") return { ...control, ...pick_defined({ unit: live.unit, min: live.min, max: live.max, step: live.step }) };
  return control;
}

function pick_defined<Shape extends object>(shape: Shape): Partial<Shape> {
  return Object.fromEntries(Object.entries(shape).filter(([, value]) => value !== undefined)) as Partial<Shape>;
}

// A select's choices with the stored value kept when it is not among them, shown as it is, such as a currency code
// the list does not know; nothing stored adds nothing.
export function choices_keeping(choices: readonly SettingChoice[], value: unknown): readonly SettingChoice[] {
  if (value === undefined || value === null || value === "" || choices.some((choice) => choice.value === value)) return choices;
  return [...choices, { value: value as string | number, label: String(value) }];
}

interface SpecRowProps {
  setting: string;
  label: string;
  hint?: string;
  control: SettingControl;
  live: LiveShow;
  value: unknown;
  // The default, which an emptied number or time field goes back to.
  fallback: unknown;
  set_setting: (key: string, value: unknown) => Promise<void>;
}

function SpecRow({ setting, label, hint, control, live, value, fallback, set_setting }: SpecRowProps) {
  const save = (next: unknown) => attempt(set_setting(setting, next));
  switch (control.kind) {
    case "switch":
      return (
        <SettingRow label={label} hint={hint} as_label>
          <Switch label={label} checked={value === true} on_change={(on) => set_setting(setting, on)} />
        </SettingRow>
      );
    case "select":
    case "segmented": {
      const choices = choices_keeping(control.choices, value);
      const searchable = control.kind === "select" && control.searchable === true;
      if (!searchable && is_segmented(choices.length)) {
        return (
          <SettingRow label={label} hint={hint}>
            <Segmented label={label} choices={choices.map((choice) => ({ value: String(choice.value), label: choice.label }))} value={String(value)} on_change={(picked) => save(choices.find((choice) => String(choice.value) === picked)?.value ?? picked)} />
          </SettingRow>
        );
      }
      return (
        <SettingRow label={label} hint={hint} as_label>
          <Select bare label={label} searchable={searchable} options={choices.map((choice): [string | number, string] => [choice.value, choice.label])} value={value as string | number} on_change={save} />
        </SettingRow>
      );
    }
    case "number": {
      const to_shown = live.to_shown ?? ((stored: number) => stored);
      const to_stored = live.to_stored ?? ((shown: number) => shown);
      return (
        <SettingRow label={label} hint={hint}>
          <NumberField
            bare
            label={label}
            value={typeof value === "number" ? to_shown(value) : null}
            min={control.min}
            max={control.max}
            step={control.step}
            unit={control.unit}
            zero_word={control.zero_word}
            on_change={(next) => {
              if (next !== null) save(to_stored(next));
              else if (typeof fallback === "number") save(fallback);
            }}
          />
        </SettingRow>
      );
    }
    case "text":
      return (
        <SettingRow label={label} hint={hint}>
          <CommitInput aria-label={label} placeholder={control.placeholder} autoComplete={control.autocomplete} value={typeof value === "string" ? value : ""} on_commit={(event) => save(event.currentTarget.value.trim())} />
        </SettingRow>
      );
    case "time":
      return (
        <SettingRow label={label} hint={hint}>
          <CommitInput
            aria-label={label}
            type="time"
            value={typeof value === "string" ? value : ""}
            on_commit={(event) => {
              const next = event.currentTarget.value;
              if (next) {
                if (next !== value) save(next);
              } else if (typeof fallback === "string") save(fallback);
            }}
          />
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

// Typed in and saved once the field is left or on Enter, like every other row; one already set is never shown again,
// only said to be set, and can be removed. Leaving the field empty keeps what is set.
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
      <div className="inline-row">
        <input
          type="password"
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          placeholder={is_set ? "Enter a new one to replace it" : placeholder}
          value={typed}
          onChange={(event) => set_typed(event.currentTarget.value)}
          onBlur={() => {
            if (typed.trim()) void save(typed.trim(), `Saved the ${name}.`);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        {is_set && (
          <button type="button" aria-label={`Remove the ${name}`} onClick={() => void save("", `Removed the ${name}.`)}>
            Remove
          </button>
        )}
      </div>
    </SettingRow>
  );
}
