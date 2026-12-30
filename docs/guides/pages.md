---
title: Pages and the Shell
description: The sections an app names for its page, the frame X-App draws around them, the right pane and dashboards.
sidebar:
  order: 9
---

# Pages and the Shell

An X-app's page is a list of sections. The app names each section and gives the view it draws; X-App draws the frame
around them: the top bar, the sidebar, Settings, Your account, signing in, the theme and the pane on the right. How that
frame looks and behaves is set in [UI design](../ui-design.md#pages); this guide covers what an app writes to fill it.

## What the app writes

Two files. `src/web/pages.tsx` lists the pages, and `src/web/main.tsx` hands them to `render_app`. This is what
`x-app-new` writes for a new app:

```ts
// src/web/pages.tsx
import type { AppPage } from "@x-tech-laboratories/x-app/app/web/app_page";

import { NotesView } from "./notes/NotesView.tsx";

export const pages: AppPage[] = [{ id: "notes", label: "Notes", view: () => <NotesView /> }];
```

```ts
// src/web/main.tsx
import "./app.css";
import { render_app } from "@x-tech-laboratories/x-app/app/web/app_page";

import { app } from "../app.ts";
import { pages } from "./pages.tsx";

void render_app({ app, pages });
```

A view reaches the data through the hooks `page_hooks` gives, typed with the app's own calls:

```ts
// src/web/api.ts
import { page_hooks } from "@x-tech-laboratories/x-app/app/web/page";

import type { AppMethods } from "../app.ts";

export const { calls, page, use_data, use_settings } = page_hooks<AppMethods>();
```

`use_data((api) => api.list_notes())` loads once and loads again by itself whenever the data changes, here or on another
device. `calls().add_note(title)` writes, and every view on the page reloads after it.

## What X-App does

`render_app` works out where it runs (a browser, the desktop window or the phone) and picks the matching way to reach the
data. Then it draws:

- the `Shell`, with the app's name and icon (`icon.svg` beside the page unless `brand_icon` names another) and one
  sidebar row per page, in the order of the list;
- a hash route per page, `#/notes`, opened from the sidebar, a link or the desktop app's tray; an empty route opens
  the first page, or `default_page`;
- the sidebar's foot: Sync on a device that syncs, then this device's [theme](./settings.md#theme), Your account (in a
  browser) and Settings;
- Settings, with each page's own settings and the base app's sections (sync, import and export, plugins, backups, the
  daemon); `#/settings/sync` opens it with that section in view;
- in a browser, the sign-in page first; on the desktop, a notice with Start it when the daemon does not answer;
- the window's title, `<page> · <app>`;
- a Plugins section in Settings, in every app; one with plugins of its own passes their host as `plugins`.

The sidebar's width can be dragged on wide screens and is remembered on the device (`default_sidebar_width`: 248 pixels,
from 180 to 480). On a phone the sidebar becomes a menu.

## A page's choices

Each `AppPage` takes, beside `id`, `label` and `view`:

- `icon`: once any page has one, every row shows its icon.
- `use_badge`: a hook giving a count or word shown beside the row's label, such as "Inbox · 3".
- `settings`: a function giving the page's own sections in Settings, as `{ id, heading, content }`.
- `children`: its own pages, rows folding open under it, routed as `#/<page>/<child>`; the view gets the route's
  parts after the page's id and draws the child.
- `use_items`: a hook giving rows folding open under it, such as one row per paired device.
- `in_sidebar: false` with `active_as`: a page reached only by its route, such as one item's page, which lights up
  another row.
- `title`: the window's title for the route's parts, such as "Job 12".
- `view_key`: which route parts name one view, so moving between two routes of the same view keeps its state.
- `dashboard`: dashboards each person arranges on the page (below).

On the list itself, `render_app` takes `default_page`, `default_page_setting` (a setting naming the first page, picked
by the user), `general_settings`, `settings_categories` and `brand_icon`.

## A page that is one text

`text_page` gives the page of a record kept by `single_entity_feature`
([Entities](./entities.md#the-one-record)): its Markdown field as rich text filling the window, saved as it is typed, with
whether it is saved and its history beside the title.

```tsx
import { text_page } from "@x-tech-laboratories/x-app/app/web/text_page";

export const pages: AppPage[] = [text_page({ name: "pad", label: "Pad", field: "text", placeholder: "Write anything" })];
```

Any page that fills the window sets `contained: true`. A self-saving Markdown field elsewhere, such as an
item's notes, is `AutosaveText` from `web/react/autosave`. Give it:

- the resource's data as `value` and its `current_at` as `value_at`, so a load answered late never replaces what was saved
  after it began;
- a name for the record as `keep_as`, one that no other record, app or server shares in this browser and that stays the
  same after an update. What is typed is then kept in the browser's storage until the server has it. It outlives the field, a
  failed save, a closed tab and a session that ended, and is sent once the server answers or the owner signs in again;
- a `save(text, { typed_on, save_id })` that passes both on to `update_<name>` of
  [a record kept once](./entities.md#the-one-record). `typed_on` names the texts the words were typed on, and they are saved
  only over one of those. It is null only on a server too old to check, for words typed or chosen a moment ago.

`text_page` does all of this itself. Kept words are set aside when the server never made their save and its text has changed
since, or when it is too old to tell: a notice above the field lets the person read them, use them in place of the text, or
throw them away. With `autofocus`, which puts the cursor at the end of the text, the page scrolls to the notice when it
comes; without it the page stays where it is. Using the words replaces the whole text, so give `keep_as` to a record that
keeps a history.

## Widgets for sidebars, home screens and Glass

An app can offer small live views of its own things, which X-DE places in its desktop's sidebar, on a phone's lock screen
or as a card on Glass, and Android on its home screen. A widget names the [entity](./entities.md) it shows, and X-App
draws it in every place, so the app writes no view:

```ts
define_app({
  widgets: [
    { id: "pad", name: "Pad", sizes: ["fill", "tall"], places: ["sidebar", "glass", "home_screen"], shows: { entity: pad_feature.entity, empty: "Write anything" } },
    { id: "to_do", name: "To do", sizes: ["medium"], places: ["sidebar", "home_screen"], shows: { entity: chore_entity, filter: leaf("done", "is", 0), sort: [{ field: "day" }], limit: 10 } },
  ],
});
```

`shows` takes `entity`, what `define_entity` gives or the `entity` of a `single_entity_feature`, and for an entity of
many records `fields` (the ones shown, in order), `filter` and `sort` from `filter`, and `limit`. `empty` is what the
widget says with nothing to show. The entity's field types decide the look, through the same `entity_columns` its lists
use: on a page the records are a table whose rows open their form, and the one record is its text saving itself.

A widget that shows no entity is drawn by the app, as is one the app draws its own way; Android's home screen cannot
show such a view:

```tsx
render_app({ app, pages, widget_views: { clock: () => <Clock /> } });
```

- `sizes`: `small` (a line or two), `medium`, `tall`, and `fill`, which takes what the widgets around it leave; the usual
  one first. `places`: `sidebar`, `lock_screen`, `glass` and `home_screen`.
- `lock_screen: "safe"` says it shows nothing private. Without it a widget cannot name the lock screen.
- The view is told its `place` and `size`, and reads its data through the app's usual calls.
- It is the page `#/widget/<id>?place=<place>&size=<size>`, with no sidebar or header, so any program that can show a web
  page can show it, once signed in. `widget_route` from `app/widgets` makes the route.

On X-DE the desktop app opens each widget in a window of its own, laid over its slot in the sidebar; `run_desktop` does
this by itself ([the desktop](./the-desktop.md#widgets-on-x-de)).

On an Android home screen Android draws the widget: see [the phone](./the-phone.md#widgets-on-the-home-screen).

A widget has no settings of its own yet.

## Around the pages: `use_chrome`

An app that needs more than rows of pages gives `use_chrome`, a hook called with the route's parts. It returns
`sidebar` (content under the rows, such as a tree of tags), `tools` (in the top bar), `side_pane`, `contained` (only
the page scrolls, for app-like pages), `main_class`, `around` (wraps the page, such as in a context), `bare` (the page
alone, no frame) and `sidebar_width` (the app keeps the width in a setting of its own).

X-Tasks keeps its pages out of the sidebar and draws its own sidebar and task pane through the chrome:

```ts
export const pages: readonly AppPage[] = [
  { id: "tasks", label: "Tasks", in_sidebar: false, view: () => null },
  { id: "task", label: "Task", in_sidebar: false, active_as: "tasks", view: () => null },
];

export const app_pages = { app, pages, default_page: "tasks", use_chrome: use_tasks_chrome, settings_categories: task_settings_categories };
```

## The pane on the right

`side_pane` docks a pane beside the page, such as a picked item's details or an assistant. It takes a `title`, `open`,
`on_open_change`, `content`, and optionally `head`, `tools` and a draggable `width` (360 pixels unless set). On a phone
it covers the page. Pass it open or closed rather than leaving it out when it closes: while it is given, the page sits in
its own box, and taking it away draws the page anew. `use_side_pane(pref_key)` keeps whether it is open in a pref.

## A page's dashboards

A page that declares `dashboard` gets dashboards each person builds from the data the app offers: cards that count,
sum or chart rows, kept with the person's account, or on the device where no one signs in.

```ts
import type { AppPage } from "@x-tech-laboratories/x-app/app/web/app_page";

const notes_page: AppPage = {
  id: "notes",
  label: "Notes",
  view: () => <NotesView />,
  dashboard: {
    data_sources: [{
      id: "notes",
      label: "Notes",
      fields: [{ id: "title", label: "Title", kind: "text" }],
      load: async () => (await calls().list_notes()).map((note) => ({ id: note.id, title: note.title })),
    }],
  },
};
```

A field's `kind` is `text`, `number` or `time`; a data set's `time_field` lets a card pick a period and group by hour,
day, week or month. `ready_cards` adds cards the app draws itself, `initial` gives the dashboard a person starts with,
and `place` puts the dashboards `above` the view (the default), `below` it, `inline` where the view draws
`PageDashboardsHere`, or `only` in its place. The data loads again on every change and once a minute
(`refresh_in_milliseconds`). A child page may declare its own.

## Building blocks inside a view

- `PageHeading` from `web/react/layout`: the page's title, with `subtitle`, `icon`, `banner` and `actions`.
- `web/react/layout` also holds `Section`, `Tabs`, `Crumbs`, `Facts`, `Tiles`, `Cards`, `Toolbar`, `Stepper` and
  `SelectionBar`; the [widgets](./widgets.md) guide lists them.
- `PageView` from `web/react/page_view`: a full-window page over the app on a dialog, such as an item's properties,
  with Close, actions and section tabs. Escape leads back out.
- `use_route` (from `web/react/shell`) reads the hash route and follows its changes; `link(parts, query)` and
  `replace_query(changes)` from `web/router` build a link and change a view's query without a new history entry.

Forms and settings rows are in [forms](./forms.md); lists, tables and boards in [lists](./lists.md).

The Application Standard's rules on the frame, styling and common features are on its
[features page](https://x-tech-laboratories.github.io/standards/application/features/).

## Modules

- `app/web/text_page`
- `app/widgets`, `app/entity_widgets`
- `web/react/autosave`, `web/text_saver`, `web/kept_words`
- `app/web/app_page`: `render_app`, `AppPage`, `AppPages`, `AppChrome`, `PageDashboardsHere`, `default_sidebar_width`
- `app/web/settings_page`: where `AppPage` and the Settings page are defined
- `app/web/page`: `page_hooks`, `page`, `calls`, `use_data`, `use_settings`, `host_table`, `data_watch`
- `app/web/page_dashboards`: `PageDashboard`, `PageDashboardsHere`
- `dashboard`: data sets, cards and `run_card`
- `web/react/dashboard`: `Dashboards`, `DataSource`, `ReadyCardKind`
- `web/router`: `current_route`, `link`, `replace_query`
- `web/react/shell`: `Shell`, `use_route`, `use_side_pane`, `ShellSidePane`
- `web/react/page_view`: `PageView`
- `web/react/layout`: `PageHeading` and the page's panels
