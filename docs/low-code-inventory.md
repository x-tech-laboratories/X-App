# Low-code inventory

Every capability the X-apps have grown in more than one form, or that another app could use, grouped by what it does
rather than by app, as [the plan](low-code.md#consolidate-and-distil-every-generic-feature) asks. Each row names the
variants, where they live, what each brings, and the base to merge from. A row closes when no app keeps a variant.

Paths are relative to each app's root (`src/` unless they say otherwise). "(TODO)" marks a capability already among the
candidates in [TODO](TODO.md), whose entries fold in here. The comparison of each row's variants (behaviours used,
lines, tests, phone layout, synced data, defects) is done when its consolidation starts.

Surveyed 2026-12-13: X-Tasks, X-Budget, X-Chat, X-Mail, X-DE, X-Media-Tracker, X-Stream, X-Music, X-Monitor, X-Nix,
X-Backups, X-Fitness, X-Control, X-Dev, CODEX, RoboBuddy.

## X-App housekeeping found on the way

- `web/react/tag_sidebar.tsx` (a port of X-Tasks' tag sidebar) and `web/react/view_controls.tsx` (`TreeFoldButtons`,
  `TreeLevelSelect`, `BackArrowButton`, `use_escape_back`, `create_return_memory`, `use_selection`, `BulkActionBar`)
  have no README row; X-Tasks still uses its own `web/Sidebar.tsx`.
- `playlist_files` has a README row but is still listed in TODO as a candidate.
- X-Music is on `@x-tech-laboratories/x-libs` 0.90 and Electron IPC, and X-Mail still imports `x-libs`.
- `api_schemas` is copied in X-Budget, X-Fitness, X-Control and X-Dev; the extras worth keeping are `month`, `amount`
  and the category ones.
- The `history.keep_days` to `history_days` move and `history_days = 180` are copied in X-Fitness, X-Control and X-Dev; a
  built-in setting rename (see "Old settings moved once") removes them.
- X-App widgets copied into apps: X-Control `FileButton`; X-Dev `web/forms.tsx`, `web/rows.tsx` and `money()` written by
  hand three times; X-Dev `title_likeness` (in the agent package) and `stage_files.ts` (`frontmatter_folder`).
- Layout classes (`.inline-row`, `.spread-row`, `.result-row`, `.close-list`) and styles for X-App widgets kept in
  X-Fitness' and X-Dev's `app.css` belong in Halon.
- A page client routing calls to host tables is written by hand in X-Control and X-Dev `web/api.ts`.

## Entities and fields

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Field catalogue | X-Music `shared/fields.ts` (types, storage kinds, flags, stable ids, user-added fields); X-Backups `server/config.ts` (`FieldKind`, field lists per entity kind, cross-reference checks); X-Monitor `shared/ui_spec.ts` (fields inside page specs); CODEX record-type registry with JSON-schema attributes, identity groups and alternate names, and type-owned write calls (`shared/entries/types.ts`) | Base of `define_entity`: X-Music's model, with X-Backups' grouping and cross-references and CODEX's identity groups and owned calls |
| Set-valued and user-added fields | X-Music `shared/library/values.ts` (values stored once per field, joined in order, extras side table) | Entity storage kinds `set` and `extra` |
| Filter catalogue and search built from fields | X-Music `shared/query/catalogue.ts`, `query/search.ts` (aliases, per-type number parsing, prefix full-text) | Generated from the entity in place of hand-written `define_catalogue` |
| External ids, strongest-id key | X-Media-Tracker `shared/*/model.ts` (`title_key`, `book_key`, `shares_an_id`), `shared/other_ids.ts`, `web/OtherIdFields.tsx`; X-Music mbid/acoustid; X-Stream YouTube ids | Field type `external_ids` with id priority, outbound links and matching |
| Ratings with a storage scale | X-Music 0–100 shown as stars, unrated apart from 0 (`fields.ts`, `library/ratings.ts`); X-Media-Tracker 1–10 with StoryGraph quarter stars and IGDB /100 conversions | One `rating` field type with a stored scale and import conversions (half stars in TODO) |
| Status ladder and roll-up | X-Monitor `shared/status.ts` (severity, `worst_status`), `monitors/group.ts` (worst, best, quorum with reason); X-Nix `worse`, `level_of_status`; X-Backups `health.ts` `Level`, `status_rank` | One ordered status field type plus a roll-up rule; base X-Monitor's |
| Statuses users edit, in groups | X-Media-Tracker `shared/games/model.ts` (fixed groups want/doing/done, rename, reorder, built-ins return, "furthest" ranking), `web/games/StatusPicker.tsx` | `choice` field type option: user-edited values in fixed groups |
| Status derived from progress | X-Media-Tracker `status_from_progress`, `next_unwatched` | Computed field |
| Measures, goals and trends | X-Fitness user-defined measures with kinds and units, daily log with change, `moving_average`, `series_stats`, least-squares trend and time to goal, goal cards (`shared/body/readings.ts`, `GoalsSection.tsx`), presets with per-key overrides, targets against limits (`diet/labels.ts`); X-Media-Tracker progress units and yearly goal pace (`books/model.ts`, `GoalsView.tsx`); X-Budget plan vs actual | `measure` and `progress` field types, goals on any numeric field, trend helpers; base X-Fitness' |
| Units by measure kind | X-Fitness `unit_of`, `to_shown_value`, one unit following another (`web/units.ts`), per-item unit chains with loop checks (`diet/model.ts`), sets of measures summed per day | `units` gains kind dispatch; unit chains stay unless a second user appears |
| Readings and controls | X-Control entity kinds (sensor, switch, button, number, select, text) with device class, unit, bounds, `value_for` (`shared/computer/model.ts`), readings service with per-entity intervals (`server/computer/readings.ts`); X-Monitor checks and toggle cells | One readings-and-controls entity kind; base X-Control's model |
| Partial dates | X-Media-Tracker `release_day` (books and games), `earliest_day`, `day_of`; X-Music year-only dates | `date` field type option for day, month or year precision |
| Money pair and money settings | X-Budget `model.ts` Amounts, `web/budget/common.tsx` `Amount`, `money_of`, `web/settings/money.tsx` | `money` field type and a money settings section |
| Tree roll-up of numbers | X-Budget `compute_totals` (computed, additive, cap, over flag); X-Chat `roll_up_counts`; X-Tasks estimates | Computed tree roll-up field; base X-Budget's modes |
| Typed two-way relations | X-Tasks link kinds named both ways with cycle check (`shared/tasks.ts`, `TaskDetail` `RelationshipsField`); X-Media-Tracker parent item with name fallback (`find_base_game`); X-Monitor `ref:` links in a DAG (TODO); CODEX typed links with symmetric kinds, maker, evidence and validity (closed, not deleted), and links to other apps' items (`shared/entries/`, `shared/graph/`) | `link` field type with named directions, cycle check, fallback name, maker and validity |
| Tags in groups | X-Tasks single-choice groups, selection modes, match all/any, subtags (`task_database.ts`, `views.ts`); X-Media-Tracker collection groups as filter axes (`library_collection_groups`); CODEX tag data layer: single-choice and rule groups, nested tags with colour and icon, tags on several target kinds, seeded presets (`shared/tags/`); X-App `categories`, `tag_sidebar` (UI only) | `tags` field type with groups; base CODEX's data layer under X-App's sidebar, with X-Tasks' selection modes and X-Media-Tracker's axes |
| Category trees | X-Fitness rows with a parent, rename merging into a sibling, typed "/" paths (`shared/category_tree.ts`, `category_store.ts`) and its UI kit (`CategoryManager`, nested counts, `CategoryEditor`, filter) (TODO, partly); X-Tasks tag trees | `category tree` field type; base X-Fitness' |
| Value lists users manage | X-Fitness units added ahead, renamed everywhere, usage counts (`diet/store.ts`, `UnitsTab`) | `choice` option: user-managed values |
| Multi-parent trees | CODEX home plus clones with remove semantics, paged reads, merge of nodes (`shared/entries/parents.ts`, `contexts/nodes.ts`); X-Monitor items under several parents | Tree storage option; `Tree` clone rows (TODO) |
| Tree health | CODEX unfiled, overcrowded, redundant clones, empty branches (`contexts/shape.ts`, `TreeHealth.tsx`) | Report on any tree entity |
| Items gone from their source | CODEX missing-source items with badges (`contexts/missing.ts`) | Option of linked-source entities |
| Multi-value text with suggestions | X-Media-Tracker platforms and stores (`common_platforms`, `clean_names`) | `list` field type with suggested values |
| "Leave alone" markers | X-Media-Tracker `custom_cover`, `not_dlc = "none"`; X-Music `pinned` | A per-field or per-row lock that automated writes respect |
| Seen or played log | X-Stream `library_watches` (count, last time), dim or hide seen; X-Music `play_history`, `play_count`, `skip_count`; X-Media-Tracker `last_watched`, reads, playtime; X-Tasks completion log with occurrences (`shared/streaks.ts`) | One activity-log child table with count, last time and per-view "unseen only" |
| Habit streaks | X-Tasks `routine_streak`, `StreakStrip`, `StreakBadge` | Report on the activity log |
| "Today" pin with daily reset | X-Tasks My Day (`views.ts`) | Field type option |
| Reorder by step | X-Fitness `move_metric` renumbers and writes only changed rows, so ties two devices left come apart; X-Control `move_command`; X-Dev `move_stage` | The `move_` rule in [sync semantics](low-code.md#sync-semantics) |
| Compact integer runs | X-Media-Tracker `parse_episodes`, `format_episodes` | Helper; stays unless a second user appears |

## Views

For every row here, X-Tasks' design is the base look ([the plan](low-code.md#x-tasks-is-the-reference-look)).

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Declarative page specs | X-Control entity page drawn from readings and controls (`ComputerView.tsx`); X-Monitor `shared/ui_spec.ts`, `page_view.ts`, `ui_registry.ts`, `web/views/body.tsx`; X-Backups `web/views/config_form.tsx`, `entity_config.tsx` | Base of the views layer |
| Table | X-App `DataTable`; X-Music `web/widgets/SongList.tsx` (number keys rate, Alt+arrows reorder, right-click selects first, multi-row drag, "N of M", keyboard help); X-Tasks `table.ts` (tree-preserving sort, tag-rank order, saved widths and order); X-Budget `PlanView` (editable tree grid, Alt+arrow moves and indents), `TransactionsView` (editable ledger); X-Monitor toggle cells | One `DataTable` with editable cells, toggle cells and the keyboard set |
| Layout switch per view | CODEX synced layout per view key over list, table, kanban, cards and graph (`ViewLayout`, `UnifiedPage.tsx`); X-Tasks per-view layout and grouping memory (`layouts.ts`) | Every entity view switches layout and keeps it per view |
| Generic record page and table | CODEX `NodePage.tsx` (breadcrumb, body, type widget, children, links), `NodesTablePage.tsx` (side-panel editing), kind look registry (`kinds.tsx`) | Generated record page and table; base CODEX's |
| Column filter | X-Tasks `filter_of` value lists; `DataTable` typed text (X-Nix) | Worked example in [the plan](low-code.md#example-a-table-columns-filter) |
| Edit one field across a selection | X-Music `SelectionBar` shared value | `BulkActionBar` field editing |
| Bulk selection and actions | X-Tasks Ctrl/Shift picks, bulk menu, drag with count (`App.tsx`); X-App `view_controls`, `selection`; X-Nix staged bulk actions over glob or `@tag` selectors (`server/fleet.ts`) | One selection model; X-Nix's staged rollout as a bulk action option |
| Facet panes | X-Music column browser (`LibraryView.tsx`, `FilterPane.tsx`); X-Media-Tracker `facet_counts` (counts exclude their own filter, "none" choice); X-App `facet_pane` | One facet pane with X-Media-Tracker's counting (TODO) |
| Library toolbar | X-Media-Tracker grid or table, size, group, sort, filters, remembered per device (`LibraryTab.tsx`, `rows.tsx`); X-Stream per-view "unwatched only" | View chrome every collection view gets |
| Grouped lists | X-Media-Tracker `GroupedList` (grid or table per group, "A, B & C" split); X-Tasks date-range groups with split and drop-to-set-date (`web/dates.ts`), nested tag levels (`grouping.ts`); X-App `grouping` | `grouping` gains date ranges, levels and multi-part keys |
| Board | X-Tasks columns from tags, dates or status (`BoardView.tsx`); CODEX columns from a tag group, kind, source or parent with drop to re-tag (`KanbanView.tsx`); X-App `board` | Board columns from any choice, tag, link or date field, drop writes the field |
| Calendar | X-Tasks FullCalendar with drag and resize (`CalendarView.tsx`, `timeline.ts`); X-DE month mini-calendar (`parts.tsx` `month_days`) | Calendar view and date picker month grid |
| Gantt | X-Tasks frappe-gantt with dependencies (`GanttView.tsx`) | View, loaded lazily |
| Tree with folds, badges, drag into folders | X-Chat `ChatTree.tsx`, computed tree with user overrides (`shared/tree/build.ts`); X-Monitor sidebar (status dots, expand failed, multi-parent paths); fold state saved by hand in X-Chat, X-Budget and X-Tasks | One tree view; folds through `web/prefs`; user overrides of a computed tree |
| Collapsible child cards and composite groups | X-Monitor `child_cards.ts`, `views/group.ts` | Record page section kind |
| Cards with group cards | CODEX `CardsView.tsx` (card per entry or per group, places saved per view); X-Media-Tracker media grid | `card_grid` view option |
| Graph | CODEX graph extras: proposed-link overlay, search to centre, link dialog (`web/graph/`); X-Tasks force map with label boxes; X-App `graph` | One graph view |
| Record picker by search | CODEX `NodePicker`; X-Mail multi-pick tree with "already here" | One record picker for link fields |
| Tree action dialogs | CODEX `NameDialog`, "Also put under", move picker, bulk tag (`contexts/actions.tsx`) | Tree view actions |
| Detail pages at their own address | X-Music `web/views/routes.ts` overlays; X-App `create_return_memory` | Record page routing |
| Item properties with sources | X-Music `SongProperties.tsx` | Record page section |
| Reorderable detail sections | X-Tasks `detail_sections.ts` | Form option |
| Focus view | X-Tasks `FocusView.tsx` | Record page mode |
| Saved views and smart lists | X-Tasks `saved_views.ts`, `SavedViewPicker.tsx` (TODO); X-Music static and smart playlists (`library/playlists.ts`, `Playlists.tsx`); X-Stream playlists of embedded copies and saved remote snapshots; X-Media-Tracker collections; X-Tasks per-view layout and grouping memory (`layouts.ts`) | One saved view (filter, sort, limit, layout) plus static lists in their own order |
| View state checked on read | X-Music `viewstate.ts`, `filter_shapes.ts`; X-Media-Tracker `is_filters`; X-Backups view state in the URL query | One view-state store with shape upgrades; URL or prefs |
| Dashboards and reports | X-Tasks `ReportsPage.tsx` (heatmap, ticks by tag); X-Budget plan vs actual, gap-free trends; X-Monitor chart-click filtering (`overview.ts`); X-Nix needs-attention card; X-Media-Tracker goals cards | `dashboard` gains a calendar heatmap, click-to-filter and target vs actual |
| Feeds of followed sources | X-Stream subscriptions feed; X-Media-Tracker Upcoming and book follows | One follow model and feed view |
| Search page with local and remote matches | X-Media-Tracker `SearchView.tsx`, `BookSearch.tsx`; X-DE launcher search over apps and items | Search page over entities plus sources |
| Paste a link to open or add | X-Stream `TopbarSearch`; X-Media-Tracker `parse_media_link`, `parse_book_link` | Search box hook per source |
| Combined search-and-add bar | X-Tasks multibar with syntaxes and live preview (`web/syntax/`, `SyntaxHelp.tsx`) | Quick-add bar for any entity |
| Snapshot and change diffs with sizes | X-Backups archive browser (`views/archive.tsx`); X-Nix closure diff and size tree (`closure.tsx`, `closure_rows.ts`) | One change-list and size-tree widget |
| Progress tree of planned work | X-Nix `shared/build_plan.ts` | Widget |
| Message thread and composer | X-Chat `ChatRoom.tsx`; X-Control SMS threads and `SendField` (`plugins/sms.ts`, `panels.tsx`); X-Stream threaded comments (TODO) | One thread widget |
| Lazy heavy views and tabs | X-Tasks lazy Calendar and Gantt; X-Stream tabs loaded on first open | View registry loads on demand |

## Filters, search and parsing

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Rule builder | X-Tasks `FilterDialog`, `rules.ts`, stored in synced `tags.rule` (TODO); CODEX tree-aware predicates (in subtree, unfiled, tag held by self or ancestors) with validation and `TagRuleEditor` (`shared/tags/rules.ts`); X-App `filter` tree | One filter model: the `filter` tree with CODEX's tree operators, see [the plan](low-code.md#views) |
| Rule-based routing | CODEX ordered rules moving items, preview or auto, conflict policy, write-back to the source (`shared/containers/`, `RoutingPage.tsx`) | Entity trigger kind; X-Budget auto-categorise and X-Music auto-playlists would use it |
| Input syntaxes | X-Tasks Todoist, GTG, Trilium syntaxes for quick add and search (`web/syntax/`) | Syntaxes over the filter tree and the entity's fields |
| Natural-language dates and repeats | X-Tasks `syntax/dates.ts`, `syntax/repeats.ts` | Inputs of the date and recurrence field types |
| Search index | CODEX indexer in a side database with FTS, pieces and vectors, privacy-aware embedding, adaptive meaning threshold, grouped results page (`shared/search/`, `SearchPage.tsx`); X-App `text_index`, `embeddings` | One search service every entity can opt into |
| Text search with scoring | X-Tasks `search_tasks` (accent folding, title over notes, phrase bonus); X-Music `normalize`, noise words | One text matcher for in-memory search |
| Selectors | X-Nix glob or `@tag` selectors (`server/fleet.ts`); X-Mail sender rules, address beats domain (legacy) | Filter operators |
| Clock-time parsing | X-Stream `parseDuration`; X-Music `parse_length`; X-Tasks `parse_estimate` (decimals, h:mm) | `durations` gains one parser |

## History, merging and undo

| Capability | Variants | Merge notes |
| --- | --- | --- |
| History page and field diffs | X-Tasks `TaskHistory.tsx`, `HistoryPage.tsx`, `shared/versions.ts`; X-Budget `HistoryView.tsx` (several kinds per container); X-Music `HistoryView.tsx` (merges, bring back deleted); CODEX `HistoryView.tsx` with per-item versions dialog (TODO); "Days kept" row in X-Tasks and X-Budget (TODO) | One History page from the entities |
| Writes kept out of history | X-Media-Tracker `forget_synced_changes`; X-Music counters left out of versions | `history` option per field |
| Merge and duplicates | X-Music `library/merge.ts` (preview, survivor, per-field resolution, journal, exact undo), `duplicates.ts` (reasons, confidence); X-Media-Tracker merge window (`web/merging.tsx`, TODO) and `meet_row`; CODEX non-destructive `same_as` joins and a duplicate-proposing job (`graph/records.ts`, `tidy_job.ts`) | One merge action: X-Music's engine with X-Media-Tracker's window; CODEX's join as the undoable mode |
| Deferred delete with undo | X-Tasks 8-second removal with Ctrl+Z (`App.tsx`); X-App `undoable` | `remove_` action default |

## Import, export and integrations

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Whole-section import and export | X-Media-Tracker `shared/transfer.ts` (JSON or zipped CSV per table, typed columns, per-cell errors); X-Control preview of added, same and differing rows with a mine or theirs choice, newer files refused (`commands/store.ts`); X-Fitness re-import merged by id (`workouts/liftosaur.ts`); X-Budget per-container JSON import; X-Tasks worklog CSV | Generated from entities |
| Import matching and merge rule | X-Media-Tracker `meet_row`, `apply_import` (fill blanks, conflict on user-owned columns, counters only grow); X-Music `identity.ts` (path, hash, external id) | One matching rule with ordered keys |
| Importer framework with schedule | X-Media-Tracker `shared/sources/` (`run_due_imports`, last run in synced settings) (TODO) | Source plugins on a schedule |
| Import from another app on this computer | X-Stream FreeTube (`daemon/freetube.ts`, preview flow); X-Music gmbrc (`GmbImport.tsx`); X-Media-Tracker Lutris and Steam | One locate-preview-import-report flow and a location search over native, Flatpak, Snap, macOS and Windows |
| Collectors and feeds from other apps | CODEX collector contract, feeds following another app's groups, incremental cursor sync on `list_item_changes`, Files, Trilium, X-Tasks and Firefox connectors (`shared/collectors/`, `contexts/feeds.ts`, `sources/collector.ts`); X-Mail capture add-on | One cross-app source layer on `item_calls` |
| Swappable source plugins | X-Stream `plugins/manager.ts` (fallback, optional capabilities); X-Media-Tracker catalogue plugins (ordered, "who knows best") | One source plugin contract |
| Catalogue clients | X-Media-Tracker books, games, TMDB (TODO) | Not consolidated: each client serves one app, so it stays a bundled plugin of that app (TMDB in X-Movies, the book catalogues in X-Books, the game catalogues in X-Games); the client contract, searching several at once and joining by shared ids, and the rate-limit helpers are the rows around this one |
| Service fetch, rate limits, paging, OAuth | X-Media-Tracker `fetch_json` with redacted errors, `wait_turn`, device-code and client-credentials OAuth, page following | Helpers for integration packages |
| Connected-account service | X-Chat Matrix lifecycle (`server/matrix.ts`); X-Mail add-on options; X-Media-Tracker Trakt sign-in; X-Dev device-code sign-in row; X-Control integration status rows (Home Assistant, System Bridge) | One account-link service with status and sign-in |
| Trilium formats | X-Tasks Trilium syntax; X-Budget Trilium Budget JSON | Together in one importer package |
| Config as Nix, config modes | X-Backups declarative, mixed and page modes (`server/sources.ts`), `as_nix`; CODEX declared plugins laid over stored ones with secrets as file paths (`shared/declared/`) | Server option for every app with config entities |
| Readers | X-Nix row decoders and JSON guards (`server/rows.ts`, `shared/guards.ts`); X-Media-Tracker `text_of`, `number_of`; X-Stream legacy readers; X-Stream JSON or NDJSON | One set of guards |
| Old settings and ids moved once | CODEX type renames across rows, history and settings (`entries/renames.ts`), `with_renamed_settings`; X-Stream `legacy.ts`; X-Media-Tracker `move_settings_into_plugins`; X-Music integer-id conversion; X-Tasks and X-DE `settings_from` | One settings-upgrade helper |

## Caches and images

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Images from remote addresses | X-Fitness picture field shrunk to two sizes, photo log by day with before and after compare (`PhotosTab.tsx`, `body/photos.ts`, `PictureField`); X-Media-Tracker covers as synced files (`shared/covers.ts`); X-Stream avatars as data URIs (`utils/avatar.ts`); X-Music artwork thumbnails (`main/library/artwork.ts`); X-Chat bounded thumbnail cache | One `image` field type: synced file, refetch on change, thumbnails, user override |
| Metadata cache and refresher | X-Stream TTL cache, refresher, stale-while-revalidate (TODO); X-Media-Tracker refresh with concurrency and `use_refresh`; X-Fitness whole remote index cached with a shared in-flight promise (`workouts/wger.ts`) | One cache service |
| Several lookup sources at once | X-Fitness `search_foods` (one failing source never hides the others); X-Media-Tracker catalogue joins; X-App `LookupPanel` (UI) | Part of the source plugin contract |

## Scheduling, jobs and triggers

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Schedule field | X-Backups interval, presets, daily, weekday, cron, time zone, DST, preview (`server/schedule.ts`); X-Nix daily slot; X-Monitor cron actions | One `schedule` field type; base X-Backups' |
| Task scheduler and schedules view | X-Backups `scheduler.ts`, `TasksTable`; X-Monitor `views/schedules.ts`; CODEX job runner on one chosen device with caps and a global pause, once and on-event triggers, budgeted maintenance loop, daily digest (`shared/jobs/`, `shared/maintenance/`) | One scheduler and one view; CODEX's chosen device and budgets |
| App event bus | CODEX typed events whose listener failures never break the write (`shared/events.ts`) | Base of entity triggers |
| Triggers | X-Monitor status or metric held `for` a time (`triggers.ts`); X-Dev notices from before and after snapshots (`runs/notices.ts`); X-Tasks overdue repeat catch-up | Entity triggers |
| Status flows | X-Dev stage pipeline with `next`, renames rewriting references, gates with findings and pass-over reasons, board dragged only backwards, path strip (`shared/stages/`, `shared/gates/`, `web/board/`) | Status flows and transition checks on a choice field; base X-Dev's |
| Next actions | X-Fitness due items from iCalendar rules and daily slots, sequences, missed first (`shared/schedule/`, `NextActions.tsx`) | View over schedule and recurrence fields |
| Recurrence engine | X-Tasks `shared/schedule.ts` (next occurrence keeping gaps, DST) | `recurrence` field type |
| Detached jobs with markers | X-Monitor `job_commands.ts`; X-Backups `wrap_job`; X-Nix markers and output dedup (`agent/output.ts`) (TODO) | One job protocol |
| Job queues | X-Nix per-host gate, held jobs, superseding, freeze and thaw; X-Dev attempts linked to retries, one run at a time, runs left running marked failed (`runs/attempts.ts`, `RetryButton.tsx`) | Job service options |
| Overdue jobs | X-Nix `overdue.ts`; X-Backups median baseline and `DurationBar` | One rule |
| Keep the host awake | X-Monitor INHIBIT; X-Backups `INHIBIT_SCRIPT`; X-Nix `kept_awake` | One agent step |
| Dry-run previews and guarded changes | X-Backups prune previews; X-Nix watchdog rollback | Action options |

## Notifications

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Rules, mutes, maintenance, digests | X-Monitor `server/notifications/` (rules, inherited mutes, maintenance windows, digests, per-status routing, on-call channels) | Base of notifications for every app |
| Channels chosen in Settings | X-Media-Tracker `AlertSettings`; X-Control notice switches (TODO) | Settings in place of config only |
| Item reminders | X-Tasks `shared/reminders.ts`, daemon, page and phone producers; X-Fitness one keyed reminder source feeding daemon and phone (`schedule/reminders.ts`, `phone_reminders.ts`) | A reminder source declared on the entity, with the host glue built by X-App |
| Notice kinds as switches | X-Control declared kinds (`shared/notices.ts`); X-Dev by hand (`app.ts`) | `define_app` takes `notices` |
| Notification inbox panel | X-Control `NotificationsPanel` with actions and reply | With the notification centre |
| Notification centre | X-DE popups and sheet, notify bus | Shell widget |
| Inbox of what waits for the user | CODEX unified Inbox of proposals, failed runs and digests (`shared/inbox/`, `InboxPage.tsx`); X-Nix needs-attention card; X-Backups attention reasons | One Inbox the features add to |
| Tray with counts and quick rows | CODEX, X-Tasks, X-Fitness, X-Control and X-Dev each build `main/tray_menu.ts` from app data | A declared tray in `define_app` |

## Agents and hosts

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Agent NixOS module | X-Monitor, X-Nix, X-Backups each have `nix/agent-module.nix` | One in X-App's Nix lib; base X-Nix's |
| Agent enrolment | X-Backups tokens shown once; X-Nix generated keys; X-Monitor declared keys | One enrolment service |
| Offline autonomy and outbox | X-Monitor agent plans and outbox; X-Nix pull mode | One |
| Host readings and checks | X-Monitor `monitors/`; X-Backups `agent/health.ts`; X-Control readings (TODO) | One readings module |
| systemd units and timers | X-Backups `timers.ts`; X-Monitor `systemd_service.ts`, `service_list.ts`; X-Nix GC unit | One |
| Host power and boot | X-Monitor `host_control.ts`; X-Nix boot entries and next boot | One |
| Health and summaries for other apps | X-Backups `/api/health`; X-Nix `summaries.ts`; X-Monitor reads both | One cross-app health contract |
| Metrics endpoints and samples | Prometheus in each of the three; X-Nix samples and retention; X-Monitor buffers | One |
| Shell quoting, secrets from commands | X-Monitor `core/shell.ts`, `*_command`; X-Backups `borg/shell.ts`, `passphrase_command`; X-Mail `secretCommand.ts` | Helpers |
| Config loading | X-Monitor warnings, reload diff, migrate command; X-DE atomic settings file; X-Control settings over config defaults and secrets from systemd `CREDENTIALS_DIRECTORY` | `config_watch` extras |
| Command buttons users define | X-Control named shell commands, synced and ordered (`shared/commands/`); X-Monitor custom actions | One action kind |
| Webhooks | X-Dev matched to items with debounce, last delivery synced, setup in Settings (`github_webhooks.ts`, `WebhookSettings.tsx`); X-Nix push matching | `forge_webhook` extras |

## Time, focus and input

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Timers and Pomodoro | X-Tasks time tracking, Pomodoro, break reminders, away dialog (TODO); X-Fitness rest timer with WebAudio chime and running sessions; X-DE timer widget; X-Dev run durations | One timer service and widget |
| Week and month helpers | X-Tasks `worklog.ts`, `reports.ts`; X-Budget `month_start`, `use_viewed_month`; X-DE `format.ts` | `dates` gains them |
| Gestures and Glass | X-Tasks `glass_deck`; X-DE `touchpad.ts`, `gestures.ts`, `slideshow.ts` (TODO) | One input module and deck |
| Phone Back stack | X-Tasks `back_navigation.ts` | Shell |

## Media

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Players | X-Control media and speaker cards (`panels.tsx`); X-Music player and queue UI; X-Stream shaka video player; X-App `play_queue` engine | Player widget on the engine |
| Folder scan and content hash | X-Music `main/library/scan.ts`, `audio_hash.ts` | Service for any file-backed app |
| Open in an external app | X-Media-Tracker launch links; X-Music Picard hand-off and rescan | Action kind |

## Settings widgets

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Record-list editors | X-Tasks four list editors (durations, relationships, date ranges, reschedule options); X-Fitness `MealSettings`, `Plates` | One editor from a record spec |
| Item reference setting with a guess | X-Fitness `guess_exercise`, "picked" or "guessed" | `SettingSpec` kind |
| Colour swatches | X-Tasks `TagColorsEditor`; X-DE wallpaper swatches | One |
| Secret rows and keys shown once | X-Media-Tracker `SecretRow`; X-Stream `CookieEditor` (TODO); X-Control client keys with checksum and one-time pairing codes (`system_bridge/keys.ts`); X-Dev webhook secret | One secret row; X-Control's pairing as a token option |
| MCP settings for a server | X-Nix server MCP section | Base app |
| Runtime log levels | X-Monitor `log_levels.ts` | Base app |

## Assistant, approvals and privacy

Only CODEX has these today, but every app with MCP or an assistant would use them. They become their own packages under
`packages/`, not the core.

| Capability | Variants | Merge notes |
| --- | --- | --- |
| Engines and the agent loop | CODEX engine contract, Anthropic and OpenAI-compatible adapters, tool loop, window fitting, compaction, kept results, specialists, small-model harness, working memory, prompt catalogue (`shared/engines/`, `shared/conversations/`, `shared/prompts/`) | An `llm` package |
| Chat pane and call tree | CODEX `AssistantPane.tsx`, `CallTree.tsx`, `ModelPicker.tsx`; X-Chat `ChatRoom.tsx`; X-App `TranscriptView` | One conversation widget with the thread widget above |
| Action policy, proposals and undo | CODEX policy levels, proposals with summaries, undo through History, caller-based write rules (`shared/policy/`, `entries/writing.ts`) | An approvals layer every app's MCP writes pass |
| Privacy marks and hosted-sends log | CODEX `shared/privacy/` | Part of the `llm` package |
| Tool plugins and MCP connections | CODEX `shared/tools/`, `shared/mcp/`, web tools (`server/tools/web.ts`); MCP item client (TODO) | With `mcp_servers` |
| Agent runs | X-Dev live run console, cost and token accounting, agent asking the user, AI draft of a record, local tool server per run (`web/live/`, `runs/`, `run_tools.ts`) | With the `llm` package |
| Proposed revisions and line diff | CODEX `shared/blueprints/` with `line_diff`; X-Tasks word-level text diff | One text diff helper and widget |
| Assistant face | RoboBuddy face, lip sync, temporary moods (`robobuddy.ts`, `speech.ts`); CODEX mascot mapping (`mascot.ts`) | A `face` widget |

## Small helpers from CODEX and RoboBuddy

Deep partial config merge with `null` removing (RoboBuddy `mergeConfig`); presets in "/" folders; diff-only settings
export with merge or replace import (RoboBuddy demo, CODEX allow-listed settings import); canvas display tracking size and
pixel ratio; reduced-motion "auto"; crisp PNG export of a canvas; headless screenshot renderer (RoboBuddy
`scripts/screenshots.mjs`, X-Monitor `dev/demo/shoot.ts`) for the widget gallery in TODO; a watched "open this" slot
(CODEX `assistant/selection.ts`); yes/no read in code (CODEX `awaiting.ts`).
