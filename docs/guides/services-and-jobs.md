---
title: Services and jobs
description: An app's services, what the host hands in, routes beside the calls, timers, polling, long runs and showing jobs.
sidebar:
  order: 14
---

# Services and jobs

An app's calls answer when someone asks. Work that runs on its own, such as a reminder that falls due, an index kept
up to date, a long build on another computer or a check every few minutes, goes in the app's services. The web server
and the desktop daemon both run them, start them once the database is open, tell them around a restore, and stop them
before sync and the database close.

The Application Standard's [building page](https://x-tech-laboratories.github.io/standards/application/building/) says
which machine does which work.

## What the app writes

One function of type `StartServices`, handed to `run_server` and `run_daemon` in the app's entry points. It gets a
`HostContext` and returns `HostServices`, of which only `stop` is required.

```ts
// src/daemon/main.ts
import { run_daemon } from "@x-tech-laboratories/x-app/app/daemon";
import type { StartServices } from "@x-tech-laboratories/x-app/app/services";

import { app } from "../app.ts";

const note_services: StartServices = (context) => {
  if (context.kind !== "desktop") return { stop: () => undefined };
  const timer = setInterval(() => {
    const count = context.database().prepare("SELECT count(*) AS n FROM notes").get();
    context.emit("note_count", count);
  }, 60_000);
  return { stop: () => clearInterval(timer) };
};

await run_daemon(app, process.env, { services: note_services });
```

`run_server(app, { web_folder, services, routes })` takes the same function. The new app that `x-app-new` writes has
none; X-Tasks starts its reminders and Pomodoro notices this way, on the desktop only.

## What the host hands in

`HostContext` holds what the services need from the host:

- `kind`: `"server"` or `"desktop"`, so one function can do different work on each.
- `database()`: the open connection. A restore replaces it, so the services ask for it each time.
- `wrote()`: after the services wrote to the database themselves, the features catch up, the versions are recorded and
  every page hears of it. `announce(client_id?)` only tells the pages.
- `emit(event, data)`: sends every page a named event, which the page hears through `page().on_event(event, listener)` (unset where no services run, as on a phone).
- `side_database(name)`: a database file of the app's own beside the main one, such as `notes-index.db` beside
  `notes.db`. It is never backed up and is closed on stop.
- `back_up()`: a backup of the main database made now, such as before the services change much of it.
- `notify(notice)` and `withdraw(key)`: tell the user; see [notifications](./notifications.md).
- `files`: the app's synced files, or null; `plugins_folder`: where plugins are unpacked, or null.
- `ask_device(device, command, args?, { wait?, signal? })`: asks another device to run one of the app's commands and
  waits for its end, as the page's `ask_device` does (see [Permissions](../permissions.md), Commands); it resolves
  with the result and rejects with a `DeviceRequestError` naming why it was refused, failed or ran out. The other
  device checks this device's grants. Absent on a server that does not sync, so check it before use.
- `open_stream(device, command, args?, { signal? })`: opens a live two-way stream to a command another device declares
  as one (see [sync](./sync.md#a-live-stream-to-another-device)); rejects with a `DeviceStreamError` when it is refused
  or the device cannot be reached now. Absent on a server that does not sync.
- `device_id()`: this device's sync id, as other devices and the permission lists name it; empty while sync has not
  given it one, as on a server that does not sync.
- `profile`, `device_name`, `declared_file`, `icon_path` and `window_in_front()` describe the host. On the server,
  `config` and `config_file` give the app's own keys in the server's config, and `declared_tokens()` the tokens it
  declares.

`HostServices` can answer back beyond `stop`: `before_restore` and `after_restore` (a returned promise is waited for),
`after_change(change)` after every change the pages hear of, `after_remote_change` after changes arrive by sync,
`plugins_changed`, `tables` for the app's host tables (see [the computer](./the-computer.md)), and `own` for anything
the app's own routes need.

## Routes beside the calls

`run_server` and `run_daemon` also take `routes`, an `AppRoutes`: `register(server, services)` adds Fastify routes such
as a webhook's receiver. `open_paths` and `open_prefixes` are reached without signing in, so such a route checks its
caller itself; `guarded_paths` need signing in outside the API, such as `/metrics`; `media_prefixes` name streamed
media (see [media](./media.md)).

## Timers and schedules

The services own their timers. X-App gives the parts around them:

- `cron`: `CronSchedule.parse("30 2 * * *")` reads five-field cron lines in local time, with `@daily`-style aliases, and
  `next_after(moment)` gives the next run. For a schedule a user picks, `RunSchedule` is either
  `{ kind: "every", every, unit }` or `{ kind: "at", time, weekdays }`. `checked_schedule(given, { min_minutes })`
  refuses a bad one with a plain reason, `describe_schedule` says it in words ("at 07:30 on Monday and Friday"), and
  `is_due(schedule, since, now)` and `next_due(schedule, since)` work from the last run, due once however many runs were
  missed.
- `recurrence`: iCalendar repeat rules (RFC 5545) on rrule.js. `parse_rule` and `format_rule` read and write a rule such
  as `FREQ=WEEKLY;BYDAY=MO,WE`, `describe_rule` says it in English, and `next_occurrence(text, start_date)` gives the
  next date and the rule to keep (its `COUNT` lowered), or null once it ended. `next_from_now` counts from the current
  minute. The page edits such a rule with `RecurrenceField` from `web/react/recurrence`.
- `agent/scheduled_notices`: `keep_giving_scheduled_notices({ notifier, due, read_checked_until, write_checked_until })`
  checks every `check_ms` (30 seconds unless set) and shows what fell due since the last check. Kept in the database,
  the moment reached lets a notice missed while the daemon was stopped show when it starts, up to `most_late_ms` (half
  a day) late. A phone's daemon also [sets them ahead of time](notifications.md#scheduled-notices). It returns the function
  that stops it.
- `idle_watch`: `step_idle_watch(watch, now, idle_seconds, threshold_seconds, poll_milliseconds)`, fed the desktop
  window's `get_idle_seconds`, hands back an `AwaySpan` once someone comes back from a stretch away, such as to ask
  whether a running timer keeps that time. Start from `fresh_idle_watch`.

## Polling and long runs

For an app that watches many things, each on its own clock, and follows long runs on other computers:

- `server/poller`: `new CyclePoller(() => items, log)` runs each `Watched` item's `cycle()` on its own timer, every
  `settings.interval`, or every `settings.job_poll` while `busy()` is true. `refresh(item)` runs a cycle now, and
  `soon(item)` polls two seconds after an action so new output shows at once. `await poller.stop()` starts no more
  cycles and resolves once those running have finished, so the store can be closed after it.
- `server/runs`: `follow_run(source, run_id, output_offset, sink, options)` copies a long run's new output from an agent
  into the app's `RunSink` and finishes it once the run ended. A failure leaves it `"unreachable"` to be followed
  again; only an agent that no longer knows the run ends it early. `describe` names a failing exit code and `translate`
  rewrites output before it is kept. How the run itself starts is in [the computer](./the-computer.md).
- `server/leases`: `Leases` holds something costly open while a page shows it, such as fast polling while a job's log
  is open. `open(end)` gives a lease id, `renew(id)` keeps it, and one not renewed within `seconds` (30 unless set)
  ends, so a closed tab stops the cost soon.

## Showing jobs

`web/react/jobs` draws the jobs an app runs on its own. The app keeps them in its own table and hands them in as
`JobSummary` rows (`id`, `kind`, `state`, `started_epoch`, `trigger`, `error`, `progress`):

```ts
import { JobDetails, JobsTable, StopJobButton } from "@x-tech-laboratories/x-app/web/react/jobs";

<JobsTable jobs={jobs} job_href={(job) => job_page(job.id)} />;
```

- `JobsTable` links each job to its page, with its `JobBadge`, when and by whom it started, and its last line; `owner`
  adds a column for what the job is for.
- `JobDetails` shows one `JobDetail`: its facts and the app's own `facts`, its error, its command and its output.
- `StopJobButton` asks before it stops a job. A stopped or superseded job shows grey, since neither failed.

## Modules

- `app/services`, `app/server`, `app/daemon`
- `cron`, `recurrence`, `agent/scheduled_notices`, `idle_watch`
- `server/poller`, `server/runs`, `server/leases`
- `web/react/jobs`, `web/react/recurrence`
