// The shared worker's entry, which web/shared_events starts.

import { create_events_host } from "./shared_events_host.ts";

const on_tab = create_events_host();
(globalThis as { onconnect?: (event: MessageEvent) => void }).onconnect = (event) => on_tab(event.ports[0]!);
