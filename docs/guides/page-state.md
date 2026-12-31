---
title: Shortcuts, stores and preferences
description: Keyboard shortcuts, watches and stores, remembered view choices, and calling a server and following its changes.
sidebar:
  order: 13
---

# Shortcuts, stores and preferences

A page keeps some state of its own beside the app's data: keyboard shortcuts, values several parts of the page read,
and view choices remembered between visits. X-App gives each a small module, so an app does not wire up key listeners,
redraw logic or local storage itself.

## Keyboard shortcuts

```ts
import { use_shortcuts } from "@x-tech-laboratories/x-app/web/react/shortcuts";

use_shortcuts([
  { keys: "mod+z", label: "Undo", run: undo },
  { keys: "n", label: "New note", run: start_new_note },
  { keys: "escape", label: "Clear the picked notes", run: clear_picks },
]);
```

`use_shortcuts` listens on the window while the component is shown. Keys are joined by `+`, and `mod` is Ctrl, or Cmd
on Apple devices. The first shortcut that matches runs, and the browser's own action for the keys is stopped. A
shortcut stays quiet:

- in text fields, selects and editable regions, unless it has `when: "always"`;
- while a dialog or popover is open, unless it has `over_overlays: true`;
- while an input method is composing text.

`keep_default: true` lets the browser's action happen too. Letters and digits also match by their physical key, so
Alt+A still matches on a Mac where it types "å". `describe_keys("mod+shift+z")` gives the keys as a person reads them:
"Ctrl+Shift+Z", or "⌘⇧Z" on Apple devices.

Every app on `render_app` has a window that lists the shortcuts on screen, which the Application Standard asks for (its
[features page](https://x-tech-laboratories.github.io/standards/application/features/)). It opens from **Keyboard
shortcuts** in the sidebar, with `?`, or with Ctrl+/ (Cmd+/ on Apple devices), which also works while typing. Give each
shortcut a `label`, since one without is listed as "No description", and a `group` when it belongs under a heading other
than General. Keys with the same label share a row. `use_listed_shortcuts` lists keys something else already handles, as
`RichText` does for its formatting. An app that draws its own `Shell` opens the window with `use_shortcuts_window` and
`ShortcutsRow` from `web/react/shortcuts_window`.

## Watches and stores

A watch is a change counter: whatever changes a value bumps it, and only the components that read it draw again.

```ts
import { create_store, use_store } from "@x-tech-laboratories/x-app/web/react/store";

// The notes picked on the page, read by the list and by the bar that acts on them.
export const picked_notes = create_store<ReadonlySet<string>>(new Set());

function PickedCount() {
  const picked = use_store(picked_notes);
  return <span>{picked.size} picked</span>;
}

picked_notes.update((current) => new Set([...current, note.id]));
```

- `web/store`: `create_store(initial)` gives a value with `get`, `set`, `update` and its `watch`.
  `coalesce_in_milliseconds` redraws at most once per interval, for a value that changes many times a second.
- `web/react/store`: `use_store(store)` reads the value and redraws on change.
- `web/watch`: `create_watch()` gives a bare counter with `bump`, `version` and `subscribe`; `coalesce_bumps(watch,
  interval)` lands bumps at a steady pace, such as for streamed tokens.
- `web/react/watch`: `use_watch(watch)` redraws a component whenever the watch is bumped.

The base app keeps one watch for the app's data, `data_watch` in `app/web/page`. It is bumped after each write the
page makes and each change from another page or device, and every `use_data` loads again on it. `use_resource` in
`web/react/states` takes any watch as `watch`, beside `refresh_in_milliseconds` for data that changes on its own.

On a slow server a load can be answered after the page has saved something newer. The resource's `current_at` says when its
data was last known to be current: when it was loaded, or when that load began if a change was heard meanwhile. A field that
saves itself takes it, so an older load never replaces what was saved: `AutosaveText` as `value_at`, `use_autosave` as its
third argument. A quiet load that fails on a resource with a `watch` is tried again after 5 seconds, then less and less
often, so a change it heard of is shown in the end; one refused for good, such as with 403, is not.

## Remembered view choices

A view choice, such as a folded panel, a sort order or a tab, is kept in the browser's local storage on this device:

```ts
import { use_pref } from "@x-tech-laboratories/x-app/web/react/prefs";
import { one_of } from "@x-tech-laboratories/x-app/web/prefs";

const [view, set_view] = use_pref("x-notes.view", "list", one_of("list", "grid"));
```

`use_pref(key, initial, validate)` reads the value once when the component mounts and writes it on every change. A
stored value that is corrupt, from an older version or of the wrong shape reads as `initial`. Without a validator, the
stored value must at least have the initial value's type. `web/prefs` holds the reading and writing
(`read_pref`, `write_pref`, `checked_pref`) and the validators `one_of`, `is_boolean` and `is_number_in`.

A choice that should follow the person between devices is kept with their account instead:
`use_account_pref(client, key, initial, validate)` from `web/react/account_prefs` reads it from the server, shows each
change at once and saves shortly after, a burst of changes going as one write. A page's dashboards are kept this way.

Settings that belong to the app rather than one view, and sync between devices, are the app's settings; see
[forms](./forms.md) for their rows.

## Calling a server and following its changes

The base app makes the page's calls through `page_hooks` (see [pages](./pages.md)). Two lower modules are there for a
page that talks to a server's JSON API itself:

- `web/api`: `create_api(options)` gives a function `api(path, method, body)`. A body goes as JSON; a 401 throws
  `LoginNeeded`, except on `open_paths` such as the login; a 204 is no answer; a refusal throws `ApiError` with the
  server's own words, or plain words for a proxy's error page. `{ keepalive: true }` lets a last save outlive the page.
- `web/events`: `follow_changes(path)` follows the server's change events on one stream that all tabs of the app share,
  and gives a `watch` bumped on each change and again after a dropped stream is back, and the `client_id` to send back
  so the tab is not told of its own changes. The stream is closed as the page is left and opened again, with a bump,
  when the browser shows the page it kept for its Back button: a browser opens at most six connections to a server over
  HTTP/1.1, and a kept page would go on holding one. `open_while_page_is_used(open)` does the same for a page's own
  stream; `open` returns how to close it. The base app's own event stream works this way too. A server refuses that one
  while nobody is signed in, so it is opened again as soon as they sign in, the first time or a later one, and the page
  then loads its data again for what changed in between.

The stream is shared by `open_shared_events` (`web/shared_events`), which holds it in a shared worker; where none can
run, each tab keeps an `EventSource` of its own. On the shared stream a tab's client id is `<stream>.<tab>`: the id the
server's greeting gives, and the tab's number. `EventStream` (`server/events`) takes such an id as `except_client_id`:
it sends that stream the event as `except_tab`, with `{ tab, event, data }` as JSON, and the worker passes it to every
tab but the one named. Code of an app's own that compares client ids has to expect the `<stream>.<tab>` form.

A tab hears a stream only after the server confirmed that it is of the same session, except the tab whose joining opened
it. For each other tab the worker asks for the stream's path with `?same_session_as=<stream>`, at once on an open stream
and after the greeting on one still connecting. `EventStream` answers 204 when the request has the cookie and
authorization headers the stream was opened with, and 409 when not, on which the worker opens the stream anew. A refusal
such as 401, or an error such as 502, keeps that tab off the stream. When the stream itself is refused, the tabs still
waiting for it open one anew.

A server that does not use `EventStream` gets the same from `follow_changes` when it:

- sends the greeting (`hello` unless set), its data an id for the stream with no `.` in it; without one, only the tab
  that opened the stream hears it;
- answers `?same_session_as=` as above; a 200, such as the stream again, counts as 409, so each further tab makes the
  worker open the stream anew;
- reads a client id as `<stream>.<tab>` and sends that stream `except_tab` in place of the event; one that compares
  the whole id tells the tab that made a change about it too.

X-App's own account calls (`web/accounts`) are built on `create_api`.

## Modules

- `web/react/shortcuts_window`: `use_shortcuts_window`, `ShortcutsRow`, `shortcut_groups`
- `web/react/shortcuts`: `use_shortcuts`, `use_listed_shortcuts`, `Shortcut`, `describe_keys`, `matches_keys`, `is_apple_platform`
- `web/watch`, `web/react/watch`: `create_watch`, `coalesce_bumps`, `use_watch`
- `web/store`, `web/react/store`: `create_store`, `use_store`
- `web/prefs`, `web/react/prefs`: `use_pref`, `read_pref`, `write_pref`, `one_of`, `is_boolean`, `is_number_in`
- `web/react/account_prefs`: `use_account_pref`
- `web/react/states`: `use_resource`
- `app/web/page`: `data_watch`
- `web/api`: `create_api`, `ApiError`
- `web/events`: `follow_changes`, `open_while_page_is_used`
- `web/shared_events`: `open_shared_events`
