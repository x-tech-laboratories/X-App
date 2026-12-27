---
title: Guides
description: The guides to building an app with X-App, by topic.
---

# Guides

The guides below cover building an app with X-App, from a new app to keeping it right.

## Start

- [A new app](./new-app.md): What x-app-new writes, the scripts it sets up, the config presets and the development database.
- [An app as one object](./manifest.md): The manifest, an app's records, commands, pages, widgets and functions in one define_app object, and what X-App makes from it.
- [The app's schema](./schema.md): Every key of the one define_app object, its records, field types, commands, pages, widgets and functions, with what each means and its default.
- [Declaring an app](./define-app.md): define_app and define_feature, for an app not yet one object, and the options both share.

## What the app stores

- [Entities and tables](./entities.md): The tables an app keeps, their migrations, records described as data, typed queries and ids every device can make.
- [Calls and the API](./calls.md): How an app's calls are written and described once, and how the page, other programs and MCP clients reach them.
- [Settings](./settings.md): Declaring an app's settings, settings kept on one device, keys for other services, and their rows on the Settings page.
- [Sync](./sync.md): What an app declares for sync, synced files, and what X-App does to keep every device alike.
- [History, backups and import and export](./history-backups-transfer.md): Versions of every item, named backups of the data, and catalogues written to and read from files.
- [Items for other apps](./items.md): The item calls every app answers, the app's x-&lt;app&gt;:// links, and reading another app's items.

## What the app draws

- [Pages and the Shell](./pages.md): The sections an app names for its page, the frame X-App draws around them, the right pane and dashboards.
- [Forms and settings](./forms.md): Forms written as a FormSpec, the field kinds, records as a table, an entity's default views and settings rows.
- [Lists, tables, trees and boards](./lists.md): Tables, trees, boards and card grids, with selection, long lists, dragging, groups, filters and search.
- [Widgets](./widgets.md): A catalogue of the widgets the other guides do not cover, one or two lines each, and where to import them.
- [Shortcuts, stores and preferences](./page-state.md): Keyboard shortcuts, watches and stores, remembered view choices, and calling a server and following its changes.

## What the app does in its environment

- [Services and jobs](./services-and-jobs.md): An app's services, what the host hands in, routes beside the calls, timers, polling, long runs and showing jobs.
- [Notifications](./notifications.md): Declaring and sending notifications, and how X-App shows them on the desktop, in server channels and on a phone.
- [The computer](./the-computer.md): How an app runs programs, reads git and GitHub and acts on the desktop through a host table and agent modules.
- [Other services](./other-services.md): Outside sites, addresses a user gives, model endpoints, MCP servers, webhooks, home automation and metrics.
- [Media](./media.md): A player split into a play queue and an engine, streaming from a server, playlist files and drawing the player.
- [Plugins](./plugins.md): Import and export plugins, an app's own plugins, the plugin host, adding a plugin and plugin folders.

## Where the app runs

- [The server](./the-server.md): What an app's web server does with its config, its owner's sign-in and its tokens.
- [The desktop](./the-desktop.md): What an app's desktop window, background daemon, tray and packages do, and what an app says of them.
- [The phone](./the-phone.md): How an app becomes an Android app that keeps its own copy of the data, and what X-App builds and runs for it there.
- [Agents](./agents.md): How an app that manages other machines runs its work on them through a small agent that dials its server.

## Keeping an app right

- [Testing](./testing.md): The test preset and its coverage floor, tests of an app's calls on a store in memory, the conformance checks, and rendered tests in jsdom.
- [Checks and releases](./checks-and-releases.md): The lint preset and the x-app plugin, the change and tree checks of x-app-check with their baseline, the CI actions an app uses, and keeping up with X-App releases.
- [Text and numbers](./text-and-numbers.md): Dates, durations, units, money, categories, groups, templates, translations and logs, as small functions an app calls instead of writing its own.
- [Translations](./translations.md): The message catalogue, how a component writes its text so it can be translated, and the made-up test language.
- [Documentation site](./documentation-site.md): A static site from a folder of Markdown and MDX with x-app-site, its config, frontmatter and MDX components, and other repositories' docs mounted into it.
