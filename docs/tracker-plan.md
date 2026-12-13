# Tracker plan

X-Media-Tracker splits into X-Movies, X-Books and X-Games (its `docs/decisions.md` and `docs/split.md`). Each of its
three features carries its own copy of one layer: tracked items in collections and statuses, a library of covers with
filters and counts, catalogues searched and joined, merging, importers, export and covers. That layer moves into X-App,
so the three apps keep only what is theirs, and any later app that tracks things (records, podcasts, board games) starts
with it.

The catalogue clients do not move: each stays a bundled plugin of its app, TMDB in X-Movies, the book catalogues in
X-Books, the game catalogues in X-Games. X-App holds the contract they provide and the machinery around them.

## Modules

| Module | What it holds | Taken from |
| --- | --- | --- |
| `tracker/ids` | `other_ids` as a sync map column of ids by catalogue, matched with `json_extract`; the strongest id as an item's key from an app's ordered sources; `shares_an_id` and finding an item by any id | `src/shared/other_ids.ts`, each feature's id rules |
| `tracker/collections` | `collection_tables(prefix, item_table)`: collections, optional groups and the item links, as Drizzle tables that sync; their calls (list, add or rename with a same-named one merged, set an item's, delete) with `api_spec` entries | the `*_collections` tables and calls of all three features |
| `tracker/statuses` | Statuses in groups, an app's built-in list and the user's synced list renamed, reordered, added to, with a removed one read as its nearest | Games' status groups |
| `tracker/merge` | Merging tracked items into one: values chosen, links and child rows moved, ids joined into `other_ids` | the merge calls of all three features |
| `tracker/facets` | Filters where each choice counts the items it would leave, narrowed by every other filter but its own; sort keys and labels; on `filter` and `grouping` | `facet_counts` and the sort rules in each `model.ts` |
| `catalogs` | `CatalogClient<Item>`: search, look up by id, resolve a pasted link, the ids it knows; `catalog_kind` for the plugin host so a plugin `provide`s one; `search_catalogs` asking all at once and joining the same item by shared ids; `fill_from_catalogs` asking in order and filling what earlier ones lack; `paced` requests (one at a time, a gap, `Retry-After`) and `map_limited` | `books/catalog.ts`, `games/catalog.ts`, the Wikidata and MobyGames pacing, `refresh_library` |
| `importers` | Importers a plugin provides, each run by hand or on the one schedule, with its last run synced so two hosts do not both run it | `src/shared/sources/` |
| `tracker/transfer` | A kind's rows and their child rows as JSON and CSV out and back in, additive, matched by any id | `src/shared/transfer.ts` and each feature's `transfer.ts` |
| `tracker/covers` | Covers downloaded into `sync_files`, the first that serves kept, a cover set by hand never replaced; the phone downloading its own | `src/shared/covers.ts`, `src/web/hosts/phone_covers.ts` |
| `web/react/library_view` | `LibraryView`: items as covers (small, medium, large) or a `DataTable`, a `FacetPane` per filter with counts, sort, grouping under headings, saved per page | `LibraryTab.tsx`, `BooksLibrary.tsx`, `GamesLibrary.tsx` |
| `web/react/tracked_item` | An item page's parts: `StatusPicker` by group, rating, `CollectionsField`, notes, `CatalogFacts` with a link to each catalogue | the shared halves of the three item pages |
| `web/react/catalog_search` | `CatalogSearch` in the top bar: the library and every catalogue at once, each result added with a button, a pasted link added at once | the three search views |
| `web/react/merge_window` | `MergeWindow` over `MergeGrid`, as `docs/TODO.md` describes | `src/web/merging.tsx` |
| `web/react/collections_settings`, `SecretRow`, `use_refresh` | Collections and groups managed in Settings; a secret setting row; following a background refresh | `src/web/settings/rows.tsx`, `src/web/refresh.ts` |

## Order

Each module is an X-App pull request and release, then an X-Media-Tracker pull request moving all three features onto
it before the split, so each module is proved on three users at once: `tracker/ids` and `tracker/collections`, then
`catalogs`, then `tracker/facets` with `library_view`, then the item page, search and merging, then importers, transfer
and covers.
