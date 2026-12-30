---
title: Translations
description: The message catalogue, how a component writes its text so it can be translated, and the made-up test language.
sidebar:
  order: 26.5
---

# Translations

The text a page shows comes from one message catalogue, `i18n`. The English stays in the code and is the message's key,
and a language that lacks a message shows the English.

Only the keyboard shortcuts window and the theme's rows in Settings take their text from the catalogue. There is no
language setting and no language but English, and an app's own words in `define_app` are not in the catalogue.

## Writing a message

```tsx
import { i18n } from "@x-tech-laboratories/x-app/message_catalogue";
import { use_language } from "@x-tech-laboratories/x-app/web/react/language";

function PickedRows({ count, on_clear }: { count: number; on_clear: () => void }) {
  use_language();
  return (
    <p>
      {i18n._("{count, plural, one {# row picked} other {# rows picked}}", { count })}
      <button type="button" onClick={on_clear}>{i18n._("Clear")}</button>
    </p>
  );
}
```

`use_language()` redraws the component when the language changes or more of its messages arrive, so every component that
calls `i18n._` calls it once. Messages are
[ICU messages](https://unicode-org.github.io/icu/userguide/format_parse/messages/): `{name}` is filled from the values,
and a plural names a text for each form its language has. A number whose value is missing shows as `NaN`, and a missing
date as today's.

- **Write the text out in the call.** The extractor reads the sources without running them, so it finds
  `i18n._("Clear")` in a component, a helper or a function, and finds nothing in `i18n._(label)`,
  `i18n._(is_open ? "Hide" : "Show")` or a function of your own that passes its argument on.
- **Call it when the text is shown.** A text looked up as a module loads stays in the language of that moment. A list
  outside a component marks its text with `/*i18n*/ "Bold"`, which the extractor finds, and calls `i18n._(label)` as it
  draws.
- **Keep the name `i18n`.** The extractor looks for that name, so `import { i18n as words }` hides its messages.
- **Write whole sentences.** Pieces joined with `+` cannot change their order in another language.
- **Two meanings need two ids.** A word such as "Open" that is a verb in one place and a state in another is written
  `i18n._({ id: "open.state", message: "Open" })` in one of them.
- **Quote a brace that is text**, as in `'{'`, since a brace opens a placeholder.
- **Never put a straight apostrophe directly before a placeholder.** With another apostrophe later in the message it
  turns the placeholder off: `'{name}'` shows "{name}" and not the name, and the French `l'{name} d'or` shows
  "l{name} dor". Write the typographic `’`, or double it: `''{name}''`.
- **Give every plural and select an `other` case.** A message without one is refused.

An app imports `i18n` from X-App and never `@lingui/core`, whose own `i18n` is another catalogue that X-App's components
do not read. The lint preset and `x-app-check` both report such an import.

## A component's own labels

Some components take `labels`, and the shortcuts window is one. The catalogue gives their defaults, and a label an app
passes goes over it. An app passes one to say something else, not to translate it, and gives it already translated.

## Changing the language

```ts
i18n.loadAndActivate({ locale: "es", messages: { Clear: "Borrar" } });
i18n.activate("en");
```

`messages` holds each translation by its English key, as plain text that is read in the page the first time it is
shown. An empty translation counts as missing. One that cannot be read or filled in gives way to the English, and the
console says so once.

There is one catalogue per program, with one language at a time. Drawing on a server therefore works for one language
per process: two readers of one server cannot be given pages in two languages.

## Testing

X-App's tests turn a component to a made-up language and fail on text left in English. `tests/helpers/messages.ts`
holds the pieces:

- `files_with_messages(folder)` lists the source files that may hold a message, and `messages_in(files)` gives the
  messages Lingui's extractor finds in them;
- `speak_made_up_language(messages)` turns the catalogue to that language, where "Close" reads "⟦Çlósé⟧";
- `untouched_text(document.body)` lists the text and spoken attributes that are not in it, leaving out the names of
  keys. It takes the whole body, since a menu or a toast may be drawn outside the component's own element.

The made-up language holds only what the extractor found, so a message it cannot see stays English and fails too.
`tests/shortcuts_window.test.tsx` shows the pattern, and `tests/message_catalogue.test.ts` checks that every message
in the sources is valid. The helper is not published, so an app cannot run this test on its own text.

## Modules

- `message_catalogue`
- `web/react/language`
