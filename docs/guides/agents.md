---
title: Agents
description: How an app that manages other machines runs its work on them through a small agent that dials its server.
sidebar:
  order: 23
---

# Agents

An app that manages other machines, such as X-Backups, X-Nix or X-Monitor, needs to run work on each of them. It
installs an agent on each host. The agent dials the app's server over a WebSocket, proves which host it is, and
carries out the tasks the server sends: a run to its end, a stream of output, or a long run that outlives the agent,
the connection and the server. X-App holds both ends; the app gives the task's shape and its runner.

## The agent package

The agent's side is its own npm package, `@x-tech-laboratories/x-app-agent`, in `packages/agent` of X-App's
repository and released at its own version. It needs nothing but Node, so an agent installs on each host with a
handful of small packages in place of the whole of X-App, React and Fastify included. It holds the `agent/*` modules,
`durations`, the helpers an engine on a host needs (`cron`, `log`, `plugins`, `plugin_folder`, `config_watch`, `sql`,
`python_text`) and the server's side of agent connections (`server/agents/hub`, `connection`, `agent`). The modules
keep the same names (`@x-tech-laboratories/x-app-agent/client`), and X-App's own paths re-export them, so an app's
server imports them from either.

An app packages its agent from a folder with its own `package.json` that depends on the agent package alone.

## What the app declares

One `AgentApp`, shared by the server and every agent: the app's name, its protocol version, the wire field a task
travels in and a check of it. An app whose tasks are shell command lines takes `shell_app`, which sends a string in
`command`:

```ts
// src/shared/agent_protocol.ts
import { shell_app } from "@x-tech-laboratories/x-app-agent/protocol";

export const x_backups_app = shell_app("x-backups");
```

and one `TaskRunner` (`agent/tasks`): `run`, an optional `stream`, and `launch`, the program a long run's process
starts as. `shell_runner("x-backups-run")` runs each task under `sh`, and a long run shows in `ps` by that name. An app
with typed operations writes its own `AgentApp` and runner.

## The smallest real example

The agent, from X-Backups:

```ts
// src/agent/main.ts
import { hostname } from "node:os";
import { start_agent } from "@x-tech-laboratories/x-app-agent/client";
import { shell_runner } from "@x-tech-laboratories/x-app-agent/tasks";

import { x_backups_app } from "../shared/agent_protocol.ts";

const agent = start_agent({
  app: x_backups_app,
  runner: shell_runner("x-backups-run"),
  requests: { health: () => read_health() },
  url: process.env.X_BACKUPS_AGENT_URL!,
  key_file: process.env.X_BACKUPS_AGENT_KEY_FILE, // or token_file: exactly one of the two
  state_directory: process.env.X_BACKUPS_AGENT_STATE_DIR || "state",
  host: process.env.X_BACKUPS_AGENT_HOST || hostname(),
  agent_version: package_json.version,
});
process.once("SIGTERM", () => void agent.stop().then(() => process.exit(0)));
```

The server holds the agents in an `AgentHub`, started in the app's services, with a `LocalAgent` for its own machine,
and takes their WebSocket at `/api/agent` from the app's routes:

```ts
import { AgentHub } from "@x-tech-laboratories/x-app/server/agents/hub";
import { LocalAgent } from "@x-tech-laboratories/x-app/server/agents/local";
import { register_agent_route } from "@x-tech-laboratories/x-app/server/agents/route";
import type { AppRoutes } from "@x-tech-laboratories/x-app/app/services";

// in the services
const agents = new AgentHub({
  app: x_backups_app,
  tokens, // the app's own AgentTokenLookup: host_for(token)
  local: { host: own_host, agent: new LocalAgent(join(context.profile, "agent"), { runner: shell_runner("x-backups-run"), requests: { health: read_health } }) },
});
agents.set_agent_keys(new Map([["nas", "ssh-ed25519 AAAA... nas"]]));

// in the routes: the hub checks the agent itself, so the path needs no sign-in
const routes: AppRoutes = { open_paths: ["/api/agent"], register: (server) => register_agent_route(server, agents) };

// then, anywhere on the server
const result = await agents.run("nas", "restic snapshots --json", { timeout_in_seconds: 60 });
const health = await agents.request("nas", "health");
```

## What X-App then does

- **Dialling**: the agent dials out, so a host needs no open port. It dials again after a drop with a growing,
  jittered wait, and pings while idle; either side drops a connection that has been silent too long.
- **Logging in**: with a key, the agent names its host and signs the server's nonce with the host's ed25519 key
  (`agent/keys`); a host with a declared key logs in only with that key. With a token, the server finds the host by
  the token through the app's `tokens` lookup. An unknown upgrade is refused before any socket opens, and sockets still
  logging in are limited, from everywhere and per address.
- **Tasks**: `run` gives back the exit code, stdout and stderr; `stream` hands stdout on as it comes, only as far as
  the credit the server grants; a long run (`start`, `poll`, `attach`, `stop`, `forget`, `runs`) keeps its output and
  exit code on disk in the agent's state folder, in its own process group, so it carries on after the agent exits.
- **The built-in agent**: `LocalAgent` runs the same runner inside the server with no socket between, so a task
  behaves the same on every host.
- **Replies are checked**: a malformed reply is rejected as an `AgentError` that says trying again may work.

The messages themselves are in `agent/protocol`.

## Choices

- **The app's own messages**: `requests` on `start_agent` and `LocalAgent`, asked with `hub.request(host, type, body)`;
  `session().send(...)` from the agent, with `on_hello` to send once logged in; `connection.send(...)` from the server,
  with the hub's `on_message` to receive and the agent's `on_message` for the server's.
- **Proving the server to agents**: give the hub `server_key` (an ed25519 private key read with `parse_private_key`) and
  each agent the public line in `server_keys`. The server then signs its challenge and every message, and the agent
  answers no other server, hanging up with `server_refused_close_code`. Without `server_keys`, TLS alone proves the
  server, which the agent logs once. The README's section "Proving the server to agents" sets out the protocol and how
  to replace the key.
- **Keys**: `ssh-keygen -t ed25519 -N ""` makes a host's or the server's key; `generate_agent_key`,
  `public_line_of_private_text` and `fingerprint_of` do the same in code.
- **Processes on one host**: `agent/local_socket` hands JSON messages, one per line, from one local process to every
  follower of a Unix socket (`LineServer` and `follow_lines`), the follower reconnecting whenever the socket is not
  there, such as a desktop session's agent following a system agent's notifications.

The agent package holds more host-side helpers, such as `agent/long_runs`, `agent/programs`, `agent/git` and
`agent/desktop_notify`; they are covered with the computer.

The Application Standard's rules for work bound to one machine are on its
[Building page](https://x-tech-laboratories.github.io/standards/application/building/), and the agent's folder and
Nix module on its [Delivery page](https://x-tech-laboratories.github.io/standards/application/delivery/).

## Modules

- `agent/protocol`
- `agent/tasks`
- `agent/client`
- `agent/session`
- `agent/keys`
- `agent/local_socket`
- `server/agents/hub`
- `server/agents/connection`
- `server/agents/agent`
- `server/agents/local`
- `server/agents/route`
