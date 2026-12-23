---
title: The computer
description: How an app runs programs, reads git and GitHub and acts on the desktop through a host table and agent modules.
sidebar:
  order: 16
---

# The computer

Some apps act on the computer their daemon runs on: they run programs, read a git checkout, keep the computer awake or
change its volume. An app does this in two parts. It declares the calls as a host table, so every host, the page, MCP
and OpenAPI know them; and its services answer them with X-App's `agent/*` modules, which run programs without a shell
and read what the desktop keeps.

## What the app declares

A host table is a set of calls a host answers itself rather than on the database. It goes in `define_app`'s
`host_tables`, with its `api` written like a feature's:

```ts
export const app = define_app({
  id: "x-notes",
  // ...
  host_tables: {
    folders: {
      hosts: ["desktop"],
      network: "none",
      api: {
        list_worktrees: { description: "The worktrees of the notes repository.", params: [] },
      },
    },
  },
});
```

- `hosts`: which hosts answer it, `"server"`, `"desktop"` or both.
- `network`: who reaches it from the network or MCP. `"admin"` unless set, or `"any"`, which is the same now that
  anyone signed in is the install's one owner; `"none"` keeps it to this computer's own window, over the daemon's
  socket.
- `routes: true`: the table is the app's own REST routes rather than its services, each call's spec naming its route,
  such as `"GET /api/hosts/:name"`.

A call is read-only, so it announces no change, when its name starts with `list_`, `get_`, `search_`, `lookup_` or
`export_`, as for a feature's calls.

## What the services hand in

The app's services (see [services and jobs](./services-and-jobs.md)) return what answers each table:

```ts
import { list_worktrees } from "@x-tech-laboratories/x-app/agent/git";
import type { StartServices } from "@x-tech-laboratories/x-app/app/services";

export const folder_services: StartServices = () => ({
  stop: () => undefined,
  tables: { folders: { methods: { list_worktrees: () => list_worktrees(notes_repository) } } },
});
```

`elsewhere`, beside `methods`, gives the same calls as the network and MCP reach them, such as refusing what only this
computer's own user may change.

## What X-App does with it

- Every host that answers the table serves it under `/api/<table>/<call>`, with arguments as a JSON list or object.
  Until the services started, a call answers 503 with "still starting".
- `/api/host/get_host_abilities` tells the page what its viewer reaches. The page calls a table through
  `host_table("folders")` from `app/web/page`, which is null where the host it works on does not answer the table or
  does not let its viewer.
- MCP and OpenAPI offer the table's calls beside the data calls; a call marked `page_only` is refused to tokens and
  never offered to MCP.
- Each call runs with its request's viewer, which `current_viewer()` from `server/viewer_scope` reads, so the services
  can name who asked.

`define_app({ remote_access: true })` adds "Let other web UIs reach this daemon" to the desktop daemon's settings (`web/react/remote_access_settings`): its
own calls and its host tables, but those kept to this computer, on the network, behind the same sign-in as the web server, always over https, listening
only while turned on (`app/remote_access`). The setting and its password change only over the daemon's own socket.

## Running programs

All in the agent package, `@x-tech-laboratories/x-app-agent`, and re-exported under the same names from X-App.

- `agent/programs`: `run_program(argv, options)` runs one program with its arguments and no shell. Each stream is shown
  to a sink, kept, both or dropped (`stdout`, `stderr`, `out`, `err`); a `signal` stops it, and with `own_group` all it
  started too. A program that is not installed exits 127. `on_host: true` runs the computer's own program from inside
  a Flatpak. `start_line_program` talks to a program in lines both ways while it runs.
- `agent/commands`: `run_command(command, { timeout_in_seconds })` and `stream_command(command)` run one shell command
  in its own process group, the second handing back its stdout as it comes.
- `agent/long_runs`: `new LongRuns(state_directory, runner)` runs commands that outlive the connection and the agent,
  each with its output and exit code kept in its own folder; `start`, `poll`, `tail`, `stop`, `forget` and `prune`.
  With the `unit` option each run is a transient systemd unit, so a stop ends everything it started. A server follows
  such a run with `server/runs`. `environment_text(environment)` writes an environment file systemd reads as written,
  for a unit of the app's own.
- `agent/stalls`: `watch_for_stalls(pid, write)` writes into a quiet run's output, after five minutes and then each
  half hour, the programs it still runs and the file locks they wait for, read from /proc.
- `agent/inhibit`: `new IdleInhibitor({ who, why })` keeps the computer from idling into suspend while anything holds
  it (`acquire`, `release`), through one systemd-inhibit lock that dies with the agent. A suspend the user asks for
  still goes ahead.
- `agent/wake`: `send_magic_packet({ mac, broadcast, port })` sends Wake-on-LAN, with a SecureOn password when the card asks;
  `remote_send_command` is the shell line that sends it from another host.

## Git and GitHub

- `agent/git`: `git(args, cwd)` throws git's own last words on failure; `default_branch`, `add_worktree`,
  `list_worktrees`, `reset_worktree` and `remove_worktree`; `read_raw_changes`, `read_numstat` and `untracked_files`
  for a branch's changed files.
- `agent/worktree_files`: `list_worktree_files` and `read_worktree_file` let a page browse a worktree read-only.
  `confined_path` refuses any path that leads out of it, through `..`, an absolute path or a symlink, and skips `.git`
  and `node_modules`.
- `agent/github`: `github_cli()` reaches GitHub through the `gh` program the user is signed into, so the app holds no
  token: issues, labels and comments, a branch's pull request and its checks, and a repository's webhook. Bodies and
  secrets go on gh's standard input, never its command line.

## The desktop

- `agent/desktop_entries`: `desktop_entries()` lists the computer's installed apps the freedesktop way, with names in
  the user's language; `icon_file` finds an app's icon in the user's icon theme; `launch_entry` starts one.
- `agent/desktop_controls`: `linux_desktop_controls()` reads the battery, volume, brightness, network and Bluetooth at
  once (a part that cannot be read is null), changes each one, and suspends, restarts or shuts down through systemctl.
- `agent/ssh_config`: `ssh_host_options(text, host, { home, local_user })` reads what an OpenSSH client config says of
  one host, so a program reaching hosts over SSH honours the user's aliases. Match blocks and Include are not followed.
- `agent/firefox_bookmarks`: `firefox_profile()` and `read_firefox_bookmarks(profile)` read Firefox's bookmarks from a
  copy of its locked database; `search_bookmarks`, `bookmark_folders` and `bookmarks_in_folder` look through them.
- Desktop notices are in [notifications](./notifications.md).

## Modules

- `app/define` (`host_tables`, `remote_access`), `app/host_tables`, `app/remote_access`, `app/web/page` (`host_table`)
- `agent/programs`, `agent/commands`, `agent/long_runs`, `agent/stalls`, `agent/inhibit`, `agent/wake`
- `agent/git`, `agent/worktree_files`, `agent/github`
- `agent/desktop_entries`, `agent/desktop_controls`, `agent/ssh_config`, `agent/firefox_bookmarks`
