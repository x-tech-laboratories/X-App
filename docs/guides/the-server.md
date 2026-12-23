---
title: The server
description: How one line starts an app's web server, and what that server does with its config, its owner's sign-in and its tokens.
sidebar:
  order: 20
---

# The server

The server is the app's headless host: it serves the page to browsers, answers every call the page makes, offers the
same calls to other programs over OpenAPI and MCP, keeps the backups and is one more sync device. An app starts it with
one line. Everything else comes from the app's definition and a config file.

## What the app writes

`x-app-new` writes the whole server entry point:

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

From these it:

- opens the database, brings it up to date and keeps backing it up;
- keeps the owner's sessions and tokens in `accounts.db` beside the database, so restoring a backup never changes who
  can sign in;
- serves the page from the web folder, the app's calls under `/api/call/`, `/api/openapi.json` and `/api/mcp`;
- sends every open page a server-sent event when the data changes, whoever changed it, a page, another device, an MCP
  client or another program writing the database file, so pages fetch at once instead of polling;
- runs the app's sync peer and, with a `sync_address`, announces itself on the local network;
- starts the app's services once it listens, and on SIGINT or SIGTERM stops them before sync and the database.

The server serves https when the config names a PEM certificate and its key in `https_cert_file` and `https_key_file`
(or `<PREFIX>_HTTPS_CERT_FILE` and `<PREFIX>_HTTPS_KEY_FILE`, which win); naming only one of them stops it starting.
Without them it listens on plain HTTP, which is fine on 127.0.0.1: it believes the visitor's address and scheme from a
reverse proxy on 127.0.0.1 or ::1 only, so https then comes from a proxy on the same machine. A server that listens on
another address over plain HTTP says so at start, in one warning naming both ways out. The self-signed certificate
X-App makes by itself serves a desktop daemon's network address, as [The desktop](./the-desktop.md) describes.

### Other config keys

The config file also takes `plugins_folder`, `sync_address`, `sync_port`, `announce_on_network`, `session_seconds`,
`remembered_seconds`, `theme` (a scheme and Halon colours pinned for every browser), `notify_channels`,
`second_factor_required`, `token_days`, `admin_name`, `proxy_user_header`, `trusted_proxies`, `https_cert_file` and
`https_key_file`. The app's own keys sit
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
- **A reverse proxy's sign-in**: `proxy_user_header` names the header a proxy that already signed the owner in sets,
  believed only from `trusted_proxies`.
- **Devices**: a desktop or phone app asks to be signed in and shows a code; the owner approves it on the server's page
  in a browser, and the device collects a token of its own.
- **Programs**: tokens made on Your account, read-only unless the owner unticks that, sent as
  `Authorization: Bearer <token>`. `token_days` caps how long one lasts; `define_app`'s `token_prefix` sets how they
  start (`xt` unless set).
  `define_app`'s `token_scopes`, such as `{ add_items: { label: "Add items", calls: ["add_item"] } }`, lets the owner
  make a narrower token instead: it reads, and makes only the calls its scope names. A scope naming a call the app
  does not have stops `define_app` with a message saying which.

Sign-in attempts are limited per address and for the owner, and every refusal is `{ error }`, which the form shows as
it is. Sign-in itself is `server/account_sign_in` on `server/account_store`.

### Tokens from the config

A script's token can live in the config, so a NixOS config declares it. The app names the key and the scopes:

```ts
export const app = define_app({
  // ...
  declared_tokens: { key: "tokens", scopes: { reader: { signs_in: true, read_only: true } } },
});
```

```json
{ "tokens": [{ "name": "dashboard", "scope": "reader", "token_hash": "sha256:<64 hex digits>" }] }
```

Each entry gives `token_hash`, `token_file` or `token` (plain text, which is warned about); only the digest is kept,
and a token shorter than 16 characters is refused. A scope with `signs_in: false` is not a sign-in at all: only the
app's own routes check it. A `limitable` scope takes a list of the items the token is limited to (`limited_to`, or the
`limit_key` the app names). These tokens never show on Your account and cannot be revoked there.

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
`<name>-hash-password` to make the admins file.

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
