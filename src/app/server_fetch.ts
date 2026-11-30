// A page's request to its own server's routes, such as "/api/runs?limit=5", sent from a portal on another device: the
// path under the server's address chosen under Connections, with this device's token in place of the page's own
// credentials. The desktop's main process and the phone's portal both send it so.

// ── Requests ─────────────────────────────────────────────────────────────────

export const no_server_text = "No server is chosen yet. Choose one under Settings → Connections.";

// The server's URL for a request the page made to its own origin; only the API is reached.
export function server_url(address: string, requested: string): string {
  const url = new URL(requested, "http://page.invalid");
  // A relative path resolves against the page's own address, such as a desktop page's file:// one, so the route is
  // read from its /api/ on.
  const at = url.pathname.indexOf("/api/");
  if (at === -1) throw new Error(`${url.pathname} is not one of the server's routes.`);
  return `${address.replace(/\/+$/, "")}${url.pathname.slice(at)}${url.search}`;
}

// The page's headers with this device's token in place of any credentials or origin the page's own request carried.
export function server_headers(headers: Iterable<[string, string]>, token: string): [string, string][] {
  const dropped = new Set(["authorization", "cookie", "origin", "referer", "host"]);
  const kept = [...headers].filter(([name]) => !dropped.has(name.toLowerCase()));
  return [...kept, ["authorization", `Bearer ${token}`]];
}

// A fetch of the page's that goes to the server the connection names, or refuses while none is chosen.
export function server_fetch(server: () => { address: string; token: string } | null, send: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const chosen = server();
    if (!chosen) throw new Error(no_server_text);
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), "http://page.invalid"), init);
    const path = new URL(request.url);
    return send(server_url(chosen.address, `${path.pathname}${path.search}`), {
      method: request.method,
      headers: server_headers(request.headers.entries(), chosen.token),
      body: request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer(),
      ...(init?.signal ? { signal: init.signal } : {}),
    });
  };
}
