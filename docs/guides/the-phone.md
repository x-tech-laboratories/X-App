---
title: The phone
description: How an app becomes an Android app that keeps its own copy of the data, and what X-App builds and runs for it there.
sidebar:
  order: 22
---

# The phone

On Android an app is its own web page inside Capacitor. Unless the app runs its own daemon, the page does the
daemon's work itself while it is open: it keeps its own SQLite database, answers its calls on it, backs it up and syncs
it with the app's other devices. The app writes no phone code for any of that. An app that opts in runs the same Node
daemon on the phone as on a computer, and its page is then only the interface: see
[The app's own daemon](#the-apps-own-daemon).

## What the app writes

A [one-object app](./manifest.md) writes nothing here: `x-app build android` makes the page, the daemon and the Android
project from the object, and the app always runs [its own daemon](#the-apps-own-daemon). What it says of Android is
under [`android`](./schema.md#the-desktop-android-and-packages); options this page puts in `capacitor.config.json` under
`XLibsPhoneDaemon` go there.

An app still on the older `define_app` writes two files and one script:

```ts
// config/vite.android.config.ts
import { defineConfig } from "vite";
import { android_vite_config } from "@x-tech-laboratories/x-app/config/vite";

export default defineConfig(android_vite_config());
```

```json
{
  "appId": "com.xtechlaboratories.xnotes",
  "appName": "X-Notes",
  "webDir": "out/android",
  "android": { "allowMixedContent": true, "minWebViewVersion": 111 },
  "server": { "errorPath": "cannot_open.html" },
  "plugins": { "CapacitorHttp": { "enabled": true } }
}
```

The second is `capacitor.config.json` at the root. The script is
`"build:android": "tsc -b && vite build -c config/vite.android.config.ts && x-app-android"`. The page's own entry,
`render_app({ app, pages })`, is the same one the browser and the desktop use.

The `android/` folder is not kept in git: `x-app-android` makes it.

The page is built for Android System WebView 111 or newer (`min_webview_version` in `config/android_webview`), and the
build puts a plain `cannot_open.html` beside it that asks for an update. `x-app build android` names both to Capacitor
(`android.minWebViewVersion` and `server.errorPath`), which shows that page on an older WebView and when the app's own
page fails to load; an app with its own `capacitor.config.json` sets the two there.

## What X-App then does

**At build time**, `x-app-android` (`app_android`):

- adds the Android project from Capacitor's template when there is none;
- applies X-App's release settings: the version CI gives each build, and signing when the release key is present;
- lets plain http go only to the phone itself, which a computer reaches through `adb reverse` while testing; servers
  need https;
- lets the app open its own links, in a scheme that is the app's name in lower case, such as `x-notes`;
- declares the widgets `define_app` in `src/app.ts` offers on the home screen;
- puts an app that is one manifest in Android's Share menu for text ([Text from other apps](#text-from-other-apps));
- draws the launcher icons from `resources/icon.svg`;
- runs `cap sync android`, which copies in the built page and X-App's own Android plugins.

X-App's package is itself a Capacitor plugin, so its Java side (the backup folder, certificates, network discovery and
the foreground service) is part of every app's Android build.

**On the phone**, `render_app` sees it runs on Android and loads the phone's code, which a browser never fetches:

- **The database** is SQLite compiled to WebAssembly (`web/sqlite_wasm`), in memory and saved whole to the page's
  IndexedDB 300 ms after each change, and at once when the app goes to the background. It meets the same
  `SqlDatabase` as `node:sqlite`, so the app's store code and sync run on it unchanged.
- **Calls** run straight on that database in the page; answers are promises, as on the other hosts.
- **Backups** go to a folder the user picks once in the phone's storage (`phone_backups`), where file managers and sync
  apps reach them. An upgrade, an import and a copy that sync is about to replace are backed up first.
- **Sync**: the page runs a libp2p node of its own (`phone_mesh`). It reaches the app's daemons over WebRTC-Direct,
  keeps a relay reservation on one so the other devices reach the phone through it, and finds daemons and servers on
  the local network through Android's network service discovery, unless
  [Find devices on this network](../connecting.md#find-devices-on-this-network) is off. A computer's code, scanned with the camera, opens the
  app on a link that starts linking with that computer. How devices link is in
  [Connecting devices](../connecting.md).
- **Certificates**: servers the user chose to trust, such as one with a self-signed certificate, are kept by the
  Android side (`phone_certificates`), which also lets the WebView reach them.
- On coming back to the app it syncs at once and tidies the database once a day.

## The app's own daemon

An app can run the same kind of Node daemon on the phone as on a computer. Node is not inside the app: it comes from
the X-Tech Node runtime, a separate package (`com.xtechlaboratories.noderuntime`) installed once and used by every
X-app on the phone. An app opts in in two places: `phone: "daemon"` on `define_app`, and in `capacitor.config.json`:

```json
{ "plugins": { "XLibsPhoneDaemon": { "enabled": true, "minRuntimeVersion": 14 } } }
```

From it `x-app-android` adds the daemon's service and its permissions to the Android project, and bundles the app's
daemon into it: `src/daemon/main.ts`, the same file a computer runs, or the file `entry` names beside `enabled`.
`minRuntimeVersion` is the oldest runtime the app works with, as the runtime's version code; it is 14 (runtime
v24.22.1.14) unless set.

What X-App then does on the phone:

- **Checks the runtime** before anything else (`prepare_phone_daemon`, run by `render_app`): that it is installed,
  signed with the X-Tech release key, at least the app's minimum version, and built for Node 24 with N-API 8 or later.
- **Shows one screen while it is not usable** (`RuntimeScreen`): Install when the runtime is missing or signed by
  someone else, Update when it is too old or built for another Node. Install downloads the runtime's latest release
  from GitHub and hands it to Android's installer; when the user has not yet let the app install apps, it opens that
  setting first. The runtime is checked again each time the app comes back to the front.
- **Starts the daemon** in a foreground service in a process of its own, which keeps running after the app closes and
  starts at boot unless that is turned off. Android 13 and later asks whether the app may show notifications, at most
  once each time the app opens; the daemon starts whatever the answer, its notification hidden when refused. The
  daemon keeps the app's database in the app's data folder and runs whether or not a page is open
  (`app/phone_daemon_run`).
- **Syncs from the daemon**: its sync node dials and listens on TCP, finds the app's other devices on the network,
  unless [Find devices on this network](../connecting.md#find-devices-on-this-network) is off, and is reached through a
  relay. WebRTC-Direct and UPnP are left out on the phone. The other devices list it as a phone,
  a tablet too, as devices know no kind of their own for one.
- **Makes the page its interface**: the page keeps no data. It sends every call, file and event stream to the daemon
  over http on `127.0.0.1`, at a port the system picks, with a token made for that start in every request
  (`connect_phone_daemon`, `web_api` in `app/web/hosts`). A daemon that started again has a new token, and the page
  reloads to get it. Settings, About shows how the daemon is.
- **Says so when the daemon does not start** (`DaemonFailedScreen`): the page waits up to a minute for the daemon to
  answer `/health` with its token, then shows that the app's daemon did not start, the reason, the end of the daemon's
  log, and Try again, which starts it once more. The app opens once the daemon answers.

On every host, a start that fails for any other reason, or an error that stops the page from being drawn, shows a
screen with the reason and Try again, which loads the page again (`StartFailedScreen`), never an empty page.

An app with no daemon file of its own gets X-App's small test entry (`phone_daemon_entry`), which only answers
`GET /health` and `POST /stop`.

### Data an older version kept in the page

An app that kept its phone data in the page moves it to the daemon by itself, on the first start after the update
that gives it one. The app writes nothing for this. Before the page draws, X-App (`app/web/page_data_move`,
`app/phone_page_data`):

1. sends the page's database, its keys and its paired devices to the daemon, which checks that it can bring the
   database up to date;
2. keeps a copy among the backups;
3. starts the daemon again on that database, and removes the page's copy once the daemon says it is in place.

The synced files, such as covers, follow while the app is in use. A daemon that already holds data of its own keeps
it, and a message says the phone's older data is under Settings, Backups. When any of it fails, the page keeps
everything, a message gives the reason, and the next start tries again.

### Reaching Android from the daemon

A daemon that needs Android's own services, such as notifications or the battery, calls Java through the bridge.
On the Node side, `phone_bridge()` from `phone_bridge` gives null anywhere but a phone, and on a phone:

```ts
const bridge = phone_bridge();
if (bridge) {
  const info = await bridge.call("device.info");
  const stop = bridge.on("battery.changed", (data) => store.set_battery(data));
}
```

`call(name, args)` resolves with the handler's result and rejects with its message when it throws; `on` returns the
function that stops listening. Arguments, results and events are JSON values.

The app's Java goes in `src/java/<package path>/`. A class implements `DaemonBridge.Handlers` and names its handlers:

```java
package com.example.app;

import com.xtechlaboratories.xlibs.DaemonBridge;

public class BatteryHandlers implements DaemonBridge.Handlers {
  @Override
  public void register(DaemonBridge bridge) {
    bridge.handle("battery.level", (context, args) -> BatteryReader.level(context));
  }
}
```

`bridge.emit(event, data)` sends an event to the daemon's listeners. The classes are listed by full name in
`capacitor.config.json`:

```json
{ "plugins": { "XLibsPhoneDaemon": { "enabled": true, "handlers": ["com.example.app.BatteryHandlers"] } } }
```

`x-app-android` copies the Java into the Android project. A release build's shrinker keeps every class implementing
`DaemonBridge.Handlers`, which X-App's Android module asks for in its keep rules (`android/consumer-rules.pro`), so an
app writes none for them. A listed class that cannot be loaded is an error in Android's log naming it. The handlers run in the daemon's process, not the page's.
X-App's own handlers are `bridge.echo`, `bridge.emit`, `bridge.handlers`, `device.info`, `wifi.multicast_lock`, `notice.show`,
`notice.cancel`, `notice.schedule` (which replaces the [notices set ahead of time](notifications.md#scheduled-notices)) and
[`permission.state`](#asking-for-a-permission);
the daemon takes the multicast lock itself, since finding devices on the network needs it, and holds none while
[Find devices on this network](../connecting.md#find-devices-on-this-network) is off.

### Asking for a permission

Some of Android's permissions, such as reading messages, are granted by the user while the app runs. The app lists those
it uses in `capacitor.config.json`, by full name:

```json
{ "plugins": { "XLibsPhoneDaemon": { "enabled": true, "permissions": ["android.permission.READ_SMS"] } } }
```

Its page asks for one when the user turns on what needs it (`app/web/phone_permissions`):

```tsx
import { open_app_settings, request_permissions } from "@x-tech-laboratories/x-app/app/web/phone_permissions";

const sms = "android.permission.READ_SMS";

async function turn_on_messages() {
  const states = await request_permissions([sms]);
  if (states[sms] === "denied_for_good") await open_app_settings();
}
```

`read_permissions(names)` gives the states without asking, and `on_permissions(listener)` hears every listed
permission's state when a request finishes and when the user comes back from Android's settings with one changed. A
permission the app does not list is refused. A state is one of:

| State | Meaning |
|---|---|
| `granted` | The app has it. |
| `not_asked` | The user was never asked. |
| `denied` | The user refused, or closed Android's first dialog without answering; asking again shows it again. |
| `denied_for_good` | Android shows its dialog no more; only its settings change this, which `open_app_settings` opens. |
| `not_needed` | There is nothing to ask for: not on a phone, or this version of Android has no such permission. |

The daemon learns the same over the bridge, so a service turns its feature on once it may:

```ts
const sms = "android.permission.READ_SMS";
const bridge = phone_bridge();
if (bridge) {
  const follow = (states: Record<string, PhonePermissionState>) => (states[sms] === "granted" ? messages.start() : messages.stop());
  bridge.on("permission.changed", (data) => follow(data as Record<string, PhonePermissionState>));
  follow(await bridge.call("permission.state", { names: [sms] }));
}
```

`permission.changed` comes when the page's `on_permissions` does, with every listed permission's state; `PhonePermissionState`
is in `phone_daemon_protocol`. The daemon has no window to ask from, so it knows a refusal as the page last saw it, and a
grant at once whenever it asks. When the user takes a permission away in Android's settings, Android ends the app and its
daemon, which read the states again at their next start.

## Work while the app is closed

The daemon above hands Android its [scheduled notices](notifications.md#scheduled-notices) ahead of time, so they ring while
the phone sleeps or the daemon is stopped, with no phone code in the app.

Without the daemon, the page hands them over. `render_app`'s `phone_services` loads the app's own phone work, only on a
phone, and `keep_phone_notices` gives Android the app's reminders:

```ts
import { LocalNotifications } from "@capacitor/local-notifications";
import type { StartPhoneServices } from "@x-tech-laboratories/x-app/app/web/android";
import { keep_phone_notices } from "@x-tech-laboratories/x-app/phone_notices";

export const phone_services: StartPhoneServices = ({ database }) => {
  const notices = keep_phone_notices({
    plugin: LocalNotifications,
    // The app's own reading: every PhoneNotice (key, title, body, at) due from now until the horizon.
    read: (now, until) => due_reminders(database(), now, until),
    on_tap: (extra) => void (window.location.hash = `#/task/${extra.task_id}`),
  });
  notices.refresh();
  return { changed: () => notices.refresh() };
};

// src/web/main.tsx
void render_app({ app, pages, phone_services: async () => (await import("./android/phone_notices.ts")).phone_services });
```

`changed` runs after every write, every change from another device and each return to the app, so the notices are
set again and a moved or finished item never rings. Only the soonest 64 within 14 days are handed over, as Android caps
how many alarms an app holds. `show` gives a notice at once, and `ask_permission` asks to show notifications.

An app whose phone must stay reachable while it is closed runs that work in an Android foreground service:
`phone_service` starts a worker page of the app's own in a WebView that outlives the app's window, and the page and
the worker trade JSON messages (`worker_host` on the worker's side). `phone_sockets` gives that worker UDP and TCP
sockets, with TLS started on a connected socket and held to the peer's certificate fingerprint, or open to any peer
while pairing, which the worker must say. The app declares the service, its boot receiver and their
permissions in its `AndroidManifest.xml`, as the module's opening comment lists; the base app does not start it.

## Text from other apps

An app that is [one manifest](./manifest.md) is in Android's Share menu when another app shares text. The text opens the
app on its [link that adds something](./items.md#links), so the page shows it and adds it only once the user agrees.
Nothing is saved before that.

It goes to the first page's record that one text is enough to add: the end of a `single` record's text, or a new record
whose `add_with` names one text field. `android.shared_text` names another, `{ record: "note", field: "title" }`, or
is `false` for an app that takes none. A subject, such as the title a browser gives with a page's address, goes on
the line before the text. Android cannot pass very long text between apps, so for more than about 200,000 characters,
fewer where they are not plain letters, it says to copy the text instead.

## Widgets on the home screen

A widget with `home_screen` among its places ([Pages](./pages.md#widgets-for-sidebars-home-screens-and-glass)) is one the
user can put on Android's home screen. Android draws it, in Halon's light or dark colours by the phone's own theme, while
the app is closed, so the app hands over its rows after each change (`app/home_widgets`), and Android keeps the last
ones:

- A record is a row of its title, a tick for its first yes-or-no field and its other shown fields under it.
- The one record's Markdown is a row for each heading, paragraph and list item, a task's box as its tick.
- A tap on a tick changes it in place, with the app closed too. Android keeps the change until the app has saved it.
- A tap on anything else opens the item in the app, on its link. Android lets no widget hold a text field, so text is
  written in the app.

Who hands over the rows and saves the ticks is whoever keeps the data:

| | [The app's own daemon](#the-apps-own-daemon) | The app's page |
|---|---|---|
| A tick | saved at once; a stopped daemon is started for it | saved at once while the app is open, or when it next opens |
| A change from another device | on the widget once the daemon has synced it | on the widget once the app has opened and synced |

Until the app first opens, the widget asks for that.

## Choices

- `phone: "portal"` on `define_app`: the phone keeps no data and works on a daemon or server chosen under Connections.
  `render_app`'s `phone_notifications` (Capacitor's `LocalNotifications`) then shows the notices that host tells of.
- `outside` on `define_app`: sites the page reaches with Android's own HTTP, past the browser's cross-origin rules.
- `link_scheme` on `define_app`: the scheme the phone's links use, the app's id unless set.

## The release key

Every APK X-App's CI publishes is signed, and Android installs an update only when it carries the same key. In the
app's Android shell, with `gh` signed in:

```sh
x-app-android-key --org x-tech-laboratories   # one key for every app, as organization secrets
x-app-android-key                              # or one app's key, as its repository's secrets
```

`x-app-android-key` (`app_android_key`) makes the key once, keeps it in `~/.local/share/<name>/signing` unless a
folder is given, never replaces it, and stores it as the secrets the `app-android` action signs with, without printing
it. A repository's own secrets of the same names win over the organization's.

## Icons

`x-app-icons` (`app_icons`) draws every icon from `resources/icon.svg`: the desktop's `resources/icon.png`, but for an app
that is one object, whose desktop build draws it, the Android launcher icons, adaptive ones included, when the app has an Android project, and the
page's icons when it has a `src/web/public` folder. No size is drawn by hand.

The Application Standard's rules for the Android app are on its
[Building page](https://x-tech-laboratories.github.io/standards/application/building/), and for the release on its
[Delivery page](https://x-tech-laboratories.github.io/standards/application/delivery/).

## Modules

- `app/web/android`
- `app_android`
- `app_android_key`
- `app_icons`
- `config/vite`
- `web/sqlite_wasm`
- `phone_mesh`
- `phone_daemon`
- `phone_daemon_entry`
- `phone_daemon_start`
- `app/phone_daemon_run`
- `phone_bridge`
- `phone_daemon_protocol`
- `app/web/phone_permissions`
- `app/web/phone_runtime_screen`
- `app/web/start_failed_screen`
- `phone_backups`
- `phone_certificates`
- `phone_notices`
- `phone_service`
- `phone_sockets`
