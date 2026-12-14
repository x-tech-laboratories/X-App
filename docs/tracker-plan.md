# Tracker plan (retired)

This plan put X-Media-Tracker's shared layer (collections, statuses, ids, merging, filter counts, catalogue machinery,
the library view, importers, transfer and covers) into X-App as `tracker/*` modules before X-Media-Tracker split into
X-Movies, X-Books and X-Games. It was retired on 2026-12-14 (see
[decisions](decisions.md#x-media-trackers-shared-layer-moves-on-the-low-code-path)).

X-Media-Tracker splits first, each app keeping its own copy of the layer. Each part then moves in through
[the low-code plan](low-code.md) as a field type, view or action, from the rows of
[the inventory](low-code-inventory.md) that already name X-Media-Tracker's variants: external ids, ratings, statuses
in groups, tags in groups, facet panes, the library toolbar, grouped lists, merge and duplicates, import and export,
the importer framework, the source plugin contract, service fetch and rate limits, several lookup sources at once,
images, and search with paste-a-link. Each such pull request moves X-Movies, X-Books and X-Games onto it at once.
