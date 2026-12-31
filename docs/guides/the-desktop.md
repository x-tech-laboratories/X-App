---
title: The desktop
description: What an app's desktop window, background daemon, tray and packages do, and what an app says of them.
sidebar:
  order: 21
---

# The desktop

On a computer an app is two programs: a daemon that holds the database, sync, backups and the app's own work, and a
window that shows the page. The window talks to the daemon over a Unix socket with the same calls a browser makes to
the server, and closing the window leaves the daemon running. X-App runs both; the app hands in Electron and its
definition.

## What the app writes

A [one-object app](./manifest.md) writes nothing here: X-App makes the daemon, the window and the preload from the
object. What it says of them is under `daemon`, `desktop` and `package`; see
[the app's schema](./schema.md#the-desktop-android-and-packages). Options this page gives to `run_desktop` go in
`desktop`, and `services` and `routes` are `daemon`'s functions.

An app still on the older `define_app` writes three entry points:

```ts
// src/daemon/main.ts
import { run_daemon } from "@x-tech-laboratories/x-app/app/daemon";

import { app } from "../app.ts";

await run_daemon(app);
```

```ts
// src/main/index.ts
import * as electron from "electron";
import { run_desktop } from "@x-tech-laboratories/x-app/app/desktop";

import { app } from "../app.ts";

run_desktop(app, electron, { main_dir: import.meta.dirname });
```

```ts
// src/preload/index.ts
import { contextBridge, ipcRenderer } from "electron";
import { run_preload } from "@x-tech-laboratories/x-app/app/preload";

import { app } from "../app.ts";

run_preload(app, { contextBridge, ipcRenderer });
```

and `config/electron.vite.config.ts` (`desktop_vite_config()` from `config/electron_vite`), which builds them into
`out/main`, `out/preload` and `out/renderer`. The app's icon is `resources/icon.svg`; the build of an app that is one object draws `out/main/icon.png` from it, unless
the app keeps a `resources/icon.png`.

## What X-App then does

**The daemon.** Opening the app starts the daemon when none answers, running Electron's own binary as Node, so the
package ships no second runtime. It listens on `$XDG_RUNTIME_DIR/<id>/daemon.sock`, which only its user can open, and
logs to `~/.local/state/<id>/daemon.log`. One daemon runs per user and data file; a second one finds the socket
answering and exits. Opening the app replaces a daemon a different build left running, such as one from before an
upgrade. The daemon keeps the database in Electron's profile folder, with its backups, sync peers, trusted
certificates and desktop settings beside it.

**The window.** `run_desktop` opens one window (`electron/window`): Halon's background in the system's light or dark
scheme, no menu bar, its size and place remembered in `window.json`, and only web and mail links leaving the app, in
the browser. A second launch brings the window forward (`electron/app`), on the page its link names when the app has a
`link_scheme`. The window opens while the daemon starts; the page's calls wait for it, and if it cannot start the
window shows why with Start it and Try again.

**The bridge.** `run_preload` exposes the app's calls, its host tables, backups, sync, connections and desktop calls to
the page under the names the page looks for (`electron/bridge`), and the main process forwards them to the daemon
(`daemon_router`). Errors cross as their own words. The daemon's change events reach every window, so each page
refetches (`electron/events`).

**Settings → Desktop app.** Four switches, the first three on unless the user turns them off:

- *Show tray icon*: a tray menu (`electron/tray`) with the app's rows above Show, Quit and Quit completely. Closing the
  window keeps the app in the tray.
- *Keep running in the background*: off, the daemon stops 30 seconds after its last window has gone.
- *Start at login*: an XDG autostart entry (`autostart`) runs `<app> --daemon`, which starts only the daemon. It is
  written again on each start, so it follows a moved AppImage.
- *Start in the tray*, off unless turned on: the login entry runs `<app> --hidden` instead, which also puts the app in
  the tray with no window. `--hidden` does the same from any launcher; without a tray icon it opens the window.

Quit completely stops the daemon too.

### Widgets on X-DE

X-DE runs an app's main process in a worker of its own, so the two can talk over that worker's port
(`app/widget_windows`); on any other desktop there is no port and nothing here happens. Once the app is ready it names
the widgets it offers (`define_app({ widgets })`). X-DE answers with the widget windows it wants, each with its size and
its place in the sidebar, and `run_desktop` opens, moves, hides and closes them to match. The place is X-DE's own words
for a desktop surface, which the app hands to its window unread.

X-DE starts an app that is not running with `--widgets`, which opens no main window. Launching the app after that opens
it beside its widgets. A widget in front does not count as the app in front, so its notifications still show.

**Launcher shortcuts.** A right click on the app's icon in a launcher offers its main pages, as desktop entry actions
that open the app's own links, so the app needs a `link_scheme`. A manifest offers the first five pages of its sidebar,
or what `package.launcher_actions` lists, such as `[{ label: "New task", opens: "task/new" }]`. An app that writes its
own configs gives the same list to `electron_builder_config`, and to Nix with an `id` each.

**Notices.** The daemon shows the app's notices through `notify-send`, each kind behind its own switch,
`notify_<kind>` in `desktop_settings`, on unless declared otherwise.

## Choices

`run_desktop` takes, beside `main_dir`:

- `default_size` and `min_size`. `default_size` may be a function of the screen's free area; `fit_window_size` from
  `app/window_size` takes most of it. 1100 by 760 unless set.
- `tray`: the app's own rows, read again on a timer and after every change. Its `call` reaches the daemon the window
  works on, and `open` shows the window on a page:

  ```ts
  import type { AppTrayRows } from "@x-tech-laboratories/x-app/app/desktop";

  import type { Note } from "../shared/notes/store.ts";

  export const tray_rows: AppTrayRows = async ({ call, open }) => {
    const notes = (await call("list_notes")) as Note[];
    return {
      tooltip: `X-Notes: ${notes.length} notes`,
      rows: notes.slice(0, 5).map((note) => ({ kind: "item", label: note.title, run: () => open("#/notes") })),
    };
  };

  run_desktop(app, electron, { main_dir: import.meta.dirname, default_size: { width: 1100, height: 700 }, tray: tray_rows });
  ```

- `external_schemes`, such as `["steam:"]`: links the window hands to the apps installed for them.
- `route_of_link`: how the app's links map to pages, where `#/<path>` does not fit.
- `daemon_env`: more of the daemon's environment.

`run_daemon(app, env, { services, routes })` takes the app's own services and routes, as the server does.

On `define_app`:

- `desktop_settings`: the app's own switches beside the three, such as which notices show.
- `local_mcp: { default_port }`: an MCP endpoint on 127.0.0.1 for AI clients on the same computer (`electron/mcp`),
  served by the daemon. It is off until turned on in Settings, where the port is set and a token can be required.
- `remote_access: true`: "Let other web UIs reach this daemon". The daemon then serves its calls on a network address
  behind an owner's password set on this computer, over https only: with the user's own certificate files, or with a
  self-signed certificate it makes once (`web_ui_certificate`), whose fingerprint Settings shows so a browser or a
  phone trusts it on first use.
- `desktop: "portal"`: the desktop app runs no daemon and keeps no data; it works on a server chosen under
  Connections and keeps its switches in its profile.

A window can also work on another daemon chosen under Settings → Connections (`connections`); its calls then go there
with this device's token, and certificates the user chose to trust are kept per host (`certificates`). How devices
and daemons find and link to each other is in [Connecting devices](../connecting.md).

Settings, under Sync, Advanced, has [Find devices on this network](../connecting.md#find-devices-on-this-network),
which turned off keeps the app quiet on the local network. A change starts the daemon again.

## A main process of the app's own

The `electron/*` modules take Electron's own objects as arguments, so X-App does not depend on Electron, and an app
that writes its main process itself uses them directly: `create_window`, `create_app_tray`, `define_bridge`,
`define_events`, `hold_single_instance`, and `create_main_log` from `electron/log`, which joins the page's log lines to
the main process's at the levels one setting gives, such as `X_NOTES_LOG=warn,page:debug`. `run_desktop` is built
from the same pieces.

## Development runs

`npm run dev` sets `<PREFIX>_USER_DATA=dev-data/desktop`. Any profile other than the user's own gets its own socket
and log, so a dev or test run never reaches the installed app's daemon, and it never writes the login entry.

## Packaging

`config/electron-builder.mjs` exports X-App's preset, which builds an AppImage and a Flatpak:

```ts
import { electron_builder_config } from "@x-tech-laboratories/x-app/config/electron_builder";

export default electron_builder_config({ id: "x-notes", name: "X-Notes", app_id: "com.xtechlaboratories.xnotes", comment: "X-Notes" });
```

The Flatpak keeps its data in `~/.config/<id>`, as the other builds do, so moving between them keeps the data, and may
write the login entry. `categories`, `link_scheme`,
`launcher_actions` and `flatpak_permissions` add to it. Nix builds the desktop
package with `x-app.lib.desktop_package`, and the NixOS module's `programs.<name>` installs it.

## Inside X-DE

An app that says `package: { nix: { x_de: true } }` gets one more output beside `wpe-node`, `x-de`: the app as
[X-DE](https://github.com/x-tech-laboratories/X-DE) loads it, made from that package by `x-app.lib.x_de_package`. It holds
no native file and no store path, so one package runs on every processor. A 32-bit Arm device, such as Google Glass, takes
the one a 64-bit machine built:

```nix
services.x-de.apps = [ "${x-pad.packages.aarch64-linux.x-de}/bin/x-pad-desktop" ];
```

- `lib/<name>-desktop` is the app with its production packages. Build tools, optional packages, source maps and type
  declarations are left out.
- `share/wpe-node/preloads` holds the preloads, already bundled.
- `bin/<name>-desktop` is what X-DE knows the package by. It holds no Node: run by hand, it says that the package is for
  X-DE and fails. It runs a script only inside X-DE, with X-DE's Node, which `start_daemon` needs when X-DE's daemon runner
  leaves the daemon to the app.

The same file stands for the app wherever it names its own command. A login entry switched on inside X-DE therefore starts
nothing, and `app.relaunch` closes the app without opening it again.

The daemon runs without WebRTC's native addon, so other devices connect to it over TCP only, as
[How daemons reach each other](../connecting.md#how-daemons-reach-each-other) says. The programs in `desktop_path` and the
variable `<PREFIX>_LAUNCHER` are not part of it. For an app with `native_modules` the build stops and says that they are
built for one processor.

The build fails when a native file or a store path is left, when a preload has no bundle, or when the main code, the daemon
or a preload imports something that was left out. Its log lists the packages left out for their native files although the
app imports them, and the imports whose names are worked out as the app runs, which it cannot check.
`x-de.tests.daemon` starts the app's daemon through the launcher, as the app does when X-DE leaves the daemon to it. An app
builds both in CI by naming them in its `nix` job, as `targets: ./nix#x-de ./nix#x-de.tests.daemon`.

The Application Standard's rules for the daemon and the desktop app are on its
[Building page](https://x-tech-laboratories.github.io/standards/application/building/), and for packages and CI on its
[Delivery page](https://x-tech-laboratories.github.io/standards/application/delivery/).

## Modules

- `app/desktop`
- `app/preload`
- `app/daemon`
- `app/window_size`
- `local_daemon`
- `autostart`
- `daemon_router`
- `connections`
- `certificates`
- `web_ui_certificate`
- `app/widget_windows`
- `electron/window`
- `electron/tray`
- `electron/bridge`
- `electron/events`
- `electron/app`
- `electron/log`
- `electron/mcp`
- `config/electron_vite`
- `config/electron_builder`
