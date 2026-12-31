---
title: Notifications
description: Declaring and sending notifications, and how X-App shows them on the desktop, in server channels and on a phone.
sidebar:
  order: 15
---

# Notifications

A notification tells the user something while the app is not in front of them, such as a reminder that fell due or a
run that failed. The app's services decide when to send one; X-App shows it on the desktop, passes it to a server's
channels, and hands a phone's scheduled notices to Android ahead of time.

The Application Standard's
[features page](https://x-tech-laboratories.github.io/standards/application/features/) has the rules for notifications.

## What the app declares

Each kind of notification is a switch in `define_app`'s `desktop_settings`, under a key `notify_<kind>`. A switch is a
`DesktopSettingSpec`: `default`, `label` and an optional `hint`.

```ts
export const app = define_app({
  id: "x-notes",
  // ...
  desktop_settings: {
    notify_reminder: { default: true, label: "Note reminders", hint: "Tells you when a note's reminder is due." },
  },
});
```

The switch is a setting of each device and does not sync. On the desktop it shows among the desktop app's own
switches in Settings, in the "Desktop app" section. On a phone working on a host elsewhere, Settings has a
"Notifications" section with one switch per `notify_` key.

## Sending one

The services send a notice through their `HostContext` (see [services and jobs](./services-and-jobs.md)):

```ts
context.notify({
  kind: "reminder",
  title: note.title,
  body: "The reminder for this note is due.",
  key: `reminder-${note.id}`,
  url: `x-notes://note/${note.id}`,
});

context.withdraw(`reminder-${note.id}`);
```

An `AppNotice` has a `kind`, `title`, `body`, `key`, `url` (`""` for none) and an optional `urgency` (`"low"`,
`"normal"` unless set, or `"critical"`). A newer notice with the same `key` replaces the older. `withdraw(key)` takes a
notice back wherever it shows.

## What X-App does with it

- **Desktop daemon**: shows the notice on this computer when its `notify_<kind>` switch is on (a kind with no switch is
  always on), through `agent/desktop_notify`. A click opens the `url`, which brings up the window on that item. Every
  window and phone working on this daemon from elsewhere hears of it as the `notice` event and shows it by its own
  switch.
- **Server**: shows nothing itself. It sends the notice through every channel in its config's `notify_channels`, and
  the pages and phones working on it show it.
- **Phone**: an app's own [daemon on the phone](the-phone.md) shows it as an Android notification, by the same switch, and
  hands its scheduled notices to Android ahead of time (below). An app without a daemon there does that from its page.

## Server channels

A server's config lists its channels under `notify_channels`. `read_channels` from `server/notify/channels` reads them
when the server starts, so a mistake, or a secret file that cannot be read, stops it starting.

```json
{
  "notify_channels": [
    { "type": "ntfy", "url": "https://ntfy.example.org", "topic": "notes", "token_file": "/run/notes/ntfy-token" },
    { "type": "mail", "host": "smtp.example.org", "from": "notes@example.org", "to": "me@example.org", "username": "notes", "password_file": "/run/notes/smtp" }
  ]
}
```

- `ntfy`: `url` (ntfy.sh unless set), `topic`, `token` or `username` with `password`, `priority` and `tags`.
- `webhook`: a `url` sent JSON, or a `payload` template with `{name}` placeholders; `headers`, and `headers_file` read at
  each send so a rotated secret needs no restart.
- `mail`: SMTP on nodemailer, over STARTTLS, TLS or none.
- `apprise`: the `apprise` program with `urls`, passed in its environment, never on its command line.

Any secret can be given as `<key>_file`, a file holding it (`server/notify/settings`). All channels are sent to at
once, and one that fails is logged while the rest still get it. A critical notice goes out at the `warning` level,
which raises ntfy's priority and sets Apprise's type. An app can also use these modules on their own: each has a
settings reader (`ntfy_settings`, `webhook_settings`, `mail_settings`, `apprise_urls`) and a sender, and
`server/notify/channels` has a `Notifier` whose `send` reaches a list of channels.

## Scheduled notices

A notice that falls due at a set moment, such as a reminder, comes from `keep_giving_scheduled_notices`
(`agent/scheduled_notices`) in the app's services. The same code runs on a computer and on the phone:

```ts
import { keep_giving_scheduled_notices } from "@x-tech-laboratories/x-app/agent/scheduled_notices";

const stop = keep_giving_scheduled_notices({
  profile: host.profile,
  notify: ({ url = "", ...notice }) => host.notify({ kind: "reminder", url, ...notice }),
  // The app's own: every reminder falling after one moment and by the other, however far apart.
  due: (after, until) => reminders_between(host.database(), after, until).map(({ note, at }) => ({
    key: `reminder:${note.id}`, title: note.title, body: "Due now", url: `x-notes://notes/${note.id}`, kind: "reminder", at,
  })),
});
```

A timer does not wake a sleeping phone, so the phone's daemon also hands Android every notice that names its moment `at`:
the soonest 64 of the next 14 days. An app does three things for it, and has no phone code of its own:

- `due` gives each notice its `at`, with a `body` that reads right at that moment.
- `due` answers for any span, since the daemon also asks for the days to come. X-App leaves out what is too late itself.
- `notify` passes `at` on, so the phone knows a notice its alarm has shown already.

The daemon reads the notices again half a second after each change, on this device or from another, and at each check, and
hands the set over when it differs, and once more before it stops. A notice whose `kind` has its switch off is left out. Android then shows each at its
moment, asleep or not, with no daemon running, and keeps the set through a restart and an update of the app. A key and
moment show once, whether the alarm or the daemon came first. A notice's `urgency` counts for its alarm too, so a
`critical` one rings as an urgent notice. A notice missed while the phone was off shows when it
starts, up to half a day late.

A daemon keeps the time zone it started in. A reminder at nine o'clock therefore still rings at nine o'clock of the old
zone after a journey, until the daemon starts again and hands the set over afresh.

`x-app-android` declares what this needs: on Android 13 and later the exact-alarm permission is granted at install, on
Android 12 the user can take it away in Android's settings. Without it Android rings within its own margin. Taking it away
also stops the app and drops the alarm that was set, so nothing rings until the phone restarts or the app is opened.
Force-stopping the app in Android's settings drops its alarms until it is opened again. The first set handed over also takes back the alarms
`@capacitor/local-notifications` left behind, so an app that moves to its daemon drops the plugin and does nothing else.

## Phone notices from a page

On a phone where the app runs no daemon, its `StartPhoneServices` (from `app/web/android`) calls `keep_phone_notices` from `phone_notices` with
the app's own Capacitor `LocalNotifications`:

```ts
import { LocalNotifications } from "@capacitor/local-notifications";
import type { StartPhoneServices } from "@x-tech-laboratories/x-app/app/web/android";
import { keep_phone_notices } from "@x-tech-laboratories/x-app/phone_notices";

export const phone_services: StartPhoneServices = ({ database }) => {
  const notices = keep_phone_notices({
    plugin: LocalNotifications,
    read: (now, until) => due_notices(database(), now, until), // the app's own: PhoneNotice[]
    on_tap: (extra) => open_note(extra.note_id),
  });
  notices.refresh();
  return { changed: () => notices.refresh() };
};
```

The page hands it in through the `phone_services` option of its pages, a function that loads it only on a phone:
`phone_services: async () => (await import("./android/phone_notices.ts")).phone_services`. A phone that keeps no data
and works on a host elsewhere gets `phone_notifications` instead, for the notices that host tells of. Each `PhoneNotice` has a `key`, `title`, `body`,
the moment `at` and an `extra` handed back on a tap. `refresh` takes back every pending notice and sets the soonest 64
of the next 14 days again, so a moved or finished item never rings; X-App calls `changed` after every write, every
change from another device and each return to the app. `ask_permission` asks once, and `show` puts a notice up at once
without an alarm. `exact: false` lets the notices set ahead ring inexactly, without Android's exact-alarm leave.

## A count on the app's icon

`icon_count` in `define_app` names the call that answers how many items matter now, such as how many are due or unread.
It is one of the app's own that only reads, needs no argument and answers a number; 0 shows no count. `define_app` refuses
a call that writes or needs an argument:

```ts
icon_count: "get_due_count",
```

X-App asks for it as the app starts, after each change and every minute (`app/icon_count`). An answer that is no number
shows no count and is logged once. An app with nothing due or unread leaves it out.

- **Desktop**: the count goes on the app's icon through the runtime's `setBadgeCount`, while the app runs, in docks and
  taskbars that draw one. They find the icon by the app's desktop file, which in a Flatpak is named by the Flatpak's id.
  "Show a count on the app's icon" under Settings, Desktop app, turns it off on that computer. Choosing another server
  under Connections takes the count off until that server answers.
- **Web page**: an app installed from its page shows it on its icon, where the browser can, while someone is signed in. An
  ordinary browser tab asks for no count.
- **Android** lets no app set a number. Its launchers mark an icon by the notices the app shows, so there the app's
  notices do it.

## Desktop notices directly

`agent/desktop_notify`'s `Notifier` is what the daemon shows notices with, and an app's agent can use it on its own:
`new Notifier({ app_name, icons, on_error })`, then `show({ title, body, key, url, urgency, icon, timeout })` and
`dismiss({ key })`. It goes through `notify-send` in the user's own session, so an agent running as a system service
cannot show one. Every notification has a Dismiss button; a `timeout` is enforced by the agent, even for critical ones.

## Modules

- `app/define` (`desktop_settings`), `app/services` (`notify`, `withdraw`), `app/protocol` (`AppNotice`)
- `server/notify/channels`, `server/notify/settings`, `server/notify/ntfy`, `server/notify/webhook`,
  `server/notify/mail`, `server/notify/apprise`, `server/notify/http`
- `agent/desktop_notify`, `agent/scheduled_notices`
- `app/icon_count` (`icon_count`)
- `phone_notices`, `app/web/android`
