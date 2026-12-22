---
title: X-App
description: What X-App is, what an app built on it gets, and where to start.
---

X-App is the framework the X-Tech apps are built on. An app describes itself once: the data it stores, the pages and
forms it shows, and the functions that are its own subject. X-App runs that description as a web server, a desktop app
and an Android app, and keeps the copies on a person's devices in sync.

It is one npm package, `@x-tech-laboratories/x-app`, under GPL-3.0-or-later.

## What an app gets

An app built on X-App writes none of the following; it declares what it needs and X-App does the work.

- **One description, three places to run.** The same `define_app` runs as a server with a web page, as a desktop app
  with its own background daemon, and as an Android app.
- **Storage.** A SQLite database on each device, with typed queries, migrations and ids every device can make.
- **Sync without a central server.** Each device keeps a full copy and syncs directly with the person's other devices.
  A server is one more device, not a hub.
- **An API for other programs.** Every call the page makes is also open to scripts and other tools, described as
  OpenAPI and served to AI clients over MCP.
- **Safety for the data.** Accounts and sign-in, backups, a history of each item, and import and export through plugins,
  with JSON and CSV always there.
- **The interface.** The page's layout, Settings, and the widgets: tables, trees, boards, forms, dialogs, charts. Forms,
  record tables and settings pages are drawn from a declaration.
- **The work around an app.** Notifications, scheduled and background jobs, plugins, and helpers for dates, durations,
  units and money.
- **The project around the code.** `npx x-app-new X-Name` writes a new app that runs in all three places from its first
  commit. Config presets, lint rules, checks, test helpers and CI actions come with the package.

## What to know before using it

- X-App is built for the X-Tech apps, such as [X-Tasks](https://github.com/x-tech-laboratories/X-Tasks), and follows
  their [Application Standard](https://x-tech-laboratories.github.io/standards/application/).
- It is not yet at 1.0 and releases often. Until 1.0 the only thing promised to stay compatible is
  [the sync contract](./connecting.md#the-sync-contract).
- It is not a hosted or server-centric low-code platform. Data lives on the person's own devices first.

## Where to start

- [A new app](./guides/new-app.md) writes a working app and explains its layout.
- [define_app and define_feature](./guides/define-app.md) shows what an app declares.
- The other guides take one subject each, from [entities](./guides/entities.md) and [sync](./guides/sync.md) to
  [the phone](./guides/the-phone.md) and [testing](./guides/testing.md).
- The [Reference](./reference/) lists every module's exports as the source writes them.

## How X-App is built and where it is going

- [Decisions](./decisions.md): why X-App is the way it is.
- [Connecting devices](./connecting.md): how sync and linking work, and the sync contract.
- [UI design](./ui-design.md): the rules the widgets follow.
- [X-App as a low-code framework](./low-code.md): the plan to draw more of an app from its declaration, with its
  [inventory](./low-code-inventory.md).
- [X-App plan](./x-app-plan.md) and [Conformance plan](./conformance-plan.md).
- [Tracker plan (retired)](./tracker-plan.md).
