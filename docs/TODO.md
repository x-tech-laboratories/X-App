# X-App and Halon to-do

Work for a later pass, written down so another agent can pick it up. Check each item against current `main` first, since the libraries have moved on since this was logged.

## X-Tasks look differences (Halon and X-App)

Found when Halon 0.5 and X-Libs 0.11 were compared with the X-Tasks look at 9d524aa.

1. PageHeading stacks the title, the "N left" count and the actions in three rows instead of one baseline row. Fix in X-App.
2. Field labels were uppercase, 11px and tracked. They are now sentence case. Restore the caps in Halon.
3. Table header column separators are gone. Restore them in Halon.
4. The brand moved into the top bar and search no longer spans the full width. Fix in the X-App Shell; it affects every app.
5. The tree toggle glyph is a down triangle instead of the old chevron.

## Candidates for the next X-App and Halon round

- From CODEX (2026-12-09): `DataTable` layout that also keeps grouping. `use_table_layout`'s `TableLayoutValue` saves
  sorting, column order, widths and hidden columns, but not `group_by` or `collapsed_groups`, so CODEX's Bindings table
  (`src/web/bindings/BindingsTable.tsx`) keeps them beside the layout in its own pref. Also from it: a row tint by tone
  (Halon has `.tone-bad` text but no row background for a failed row), and a generic "linked source" table — each row an
  outside source with its direction, a last-sync `Age`, a `StatusPill` with the error on hover, and Sync now / Change /
  Remove — that X-Media-Tracker's sources and X-Backups' repositories could share.
- From X-Tasks (2026-12-09): named saved views per view. X-Tasks' `src/web/saved_views.ts` and `SavedViewPicker.tsx`
  keep any number of named `{ sort, filters, grouping }` sets per view key (synced), with the one open per view kept on
  the device, a draft of unsaved changes, and a header picker (Default plus the saved ones, Save view, and a menu with
  Save as new, Rename, Revert and Delete). Generic over the state it stores, it would pair with `use_table_layout`
  (see the CODEX entry above) for X-Media-Tracker's and X-Budget's tables.
- From X-Nix's review (2026-12-13), each found while fixing X-Nix and worked around there (paths in X-Nix):
  - Topics on the change feed, so a page refetches only what changed. `services.announce` and the page's `data_watch`
    carry no topic, so each store write in X-Nix (`src/server/services.ts`) makes every open page reload every
    resource; an owner or kind on the announcement, matched by `use_resource`, would end the refetch storm.
  - `DataSource.load` given the metrics its cards show, not only `since`: X-Nix's dashboard
    (`src/web/dashboard_sources.ts`) has to load every metric's samples for the period, as it cannot tell which ones
    the cards draw.
  - `environment_text` exported from `x-app-agent`'s `long_runs`: X-Nix keeps its own copy in `src/agent/tasks.ts`
    for its switch watchdog's environment file.
  - Generic pieces of X-Nix's own: the config `Reader` that names the entry and key in every error
    (`src/server/config.ts`), `run_output` for a long run's output with repeated lines folded and a size limit that
    keeps marker lines (`src/agent/output.ts`), `land_as_pull_request`, which pushes a commit to its own branch and
    opens or updates a pull request from it (`src/agent/operations/deploy.ts`), `lazy()` for routes registered before
    the services start (`src/server/app.ts`), and the overdue-job allowance judged from the owner's recent jobs of the
    kind (`src/server/overdue.ts`).
  - A vendor chunk in `web_vite_config`: X-Nix splits React into a chunk of its own (`config/vite.config.ts`) so it
    stays cached across releases. With it: the plugin loader brings `semver` (about 18 kB) into every app's web
    bundle (`packages/agent/src/plugins.ts` imports it for version checks a page does not need).
  - A logger in `HostContext`, passed to the services: X-Nix routes its services' messages through a `ServerLog` of
    its own (`src/server/services.ts`), as X-App gives them none. And a tick hook on `CyclePoller`, which X-Nix wraps
    to know when the last cycle ran for its readiness and metrics (`src/server/poller.ts`).
  - `CyclePoller.tick` goes on using an item after `stop()`: it checks `running` only in `schedule`, so a cycle in
    flight at stop still calls `item.busy()`, and an app that closes its store on stop (X-Nix's `nix_services`) gets an
    unhandled rejection. `tick` should return as soon as the cycle ends once the poller is stopped.
  - Route schemas from a `RouteSpec` table: X-Nix's `route_schema` and `serve` (`src/server/route_schema.ts`) give
    Fastify the path, query and body JSON Schemas of each route and type its handler from them, with the
    JSON-Schema-to-type mapper in `src/shared/route_types.ts`; they would sit beside `route_tools` and
    `route_openapi_document`.
  - Guards and decoders for untrusted JSON (`src/shared/guards.ts`: `Guard`, `nullable`, `one_of`, `array_of`,
    `fields`, ...) and a SQLite `row_decoder` that checks each column of a table's rows and reads a corrupt JSON
    document as none (`src/server/rows.ts`).
  - A readiness route and a reload hook: X-Nix serves `/api/ready` itself (`src/server/app.ts`, `src/server/metrics.ts`)
    and rereads its config on SIGHUP for `systemctl reload` (`src/server/reload.ts`, on its `worktree-review-fixes`
    branch). X-App's `run_server` has neither; `config_watch` follows file changes but offers no signal or
    `services.reload(config)` an app could hang its own keys on.
- From WPE-Node (2026-12-04): four jobs X-App does by touching the OS itself should go through the platform's driver, so a desktop shell such as X-DE can own them: starting and supervising the daemon (`local_daemon.ts` `start_daemon` spawns `<app> --daemon`), starting at login (`autostart.ts` writes `~/.config/autostart`), idle time (`idle_watch.ts`) and the tray (`electron/tray.ts`). `run_desktop` already takes `start_daemon`, `set_autostart`, `tray` and `show_notice` as options, so the seam exists: standalone keeps today's behaviour, and X-DE answers them itself (the daemon as a worker it supervises, autostart in its lifecycle, its own idle, tray rows in its shell). The desktop modules stay written against Electron's API, since they must keep working on Electron and Capacitor.
- From X-Tasks on the PinePhone (2026-12-05): load the system TLS certificates lazily, on the first TLS use. `trust_certificates` in `certificates.js`, called from `run_desktop`, takes about 0.5 s of startup there.
- From WPE-Node (2026-12-05): `webview_package` reuses native modules rebuilt for Electron's ABI, which fail under WPE-Node's plain Node (X-Control's `usocket`). The WPE-Node package should rebuild them for the Node it runs on.

- From X-Control (2026-12-05): move X-Control's battery, volume (pactl) and brightness readers in `src/server/system/linux.ts` and `linux_readings.ts` onto `agent/desktop_controls`, and its power actions (`linux_power`'s `act`) onto its `power`.
- From X-Tasks' Glass view (2026-12-04): a head-worn display layout any app could draw its items in. X-Tasks'
  `src/web/glass_deck.ts` reads keys and pointer drags as one set of gestures (`glass_input_of_key`,
  `glass_input_of_swipe`: next, previous, select, back, next and previous list, home) and steps a deck with a home card,
  and `src/web/GlassView.tsx` draws one card at a time on a 16:9 stage sized in container units, an action carousel
  with dots, a three-second undo card and a timer strip along the bottom. As `web/react/glass_deck`, X-Fitness could show
  a workout's sets and X-Nix its alerts the same way. With it: a pure black ground token in Halon for prism displays,
  which draw black as clear (X-Tasks sets its own `--glass-ground`); a way for a view to hold the dark theme while it is
  open, since the base app's theme choice applies itself after the view mounts (X-Tasks keeps it with a
  MutationObserver); and a start address for `run_desktop`, so a kiosk launch can open the desktop app on `?glass`.
- From CODEX (2026-11-30): a client of another app's item calls over MCP, beside `item_client`'s REST. CODEX's
  `src/shared/sources/mcp_items.ts` makes the same `ItemClient` from any "call a tool by name, get its text back"
  function (`server/mcp_client`'s `call_tool`, so a local command works too): arguments by the item specs' names, ids a
  page at a time, `ItemCallMissing` for a call the server did not list, `get_item_texts` null when unlisted, and
  `answers_item_calls(tools)` to tell from a tool listing whether a server is a source of items. Every app that reads
  another through its MCP server could use it.
- For X-Monitor, X-Nix and X-Backups (2026-11-29): a portal desktop app, `desktop: "portal"` beside `phone: "portal"`, whose `run_desktop` starts no daemon of its own and offers no "This computer" (`create_connections({ offers_local: false })`), keeping its desktop settings (tray, theme) in the profile rather than asking a local daemon. X-Monitor runs on the base app's server without a desktop or Android app until then; its unmerged `worktree-portal-apps` branch did both before the base app.
- From X-Control and X-Dev: the History section's "Keep changes for" row on `history_days`, which each app writes under General; the base Settings could own it.
- From X-Control: a server's notice switches, so its `notify_channels` send only the kinds turned on, as a desktop's `notify_<kind>` switches do.
- From X-Music: the page-view tabs clipped under the header on first open.
- From X-Music: playlist files (`src/shared/import/playlist_files.ts`): M3U/M3U8, PLS and XSPF read into paths (relative entries joined to the playlist's folder, `file://` URLs decoded) and written from entries with title, artist and length; X-Stream or any app with lists of media could share it.
- From CODEX: Electron sidecar (autostart, starting the daemon and the tray are in `autostart`, `local_daemon` and `electron/tray`; CODEX can move onto them); reducer/effects store; NumberField; caption heading; the data-empty pattern; StepLog; a scrollIntoView stub; adopt use_shortcuts; a yes/no-with-note dialog.
- From X-Stream: metadata cache with TTL, refresher, the page's own IndexedDB document cache for copies of a service's data on every host (`src/web/db/cache.ts`), image-to-data-URI, parseViewCount and parseRelativeAge, loading overlay, sidebar entity list, threaded comments.
- Move X-Backups' map (`src/web/views/map.tsx`) onto `web/react/flow_map`, whose drawing, ordering and pan and zoom it was taken from, and drop its own `.flow-map` and `map-*` rules from `src/web/app.css` for Halon's.
- From X-Fitness: categories as rows with a parent (`src/shared/category_tree.ts`): paths read by `path_names`, an item's ids in a subtree, finding or making a category by a "/" path, merging a renamed category into a same-named sibling, and a migration turning "/" path categories into rows keyed by their old paths; with the folder-style browser of `src/web/categories.tsx` (`Crumbs` back up, a chip per subcategory), as a parent-linked side of `categories`.
- From X-Tasks: a draggable list row (`src/web/ChecklistPage.tsx` `ChecklistRow`): a grip that drags the row, drops above, below or inside by `placement_at`, never into its own subtree, with a view picker over `Select` in the heading.
- From X-Tasks: a rule builder of conditions matching all or any, with groups nesting to any depth (`src/web/FilterDialog.tsx` `ConditionList` and `ConditionRow`, matched by `rule_matches` in `src/web/rules.ts`), as a generic `web/react` widget taking the condition kinds and their controls from the app.
- From X-Fitness's shared UI pieces (2026-11-14):
  - `CategorizedSelect`, `use_category_view` and `GroupToggle` (`src/web/categories.tsx`), once adapted from the app's id tree to "/" paths.
  - A what-if field's "Changed" badge with its own Reset (`src/web/calculators/CalculateTab.tsx`), and a read-only setting value that follows another page, with a link (`src/web/diet/DietSettings.tsx`).
  - For `DataTable`: choosing the columns that hide on a phone and a compact one-line phone row (X-Fitness does it in `src/web/body/body.css`), the grouping button overlapping the first card on a phone, and the "Actions" label repeated on every phone card.
  - For Halon: the layout classes `.inline-row`, `.spread-row`, `.result-list`, `.result-row` and `.close-list` of X-Fitness's `src/web/app.css`.
  - `PeriodStepper` shows "Today" twice on the current day, as its button and as its label.
  - A button that opens a `Popover` and closes it on a second click (X-Fitness `SkinfoldWhere` in `src/web/body/SkinfoldDiagram.tsx`); today the click that closes the popover opens it again unless the app guards it.
- From X-Backups: fall back to a column id for an empty column label in web/tables.ts (DataTable throws on an empty label); Suggestions empty slot and source_delay_ms; FollowingOutput aria-label and tabIndex; guard extra paths such as /metrics; state badges, DurationBar and the live.ts client; an `extra` hook on register_error_replies.
- X-Media-Tracker's shared layer (collections, statuses, filter counts, catalogue machinery, library view, merging, importers, transfer, covers) is planned in `docs/tracker-plan.md`; its catalogue clients stay its apps' plugins and are no longer candidates here.
- From X-Media-Tracker: filter counts where each choice is narrowed by every other filter but its own, to pair with X-Music's facet pane (`facet_counts` in `src/shared/library/model.ts`); `pick_list_dialog` that can untick a list and show lists under group headings, for collections; running an async step over a list a few at a time (`refresh_library` in `src/shared/library/store.ts`), as a `map_limited(items, limit, step)` beside X-Monitor's `Semaphore`.
- For X-Media-Tracker: move its own reading of a picked file's text and saving text as a download onto `web/files`.
- From X-Media-Tracker's Books (2026-11-15):
  - Move X-Tasks' `csv_field` onto the `csv` module.
  - Half stars for `web/react/rating` (a `step` of 0.5), so a 1 to 10 rating can show as five stars, as Hardcover and StoryGraph do; the Books page uses ten whole stars until then.
  - A `Shell` sidebar of sections, each a heading over its pages in a group named by it and ruled off from the next (`src/web/Sidebar.tsx`, `.sidebar-section` in `src/web/app.css`), to sit beside the folding sections of the `Shell`.
- From X-Media-Tracker's Games (2026-11-17):
  - A secret setting row: a key or token typed in, saved with a button, never shown again once set, only said to be set, with Remove (`SecretRow` in `src/web/settings/rows.tsx`), beside `SettingRow`.
  - `use_refresh`: following a job that runs on its own wherever the data is kept by asking its progress each second, including one already running when the page opens, and toasting its report when it ends (`src/web/refresh.ts`), for any app with a long background refresh.
  - Paced requests for services that ask for one request at a time or a gap between them, waiting out a 429's `Retry-After` (the Wikidata and MobyGames clients in `src/shared/games/`), beside X-Monitor's `Semaphore`.
- From CODEX's tree of nodes (2026-11-30):
  - Clone rows for `Tree`: an item shown again under a second parent, read only there and moved from its home, drawn in italics as "also here" (CODEX builds them as extra rows with ids of their own in `src/web/contexts/NodeTree.tsx` `tree_rows`), and Ctrl-drag to add a parent instead of moving, which `on_move` cannot tell today since it passes no modifier keys.
  - A registry of what each record type adds to one generic record page and one table of records: a widget for the page and columns for the table (`src/web/contexts/node_types.tsx` `register_node_type`), for any app whose records are of several types, such as X-Tasks' item kinds.
  - Items as leaves of a `Tree` that load when their parent opens (CODEX's Beneath section in `src/web/contexts/NodePage.tsx`), which `has_children` half covers: the rows still have to be added by the app.
- From X-Tasks' worklog (2026-11-17): a `week` period for `PeriodStepper` (X-Tasks steps weeks with its own buttons in `src/web/WorklogPage.tsx`); and its RFC 4180 `csv_field` for the `csv` candidate below.
- From X-Tasks' timer (2026-11-17): stretches of work with a start and an optional end, the open one counting up to now, totalled per local day with a stretch past midnight split between the days (`seconds_by_day`, `running_entry` and `time_spent_label` in `src/shared/time_tracking.ts`), and a running-timer chip for the `Shell`'s tools (`TimerBar` in `src/web/TimeTracking.tsx`), as a `time_tracking` module.
- From X-Media-Tracker's merge window (2026-11-18, `src/web/merging.tsx`): `MergeGrid` options for a field the survivor leaves empty to default to the first record that has it, for `combine` to be offered without being the default (catalogues name the same genres differently), and for records that can lend values but not survive (catalogue answers beside tracked rows); and a `MergeWindow` over it with fields that write several columns, such as a book's authors with their ids, and a second grid for the records' own data.
- A shared History page or dialog and a helper telling what changed between two snapshots, since X-Media-Tracker, X-Tasks and X-Music each build their own.
- From X-Monitor: a log search table over entries from many hosts (sort, filter, group by a field with collapsible parent rows, a priority badge per entry) with a search bar of time range, priority, unit and text.
- From X-Monitor on the base app (2026-11-29): a starting page (`src/server/startup.ts`) that answers every request while an app's services load what they keep, as HTML that reloads itself for a browser and `{ status: "starting" }` with Retry-After for the API, as a `run_server` option for apps whose services start slowly.
- From X-Monitor's TypeScript port (`worktree-ts-port`), too big or app-shaped to move in the first round:
  - The pooled SSH transport with trust on first use, `src/core/connectors/ssh_connector.ts`: `SSHConnection` (one connection per host kept and reused, `execute(command, timeout) -> [exit_code, stdout, stderr]`), `TofuVerifier` (a host key trusted on first use and refused once it changes), `Semaphore` and `measure_channel_wait`, as an `agent/ssh` module beside `agent/programs`.
  - The batched SQLite writer in `src/core/database/sqlite_persistence.ts` (`SqlitePersistence`: writes buffered and flushed in one transaction every few seconds, pruning and downsampling by age) and its `distinct_keys`, the distinct keys of a large table by skip-scan rather than a full scan; a `batched_writer(database, { flush_every_seconds })` with `write(table, rows)`, `flush()` and `close()` for `sql`.
  - `monitor_graph` (`src/core/coordination/monitor_graph.ts`): a DAG of items defined once and linked under other parents with labels of their own, `iter_monitors`, `parent_ids`, `resolve_links`, `child_label`, `is_link`; the server's copy is `src/server/monitor_tree.ts`.
  - Borg readers shared with X-Backups: `src/monitors/borg/{parsing,checks,shell}.ts` against X-Backups `src/server/borg/`: `parse_borg_info`, `parse_archive_list`, `check_freshness`, `borg_env(passphrase_command)` and the shell builders, one `agent/borg` module both apps call.
  - The OCI registry digest lookup, `src/monitors/containers/registry.ts`: `parse_reference(text) -> ImageRef`, `RegistryAuth`, `parse_challenge` for the bearer-token challenge, `remote_digest(fetch, ref, auth, timeout)` and `check_images(fetch, refs, auths)`, as `server/oci_registry`.
  - `src/monitors/base/metric_family.ts` (metric names grouped into families by a shared stem), beside `server/prometheus`.
  - The detached-job poll step repeated in attic_push, vuln_scan, nixos_upgrade and borg: `poll_detached_job(jobs, job, { on_output, on_done })` reading new output since the last sequence and finishing the job by exit code.
  - The small XML reader in vuln_scan (`src/monitors/vuln_scan.ts`): `parse_xml(text) -> { name, attributes, children, text }` for nmap's output, without a dependency.
  - `close_matches` and `similarity_ratio` (difflib's get_close_matches) and `deep_equal` (Python's == on JSON values) in `src/core/python.ts`, as more of `python_text`.
  - A strict `python_format` raising Python's KeyError, IndexError and single-brace errors in its own words, as `src/monitors/uptime.ts` has, behind an option of `python_text`'s.
  - Cache-busting reloads of plugin folders (`src/core/coordination/plugin_loader.ts`): re-import a changed plugin module under a new query string, as an option of `load_plugin_folder`.
- Left out of token scopes (2026-11-20): a scope is always read-only plus its calls, so there is no scope that may not read; tokens declared in an app's config (`server/declared_tokens`) take a role and read-only, not a token scope; and the local MCP endpoint's token is all or nothing, with no scope of its own.
- From X-Tasks' checklist page (2026-11-21): rows that edit like a checklist in a note, as a `web/react` widget over `web/tree` rows. Each title is a field that grows as it wraps; Enter adds a row below beside it, Tab nests under the row above and Shift+Tab unnests (`move_for_drop`), Backspace on an empty row deletes it, Up and Down walk the open rows, a new row left blank is dropped, and the caret follows a row that draws anew after a move (`src/web/ChecklistPage.tsx`, `ChecklistTitle` and `place_rows`). The app would keep its own rows' checkbox and buttons around the title.
- From X-Control: device and hardware glyphs in `web/react/icons` (phone, laptop, tablet, TV, battery and charging, bell, signal, share), so a device's page can show what it is without importing lucide-react.
- From X-Control and X-Monitor: an MQTT link to Home Assistant on `mqtt_discovery`, as `server/mqtt_bridge`: one session with a retained last will, reconnecting with backoff, announcing everything again when `homeassistant/status` says `online`, clearing retained configs no entity has now, and publishing values only as they change (X-Control `src/server/home_assistant/bridge.ts`, X-Monitor `src/server/exporters/mqtt.ts`). With it, entities of every kind (sensor, binary sensor, switch, button, number, select, text) read on their own intervals with a timeout and set from Home Assistant's text (X-Control `src/server/computer/readings.ts`), and the `notify` component in `Component`.
- From X-Control: a computer's readings on Linux from `/proc` and `/sys` (processor load per core, memory, disks with btrfs and bind mounts once, disk and network rates, hwmon temperatures told apart by device, GPUs without waking a sleeping NVIDIA card, logind idle, a restart waiting on NixOS), as `agent/readings` for X-Monitor's agent and X-Control (`src/server/system/linux_readings.ts`).
- From X-Control: BlueZ profiles from Node, as `agent/bluez`: a `Profile1` registered on the system bus whose connections arrive as file descriptors (dbus-next with the native `usocket` module, built for Electron in the desktop package as X-Control's `nix/desktop-package.nix` does), the descriptor opened as a socket through libuv's pipe handle, and bonded devices offering a UUID asked to connect (X-Control `src/server/kdeconnect/bluetooth/bluez.ts`).
- From CODEX (2026-11-28): history row snapshots beside `create_history`, so any app's `read` and `apply` keep and put back an item's rows across tables: `read_snapshot` and `apply_snapshot` (CODEX `src/shared/history/store.ts`) read and restore an item's rows by levels, each a table and a column, optionally keyed from a row of the level above (contexts → context_items → context_feeds), and `insert_row` (`src/shared/rows.ts`) puts one kept row back into any table by name with only the columns the table still has, so a version kept before a column was added or dropped still restores. CODEX drops its copies once they are in.
- From the X-Tasks port (2026-11-28), not reached in that round:
  - Labels for the side pane's buttons through `AppChrome`, such as "Close details" in place of "Close Task details".
  - A docs site on `x-app-site`: X-Tasks' `docs/` still builds with `x-libs-site` 0.56.
- A widget gallery: a demo page that shows the `web/react` widgets (shell, tables, dialogs, settings panels, tiles) on Halon, with example data, so X-App has a screenshot for the Projects page of x-tech-laboratories.github.io (`src/content/docs/projects.mdx`) and a place to see a widget before using it. The `x-app-site` generator could publish it as X-App's own Pages site.
- From X-Dev, still in X-Dev after its port onto the base app (2026-11-28), which moved its diffs, transcripts, stream driver, git, gh, webhook receiver, frontmatter, copy button, remote access, portal phone and run notices here:
  - The changes view composing `FileTree` and `FileDiff` with a layout toggle, a reviewed mark and Revert (`src/web/changes/ChangesView.tsx`) and the reading of a branch's changes since a commit, untracked files included, with content fingerprints (`read_changes`, `read_file_change` and `revert_file` in `src/server/item_diff.ts`), as a `ChangesPane` widget and an `agent/git` `read_branch_changes`; blocked on its scopes (a run's or an item's changes) being X-Dev's, which need turning into a plain base commit.
  - Allowing a tool for the rest of a session in the runner itself (`src/server/live_run.ts`, which answers later `can_use_tool` requests a rule covers without asking), on `agent/claude_stream` and `rule_covers`; blocked on `live_run.ts` also holding X-Dev's run store and its interrupt and mode switch.
  - Notices on a phone that is closed: a portal phone hears its host's `notice` events only while open or in the background, as X-Dev's did; a push channel (UnifiedPush or a foreground service) would reach it closed.
- From X-Nix (2026-12-14): a GitHub App client for any app that calls GitHub, in place of personal tokens. X-Nix's
  `src/server/github_app.ts` makes the App from the page through GitHub's manifest flow (the browser carries the
  manifest and the one-time code, so a server GitHub cannot reach still works), adopts one named by the environment,
  signs the App's JWT, mints installation tokens and keeps them until shortly before they expire, lists installations,
  and tries whether a token reads public repositories outside its installation. X-Dev's `agent/github` (through `gh`)
  and any app watching repositories could share it as `server/github_app`, with its Settings section as a widget.
- From CODEX (2026-11-30): an autosaving Markdown field, a `RichText` that saves 800 ms after typing stops and when the field is left, skipping the save when nothing changed. CODEX holds three copies: a context's Notes (`src/web/contexts/ContextView.tsx`), `GuidanceField` (`src/web/guidance/GuidanceField.tsx`) and the Guidance page's `Editor` (`src/web/guidance/GuidancePage.tsx`). Also worth a look: a page that scrolls to the entry its route names and marks it with Halon's `picked` (the Guidance page's `focus`).
- For X-DE on Google Glass (2026-12-04): a home screen and a touchpad layout in `define_app`. Each app names one page of its most relevant, up-to-date things (X-Tasks' tasks due next, X-Fitness' day so far), which X-DE's Glass shell shows in its slideshow and opens the app on; the build writes its route to the X-DE manifest's `home`. The touchpad layout drives every page with swipe forward and back (move), tap (select) and swipe down (back, and at the home screen ask X-DE to unpin the app), for 640 by 360 with large text and no emoji. See X-DE's `docs/shell.md`, Glass.
- For X-DE's widgets (2026-12-05): widgets in `define_app`. Each widget is a page of the app with an id, a name, the
  sizes it draws at (`small`, `medium`, `tall`, `fill`), the places it suits (`sidebar`, `lock_screen`, `glass`),
  whether it is safe on a lock screen, and its own settings in X-App's settings shapes. X-DE places the same widget in
  its desktop widget sidebar, on the phone's lock screen and as a Glass card; Linux Sidebar's note, clock, timer,
  command and web plugins are the first to port. Needs a `web/react` frame that draws a widget at its size and place,
  and a way for a widget to open its app on an item link. See X-DE's `docs/shell.md#widgets`.

## Settings, History and Users in Settings (Application Standard, 2026-11-13)

The standard now gives every app a Settings page (`SettingsPage`) and a History page, puts Users and Tokens in Settings
through `users_settings` (X-Libs 0.41.0) rather than a Users page or row, and asks every app to sync where it can. Apps
that do not yet:

- X-Backups: no Settings page in `src/`; Users is a page and a sidebar row (`src/web/main.tsx`, `src/web/views/users.tsx`). History is left out in its README (items come from config); no sync (server, agent and web only).
- X-Budget: Users sits at the foot of Your account (`src/web/App.tsx`); move it to `users_settings`.
- X-Fitness: Users sits at the foot of Your account, the base's account page; move it to `users_settings`.
- X-Music: no sync (Electron only, no server).
- X-Nix: History is left out in its README (a log; items from config); no sync.
- X-Stream: Settings does not use `SettingsPage` (`src/pages/Settings/Settings.tsx`); its playlist versions have no History page of their own (`/history` is watch history); no X-App sync.
- CODEX: an options view on `SettingsGroup` rather than a `SettingsPage` (`src/web/views/options.tsx`); no History page and no README note leaving it out; no sync.

## Certificates (X-Libs 0.35.0)

- Check the certificate dialog on a real phone with a release build of X-Tasks, X-Budget or X-Fitness against a self-signed server; so far only the `XLibsCertificates` plugin has been run, on an Android 15 emulator whose WebView (124) could not load X-Tasks' page.
- A certificate trusted on the desktop holds for the window's own loads only from the next start, since `trust_in_session` sets the default session and Chromium keeps its first refusal there; sync and `create_main_fetch` already go through `trusting_fetch`, which holds at once.

## Old sign-in modules (next breaking release)

Every app signs in through `server/account_sign_in`, `server/account_store` and `web/react/sign_in` now, so the older ways can go in the next major version, with their tests and README rows:

- `server/password_sign_in` and `web/react/login`, the accounts-file sessions a restart forgets.
- `server/login_page` and the one-secret half of `server/sign_in` (the login page, the cookie derived from the token and the bearer check). Keep `register_sign_in_guard` and `path_of`, which `account_sign_in` and X-Backups' `auth.ts` use.
- Their README rows, the ones marked "For apps not yet on…". X-Monitor, the last app outside the shared accounts, signs in through the base app since 0.122.0, so nothing uses these any more.

## Peer-to-peer sync (next steps)

- A phone that answers other devices too: a listener in `XLibsForegroundService` that hands each sealed call to the worker page's `sync_peer.answer`, so two phones pair without a desktop between them. Until then a phone only reaches out.
- Connecting devices is being redesigned ([connecting.md](connecting.md), [decisions.md](decisions.md)): one Sync section, signing in to a server as the pairing, devices linked with a short code shown on the new device, no Connections and no portal apps. This replaces the QR code beside the pairing code that was planned here.

- CODEX still syncs through the old client and server routes: move it onto `create_sync_peer` once its structure-cleanup session lands its host merge, filling the sync slot that session left.
- Check that a phone trusts a desktop's self-signed certificate on X-Fitness, whose requests go through Capacitor's native HTTP rather than the page's fetch, and not only on apps using `phone_certificates`.

## Unrelated, for the owner

- The X-Backups health check reports critical because the laptop's two Borgmatic repositories (on-disk and on the desktop) have a failed or overdue check and a failing poll. The desktop's repository needs `borg check --repair` run with the server's credentials.
