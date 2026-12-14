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

Forms and settings are one structure.

- **Setting rows.** Every form field and every setting is a row: its name and description at the left, its control in a
  20rem column at the right that every control fills. Rows are parted by thin lines.
- **Card sections.** Related rows are grouped into sections: an uppercase heading over a card. A card's first and last
  rows sit as far from its top and bottom as its rows are from its sides (16px). Inside a dialog the sections take the
  dialog's full width; on a page they stop at 48rem.
- **Joined controls.** Controls that make one value sit edge to edge, each an equal share, such as a serving
  `[− 100 +][g]`. A number field's − and + come on top of its share, so its number is as wide as each part beside it.
- **Fixed-size controls** (a switch, a button, row actions, a picture tile) sit at the column's right end.
- **Lists in a form** are form tables in a full-width row under their name; a section that holds only a table has no row
  label repeating its heading.
- **Search boxes** need no label: their section heading and placeholder say what they search, such as "Search food
  databases". Which databases is a Settings matter.
- **Descriptions** stay as a concept, kept for what a label cannot say; most rows need none.
- **Description and Notes.** An item with free text has two fields: Description, one line, shown as a table column and
  searched; and Notes, rich text in its own section at the end of the form, never a column.
- **Number settings** use the −/+ stepper everywhere.

Ruled out: labels above controls, a grid of equal-share fields, and placeholders standing in for descriptions.

## Numbers and units

- A number's unit sits outside the stepper as its own joined part, spelled out in lower case ("kilograms", "seconds"),
  since units can be words and there is room. Where the field fills its column the unit is as wide as the whole
  stepper.
- With a choice of units, the unit is a dropdown in the same place, such as `[− 2.5 +][kilograms ▾]`.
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

## Pickers

- **Tags**: the chosen tags are coloured chips inside one field box that is also the search. Each chip shows its whole
  path parted by chevrons, the parents fainter. Typing opens the tag tree with ticks and New tag.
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
