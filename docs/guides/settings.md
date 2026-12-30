---
title: Settings
description: Declaring an app's settings, settings kept on one device, keys for other services, and their rows on the Settings page.
sidebar:
  order: 5
---

Every app keeps its settings in one synced table of JSON values by key. A feature declares the settings it owns, each
with its default and how it is shown, and X-App gives the calls that read and write them, the settings file every app
exports and imports, and the rows on the Settings page.

## What the app declares

A feature's `settings`, or the app's own `settings` for those the whole app shares, is a table of `SettingSpec` by key.
Keys start with the feature's name, such as `notes.order`. `shown(label, control, hint?)` adds how the Settings page
draws one:

```ts
import { shown, type SettingSpec } from "@x-tech-laboratories/x-app/settings";

export const notes_settings: Record<string, SettingSpec> = {
  "notes.order": {
    default: "title",
    ...shown("Order notes by", { kind: "segmented", choices: [{ value: "title", label: "Title" }, { value: "added", label: "Date added" }] }),
  },
  "notes.compact": { default: false, local: true, ...shown("Compact list", { kind: "switch" }, "Shows more notes at once on this device.") },
  "notes.translation_api_key": { secret: true, ...shown("Translation service key", { kind: "secret" }) },
};

export const notes_feature = define_feature({
  id: "notes",
  // ...migrations, tables, methods and api as before
  settings: notes_settings,
});
```

A key declared twice, by two features or a feature and the app, throws when the app is defined.

### A spec's parts

| Field | What it does |
| --- | --- |
| `default` | The value read while the setting was never set. |
| `local` | This device's own, such as its backup schedule: never synced, exported or imported. |
| `secret` | Another service's key or token: read as hidden while set, kept when the hidden value comes back, left out of an export unless asked for, and never synced as an ordinary setting. |
| `secret_scope` | The Secrets scope a `secret` setting is in, X-App's sensitive `settings` unless named; a scope the app names is declared in `permission_scopes.secrets`, and `own` is refused. |
| `user_only` | Written only by the user at the app's own page; a token or an MCP client is refused. |
| `hide`, `keep` | What readers see in place of the stored value, and what is stored when a value comes back, for values that hold secrets inside them. |
| `show` | How the Settings page draws it: a label, a hint, a control and `enabled_when`. |

`settings_of(defaults, spec)` gives every key of a table of defaults the same spec, such as a feature's settings that
are all `user_only`.

### Controls

`show.control` picks the row's control by the kind of value: `switch`; `select` (with `searchable` for a long list);
`segmented` (two or three choices drawn as a segmented button, more as a select); `number` (with `min`, `max`, `step`,
`unit` and `zero_word`, such as "Off" at 0); `text` (with `placeholder` and `autocomplete`); `time` ("HH:MM"); and
`secret`, saved once the field is left and never shown again, only said to be set. `enabled_when: { key, equals }`
greys a row out while another setting holds anything else, such as `{ key: "notes.reminders" }`.

## How a setting appears on the Settings page

An app lists the keys each section holds and X-App draws the rows. Each page names its sections with `settings`:

```tsx
import { SettingRows } from "@x-tech-laboratories/x-app/web/react/setting_rows";

export const pages: AppPage[] = [{
  id: "notes",
  label: "Notes",
  view: () => <NotesView />,
  settings: ({ settings, set_setting }) => [{
    id: "notes",
    heading: "Notes",
    content: <SettingRows specs={notes_settings} keys={["notes.order", "notes.compact", "notes.translation_api_key"]} settings={settings} set_setting={set_setting} />,
  }],
}];
```

`SettingRows` draws each key from its `show`, in the order given, and saves a change at once; a failed save shows as a
toast and a switch flips back. A key with no `show` is left out. For what only the running page knows, it takes
`derive` (words or choices worked out from other settings), `load` (loaded from the app, such as a list to pick from)
and `on_change` (work done on the page beside the save).

The Settings page groups the sections: General first (Appearance, then `render_app`'s `general_settings`), then the
app's `settings_categories`, then one category per page with settings, then X-App's own sections where they apply,
such as Sync, History (for an app that keeps one), Import and export, Plugins, Backups, Notifications and the desktop
app's.

Each section has an address made of its id: `#/settings/sync` opens Settings with Sync in view, opening it if it is folded.
A link uses it as its `href`; a button calls `open_settings_section("sync")` from `app/web/settings_page`, which also
shows the section again when its address is the one already open. An id that is not there just opens Settings.

## Reading settings

- On the page, `use_settings()` loads every setting, those never set at their defaults, with secrets hidden.
- In a store call, `read_setting(database, key)` reads one stored value (undefined while never set), and
  `app.settings_store.value_of(database, key)` the value or its default.
- Other programs call `get_settings` and `set_setting` like any other call.

## What X-App does by itself

- Keeps the `settings (key, value)` table under the feature `settings`, with the `local` keys never sent by sync.
- Keeps `secret` settings out of ordinary sync. Each is sent sealed, beside an exchange, only to a device this one
  gives Secrets at Use in its scope, and taken only from a device given Secrets at Manage there; the newest write
  wins. Of the templates only Full access gives either for the scope `settings`; Standard, View only and Execute only
  are sent no secret setting. See [Permissions](../permissions.md), Secrets.
- Adds the calls `get_settings`, `set_setting`, `export_settings` and `import_settings` with their API descriptions.
- Hides secrets from every reader and keeps the stored one when the hidden value comes back.
- Refuses a token or an MCP client a write of a `user_only` setting, an export with secrets, and an import that holds
  a `user_only` setting.
- Writes the settings file as `{ app, kind: "settings", version, exported_at, settings }` and refuses one from another
  app or a newer version. An import ignores keys the app does not know and this device's own.
- Adds settings of its own: `history_days`, the device's `backup_schedule`, the plugins' settings, and the synced
  `theme` of an app that syncs.

### Theme

Settings → General → Appearance has two rows, which the app writes nothing for:

- **Theme on this device**: Light, Dark, Follow device or Follow synced. A new device starts on Follow synced. The choice
  is kept on the device (`<app>-theme-choice` in the page's storage), and the theme button in the sidebar changes it too.
- **Synced theme**: Light, Dark or Follow device, for every device set to Follow synced. It is the setting `theme`, whose
  values are `light`, `dark` and `system`.

A device keeps the synced theme it last saw, so a page opens in it before the settings are read. A device that has not
seen it yet reads it before it draws its first page, waiting at most a second.

A device that followed its own system before this choice existed is on Follow synced too, and looks the same until someone
sets a synced theme.

An app with `sync: false` has only the first row, without Follow synced, and starts on Follow device. A page on a server
whose config pins a scheme has neither row and no theme button.

Keep `synced_theme: true` in an app that already has it: a device that shared the theme then goes on following the synced
one. Without it, the light or dark such a device kept becomes its own choice. A new app leaves it out.

### About

Every app's Settings ends with an About section, which the app writes nothing for. It shows which build answers: the
app's name and version, the release's build number and the commit it was built from, the X-App version inside it,
the licence from `package.json` and a link to its `repository`, with a Copy button for all of it in one line. A value
the build did not stamp says Unknown. The daemon or server answers it through `get_about`, which a token may call too;
on a desktop whose window was built apart from its daemon, a second line says so.

The stamp comes from X-App's Vite configs (`build_stamp_plugin`), which write `build.json` beside each build and put
the same stamp into the page. The commit is `X_APP_COMMIT` (Nix passes the flake's revision), else `GITHUB_SHA` in CI,
else the checkout's `HEAD`; the build number is `X_APP_BUILD_NUMBER`, else the run number on GitHub Actions. A Nix
build knows its commit only when the app's flake passes it: `app = import ./app.nix // { revision = self.rev or
self.dirtyRev or null; };`.

`app/conformance` finds a setting whose key looks like a credential, or that is drawn as a `secret` control, but is not
marked `secret`, and checks that no secret shows in an export.

## The app's choices

- `settings_descriptions` and `setting_key_example` on `define_app`: the words of the settings calls for other programs.
- `settings_knows(key)`: keys with no spec of their own that an import still takes.
- `exports_secrets: true` on `render_app`: offers "Include keys and tokens" when exporting the settings.

## Rules

The Application Standard's rules on settings are on
[Data](https://x-tech-laboratories.github.io/standards/application/data/).

## Modules

- `settings`
- `web/react/setting_rows`
- `app/web/settings_page`
- `app/web/about_section`, `app/about`, `build_stamp`, `config/build_stamp`
- `app/web/page`
- `app/define`
- `app/conformance`
