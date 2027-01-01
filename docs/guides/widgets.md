---
title: Widgets
description: A catalogue of the widgets the other guides do not cover, one or two lines each, and where to import them.
sidebar:
  order: 12
---

# Widgets

Every widget an X-app draws comes from `web/react/`, in Halon's look, so an app does not draw or restyle its own.
This guide is a catalogue of the widgets the other guides do not cover: one or two lines each and where to import it.
Each import path starts with `@x-tech-laboratories/x-app/`. How the widgets look and behave is set in
[UI design](../ui-design.md), and the Application Standard asks apps to use them on its
[features page](https://x-tech-laboratories.github.io/standards/application/features/).

Covered elsewhere: the Shell, page layout and `PageView` in [pages](./pages.md); form specs and settings rows in
[forms](./forms.md); tables, trees, boards, card grids, facet panes and search in [lists](./lists.md); shortcuts,
stores and preferences in [page state](./page-state.md); dashboards in [pages](./pages.md).

## Feedback: toasts, dialogs, loading

The Shell draws the toasts, dialogs and menus these functions open, so they can be called from any event handler.

```ts
import { attempt, undoable } from "@x-tech-laboratories/x-app/web/react/toasts";
import { confirm_dialog } from "@x-tech-laboratories/x-app/web/react/dialog";

attempt(calls().add_note(title)); // a failure shows as a toast in plain words

confirm_dialog({
  title: "Remove note",
  message: `"${note.title}" is removed for good.`,
  confirm_label: "Remove",
  danger: true,
  run: () => calls().remove_note(note.id),
});
```

- `web/react/toasts`: `toast(message, { tone, link, action })` shows a short note in the corner; an error stays until
  closed. `attempt(promise)` and `show_error(error)` show a failure in plain words; `attempt_value` and `succeeds` do the
  same and hand back the result. `undoable(message, { commit, undo })` shows Undo and then commits or undoes, once.
- `web/react/dialog`: `Dialog` (a modal on the native dialog, with `buttons`, `actions`, `wide` and `full`),
  `ConfirmDialog` and `confirm_dialog` (asks before an action, with `danger` and `type_to_confirm`), `TextDialog` and
  `text_dialog` (a long text), `open_dialog(build)` for any dialog from an event handler, and `SettingsDialogRow` (a
  settings row whose Open button holds a group of settings).
- `web/react/row_actions`: `confirm_delete(title, message, run)`, and the Edit, History and Delete buttons of a row
  (`RowActionButton`, `RowActionButtons`, `row_actions_column`).
- `web/react/list_picker`: `ListPicker` and `pick_list_dialog`, a dialog that adds one thing to any of the app's lists
  and can make a new list.
- `web/react/states`: `Loaded` draws a loading `Skeleton`, an `Empty` state or a `Failure` with Retry around data from
  `use_resource` (which `use_data` stands on).
- `web/react/copy_button`: `CopyButton` and `copy_text`, copying with a "Copied." toast.

## Menus

- `web/react/menus`: `MenuList`, `ContextMenu` and `open_context_menu(event, items)` for a right-click menu, and
  `Popover`. A `MenuItem` has a `label` and `run`, and may be `checked`, `radio`, `danger` or `disabled`, with a `hint`
  such as a shortcut.
- `web/react/menu_button`: `MenuButton`, a ⋮ button (or words with a caret, from `text`) that opens a menu under itself.

## Controls and pickers

- `web/react/controls`: `Segmented` (two or three choices; `is_segmented` says when a select fits better), `Switch`,
  `ButtonGroup`, `SearchBox`, `Select` (with `searchable`), `CommitInput` (saves on leaving the field), `NumberField`
  (a stepper with its unit or a list of units), `DateTimeField`, `PeriodStepper` (a day or month back and forward),
  `PathInput`, `ColorPicker`, `TreeSelect` and `TreePicker` (pick from a tree, typing to narrow), `FileButton`.
- `web/react/suggestions`: `Suggestions` under any text field, `ComboField` over known values, and `ListedField` over
  values loaded from elsewhere, each still taking any text typed.
- `web/react/chip_field`: `ChipField`, values as removable chips with suggestions; `TagPicker`, items of a tree, such
  as tags, as chips in their own colour inside one field that is also the search.
- `web/react/image_picker`: `ImagePicker`, one picture as a square tile, chosen or dropped.
- `web/react/emoji_picker`: `EmojiPicker` and `EmojiField`, searchable and grouped, working offline.
- `web/react/recurrence`: `RecurrenceField`, an iCalendar repeat rule edited as fields; `features` runs from `simple` through `standard` (the default) to `full`.
- `web/react/rating`: `Rating`, a row of stars, set by click or keyboard.
- `web/react/unit_number`: `UnitNumber`, a number stored in one unit and shown in another, such as kilograms as pounds.
- `web/react/day`: `use_day` and `DayStepper`, the day a page shows and a stepper a day at a time.
- `web/react/volume`: `VolumeButton`, a speaker button with a volume slider.

## Charts and graphs

- `web/react/charts`: small SVG charts coloured from Halon's tokens: `LineChart` (with `moving_average`), `BarChart`,
  `StackedBarChart`, `Meters`, `Donut`, `DonutTile`, `Timeline`, `Sparkline`, `Strip` (pass and fail), `DayGrid`,
  `Gauge`, `ShareBar` and `Treemap`.
- `web/react/graph`: `GraphView`, nodes and links laid out by force; selecting a node lights it and its neighbours.
- `web/react/flow_map`: `FlowMap`, boxes in columns joined by curved lines, such as folders through jobs to
  repositories; hovering a box lights everything it reaches.
- `web/react/diff`: `FileDiff`, one file's change side by side or in one column, with the changed words marked;
  `DiffCounts`, `FileContent` and `EditDiff`.
- `web/react/file_tree`: `FileTree`, changed files as a folder tree with a letter for each change and their line counts.
- `web/react/merge_grid`: `MergeGrid`, records side by side, one row per field, each disagreement settled by picking
  the value that wins.

## Markdown and rich text

- `web/react/markdown`: `Markdown` and `render_markdown`, Markdown drawn as safe HTML; raw HTML shows as text and only
  web links are clickable.
- `web/react/rich_text`: `RichText`, a formatted text field that reads and writes Markdown, with a toolbar. A form
  spec's rich `notes` field loads it only once such a field shows.
  Tables are edited in place. An edit changes only the block or list item it is in, and what the editor cannot
  format, such as a picture or HTML, shows as its Markdown source. A new kind of Markdown gets a line in
  `tests/rich_text_kinds.test.tsx`, which fails when an edit loses it.
- `web/react/transcript`: `TranscriptView` and `TranscriptMessageBox`, an agent session's transcript as steps.

## Media

- `web/react/media`: `Avatar`, `Cover`, `MediaTile`, `MediaGrid` and `GroupedMediaGrid`, pictures with words beside
  them, as a grid or rows, optionally in groups. Avatars and covers are rounded squares and rectangles.
- `web/react/qr_code`: `QrCode`, a QR code as SVG, dark on white in either theme.

## Icons

- `web/react/icons`: `Icon` draws a glyph in the text's colour, with `label`, `size` and `spinning`. The glyphs are
  Material Symbols, rounded and outlined: `AddIcon`, `EditIcon`, `DeleteIcon`, `CloseIcon`, `SearchIcon`, `FilterIcon`,
  `SettingsIcon`, `MoreIcon`, `DragIcon`, `FoldIcon` and about sixty more for media, files, arrows and states. An app
  may pass any SVG icon component of its own in their place.

```ts
import { Icon, AddIcon } from "@x-tech-laboratories/x-app/web/react/icons";

<button type="button" className="icon" aria-label="Add note"><Icon icon={AddIcon} /></button>;
```

## Progress, time and live output

- `web/react/progress`: `ProgressBar`, a bar that fills with its words beside it.
- `web/react/time`: `Age` ("3 minutes ago", the full time on hover), `use_now` and `use_countdown`.
- `web/react/following`: `FollowingOutput` and `use_follow_tail`, output that keeps its newest lines in view unless the
  reader scrolled up, with a Follow switch (`FollowToggle`).
- `web/react/outcome_log`: `OutcomeLog`, what happened to each item of a run, filtered by outcome.
- `web/react/events_list`: `EventsList` and `LevelBadge`, a log of events with their age and level.
- `web/react/jobs`: `JobsTable`, `JobDetails`, `JobBadge` and `StopJobButton`, for jobs an app runs, followed while
  they run.

## Badges and small pieces

- `web/react/badges`: `Badge`, `StateBadge`, `ToneBadge`, `WordBadge`, `SplitBadge`, `Chip`, `Chips`, `ColorDot`,
  `Verdict`, `StatusPill` and `MonitorBadge`; each writes its tone out, so meaning never rests on colour alone.
  `state_words` is one vocabulary of states.
- `web/react/forms`: `AddNameForm` (a name typed into a toolbar and added), `RenameField` and `use_rename` (renaming
  in place), `FormButtons` and `DialogButtons` (Save and Cancel).
- `web/react/split`: `Split`, panes that share a container and remember their sizes, and `ResizeHandle`.
- `web/react/outline`: `Outline`, the sections of a long page beside it, marking the one being read.
- `web/react/view_controls`: `TreeFoldButtons`, `TreeLevelSelect`, `BackArrowButton`, `use_escape_back`,
  `create_return_memory`, `use_selection` and `BulkActionBar`.
- `web/react/tag_sidebar`: `TagSidebar`, a sidebar of tags and filter groups on `Tree`, with counts, quick-add,
  multi-select, dragging and right-click menus. `on_move_group` and `on_move_tag` end with `place`, the whole place
  among the new siblings that an entity's `move_` takes, after the sort key `position`.
- `web/react/reveal`: `use_reveal`, a long list shown a page at a time as its end scrolls into view.
- `web/react/phone`: `use_phone` and `use_media_query`, whether the page is phone-sized.

## Parts of the base app

`render_app` draws these by itself. An app uses them alone only when it builds a page without `render_app`.

- Signing in and accounts: `web/react/sign_in` (`SignInForm`, `use_account`), `web/react/accounts` (`AccountView`),
  `web/react/link_device` (`DeviceLinkPrompt`), `web/react/login` (`LoginForm`, `use_session`).
- Settings sections: `web/react/sync_settings` (`SyncSettings`, `SyncButton`), `web/react/backup_settings`,
  `web/react/connections`, `web/react/daemon_settings`, `web/react/remote_access_settings`,
  `web/react/local_mcp_settings`, `web/react/github_app_settings`, `web/react/certificates`.
- Plugins: `web/react/plugins` (`PluginsPage`, `PluginSlot`, `use_plugins`), covered in the plugins guide.
- `web/react/account_prefs`: `use_account_pref`, a preference kept with the signed-in account; see
  [page state](./page-state.md).
- `web/react/site`: the static site's page and the `Card`, `CardGrid`, `LinkCard` and `Aside` its MDX pages use.

## Modules

Every module named above, under `web/react/`. `web/react/material_paths` holds the icons' drawn paths and is written by
a script; `web/react/test_stubs` is for tests.
