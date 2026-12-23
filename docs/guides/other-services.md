---
title: Other services
description: Outside sites, addresses a user gives, model endpoints, MCP servers, webhooks, home automation and metrics.
sidebar:
  order: 17
---

# Other services

Apps reach services outside themselves: a page reads a site's API, a server takes a forge's webhooks, an assistant
calls a model or an MCP server. X-App gives each of these as a declaration or a small module, so an app does not write
its own proxy, signature check or error wording.

## Outside sites from a page

A browser's cross-origin rules stop a page from reading most other sites. An app names the sites its page may reach
in `define_app`'s `outside`:

```ts
export const app = define_app({
  id: "x-notes",
  // ...
  outside: { hosts: ["api.example.org", "*.example.net"], headers: { Origin: "https://www.example.org" } },
});
```

The page then calls `page().outside_fetch(url, init)` as it would `fetch`; it is unset for an app that names no sites.

- The desktop app sends each request from its main process and streams the answer back (`electron/fetch`).
- A browser posts it to its own server at `POST /api/outside`, signed in, and the server sends it on and streams the
  answer back (`app/outside_route`).
- A phone sends it with Android's own HTTP (`app/outside_fetch`).

Each host refuses a URL outside `hosts` (https only; `*.example.net` stands for every subdomain) and sets `headers`
last, over the page's own, such as an `Origin` the site insists on that a page cannot set.

Every host follows a site's redirects itself, up to 20, and refuses one that leads outside `hosts` or to plain http
(`fetch_within_policy` in `electron/fetch`; the phone asks Android's HTTP not to follow them). A site that redirects to
another host, such as a CDN, needs that host in `hosts` too.

The server also checks where each listed name leads: a host whose name resolves to a loopback, private, link-local or
otherwise not public address, such as `169.254.169.254`, is refused with 403, on the first request and on every
redirect, and checked again as the connection is made (`guarded_fetch` in `server/address_guard`), so a name that
changes its answer still cannot take the server into its own network. An app whose page reaches a host on the server's
own network on purpose says so:

```ts
outside: { hosts: ["nas.home.example"], allow_private_addresses: true },
```

The desktop app and the phone run on the user's own device, which may reach its own network, so they check only
`hosts`.

## Addresses a user gives the server

When a server fetches an address a user or a program typed in, `server/address_guard` keeps it from reaching the
server's own computer or network:

- `checked_web_address(url, { allowed_ports, ports_hint })` takes http or https with no name or password in it, on
  port 80 or 443 unless `allowed_ports` (read from a setting with `ports_of("8080, 8443")`) allows more.
- `public_addresses(hostname)` refuses a host any of whose addresses is loopback, private or link-local.
- `guarded_lookup()` is node:http's `lookup`, so a name that answers differently when connecting still reaches only
  checked addresses.

`html_text`'s `html_to_text(html, base)` then gives a fetched page's title and readable text, each link kept with its
address, with nothing of Node or a DOM.

## Model endpoints and embeddings

For an app that lets its user point it at an OpenAI-compatible endpoint:

- `endpoints`: `explain_endpoint_failure(error, where)` turns a timeout, an unreachable server, a refused key, an
  unknown model, a rate limit or a request too large into a `PlainError` in plain words. `where` names what answers
  (`label`), where its settings are (`settings`) and what to do next. `hide_keys` takes keys out of a text,
  `is_local_endpoint` tells an endpoint on this computer or its network, and `ContextOverflow` and `overflow_of` catch
  a request too large for the model.
- `endpoint_models`: `list_endpoint_models(endpoint, api_key, signal)` lists the models at `GET /models`, never
  throwing: a failure is an empty list and a `problem` in words that never hold the key. `model_label` says
  "qwen3 (loaded)" for a llama.cpp router.
- `embeddings`: `embeddings_client(() => settings, { api_key })` gives `embed(texts)`, one vector per text, checked
  against `dimensions` (768 unless set), and `embed_query(query)` with the `query_prefix`. The endpoint is Ollama's on
  this computer unless set, and the key is asked for again on each call.
- `untrusted_text`: `untrusted_block(text)` fences text anyone could have written, such as a fetched page, in
  `<untrusted-data>` before a model reads it; `remove_instructions` blanks each sentence that gives the reader orders.

## MCP servers a user adds

`mcp_servers` holds the shapes a page and a server share: an `McpServerTarget` is either `transport: "http"` with an
`address` and an optional `token`, or `transport: "stdio"` with a `command`, `args` and the names of the `variables`
passed to it. `sends_outside(server)` is false only for a local command or a loopback address.

`server/mcp_client` reaches them:

```ts
import { create_mcp_client } from "@x-tech-laboratories/x-app/server/mcp_client";

const mcp = create_mcp_client({ name: "X-Notes", version: app.version });
const { tools } = await mcp.list_tools(server);
const answer = await mcp.call_tool(server, "search", { query: "groceries" }, signal);
```

A local command starts without a shell and gets only the SDK's safe variables and those named. One connection per
server is kept while used and closed when idle. A server that exits, hangs or answers badly gives a plain error naming
it, never its token.

## Webhooks

A webhook is a route of the app's own, so it goes in the `routes` handed to `run_server` (see
[services and jobs](./services-and-jobs.md)), listed in `open_paths` since a forge does not sign in:

```ts
import { register_webhook_route } from "@x-tech-laboratories/x-app/server/forge_webhook";
import { create_github_receiver } from "@x-tech-laboratories/x-app/server/github_webhook";

await run_server(app, {
  web_folder,
  routes: {
    open_paths: ["/api/webhook"],
    register: (server) =>
      register_webhook_route(server, {
        receive: create_github_receiver({ secret: () => webhook_secret, on_delivery: (delivery) => note_delivery(delivery) }),
      }),
  },
});
```

- `server/forge_webhook`: `register_webhook_route` takes deliveries at `/api/webhook` unless `path` is set, keeping the
  raw body the signature covers. `is_signed` checks GitHub's, Gitea's and Forgejo's signatures, a bearer token or
  GitLab's token; `read_push` reads a push; `AddressLockout` turns away an address that keeps failing to sign,
  `SeenDeliveries` notices a replay, and `Debouncer` makes a burst of pushes start one run.
- `server/github_webhook`: `create_github_receiver` counts a delivery only when signed with X-Hub-Signature-256 under
  the app's secret, answers a replay without passing it on, and hands `on_delivery` only the repository and the pull
  requests, branches and issues the event names.
- `server/github_app`: `GithubApp`, a server's own GitHub App in place of personal tokens, named by the environment or
  made from Settings through GitHub's manifest flow, minting and keeping installation tokens.
  `web/react/github_app_settings` draws it in Settings.

## Home automation and metrics

- `server/mqtt_discovery`: Home Assistant's MQTT discovery: `discovery_topic(prefix, component, node_id, object_id)`,
  `slug`, and `reading_traits(name)`, the device class and unit a reading's name implies, such as `_bytes` or
  `_temp_c`. X-App holds no MQTT client: it gives the names and topics, and the app sends them with its own.
- `server/prometheus`: `render_metrics(families)` writes metric families in Prometheus' text format, served with
  `metrics_content_type`. A `/metrics` route goes in `routes.guarded_paths`, so it still needs signing in.

## Modules

- `app/define` (`outside`), `app/outside_fetch`, `app/outside_route`, `electron/fetch`
- `server/address_guard`, `html_text`, `untrusted_text`
- `endpoints`, `endpoint_models`, `embeddings`, `mcp_servers`, `server/mcp_client`
- `server/forge_webhook`, `server/github_webhook`, `server/github_app`, `github_app_protocol`,
  `web/react/github_app_settings`
- `server/mqtt_discovery`, `server/prometheus`
