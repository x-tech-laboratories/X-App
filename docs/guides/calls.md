---
title: Calls and the API
description: How an app's calls are written and described once, and how the page, other programs and MCP clients reach them.
sidebar:
  order: 4
---

A call is a function of a feature that runs where the database is. The app writes it once, describes it once in an
`api_spec`, and X-App serves it to every place that needs it: the app's own page on every host, other programs over
HTTP, an OpenAPI document, and MCP clients.

## What the app writes

A call takes the database first and its own arguments after. Its spec says what it does and gives a JSON Schema for
each argument, in order. From the example app:

```ts
methods: {
  add_note: (database: SqlDatabase, title: string): string => {
    const id = crypto.randomUUID();
    database.prepare("INSERT INTO notes (id, title) VALUES (?, ?)").run(id, title.trim() || "Note");
    return id;
  },
},
api: {
  add_note: { description: "Adds a note and gives its id.", params: [{ name: "title", schema: { type: "string", description: "The note's title." } }] },
},
```

`ApiSpec<Methods>` needs a spec for every method, so a call added without one fails to compile.

### Naming

A call whose name starts with `list_`, `get_`, `search_`, `lookup_` or `export_` only reads. X-App goes by the name:
a read announces no change, keeps no version, is sent uncached and is marked read-only to MCP clients. Every other call
is a write. `app/conformance`'s `read_only_findings` checks on a seeded store that a call named as a read changes
nothing.

### A spec's parts

| Field | What it does |
| --- | --- |
| `description` | What the call does, in words a person or a model reads before using it. |
| `params` | Each argument's `name` and `schema`, in the order the method takes them; `optional: true` for one it can do without. Arguments after an optional one are optional too. `unlisted: true` marks an optional one that only X-App's own page gives, so neither MCP nor the OpenAPI document offers it. |
| `destructive` | Marks a call that deletes or overwrites data, so an MCP client asks before running it. |
| `page_only` | Marks a call only the user may make, at the app's own page. |

`api_schemas` holds argument shapes many calls share: `text(description)`, `number(description)`, `id_of("note")`
("The note's id, as a list or get call gives it."), a local `day`, a `moment`, a `json_file`'s text and a `step` of -1
or 1.

```ts
import { id_of } from "@x-tech-laboratories/x-app/api_schemas";

remove_note: { description: "Removes a note.", params: [{ name: "id", schema: id_of("note") }], destructive: true },
```

## How the page makes them

The page's calls are typed from the app, without the database:

```ts
// src/web/api.ts
import { page_hooks } from "@x-tech-laboratories/x-app/app/web/page";

import type { AppMethods } from "../app.ts";

export const { calls, page, use_data, use_settings } = page_hooks<AppMethods>();
```

`calls().add_note(title)` and `use_data((api) => api.list_notes())` reach the calls on whichever host the page runs: a
browser posts them to its server, the desktop window sends them to the daemon it works on, and the phone runs them on
its own database in the page (or sends them to its host, where the app sets `phone: "portal"`). After a write, every other page and device hears of the change.

## How other programs reach them

The server serves every call three ways, all from the one spec and all behind the app's sign-in. A program sends a
token made on the user's account page as a bearer header.

- **`POST /api/call/<method>`**, with the arguments as a JSON list in order or by name as a JSON object
  (`positional_args` puts named ones in order). The answer is JSON, or 204 when the call returns nothing. The desktop
  daemon answers the same route.
- **`GET /api/openapi.json`**: an OpenAPI 3.1 document with one POST per call, tagged `read` or `change`
  (`openapi_document`).
- **`/api/mcp`**: the calls as MCP tools over streamable HTTP (`server/mcp`). Unless the app says otherwise, MCP lists
  three tools: `search_tools` finds calls by what they do and gives their input schemas, `run_read_tool` runs one that
  only reads, and `run_tool` runs any. So a client does not put every call's schema in front of its model.
  `mcp_listing: "all"` lists each call as its own tool. A read-only token runs only the tools that read.

The server's MCP also offers `list_backups`, `create_backup` and `get_backup_schedule`. The desktop app can serve MCP
on 127.0.0.1 for AI clients on the same computer, off until turned on in Settings, with `local_mcp: { default_port }`.

## Who is calling

Each call runs as a caller (`caller`): `"page"` for the user at the app's own page, `"program"` for a token or an MCP
client, and `"engine"` for the app's own background work. A store reads it with `current_caller()`. On the server and
the daemon the caller holds across the call's awaits; on a phone, for the call's synchronous part.

### Calls only the user may make

A call marked `page_only: true`, such as approving what an assistant proposed, is the user's alone: tokens are refused
it with `page_only_refusal` (or the default refusal), MCP does not offer it, and OpenAPI marks it `x-page-only`. Writes
to settings marked `user_only` are refused the same way. `page_only_calls(api, { rule, refusal })` gives the same check
to code of the app's own, with a `rule(method, args)` for uses that depend on the arguments.

## The app's choices

- **`tools`**: a feature of the app's own that MCP offers in place of the page's calls, such as tools that take names
  rather than ids or do several of the page's steps at once. Each runs as the program caller, its writes recorded and
  announced like the page's.
- **`Background`**: a call that returns `new Background(answer, finished)` answers at once; its writes so far are
  announced, and again once `finished` settles, such as a refresh that downloads as it goes.
- **Known ids**: `check_known_ids(ids, known, noun)` refuses a call naming an id that does not exist, such as "no such
  note a1", before it acts.
- **Route tables**: an app built on REST routes describes them as a host table with `routes: true`, and MCP and OpenAPI
  offer the routes the same way (`route_tools`, `route_openapi_document`).

## Rules

The Application Standard's rules on calls, the API and MCP are on
[Building](https://x-tech-laboratories.github.io/standards/application/building/).

## Modules

- `api_spec`
- `api_schemas`
- `caller`
- `server/mcp`
- `app/define`
- `app/server`
- `app/web/page`
- `app/conformance`
