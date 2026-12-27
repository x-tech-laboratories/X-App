// Redraws a component when the language of its words changes, or when more messages of that language arrive.

import { useSyncExternalStore } from "react";

import { i18n } from "../../message_catalogue.ts";

const subscribe = (listener: () => void): (() => void) => i18n.on("change", listener);
const version = (): number => i18n.changeCount;

// A component calls it once and then reads its words with `i18n._("…")`; the number it gives rises with each change.
export function use_language(): number {
  return useSyncExternalStore(subscribe, version, version);
}
