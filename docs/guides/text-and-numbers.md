---
title: Text and numbers
description: Dates, durations, units, money, categories, groups, templates, translations and logs, as small functions an app calls instead of writing its own.
sidebar:
  order: 26
---

# Text and numbers

Most of what an app shows is a value turned into words: a due date, a weight, an amount of money, a time ago. X-App
keeps these as small pure functions, each in its own module, so every app reads and writes them the same way and
none keeps a copy. They have no state and need no setup: an app imports the one it needs.

## Dates

`dates` works on local calendar dates written as text, `"2026-06-10"` or `"2026-06-10T09:30"`, read in the device's
own time zone. A date without a time stands for the start of its day.

```ts
import { format_day, is_overdue, relative_day_label, shift_day, today } from "@x-tech-laboratories/x-app/dates";

const due = shift_day(today(), 2);     // two days from today, as "YYYY-MM-DD"
relative_day_label("2026-06-10T09:30"); // "Yesterday", "Today" or "Tomorrow", else a short date, then the time
is_overdue(due);                        // a date without a time is overdue once its day has passed
format_day("2026-12-14");               // "14 Dec 2026" or "Dec 14, 2026", by the reader's language
```

It also has `parse_local` and `format_local`, `add_days` and `add_months` (Jan 31 plus a month is Feb 28),
`days_between` in whole calendar days, months as text (`month_of`, `this_month`, `shift_month`, `months_from`,
`format_month`), `is_day` and `is_month` to check input, and `epoch_of_day` and `day_of_epoch` to turn a day into a
chart point's seconds and back in UTC.

`date_ranges` names spans from now, such as "due this week", as rules a person can set. A `DateRule` compares a date
`is_before`, `is_after` or `is_between` two points, such as `"now"`, `"start_of_this_week"` or `"end_of_next_month"`.
`resolve_rule(rule, now, week_start)` works the points out for one moment, and `matches_rule(date, resolved)` places
a date without a time at the end of its day. `DATE_POINTS` and `date_point_label` give a picker its choices.

## Durations and clocks

`durations` reads durations from settings and writes them back in words:

```ts
import { format_clock, format_duration, parse_duration } from "@x-tech-laboratories/x-app/durations";

parse_duration("2h30m", "backups.every"); // 9000 seconds; a bare number is seconds
format_duration(9000);                     // "2 hours, 30 minutes", the two largest units
format_clock(187_000);                     // "3:07", from milliseconds
```

`parse_duration` throws an error that names the setting when the text is not a duration. `format_duration` takes a
`separator` and a `largest_unit`; `format_age(seconds)` adds "ago"; `format_clock` takes `{ hours: "always" }` so a
column of times lines up.

## Short forms for the page

`web/format` writes values short enough for a table cell: `age(epoch)` ("3h ago"), `until(epoch)` ("in 3d"),
`duration(seconds)` ("90s", "2h", "7d"), `stamp(epoch)`, `bytes(count)` in binary units ("44.4 GiB"), `size(count)`
and `size_change(count)` in decimal units, `count_change`, `plural(count, word)`, `format_count` ("60,000") and
`compact_count` ("1.4M"). `age_of_relative("3 weeks ago")` reads such text back into seconds, so items that only have
it can be sorted. Times here are seconds since 1970.

`web/react/time` draws them: `<Age epoch={...} />` shows the age with the full date and time on hover, `use_now()`
reads the time again each minute so a page notices the day turn, and `use_countdown(on_done)` runs a countdown on a
wall-clock deadline, so a page that slept shows the time really left.

## Units and numbers

`units` keeps each measure in one unit and shows it in the one a person picks: weights in kg or lb, lengths in cm or
in, distances in km or mi, energy in kcal or kJ. The stored units are kg, cm, km and kcal.

```ts
import { format_measure, to_stored } from "@x-tech-laboratories/x-app/units";

format_measure(100, "lb"); // "220.5 lb", from 100 kg
to_stored(225, "lb");      // the kilograms to keep for 225 lb
```

Small amounts, such as a food's nutrients, are kept in grams and shown in g, mg or µg (`from_grams`, `to_grams`,
`format_grams`). `format_number` writes whole numbers whole and the rest to a tenth, `format_change` a signed
difference such as "+1.5 kg", and `unit_name("kg")` gives "kilograms".

## Money

`money` keeps amounts to a set number of places, two unless set, and shows them in a currency:

```ts
import { format_money, round_money, sum_money } from "@x-tech-laboratories/x-app/money";

format_money(1234.5, { currency: "USD", locale: "en-US" }); // "$1,234.50"
round_money(0.1 + 0.2);                                     // 0.3
sum_money([19.99, 5.01]);                                   // 25
```

Halves round away from zero. A currency or locale that Intl refuses, such as one half typed in a setting, falls back
to the number and the code. `money_step` gives a field's step, `is_currency_code` checks a code, and
`currency_options(locale)` names every currency for a select.

## Categories and groups

`categories` nests categories by path: `"Protein/Meat/Poultry"` is Poultry inside Meat inside Protein, and the path is
the category's whole identity. An item tagged with a path is in each of its parents when filtering
(`filter_by_category`), `rename_in_categories` and `drop_from_categories` take the subtree with them, and
`group_by_category` gives one group per category for a list under headings.

`grouping` sorts items into groups by a key each has, such as a status or a year. An item with several keys is in each
of their groups, and items with no key come last:

```ts
import { group_items } from "@x-tech-laboratories/x-app/grouping";

const groups = group_items(tasks, (task) => task.status, { order: ["open", "waiting", "done"] });
// [{ key: "open", items: [...] }, { key: "waiting", items: [...] }, ...]
```

Keys in `order` come first in that order, the rest by name, numbers by value, and `descending` turns the rest around.

## Templates the user sets

`format_strings` is a small template language for labels, window titles and file names made from an item's fields:

```ts
import { format_record } from "@x-tech-laboratories/x-app/format_strings";

format_record("[{disc}.]{track:%02d} {title}", { disc: null, track: 3, title: "Intro" }); // "03 Intro"
```

`{a|b}` takes the first field that is not empty, `[...]` leaves its part out when a field in it is empty, and a
format follows a colon: `%02d`, `m:ss`, `h:mm:ss`, `join(", ")`, `count`, `first`, `basename`, `dirname`, `ext`,
`upper`, `lower` and `title`. An app adds its own in `formats`, which come before the built-in ones of the same name.
`compile_format` reads a template once for many items, and `template_fields` lists the fields a template uses.

`snippets` has `shorten(text, length)`: the text on one line, cut with an ellipsis, for an excerpt under a title.

## Words in other languages

A page's text comes from the message catalogue, which has [a guide of its own](./translations.md). `i18n` holds the
pieces the documentation site's frame uses, with named keys. `create_translator(...catalogs)` looks each key up in the
catalogs in turn, so a translation that lacks a key falls back to the next, and fills `{name}` placeholders:

```ts
import { create_translator } from "@x-tech-laboratories/x-app/i18n";

const t = create_translator(spanish, english);
t("notes.count", { count: 3 });
```

`merge_messages` joins catalogs, `best_locale(available, preferred, fallback)` picks the locale that fits the
reader's best, and `text_direction(tag)` gives `ltr` or `rtl` for the page's `dir`. X-App has no language setting.

## Logs

`log` writes records by scope and level from a setting such as `"warn,sync:debug"`: a bare level sets the default and
`scope:level` one scope. An entry it cannot read is skipped, so a mistake never silences logging.

```ts
import { create_logger, format_record, parse_level_spec } from "@x-tech-laboratories/x-app/log";

const log = create_logger("notes", parse_level_spec("warn,notes:debug"), (record) => console.error(format_record(record)));
log.debug("opened", { count: 3 });
```

A scope without a level of its own takes its nearest dotted parent's, so `notes.db` follows `notes`. A level setting
given as a function is read again on each record, so a setting that arrives later still applies. The desktop app
builds its one log for the window, daemon and page on this module.

`durations` and `log` live in the agent package, `@x-tech-laboratories/x-app-agent`, so a host agent has them without
the rest of X-App; X-App's own paths re-export them.

## Modules

- `dates`
- `date_ranges`
- `durations`
- `web/format`
- `web/react/time`
- `units`
- `money`
- `categories`
- `grouping`
- `format_strings`
- `snippets`
- `i18n`
- `log`
