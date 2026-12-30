// The theme's rows under Settings → General → Appearance: this device's own choice, and the synced theme the devices that
// follow it show, in an app that syncs.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useState } from "react";

import { i18n } from "../../message_catalogue.ts";
import type { SettingSpec } from "../../settings.ts";
import { use_language } from "../../web/react/language.ts";
import { SettingRows } from "../../web/react/setting_rows.tsx";
import { read_synced_theme, type DeviceTheme, type ThemeChoice } from "../../web/theme.ts";
import { theme_key } from "../define.ts";
import type { PageSettingsProps } from "./settings_page.tsx";

// ── Rows ─────────────────────────────────────────────────────────────────────

const device_theme = "device_theme";

export function ThemeRows({ theme, settings, set_setting }: PageSettingsProps & { theme: ThemeChoice<DeviceTheme> }) {
  use_language();
  const [picked, set_picked] = useState(theme.get);
  useEffect(() => theme.on_change(set_picked), [theme]);

  const syncs = theme.choices?.includes("synced") === true;
  const own_choices = [
    { value: "light", label: i18n._("Light") },
    { value: "dark", label: i18n._("Dark") },
    { value: "system", label: i18n._("Follow device") },
  ];
  const specs: Record<string, SettingSpec> = {
    [device_theme]: {
      show: {
        label: i18n._("Theme on this device"),
        hint: i18n._("The theme button in the sidebar changes this too."),
        control: { kind: "select", choices: syncs ? [...own_choices, { value: "synced", label: i18n._("Follow synced") }] : own_choices },
      },
    },
    [theme_key]: {
      show: {
        label: i18n._("Synced theme"),
        hint: i18n._("For every device set to Follow synced."),
        control: { kind: "select", choices: own_choices },
      },
    },
  };
  return (
    <SettingRows
      specs={specs}
      keys={syncs ? [device_theme, theme_key] : [device_theme]}
      settings={{ [device_theme]: picked, [theme_key]: read_synced_theme(settings[theme_key]) ?? "system" }}
      set_setting={async (key, value) => (key === device_theme ? theme.set(value as DeviceTheme) : set_setting(key, value))}
    />
  );
}
