# Permissions

**Status: design accepted, not built.** What each device of an install, and each token, is allowed to do. It adds to
[Connecting devices](connecting.md): that plan makes every device a peer in one group, and today every peer may do
everything. With this, a device does only what it was granted.

## Why

- **A lost device.** A phone in the group can read and change all the app's data and, once devices can ask work of each
  other, would be able to ask anything of every other device. Someone who takes the phone gets all of that.
- **Hosts that only do work.** X-Nix, X-Backups and X-Monitor reach their hosts through agents: a host does what the
  server tells it and can tell nobody anything. In one group of peers that property is lost unless a device can be
  given less than the others.
- **One vocabulary.** Tokens have their own three kinds today (full, read-only, and an app's `token_scopes`), the fleet
  apps have agents with their own login, and devices have nothing. This replaces the three with one.

## The model

A **grant** gives a **holder** a **level** in a **domain**, for a **scope**, and for commands **on** some devices.

- **Holder.** A device in the group, or a token made on a device. A token never has more than its device.
- **Domain.** What kind of thing the grant is about. There are four, the same in every app.
- **Level.** How much the holder may do in that domain. There are four, the same ladder in every domain.
- **Scope.** A named part of a domain that an app declares, such as X-Control's messages or its remote input. A grant
  without a scope covers every ordinary scope of its domain.
- **On.** For commands, the devices the holder may ask: all, those with a given template, or named ones.
- **Until.** A grant may carry an end time, after which it is gone, such as remote input for one hour.

Written out, a grant is `domain.scope:level`, such as `commands.media:use` or `data:view`. Declarations and the Custom
view use that form.

Nothing is allowed without a grant.

## Domains

| Domain | What it covers |
|---|---|
| Data | The app's synced rows and files |
| Commands | Work asked of another device, and the live output or input that belongs to it |
| Secrets | Keys, tokens and passwords the app keeps, such as a host's deploy key |
| Devices | The group: its device list, linking, and everyone's grants |

Settings that sync are Data, in a scope of their own. Live streams are not a domain: a stream is opened by a command,
so the command's grant decides it.

## Levels

The ladder is None, View, Use, Manage. Each level includes the ones before it.

| Level | Data | Commands | Secrets | Devices |
|---|---|---|---|---|
| None | Is sent nothing | Sees and asks nothing | Never sent | Knows only the devices it must answer |
| View | Is sent the data; its changes are refused | Sees what was asked and the results | Sees that a secret exists, not its value | Sees the device list and each device's state |
| Use | Its changes are accepted | May ask ordinary commands | Is sent the value, to act with it | May invite a device, which a managing device must accept |
| Manage | May also restore, import, wipe and set how long history is kept | May also ask sensitive commands | May make, change and reveal secrets | May link and remove devices and change grants |

A grant may carry **confirm**: the device asked shows the request and acts only when someone there accepts it. It is
for sensitive commands on a device with a person at it. On a token it means the token proposes and the owner accepts
in the app's page, which suits an AI client that should not change things unasked.

Removing something for good, so that history cannot bring it back, is Manage in every domain.

## Scopes

An app names the parts of a domain that should be granted apart from the rest, and says which are **sensitive**.

- A grant without a scope reaches the ordinary scopes only. A sensitive scope needs a grant that names it, or Manage.
- X-App declares two itself: `own` in Data (the rows a device writes about itself, and those addressed to it) and
  `settings` in Data (sensitive).
- An app keeps this list short. A scope exists because someone would plausibly grant it apart from the rest.
- Data that decides what a command does is in a sensitive scope: a saved command, a host's configuration, a backup
  job, an automation. Otherwise a holder that may only edit data could change what a trusted device later runs.

For example, X-Control would declare:

| Domain | Scope | Sensitive |
|---|---|---|
| Data | `status` (battery, network, what is playing) | no |
| Data | `notifications` | yes |
| Data | `messages`, `contacts`, `calls` | yes |
| Data | `clipboard` | yes |
| Data | `commands` (the saved commands a device offers) | yes |
| Commands | `find` (ring, ping), `media`, `volume` | no |
| Commands | `share` (send a link or a file) | no |
| Commands | `lock` | no |
| Commands | `power` (suspend, shut down) | yes |
| Commands | `run` (run a saved command) | yes |
| Commands | `input` (touchpad, keyboard, presenter) | yes |
| Commands | `send_message` | yes |

## Templates

A template is a named set of grants. Choosing one is the usual way to set a device up; Custom shows every grant.

| Template | Data | Commands | Secrets | Devices | For |
|---|---|---|---|---|---|
| Trusted | Manage | Manage, on all | Manage | Manage | The owner's main computers |
| Portable | Use, ordinary scopes | Use, on all | None | View | Phones, glasses, anything that can be lost |
| Managed | Use, `own` only | None | Use, its own | None | Servers and hosts that only do work |
| Read-only | View, ordinary scopes | View | None | View | A wall display, a reporting token |

- The first device of an install is Trusted.
- A device linked with matching codes gets the template the accepting device picks, Portable unless it says otherwise.
- A host enrolled by a declared key gets the template its declaration names, Managed unless it says otherwise.
- Managed is what an agent is today. It is a template and nothing else: the same daemon, with these grants.

## Where each grant is checked

The device on the receiving end checks, every time. A device that was taken or altered cannot skip a check that does
not run on it.

- **Data, going out.** Before a device sends rows or files to a peer, it leaves out what the peer's Data grants do not
  cover. This needs sync to send a peer part of the data, which it cannot do today; it also answers the connecting
  plan's open question about data too big for a phone.
- **Data, coming in.** A device refuses a change from a peer whose Data grants do not cover that row at Use. The check
  is made at every hop, so a row refused by one device is not passed on by it.
- **Commands.** A request is signed by the device asking. The device asked checks, when it is about to act, that the
  asker's Commands grant covers the scope and this device, and that the request has not run out. A request from a
  holder without the grant is ignored and recorded.
- **Secrets.** Never part of ordinary sync. A secret is sent sealed to each device whose Secrets grant covers it at Use.
- **Devices.** A link, a removal or a changed grant counts only when it comes from a device with Devices at Manage.
  A holder grants only what it holds itself, so managing devices is not a way to more than one has.
- **Tokens.** The daemon a token was made on checks it at the API and over MCP, against the token's grants and its own.

The page leaves out what its device may not do, but that is for tidiness: the check is the one above.

## The record

Each device keeps a record of the commands it acted on, the ones it refused, and every change to grants it accepted,
with who asked and when. A device writes its record itself and no other device can change it. Commands at View reads
the commands in it, Devices at View the grant changes.

## A lost device

- Until the owner notices, it can do what its template allows and no more. As Portable: no sensitive commands, no
  secrets, no linking of other devices, and none of the sensitive data was ever on it.
- The owner removes it on any device with Devices at Manage. Every device that has heard of the removal refuses it.
- A device that has not yet heard of the removal still trusts it. A removal therefore travels ahead of everything
  else, and a server, being always on, passes it to each device as it connects.
- What the device already received stays on it. That is the reason Portable is not sent sensitive scopes.

## What an app declares

Beside its tables and calls, an app states its scopes, and which scope each table and each command belongs to:

```ts
define_app({
  permission_scopes: {
    data: { status: {}, messages: { sensitive: true, label: "Messages" } },
    commands: { media: {}, power: { sensitive: true, label: "Suspend and shut down" } },
  },
  // a table names its Data scope; a command handler names its Commands scope
});
```

A table or command with no scope is in its domain's ordinary part. Calls the page makes to its own daemon are not
checked: the page and its daemon are one device.

## What this replaces

- `token_scopes`, and the full and read-only kinds of token: a token gets grants in the same four domains.
- The agent package's own connection and login (`packages/agent`: hub, client, keys): a host is a device with the
  Managed template. The code that does the work on a host stays, as handlers for commands.
- "Any linked device can approve a new one" in the connecting plan: a device with Devices at Manage does.
- It does not bring back users or roles. Grants belong to devices and tokens; an install still has one owner.

## Open questions

- **Who vouches for the list of grants.** A change must be provably from a managing device, or a taken phone would grant
  itself everything. Either each change is signed by a managing device and checked against the list as it stood before,
  or one owner key signs every device's key and grants. The connecting plan lists the same question.
- **Losing every Trusted device.** Whether there is a way back, such as a recovery key kept on paper.
- **Scopes inside a table.** Whether a Data scope may be some rows of a table (X-Tasks' private lists) or only whole
  tables.
- **A request that waits.** How long a request may wait for a device that is off, per scope, before it runs out.

## Building it

Each step is its own X-App release, and nothing is removed until the apps have moved.

1. The list of grants, the templates, and the Devices page. Checked in linking first.
2. Data checks: sync sends a peer part of the data and refuses changes outside a peer's grants.
3. Commands: the `requests` table and runner of the connecting plan, with the check, sent at once and not on the timer.
4. The `stream` call over the peer connection, opened by a command.
5. Secrets: kept out of sync and sent sealed.
6. Enrolment by a declared key, and a daemon that runs without a page.
7. Tokens take the same grants; `token_scopes` is deprecated.
8. The apps move: X-Control, X-Nix, X-Backups, X-Monitor. Then the agent package's connection and X-Control's KDE
   Connect code are removed.
