---
title: Plugins
description: Import and export plugins, an app's own plugins, the plugin host, adding a plugin and plugin folders.
sidebar:
  order: 19
---

# Plugins

A plugin adds to an app without changing its code: an export format, a video source, a part of a page. X-App holds the
plugin host, the manifest, the Plugins section of Settings, adding a plugin from a .zip or a web address, and loading plugins from a
folder, so an app writes only what its plugins may reach. The README's "Plugins" section is the map of the whole host.

The Application Standard's
[shared code page](https://x-tech-laboratories.github.io/standards/application/shared-code/) has the rules for plugins.

## Import and export plugins: nothing to declare

Every app takes two plugin kinds with nothing declared, `export` and `import` (`transfer_plugins`). An export plugin
provides an `ExportFormat` for one of the app's catalogues and an import plugin an `ImportFormat`; neither touches the
database. X-Tasks ships iCalendar this way:

```ts
import { define_transfer_plugin } from "@x-tech-laboratories/x-app/transfer_plugins";

export const icalendar_plugin = define_transfer_plugin({
  id: "x-tasks.icalendar",
  name: "iCalendar",
  version: "1.0.0",
  kind: "export",
  start(context) {
    context.provide("export_format", "icalendar", {
      catalogue: "tasks",
      label: "iCalendar",
      extension: "ics",
      media_type: "text/calendar",
      write: (tables, format_context) => write_icalendar(tables, format_context),
    });
  },
});

export const app = define_app({ /* ... */ transfer_plugins: [icalendar_plugin] });
```

X-App runs it beside the data on every host and lists its format after JSON's and CSV's in Settings' Import and export
section and in the `list_transfer_formats` call; an import goes through the same preview, choice and backup as JSON's.
An id of a built-in format (`json`, `csv`) is refused.

`render_app` gives every app's Settings a Plugins section, with these plugins and the added ones in it, and Add plugin…;
`#/plugins` and `#/settings/plugins` open it. An app that declares `plugin_kinds`, `plugin_manifests` or a `plugins`
setting has plugins of its own and gives the section their host, as below.

## An app's own plugins

An app that takes plugins of its own says once, in its shared types, what they may reach, and names their kinds in
`define_app`'s `plugin_kinds` (each an `id`, `label` and optional `description`):

```ts
import { create_plugin_host, define_plugin } from "@x-tech-laboratories/x-app/plugins";
import { page_plugin_storage } from "@x-tech-laboratories/x-app/app/web/page";

interface NotesApi {
  hooks: { "note.added": (note: Note) => void | Promise<void> };
  providers: { summariser: { label: string; summarise(text: string): Promise<string> } };
  slots: { note_sidebar: ComponentType<{ note: Note }> };
}

export const plugin_host = create_plugin_host<NotesApi>({
  app: { id: "x-notes", version: app.version },
  kinds: [...app.plugin_kinds],
  storage: page_plugin_storage(),
});
```

- **Hooks** are the app's own events. `host.call("note.added", note)` runs every handler; one that throws is reported
  and the rest still run, so a hook does not veto an action.
- **Providers** are named choices. `host.provider("summariser", chosen_id)?.value` gives the one picked, or the first.
- **Slots** are places in a page. `<PluginSlot host={plugin_host} name="note_sidebar" props={{ note }} />` from
  `web/react/plugins` draws what running plugins put there, each part behind an error boundary so one that throws is
  left out alone.
- **Commands** a plugin adds get shortcuts with `use_plugin_shortcuts(host)` and menu rows with `plugin_menu_items(host)`.

A plugin is a manifest and a `start(context)`, written with `define_plugin<NotesApi>`: `id`, `name`, semver `version`,
`kind`, the `app` and `app_versions` it is meant for, the plugins it `requires`, and its `settings` fields. Through the
context it calls `hook`, `provide`, `fill_slot`, `add_command`, `settings()` and `on_stop`. Everything it added is
taken back when it stops, is turned off or fails to start.

## What X-App does with the host

- Starts plugins in the order their `requires` need. A plugin for another app or app version is `unsupported`; one
  whose requirement is missing is `waiting` and starts when it arrives; one whose `start` threw is `failed`.
- With `page_plugin_storage()`, keeps on and off and every plugin's settings in the synced `plugins` setting, so every
  device agrees. A text field marked `secret` is drawn hidden and hidden from what other programs read.
- Given `plugins: { host: plugin_host }` in the app's pages, `render_app` adds the web side of every plugin in the
  host's plugins folder, starts the host before the pages draw, and draws Settings' Plugins section: every plugin in
  one table, grouped by kind, each opening in a dialog with its settings, Off/On switch and, for an added one, Remove.
  `panel: { slot }` draws what each plugin puts in that slot in its dialog, such as a sign-in.

## Adding a plugin

The owner adds a plugin under Settings, Plugins from a .zip of its folder or an https address (`plugin_install`). The zip
is checked for a `package.json` with `x-plugin` entries and paths that stay inside it, kept as a synced file named by
its hash, and listed in the synced `added_plugins` setting.

Every app gets this with nothing declared (`app/plugin_installs`): the server, the desktop daemon and Android answer the
`plugin_installs` host table (`list_added_plugins`, `add_plugin_from_url`, `add_plugin_file`, `remove_added_plugin`). The
server and desktop daemon unpack the added plugins into their plugins folder at start, after a restore and whenever sync
brings a change, then call the services' `plugins_changed` and tell the pages, which load again; Android unpacks their
web sides straight from the synced zips in its page storage. A folder it did not add is never removed.

## Plugin folders

A plugins folder holds one subfolder per plugin: a `package.json` with `"type": "module"` and
`"x-plugin": { "server": "dist/server.js", "web": "dist/web.js" }`, each side one bundled ESM file whose default export
is the plugin. The folder is the server config's `plugins_folder` (a `plugins` folder beside the database unless set)
or the desktop profile's.

- `plugin_folder`: `load_plugin_folder(folder, "server")` loads one side's plugins for the app's services, from
  `context.plugins_folder`. A broken subfolder gives a problem rather than a throw, and an entry leading outside its
  subfolder is refused.
- `server/plugin_files`: the server serves `/api/plugins/index.json`, listing the web entries, and each plugin's own
  files from its subfolder and nowhere else.
- `web/plugin_imports`: `load_plugin_modules` imports those entries from `data:` URLs, pointing their imports of
  modules the page shares with `share_modules`, such as React, at the page's own copies. A desktop window reads them
  through `bridge_fetch_text` over the desktop app's `read_plugin_file`, from the plugins folder of the daemon it works on. `render_app` does all this for an app's own host.

A web entry is imported from a `data:` URL, which X-App's build presets and `security_headers` allow in every app's
Content-Security-Policy. Added
and folder plugins run with the app's full rights and are not sandboxed.

## Modules

- `plugins`, `transfer_plugins`, `catalogues` (`ExportFormat`, `ImportFormat`)
- `web/react/plugins`, `app/web/plugins_section`, `app/web/page` (`page_plugin_storage`), `app/web/folder_plugins`
- `plugin_install`, `app/plugin_installs`, `app/plugin_installs_table`
- `plugin_folder`, `server/plugin_files`, `web/plugin_imports`
