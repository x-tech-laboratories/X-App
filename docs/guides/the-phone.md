---
title: The phone
description: How an app becomes an Android app that keeps its own copy of the data, and what X-App builds and runs for it there.
sidebar:
  order: 22
---

# The phone

On Android an app is its own web page inside Capacitor. Today the page does the daemon's work itself while it is
open: it keeps its own SQLite database, answers its calls on it, backs it up and syncs it with the app's other devices.
The app writes no phone code for any of that. An app can also run its own Node daemon on the phone, which is being
built in steps: see [The app's own daemon](#the-apps-own-daemon).

## What the app writes

`x-app-new` with Android writes two files and one script:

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
  "android": { "allowMixedContent": true },
  "plugins": { "CapacitorHttp": { "enabled": true } }
}
```

The second is `capacitor.config.json` at the root. The script is
`"build:android": "tsc -b && vite build -c config/vite.android.config.ts && x-app-android"`. The page's own entry,
`render_app({ app, pages })`, is the same one the browser and the desktop use.

The `android/` folder is not kept in git: `x-app-android` makes it.

## What X-App then does

**At build time**, `x-app-android` (`app_android`):

- adds the Android project from Capacitor's template when there is none;
- applies X-App's release settings: the version CI gives each build, and signing when the release key is present;
- lets plain http go only to the phone itself, which a computer reaches through `adb reverse` while testing; servers
  need https;
- lets the app open its own links, in a scheme that is the app's name in lower case, such as `x-notes`;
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
  the local network through Android's network service discovery. A computer's code, scanned with the camera, opens the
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

From it `x-app-android` adds the daemon's service, its permissions and the
daemon entry to the Android project. `minRuntimeVersion` is the oldest runtime the app works with, as the runtime's
version code; it is 14 (runtime v24.22.1.14) unless set.

What X-App then does on the phone:

- **Checks the runtime** before anything else (`prepare_phone_daemon`, run by `render_app`): that it is installed,
  signed with the X-Tech release key, at least the app's minimum version, and built for Node 24 with N-API 8 or later.
- **Shows one screen while it is not usable** (`RuntimeScreen`): Install when the runtime is missing or signed by
  someone else, Update when it is too old or built for another Node. Install downloads the runtime's latest release
  from GitHub and hands it to Android's installer; when the user has not yet let the app install apps, it opens that
  setting first. The runtime is checked again each time the app comes back to the front.
- **Starts the daemon** in a foreground service in a process of its own, which keeps running after the app closes and
  starts at boot unless that is turned off.
- **Reaches it** over http on `127.0.0.1`, at a port the system picks, with a token made for that start in every
  request (`connect_phone_daemon`, `daemon_fetch`). Settings, About shows how the daemon is.

This is the first step, and no app has opted in yet. The daemon it runs is X-App's own small entry
(`phone_daemon_entry`), which only answers `GET /health` and `POST /stop`; the page still keeps its own copy of the
data and does the work described above. The entry's opening comment lists what the service hands a daemon at its
start (the token, the file to write its port to, the data folder, the app's id), which an app's real daemon keeps to.

## Work while the app is closed

Without the daemon above, what must reach the user while the app is closed is handed to Android ahead of time.
`render_app`'s `phone_services` loads the app's own phone work, only on a phone. X-Tasks hands Android its reminders
with `keep_phone_notices`:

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

`npm run icons` runs `x-app-icons` (`app_icons`), which draws every icon from `resources/icon.svg`: the desktop's
`resources/icon.png`, the Android launcher icons, adaptive ones included, when the app has an Android project, and the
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
- `app/web/phone_runtime_screen`
- `phone_backups`
- `phone_certificates`
- `phone_notices`
- `phone_service`
- `phone_sockets`
