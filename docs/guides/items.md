---
title: Items for other apps
description: The item calls every app answers, the app's x-<app>:// links, and reading another app's items.
sidebar:
  order: 8
---

Every app answers the same read-only calls about the items it holds, so a program such as an assistant reads every
app with one piece of code. Every app's items also have links, `x-<app>://<kind>/<id>`, which open the app on them.
The app hands over its own answers; X-App gives the calls one shape, describes them, and reads them from other apps.

## The item calls

| Call | What it answers |
| --- | --- |
| `list_item_kinds()` | The kinds of items the app holds, such as `{ kind: "task", label: "Task" }`. |
| `search_items(query, limit?)` | Items matching the words, best first. |
| `get_items(ids)` | The items with those ids; ones that are gone are left out. |
| `list_item_changes(since?, limit?)` | Items changed after `since`, oldest first, deleted ones as `{ id, kind, is_deleted, changed_at }`. |
| `get_item_texts(ids)` | Optional: each item's full text, as plain text or Markdown. |

Every item has the same shape (`Item`): `id`, `kind`, `title`, `snippet` (one line, cut to 200 characters), `link`,
`status`, `changed_at` and `detail`. The names start with `list_`, `search_` and `get_`, so the calls are reads.

## What the app writes

`item_calls(source, { scheme })` takes the app's own answers and gives the methods and their `api` entries. The app
gives:

- `kinds`: its kinds, each with `has_text: true` where it has text;
- `search(query, limit)` and `get(ids)`: items with at least `id`, `kind`, `title` and `changed_at`;
- `changes(since, limit)`: usually from the app's history through `history_item_changes`;
- `text(ids)`, optional: each item's `id`, `text`, `format` and `changed_at`, which adds `get_item_texts`.

The item calls run on a database, so a feature wraps each in a store call. From X-Tasks:

```ts
import { history_item_changes, item_calls } from "@x-tech-laboratories/x-app/items";

export function task_item_calls(database: SqlDatabase) {
  return item_calls(
    {
      kinds: [{ kind: "task", label: "Task", has_text: true }],
      search: (query, limit) => search_tasks(database, query, limit),
      get: (ids) => {
        const all_tasks = list_tasks(database);
        const wanted = new Set(ids);
        return task_items(database, all_tasks.filter((task) => wanted.has(task.id)), all_tasks);
      },
      // From the task history, so a deleted task is listed as gone.
      changes: (since, limit) => {
        const names = current_names(database, list_tasks(database));
        return history_item_changes<TaskSnapshot>([{ kind: "task", history: task_history, item: (snapshot) => item_of(snapshot, names) }], () => database)(since, limit);
      },
      text: (ids) => {
        const wanted = new Set(ids);
        const tasks = list_tasks(database).filter((task) => wanted.has(task.id) && task.notes.trim() !== "");
        const times = changed_times(database);
        return tasks.map((task) => ({ id: task.id, text: task.notes, format: "markdown" as const, changed_at: times.get(task.id) ?? task.created_at }));
      },
    },
    { scheme: "x-tasks" },
  );
}

type ItemCalls = ReturnType<typeof task_item_calls>["methods"];
type OnDatabase<Methods> = { [Name in keyof Methods]: Methods[Name] extends (...args: infer Args) => infer Result ? (database: SqlDatabase, ...args: Args) => Result : never };

// The item calls as store calls, each run on the database it is given.
export const task_item_methods: OnDatabase<ItemCalls> = {
  list_item_kinds: (database, ...args) => task_item_calls(database).methods.list_item_kinds(...args),
  search_items: (database, ...args) => task_item_calls(database).methods.search_items(...args),
  get_items: (database, ...args) => task_item_calls(database).methods.get_items(...args),
  list_item_changes: (database, ...args) => task_item_calls(database).methods.list_item_changes(...args),
  get_item_texts: (database, ...args) => task_item_calls(database).methods.get_item_texts(...args),
};

// What each item call does and takes.
export const task_item_api = item_calls({ kinds: [], search: () => [], get: () => [], changes: () => [], text: () => [] }, { scheme: "x-tasks" }).api;
```

The feature then spreads `task_item_methods` into its `methods` and `task_item_api` into its `api`. X-App has no
helper for this wrapping, so each app writes it as above.

### What X-App does with the answers

- Puts each snippet on one line and cuts it to 200 characters; makes the `link` from the scheme, kind and id unless the
  item gives one; leaves `status` and `detail` empty unless given.
- Takes 20 items from a search or a change list unless told (`default_limit`), never more than 100 (`max_limit`), and
  no more ids than that in `get_items` and `get_item_texts`.
- Gives changes oldest first, with every change at the same moment as the last one given, so a caller that passes the
  last `changed_at` next time misses nothing. From a history, each item comes once, as its newest version has it.
- Cuts each text to 256 KB of UTF-8 at the end of a character and says so with `is_truncated`; leaves out empty texts,
  repeats and ids not asked for.
- Serves the calls like any other: `POST /api/call/<method>`, OpenAPI and MCP.

An app whose ids are its own only within a kind sets `id` on the history kind, such as
``(item_id) => `book:${item_id}` ``.

`app/conformance`'s `item_findings` checks that the calls exist, and that their answers on a seeded store have the
standard's shape.

## Links

`link_scheme` on `define_app`, such as `"x-tasks"`, names the app's links; the Application Standard has the app's id
as its scheme. The desktop app opens its links on the page they name.

- `item_link("x-tasks", "task", "a/1")` is `x-tasks://task/a%2F1`, the id percent-encoded. `parse_item_link(link,
  "x-tasks")` gives back `{ scheme, kind, id }`, or null for another app's link or anything that is not an item link.
- `app_link(scheme, route)` makes a link to a page route, such as `x-notes://note/<id>` for `#/note/<id>`, and
  `route_of_link(scheme, link)` reads the route back, or null for any other text (`app/links`).

A link can also add something: `x-tasks://task/add?title=Buy%20milk` names a kind, `add` and the fields to fill. The
page opens, says what the link would add and adds it only once the user agrees, since any program or web page can open
a link. In a manifest every record with `add_with` that a page shows takes such links, with the fields its form has
apart from links to other records, and a `single` record adds the text to its end: `x-pad://pad/add?text=Buy%20milk`.
An app that writes its own pages gives `render_app` its `link_adds`, by kind: `entity_link_add(entity, page, add_with)`
from `app/web/add_links`, or an object of its own. The same address works on the app's web page, as
`#/task/add?title=…`.

`app/links` also makes and reads the link a computer's code for a phone holds (`device_link`,
`addresses_of_device_link`, `follow_device_link`); that is part of linking devices, described in
[Connecting devices](../connecting.md).

## Reading another app

`item_client` reads another app through its item calls, given its name, address and a token made on that app's
account page:

```ts
import { is_deleted_item, item_client } from "@x-tech-laboratories/x-app/item_client";

const tasks = item_client({ name: "X-Tasks", address: "https://tasks.example.org", token });
const kinds = await tasks.list_item_kinds();
const changed = await tasks.list_item_changes(last_seen, 100);
const ids = changed.filter((change) => !is_deleted_item(change)).map((change) => change.id);
const texts = await tasks.get_item_texts(ids); // null where X-Tasks does not answer it
```

It posts to `/api/call/<method>`, falls back to the older `/api/<method>` and remembers which answered. It sends ids
a page at a time (`page_size`, 100), waits 15 seconds unless `wait_ms` says otherwise, and words its failures plainly,
never including the token.

## Rules

The Application Standard's rules on the item calls and links are on
[Building](https://x-tech-laboratories.github.io/standards/application/building/) and
[Features](https://x-tech-laboratories.github.io/standards/application/features/).

## Modules

- `items`
- `item_client`
- `app/links`
- `history`
- `app/conformance`
- `app/define`
