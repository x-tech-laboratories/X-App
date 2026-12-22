---
title: Guides
description: The guides to building an app with X-App, by topic.
---

# Guides

The guides below cover building an app with X-App, from a new app to keeping it right.

## Start

- [A new app](./new-app.md): What x-app-new writes, the scripts it sets up, the config presets and the development database.
- [Declaring an app](./define-app.md): define_app and define_feature, what an app declares and what X-App runs from it.

## What the app stores

- [Entities and tables](./entities.md): The tables an app keeps, their migrations, records described as data, typed queries and ids every device can make.
- [Calls and the API](./calls.md): How an app's calls are written and described once, and how the page, other programs and MCP clients reach them.
- [Settings](./settings.md): Declaring an app's settings, settings kept on one device, keys for other services, and their rows on the Settings page.
- [Sync](./sync.md): What an app declares for sync, synced files, and what X-App does to keep every device alike.
- [History, backups and import and export](./history-backups-transfer.md): Versions of every item, named backups of the data, and catalogues written to and read from files.
- [Items for other apps](./items.md): The item calls every app answers, the app's x-&lt;app&gt;:// links, and reading another app's items.

## What the app draws

- [Pages and the Shell](./pages.md)
- [Forms and settings](./forms.md)
- [Lists, tables, trees and boards](./lists.md)
- [Widgets](./widgets.md)
- [Shortcuts, stores and preferences](./page-state.md)

## What the app does in its environment

- [Services and jobs](./services-and-jobs.md)
- [Notifications](./notifications.md)
- [The computer](./the-computer.md)
- [Other services](./other-services.md)
- [Media](./media.md)
- [Plugins](./plugins.md)

## Where the app runs

- [The server](./the-server.md): How one line starts an app's web server, and what that server does with its config, its owner's sign-in and its tokens.
- [The desktop](./the-desktop.md): How three one-line files give an app its desktop window, its background daemon, its tray and its packages.
- [The phone](./the-phone.md): How an app becomes an Android app that keeps its own copy of the data, and what X-App builds and runs for it there.
- [Agents](./agents.md): How an app that manages other machines runs its work on them through a small agent that dials its server.

## Keeping an app right

- [Testing](./testing.md): The test preset and its coverage floor, tests of an app's calls on a store in memory, the conformance checks, and rendered tests in jsdom.
- [Checks and releases](./checks-and-releases.md): The lint preset and the x-app plugin, the change and tree checks of x-app-check with their baseline, the CI actions an app uses, and keeping up with X-App releases.
- [Text and numbers](./text-and-numbers.md): Dates, durations, units, money, categories, groups, templates, translations and logs, as small functions an app calls instead of writing its own.
- [Documentation site](./documentation-site.md): A static site from a folder of Markdown and MDX with x-app-site, its config, frontmatter and MDX components, and other repositories' docs mounted into it.
