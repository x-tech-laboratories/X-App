---
title: The server
description: What an app's web server does with its config, its owner's sign-in and its tokens.
sidebar:
  order: 20
---

# The server

The server is the app's headless host: it serves the page to browsers, answers every call the page makes, offers the
same calls to other programs over OpenAPI and MCP, keeps the backups and is one more sync device.
Everything else comes from the app's definition and a config file.

## What the app writes

A [one-object app](./manifest.md) writes nothing here: X-App makes the server from the object, with the functions under
[`daemon` and `server`](./schema.md#the-daemon-and-the-server) as its services and routes. The server is built into
`out/server/server.js`, and `npm run hash-password` sets the owner's password.

An app still on the older `define_app` writes the server's entry point:

```ts
// src/server/main.ts
import { run_server } from "@x-tech-laboratories/x-app/app/server";

import { app } from "../app.ts";

await run_server(app, { web_folder: new URL("../../out/web", import.meta.url) });
```

and a second file for the owner's password:

```ts
// src/server/hash_password.ts
import { hash_password_command } from "@x-tech-laboratories/x-app/server/hash_password";

await hash_password_command("X_NOTES_PASSWORD_HASH_FILE");
```

`npm run hash-password -- <file>` asks for the password at a terminal and writes its hash, so the password never
lands in the command line or the shell history.

An app with work of its own beside its calls passes `services`, and one with REST routes of its own passes `routes`
(with the paths that need no sign-in in `open_paths`). Both are covered with the other services.

## What X-App then does

`run_server` reads its settings from flags and the environment, each named from the app's `env_prefix`:

| Setting | Variable | Flag | Default |
| --- | --- | --- | --- |
| The JSON config file | `<PREFIX>_CONFIG` | `--config` | required |
| The owner's password hash | `<PREFIX>_PASSWORD_HASH_FILE` | `--password-hash-file` | required |
| The address to listen on | `<PREFIX>_HOST` | `--host` | `127.0.0.1` |
| The port | `<PREFIX>_PORT` | `--port` | the app's `ports.server` |
| The built page | `<PREFIX>_WEB_FOLDER` | `--web-folder` | the `web_folder` given |

`--help` prints the same list. The config file names the database and the backups folder at least:

```json
{ "database": "dev-data/server/notes.db", "backups_folder": "dev-data/server/backups" }
```

`npx x-app config` prints the whole default config of an app that is one object.

From these it:

- opens the database, brings it up to date and keeps backing it up;
- keeps the owner's sessions and tokens in `accounts.db` beside the database, so restoring a backup never changes who
  can sign in;
- serves the page from the web folder, the app's calls under `/api/call/`, `/api/openapi.json` and `/api/mcp`;
- sends every open page a server-sent event when the data changes, whoever changed it, a page, another device, an MCP
  client or another program writing the database file, so pages fetch at once instead of polling;
- runs the app's sync peer, which finds the app's other devices on the local network and is found by them, and with a
  `sync_address` announces its sign-in there, unless [kept quiet](#a-server-that-stays-quiet-on-the-network);
- starts the app's services once it listens, and on SIGINT or SIGTERM stops them before sync and the database.

The server serves https when the config names a PEM certificate and its key in `https_cert_file` and `https_key_file`
(or `<PREFIX>_HTTPS_CERT_FILE` and `<PREFIX>_HTTPS_KEY_FILE`, which win); naming only one of them stops it starting.
Without them it listens on plain HTTP, which is fine on 127.0.0.1: it believes the visitor's address and scheme from a
reverse proxy on 127.0.0.1 or ::1 only, so https then comes from a proxy on the same machine. A server that listens on
another address over plain HTTP says so at start, in one warning naming both ways out. The self-signed certificate
X-App makes by itself serves a desktop daemon's network address, as [The desktop](./the-desktop.md) describes.

Over https the server, and a desktop daemon on its network address, speaks HTTP/2, and HTTP/1.1 to a client that asks
for it, such as a WebSocket. A browser opens at most six connections to a server over HTTP/1.1, and over HTTP/2 all
tabs share one connection. Browsers speak HTTP/2 only over https. The tabs of an app share one event stream
([`web/shared_events`](./page-state.md#calling-a-server-and-following-its-changes)), so many open tabs do not use up
the six on plain HTTP either, except in a browser without `SharedWorker` (such as Chrome on Android before 148), where
each tab keeps a stream of its own and a seventh tab would wait. Device streams and long downloads still count toward
the six. Behind a reverse proxy, the proxy has to speak HTTP/2 to the browser for one shared connection; it may go on
speaking HTTP/1.1 to the server. An app's own route reads the host as `request.host`, since an HTTP/2 request may come
without a `host` header.

### Other config keys

The config file also takes `plugins_folder`, `sync_address`, `sync_port`, `announce_on_network`, `session_seconds`,
`remembered_seconds`, `theme` (a scheme and Halon colours pinned for every browser), `notify_channels`,
`second_factor_required`, `token_days`, `admin_name`, `proxy_user_header`, `trusted_proxies`, `https_cert_file`,
`https_key_file` and `sync` (below). The app's own keys sit
beside them; its services read them from `context.config`.

A server that should pick up a changed config without a restart watches it from its services with `watch_config`.
The services get the file's path as `context.config_file`:

```ts
import { readFile } from "node:fs/promises";
import { file_digest, watch_config } from "@x-tech-laboratories/x-app/config_watch";
import type { StartServices } from "@x-tech-laboratories/x-app/app/services";

export const services: StartServices = async (context) => {
  const file = context.config_file;
  let digest = file ? await file_digest(file) : null;
  const watch = file
    ? watch_config({
        path: file,
        loaded_digest: () => digest,
        reload: async () => {
          const config = JSON.parse(await readFile(file, "utf8"));
          digest = await file_digest(file);
          context.reread_declared_tokens(config);
        },
      })
    : null;
  return { stop: () => watch?.stop() };
};
```

The watch checks every 3 seconds, follows symlinks, waits for the file to hold still, and reloads only when the
content's hash changed. A failed reload is reported and the watch goes on.

### A server that stays quiet on the network

`announce_on_network` takes only `true` or `false`, and any other value, such as `"false"` in quotes, stops the server
starting. `"announce_on_network": false` silences everything the server says on the local network by itself. It then:

- announces no sign-in address, so a device does not offer the server when signing in;
- neither looks for the app's other devices over mDNS nor answers them, and announces no address for phones;
- does not look for a router over UPnP, so it opens no port there.

The server keeps answering on its own port and its sync port, connects to the devices it knows, and passes changes on for
others as before. What a person does instead:

- **Sign in to it**: type the server's address on the device.
- **Link a computer**: in Link a device, enter the server's IP address or name, with the sync port when it is not the
  app's own.
- **Link a phone**: scan the code from **Show a code for a phone** on the server's page, as a phone cannot link at an IP
  address alone.
- **When the server's address changes**: give it a fixed one, or change it under Edit… in the server's row on each
  device, since no device finds the new one by itself. A phone takes an IP address there, not a name.
- **Reach it away from home**: forward the sync port on the router, TCP and UDP, or set a `sync_address`.

It covers this server alone: a desktop or phone app has
[a switch of its own](../connecting.md#find-devices-on-this-network). An app's own services are not
covered either; one that announces something reads `context.config.announce_on_network` first.

## Accounts and signing in

An install has one owner. The page draws the sign-in form and Your account by itself (`web/react/sign_in`,
`web/react/accounts`, talking to the server through `web/accounts`); the app writes no account code.

- **Password**: the owner's hash comes from the accounts file. With "Keep me signed in" unticked the session ends with
  the browser; `session_seconds` and `remembered_seconds` bound either kind.
- **Second factor**: the owner may turn on authenticator codes (`server/totp`, RFC 6238) with recovery codes;
  `second_factor_required` makes them set one up before they can change anything.
- **Single sign-on**: `<PREFIX>_OIDC_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET_FILE` and `_REDIRECT_URL` (plus `_LABEL`
  and `_USERNAME_CLAIM`) add an OpenID Connect button (`server/oidc`, code flow with PKCE). It signs in only the name
  the accounts file gives the owner (`admin` for a bare hash, or the config's `admin_name`).
  `<PREFIX>_PASSWORD_SIGN_IN=off` leaves single sign-on alone.
- **After signing in** the page shows the address it was opened at, such as a widget's. A password never leaves the
  page. For single sign-on the tab keeps what follows `#` in its `sessionStorage` until it is back, also after a refused
  or cancelled try, so tabs do not mix up their addresses and no link or server answer can choose where it ends. The
  kept address is dropped after a password sign-in, when Back shows the form again, and after 10 minutes, as long as the
  server keeps a sign-in waiting. Leaving the provider for the app's bare address within those 10 minutes still opens
  the kept one. A single sign-on opened in a new tab ends at the app's first page.
- **A reverse proxy's sign-in**: `proxy_user_header` names the header a proxy that already signed the owner in sets,
  believed only from `trusted_proxies`.
- **Devices**: a desktop or phone app asks to be signed in and shows a code; the owner approves it on the server's page
  in a browser, and the device collects a token of its own.
- **Programs**: tokens made on Your account, sent as `Authorization: Bearer <token>`. `token_days` caps how long one
  lasts; `define_app`'s `token_prefix` sets how they start (`xt` unless set).

### What a token may do

A token takes the same grants as a device (see [Permissions](../permissions.md)): it is a holder in the list of the
daemon or server it was made on, which checks it there and never syncs or publishes it. Your account lists each token
with its access word (View only, Execute only, Standard, Full access or Custom), and its Access button opens the
choice a device's Access dialog offers. A new token is View only unless the owner chooses otherwise; a device's sign-in
token has Full access.

Every API and MCP call is checked against the calling token's grants, refused with 403 and a plain reason, which the
server also keeps (the newest twenty, `read_token_refusals`). No app marks its calls for this:

- a call that only reads needs Data at View, any other Data at Use, in the scope of the tables its feature keeps
  (every scope they are in, every scope a `row_scope` column can give included), or the ordinary part when it keeps
  none, and Data at Manage when a table's scopes cannot be known; the synced settings are the sensitive scope
  `settings`, and a host table's calls are the ordinary part;
- exporting a catalogue reads every scope the catalogues' tables are in, and importing one is Data at Manage;
- the device's own calls (`/api/sync/…`, `/api/peer_listening/…`, the permission list) are Devices, View to read and
  Manage to change; listing backups is Data at View and making one Data at Use;
- any other route needs Data at View for GET and Data at Use for anything else;
- a call's spec may name its own grant, such as `grant: "data:manage"` or `["data.diary:use", "devices:view"]`, which
  `define_app` refuses at start when it names a scope no one declared.

The calls only the owner at the page may make stay refused to every token, Full access included.

Tokens made before grants keep working: each is adopted once, when the server starts or the token is first used, with
what it could do then. A full token takes Full access; a read-only token View in every part of Data, the sensitive
scopes included, and the device list; a token kept to one of `define_app`'s `token_scopes` also the grants its calls
need. `token_scopes` is deprecated: it is still read, and a page or script may still make a token with `scope`, but
the account page offers the access choices instead. The upgrade marks the tokens it adopts; a later token whose grants
are gone, as after restoring a backup of the database, comes back with Full access only if it was made with it and
otherwise View only, to be set again on Your account.

Sign-in attempts are limited per address and for the owner, and every refusal is `{ error }`, which the form shows as
it is. Sign-in itself is `server/account_sign_in` on `server/account_store`.

### Tokens from the config

A script's token can live in the config, so a NixOS config declares it. The app names the key and the scopes it
still takes in the old form:

```ts
export const app = define_app({
  // ...
  declared_tokens: { key: "tokens", scopes: { reader: { signs_in: true, read_only: true } } },
});
```

```json
{ "tokens": [
  { "name": "dashboard", "grants": ["data:view", "devices:view"], "token_hash": "sha256:<64 hex digits>" },
  { "name": "older", "scope": "reader", "token_hash": "sha256:<64 hex digits>" }
] }
```

An entry's `grants` say what it may do, written `domain:level` or `domain.scope:level`; an entry with a wrong one is
skipped and said in the log. An entry without grants is read in the old form: a `signs_in` scope that is not
`read_only` has Full access, and a `read_only` one reads as an adopted read-only token does.

Each entry gives `token_hash`, `token_file` or `token` (plain text, which is warned about); only the digest is kept,
and a token shorter than 16 characters is refused. A scope with `signs_in: false` is not a sign-in at all: only the
app's own routes check it. A `limitable` scope takes a list of the items the token is limited to (`limited_to`, or the
`limit_key` the app names). These tokens never show on Your account and cannot be revoked there.

### Devices from the config

A server that no one opens a page on takes the devices it syncs with from its config, by device id:

```json
{ "sync": {
  "devices": { "<laptop's device id>": "full_access", "<phone's device id>": ["data:view"] },
  "follow": ["<laptop's device id>"]
} }
```

Each device takes `no_access`, `view_only`, `execute_only`, `standard`, `full_access`, or grants in the written form.
With a `sync` section the server links only with the devices named above No access, compares no codes with them, and
refuses every other. On the laptop, Link a device reaches the server as any device; the server answers on its own, and
the dialog shows the server's device ID, which the server prints in its log at start, to check and confirm in place of a
code. The laptop lists the server as Execute only unless chosen otherwise.

X-App watches the config file itself, as `watch_config` does: at start and after each change it gives each device
named the access written, removes a device taken out of the section, and makes the server follow exactly the devices
in `follow`. What it named is kept in `sync-declared.json` beside the database. [Permissions](../permissions.md),
under A host without a page, has the whole of it.

## Choices

- **Security headers**: `security_headers: true` on `define_app` adds a content security policy that loads scripts
  only from the app, refuses framing by other sites, and sets `nosniff` and a same-origin referrer policy. An object
  replaces single directives, such as `{ content_security_policy: { "img-src": ["'self'", "https:"] } }`.
- **No sync**: `sync: false` for an app whose server is the only copy; it keeps no sync peer.
- **A phone that keeps no data**: with `phone: "portal"` the server answers the phone's page across origins.

The Application Standard's rules for the daemon, APIs and accounts are on its
[Building page](https://x-tech-laboratories.github.io/standards/application/building/), and for security on its
[Delivery page](https://x-tech-laboratories.github.io/standards/application/delivery/).

## On NixOS

`x-app-new` writes `nix/app.nix` and a `nix/flake.nix` whose `nixosModules.default` is `x-app.lib.module self app`.
The module gives `services.<name>` with `enable`, `host`, `port`, `openFirewall`, `syncAddress`, `syncPort`,
`announceOnNetwork`, `notifyChannels`, `adminsFile`, `https.certFile` and `https.keyFile`, `dataDir`, `user`, `sandbox`,
`oidc.*` and `settings` (keys added to the config file, winning over the module's). It runs the server as a sandboxed
systemd service with a dynamic user, the data in `/var/lib/<name>`, and passes the admins file, the https certificate
and key, and the OIDC secret as credentials. The package installs
`<name>-hash-password` to make the admins file. `announceOnNetwork = false` keeps the server
[quiet on the network](#a-server-that-stays-quiet-on-the-network).

```nix
services.x-notes = {
  enable = true;
  adminsFile = "/run/secrets/x-notes-admins";
  syncAddress = "https://notes.example.org/api/";
  settings.tokens = [ { name = "dashboard"; scope = "reader"; token_file = "/run/secrets/dashboard-token"; } ];
};
```

How the server and the devices find and link to each other is in [Connecting devices](../connecting.md).

## Modules

- `app/server`
- `server/config`
- `config_watch`
- `server/account_store`
- `server/account_sign_in`
- `server/totp`
- `server/oidc`
- `server/declared_tokens`
- `server/hash_password`
- `server/security_headers`
- `server/events`
- `server/web_folder`
- `web/accounts`
- `web/react/sign_in`
- `web/react/accounts`
