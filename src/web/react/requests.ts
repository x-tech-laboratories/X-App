// The state of one request this page made of another device, kept current until it ends; null until it is first read.

import { useEffect, useState } from "react";

import type { RequestView } from "../../sync_protocol.ts";
import { follow_request, type RequestClient } from "../requests.ts";

export function use_request(client: RequestClient, id: string | null): RequestView | null {
  const [view, set_view] = useState<RequestView | null>(null);
  useEffect(() => {
    set_view(null);
    if (id === null) return;
    const stop = new AbortController();
    void follow_request(client, id, { signal: stop.signal, on_state: (state) => !stop.signal.aborted && set_view(state) }).catch(() => {});
    return () => stop.abort();
  }, [client, id]);
  return view;
}
