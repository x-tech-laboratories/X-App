# UI design

How every X-app looks and behaves, as decided while consolidating the apps' widgets into X-App and Halon. X-App's
widgets carry these rules, so an app gets them without code of its own. A rule changes only by a new entry in
[decisions](decisions.md) saying what replaced it and why.

## Principles

- **X-Tasks is the reference look.** Generated views and consolidated widgets look and behave as close to X-Tasks as
  possible; its list view is the model for every list.
- **Features are on by default.** A widget's features (sorting, filtering, grouping, hiding, resizing, remembering a
  table's layout) are on in every app. An app turns one off only with a comment saying why.
- **Apps declare their UI as data.** In the end no app builds its UI in JSX; it hands X-App specs of components and data
  (see [low-code](low-code.md#apps-declare-their-ui-x-app-draws-it)).
- **Widget families are reviewed side by side.** Each family is drawn as Variant 1 … n, one per app with its
  inconsistencies flagged, then a Proposal; the chosen one goes into X-App or Halon and the app copies go. The same goes
  for near-identical CSS, not only exact copies.

## Forms and settings

Forms and settings are one structure: rows of a name, an optional description and one control. An app declares a
setting or a form field; X-App draws the layout and picks the control, and the app does not choose.

- **Settings rows.** The name and description at the left; the control beside them at the right edge of the row, as wide
  as its own content. The description takes the rest of the width.
- **Which rows are setting rows.** A setting row is a name (with its description) and one control (`SettingRow`,
  `FormRow`). A row with no name, such as one entry of a list editor laid out by the app (its fields, a switch, row
  actions), or a row with several controls keeps two columns its fields fill, with a switch, a button or row actions at
  the end; the sheet tells them apart, so an app's list editor needs no class of its own.
- **Form rows** (adding or editing something, a dialog with fields): the control below its label, at the left; a
  description, if any, is help text under the control. X-App draws every row inside a `Dialog` or a spec form
  (`SpecFields`, `SpecForm`, `SpecDialog`) this way, and any other rows inside `FormFields`.
- **Below 700px** every row stacks: name, description, then the control.
- **Card sections.** Related rows are grouped into sections: an uppercase heading over a card. A card's first and last
  rows sit as far from its top and bottom as its rows are from its sides (16px). Inside a dialog the sections take the
  dialog's full width; on a page they stop at 48rem.
- **Rules inside a card.** The card draws one rule between every two neighbouring sections inside it, whatever kind each
  is: a row, a block of examples, a note, a table or a group of rows. An app draws no dividers inside a card; it puts
  what belongs together, such as a row with its examples under it, in one section.
- **Joined controls.** Controls that make one value sit edge to edge, such as a serving `[− 100 +][g]`.
- **Lists in a form** are form tables in a full-width row under their name; a section that holds only a table has no row
  label repeating its heading.
- **Search boxes** need no label: their section heading and placeholder say what they search, such as "Search food
  databases". Which databases is a Settings matter.
- **Description and Notes.** An item with free text has two fields: Description, one line, shown as a table column and
  searched; and Notes, rich text in its own section at the end of the form, never a column. An item gets both; an entry
  keeps one line. An item is something kept and looked up again, such as a food, a recipe or an exercise; an entry is a
  line logged against one, such as a grocery line, a body reading or a photo, whose note is already the one line a
  description would be, so a second field there is only clutter. Where a setting copies an item's text into an entry,
  such as a grocery line starting from its food, it copies the Description, the one line that fits.

Ruled out: placeholders standing in for descriptions, and a grid of equal-share fields.

### Descriptions

- A description says what the setting or field does in one sentence. No behaviour per platform, no edge cases, no
  history: that goes to the help page or the documentation on the website. Most rows need none.
- A description shows at most two lines; past that it is cut with an ellipsis, and its full text is in the element's
  title, shown on hover.
- A tooltip holds a short hint only; anything longer goes to the help page or the documentation.
- X-App's `descriptions` check warns at a description longer than 150 characters. It is off until the apps' clean-up of
  their descriptions has started; then it goes on, and once the apps are converted it becomes an error.

### Controls

- **Checkbox: selection.** Several choices from a set, rows in a list or a table, a task's done box, items in a menu
  that tick.
- **Off/On switch: an on/off value** in a settings or form row. Two equal halves, "Off" left and "On" right, 88px in all.
  A pressed On is the solid accent with on-fill text; a pressed Off is filled `border-default` with heading text; the
  other half is a default button. It is one control for the keyboard and for assistive technology: `role="switch"` with
  `aria-checked`, one tab stop, Space and Enter flip it, and a click on either half flips it. It is half opacity when
  disabled. There is no pill switch. (`Switch`)
- **Toggle button** (`aria-pressed`): a state of the view in a toolbar.
- **Segmented button:** one of a fixed, short set of named alternatives. Each button is as wide as its own label; the
  pressed one takes the solid accent. In a settings or form row two or three options are a segmented button and four or
  more are a select, picked by X-App from the number of options (`is_segmented`), and a segmented button there is never
  wrapped onto further rows. Outside a row, such as a view switcher in a toolbar, it may hold more.
- **Select:** as wide as its widest option.
- **A field of free text** in a row, which has no content to be sized by, is 20rem wide.
- **Stepper:** every number is set with the −/+ stepper. − and + are square at the control's height; the number field
  is as wide as the largest number it can hold, from the range the app declares (four digits where it declares no
  maximum), so it does not change width while typing. Each stepper has its own width.
- **Zero word:** a stepper whose 0 means "off" or "never" says so itself. The app declares the word (`zero_word`, such
  as "Off" or "Never") on the one control that needs it, never app-wide, and the field shows it at 0 in place of the
  digit; stepping up from it gives the next step, stepping down to 0 shows the word again, and typing 0 or the word
  gives 0. The field is wide enough for the word. The description then needs no "zero means never" clause. While the
  word shows, the unit box is hidden, so the control is −, the word and +; the field takes the unit's room, so the
  control is as wide at 0 as at any other number, and the unit returns once the value is not 0. A select of units stays
  in place at 0.

## Numbers and units

- A number's unit sits outside the stepper as its own joined box, spelled out in lower case ("kilograms", "seconds"),
  as wide as its word.
- With a choice of units, the unit box is a select in the same place, drawn joined the same way, such as
  `[− 2.5 +][kilograms ▾]`, so the control keeps its shape. The value is stored in one unit; the chosen unit is
  how it is shown and typed.
- A count named by its row (Sets, Target reps) shows no unit.

## Tables

- **Quantities align right.** A column whose cells read as quantities (numbers, amounts with units, times, paces,
  counts) sits on the right with its heading; names, dates and free text sit on the left. `DataTable` works this out
  itself; a column's `align` overrides it, with a comment saying why.
- **One Actions column**, drawn by the table, last and never hidden or moved: the app's buttons, then a × that removes
  the row.
- **Row actions are icons**: Edit, History and Delete as flat icon buttons, the word on hover and the row's name read by
  screen readers. The column is as wide as its buttons.
- **+ is a table tool**, beside Group rows and Columns.
- **Rows move by a grip**, dragged or with Up and Down on it; it is the only place a drag starts, so a row's fields keep
  their own text selection. A tree's rows move among their siblings.
- **Columns resize** on every table unless an app opts out with a reason, and every table remembers its layout.
- **Form tables** (a table inside a form) leave out sorting, filters, grouping, the column menu, moving and remembering.
  On a phone each row is a compact card: small labels above the fields, which sit side by side; a column whose cells say
  what they are leaves its label off (`card_label: false`). Scrolling sideways was ruled out.
- **A rich sub-row** (such as an exercise in a session) is a table row that opens its own form in a dialog, from its
  Edit button and from +.
- **One control row above the table.** The left side acts on the data: Add first, then the search box, the app's own
  actions (`tools`) and Clear filters. The right side changes only how all of it shows: the app's view controls
  (`view_tools`), Table / Grid / Cards, then Group and Columns. No icons in the Actions column's header. A page title sits
  as far above the row as the row sits above its table (`--space-6`). `toolbar={false}` only for a small table set in a
  page, with a comment; a form table's row holds only Add.
- **Record tables** show rows as read-only text; clicking a row, or Add, opens the entity's form — inline in place of
  the table (`edit_mode="inline"`) for an app's main entities, and in a modal dialog (`edit_mode="modal"`) for small
  records, settings and quick changes. Inline editing keeps the table mounted while hidden so scroll, search and
  grouping stay intact on return. Only a switch column ticks in place. An empty cell shows "—". A record's delete is
  the red bin, named Delete; only a form table keeps the ×, named Remove, since it takes a row out of the list being
  edited.
- **Words from the entity.** A record table's caption, Add label and empty text come from its entity's `label` and
  `plural_label` ("Grocery items", "Add grocery item", "No grocery items yet").
- **Grouping by a tree column** nests a heading per level, each indented under its parent, folding on its own and
  counting every row below it; Group also offers grouping down to a level.
- **Keyboard.** A tree or folding groups are walked by keyboard: Up and Down move between rows, Right unfolds or steps
  into a row's children, Left folds or steps out to its parent, Home and End go to the ends, Enter opens the row.
- **Search columns.** The search box searches every shown column except one set `searchable: false`.
- **Range filters.** A number or date column with `ranges` filters by a short list picked one at a time: Any, the app's
  ranges (Under 10K; This week), the ranges the user kept, and Custom… last, which asks for From and To and keeps them
  under a name when one is given, remembered with the table's layout. It filters on the sort value while cells keep their
  friendly text. Ruled out: a From/To form with chips, one typed field, a slider.
- **Rows that arrive in pieces** draw as they are reached (`lazy`), and the table keeps its scroll place per tab. There is
  no "Loading more… 120 of 770" line: an app keeps such rows on the device after the first fetch, and later fetches add
  rows quietly.

## Grid and Cards

A table's grid and cards are other views of the same rows and keep every control the table has (search, filters,
Group, Columns), with Sort standing in for the headings.

- **Grid**: each row a tile. The first shown column is its title, the other shown columns run on under it parted by a
  bold dot, two lines at most; Show labels in Columns names each value by its column. `tile: false` keeps a column off.
- **Cards** (opt-in, `grid.cards`): each row a wide card, its picture on the left and its words on the right, for any
  rows with pictures, such as search results or a playlist. Named Cards, not List, which X-Tasks' task list takes.
- **Pictures** come from the table's `picture_column`, shaped `avatar` (a small rounded square) or `thumbnail`.
- **Lead**: a tile's number, such as its place in a playlist, sits in quiet grey before its title (before the picture in
  Cards), never as a badge over the picture.
- **Groups as cards**: grouped tiles sit in one card per group; grouped by a tree column, each top-level group is a card
  that folds, its deeper levels folding headings inside it, so tiles keep their width at every depth.
- **Reordering**: where the order is the user's, tiles are dragged, or moved with Alt and an arrow key.

## Menus and folds

- **Ticking items carry a checkbox.** A menu or picker item that ticks on and off (a column in Columns, a group a channel
  is in, a tag in the tag list) shows a checkbox before its words on every item, ticked or not, so several may be picked
  and what is picked shows at once.
- **Menu buttons** show ⋮, or words and a caret when they pick something. The menu hangs from its button and follows it
  while open, right-aligned when the button sits at the right.
- **Every fold is a chevron** (`FoldIcon`), down while open and right while folded: cards, trees, sidebars, table rows,
  group headings and grid group cards. A folded panel hides all but its head.

## Pages

- **A page title stands alone**, with no section name under it; the sidebar already says where the page sits.
- **A link in a page or panel title** looks like the title, the accent only on hover and focus.
- **A sidebar's foot action**, such as New group, is a centred ghost button under a hairline across the sidebar.
- **Surfaces lie flat**: cards, panels, tiles and tables have a hairline border and no shadow; only menus, dialogs,
  popovers and toasts float with one.

## Plugins

- **One Plugins section** in every app's Settings, drawn by X-App, and no Plugins row in the sidebar: one table of every plugin,
  searched and grouped by the kinds the app declares, with its kind, source (Built in or Added), version, state and On
  switch, and Add plugin… (a `.zip` file or an https web address) among its tools.
- **A plugin opens in a dialog**, not a side pane: its details, On switch, settings and, when added, Remove, closed with
  Done.
- **Encapsulated**: a plugin's settings and controls live only in its dialog, never on the app's own pages or in
  another settings section.
- **Types, not instances**: where users make many things of one type (X-Monitor's checks), the type is the plugin and the
  things are items on the app's own page.

## Pickers

- **Tags**: the chosen tags are coloured chips inside one field box that is also the search. Each chip shows its whole
  path parted by chevrons, the parents fainter. Typing opens the tag tree with ticks and New tag.
- **Pictures are never circles**: avatars, covers and thumbnails are rounded squares or rectangles; an avatar without a
  picture is its first letter on a quiet rounded square. Status dots and colour swatches stay round.
- **Pictures**: a 112px square tile at the column's end. Empty, an add-photo icon with "Choose a picture or drop one
  here"; with a picture, Choose another (an open folder) and Remove at its bottom centre, shown on hover or focus and
  always on a touch screen. A dialog to choose the picture appears only when there are several sources.

## Badges and facts

- **One vocabulary of state words.** Each word has one tone everywhere and is shown in sentence case; apps map their
  raw states onto it. A badge is a quick status check, so its words are short and general (Waiting, Not set up); what is
  particular goes in its detail on hover or in the page around it. An app may change a word's text for a highly specific
  case, never its tone or case.
- **Online and Offline** are shared words; Offline, amber, replaces Unreachable. Proposed is blue.
- **Info** is drawn as a fact in the light fact grey, so a log stays quiet and only warnings and errors draw the eye.
- **Facts under a title**: the title stands alone, and each fact below it is a split badge, shields.io style: the label
  half in the light fact grey, the value half filled in the state's own colour, or white for a plain fact. Grey states
  are filled darker than facts. Pastel tag-style badges were ruled out.

## Icons and buttons

- An icon button is a 32px square, as tall as every other control.
- Icons are Material Symbols Rounded, outlined, in one colour (the button's text colour), at 18px; outlined so every
  icon has the same weight.
- A row of buttons is Halon's `.inline-row`, gap 3, icon buttons included. A row of fields sits on one bottom line, gap
  3, a select keeping its own width.
