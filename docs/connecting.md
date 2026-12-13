# Connecting devices

How an X-app's copies on different devices, and a server, find each other and stay alike. This replaces the two
Settings sections every app showed until now: Connections (an address, a user name and a password, then the window shows
that daemon's data) and Sync (a long `x-sync:` pairing code, a "Let other devices connect" switch and a port). The
reasons are in [decisions.md](decisions.md).

## How other apps do it

| What                                     | Who does it                                                                                         |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| The server is chosen when you sign in, not in Settings | Bitwarden's "Logging in on" choice, [Nextcloud's Login Flow v2][nextcloud] (address, then sign in on the server's own page, then an app password for this device), the [Home Assistant app][ha] (servers found on the network, or "Enter address manually") |
| Signing in to a server is what turns sync on; every device keeps a copy | [Actual][actual], [Obsidian Sync][obsidian] ("Connect" to a remote vault), Joplin (one sync target) |
| A new device shows a code, and a device already signed in approves it | [Jellyfin Quick Connect][jellyfin] (6 characters), Signal's Link device (QR code) |
| Sync with no server is a choice made up front | [Anytype's Local-only network][anytype], [Syncthing][syncthing] (device IDs and introducers) |
| Remote control of another daemon        | [Deluge's thin client][deluge], behind its "Classic mode" setting. X-App drops it.                     |

[nextcloud]: https://docs.nextcloud.com/server/stable/developer_manual/client_apis/LoginFlow/index.html
[ha]: https://companion.home-assistant.io/docs/getting_started/
[actual]: https://actualbudget.org/docs/api/
[obsidian]: https://obsidian.md/help/sync/setup
[jellyfin]: https://jellyfin.org/docs/general/server/quick-connect/
[anytype]: https://doc.anytype.io/anytype-docs/advanced/data-and-security/self-hosting/local-only
[syncthing]: https://docs.syncthing.net/users/introducer.html
[deluge]: https://deluge-torrent.org/userguide/thinclient/

## The model

- Every app keeps its own database on every device it runs on: desktop, phone and server. This includes the apps that
  were portals (X-Backups, X-Nix, and the X-Dev, X-Chat and X-Control phone apps).
- Each copy is a peer in the sync engine as it is today (`sync_engine`, `sync_peer`). The newest write of each value
  wins, and nothing asks which copy to keep.
- A server is a peer that is always on and reachable. Its extra role is that devices find each other through it, and it
  introduces each new device to the rest of the group.
- No window ever shows another device's database. `connections`, `daemon_link`, `daemon_router`, `ConnectionSettings`,
  `desktop: "portal"`, `phone: "portal"` and `offers_local: false` go away, except for the
  [thin client](#thin-clients) on devices too small for a copy.

## Where the data lives

The first start, and the Sync section, offer three choices:

1. **This device only.** Nothing syncs. This is the default, so an app works the moment it opens.
2. **Sync with your server.** You choose a server, and every device that signs in to it syncs through it.
3. **Sync with your devices, no server** (under Advanced). Devices reach each other directly on the local network. This
   is the only choice that shows "Let other devices connect" and the port.

Choices 2 and 3 can be combined: a group with a server still lets two devices on the same network sync directly.

After choosing, the first start asks for this device's name, filled in from the host name, such as "odin" or
"pinephone". The other devices list it by that name.

## Signing in to a server

1. The app lists X-App servers it finds on the local network (`sync_peer_discovery`, mDNS), with **Enter address
   manually** below them.
2. The server's own sign-in page opens, in the browser on the desktop or in an in-app browser on a phone. That way
   two-factor sign-in and the server's own rules apply, and this device never sees the password. As a fallback, the
   user can type a name and password into the app.
3. The server gives this device a token of its own, as `connections` does today, and adds the device to the sync group
   at the same time. Signing in is the pairing: there is no second step.
4. Whatever this device already holds merges with the server's copy, the newest write winning. The first sign-in says
   so in one line ("Your tasks on this device will be merged with the server's"), as Obsidian does.

Signing out stops syncing and gives the token back to the server. The data stays on the device.

## Linking a device

This replaces copying an `x-sync:` string from one device to another.

1. On the new device, **Link to your other devices** shows a short code (eight characters, in two groups of four) and a
   QR code holding the same offer.
2. On any device already in the group, **Link a device** opens a field for the code and, on a phone, the camera to scan
   the QR code. The user approves the new device by its name and fingerprint.
3. With a server in the group, the code is registered with the server, so the two devices never need to reach each
   other directly. The server introduces the new device to the rest of the group.
4. With no server, the new device announces itself over mDNS on the local network, and the approving device finds it
   there.
5. The code works once and for a few minutes only.
6. Eight characters are too few to serve as a key on their own: someone who records the exchange could try every
   code offline. So the code is used in a password-authenticated key exchange (PAKE, such as CPace on
   `@noble/curves`), where each wrong guess costs a live attempt, and a device stops after a few. Both screens then
   show the same short fingerprint of the agreed keys, which the user confirms, as Signal and Matrix do. With a
   server in the group, the server's TLS and the signed-in token protect the exchange as well.

## Work only one machine can do

Running a backup, a build, an agent or a command on a host, and an X-Stream download, used to be a call from the window
to the daemon that does the work. Now:

- The request is a row in a synced table: what to do, which device should do it, who asked, and its state (`waiting`,
  `running`, `done` or `failed`, with the result).
- The asking device signs the request with its own key. The daemon named in the row checks that signature against the
  group's device list before it does anything, so a row that arrived through other devices cannot be forged on the way.
- The daemon named in the row picks it up when the row reaches it, does the work, and writes the state back. Every other
  copy sees the progress as it syncs. A request for a device that is offline waits and runs when that device is next
  reached, and the page says so ("Queued, runs when glass-xe is back").
- What a machine reports about itself, such as its NixOS generation, its last backup or its disk use, is written by that
  machine alone, in rows keyed by its device id, so two machines never write the same value. Pages show the machine as
  a column or a filter, not as a server to connect to.
- This is a feature of X-App (a `requests` table and a runner an app registers handlers on), so every app does it the
  same way.

## Live output and big files

Synced rows stay small: summaries, lists, states and results.

- Output that changes many times a second, such as a build's log, a terminal, `journalctl -f` or per-second metrics, is
  never synced. When a page shows it live, its own daemon opens a stream to the daemon on the machine doing the work,
  over the same sealed peer connection sync uses, and passes it to the page. When that machine cannot be reached, the
  page shows the last synced state and when the machine was last seen.
- Periodic summaries of that output, such as hourly metrics or a build's last lines, are synced rows.
- Big payloads, such as Nix closures or backup chunks, travel between the two machines directly and never through sync.

## The Sync section

One section in Settings, named Sync, replaces Connections and Sync:

- **Status**: synced, syncing, offline or failed, and how many changes are waiting.
- **Devices**: this device first, then the server, then the other devices, each with when it was last reached and how
  (on the local network or through the server), Sync now, and Remove. This is laid out like Signal's Linked devices and
  Tailscale's list of machines.
- **Server**: "Signed in to stream.example.org as alice" with Sign out, or Sign in to a server.
- **Link a device**: the button from the previous section.
- **Advanced**, folded: "Sync with your devices, no server", "Let other devices connect", the port, and trusted
  certificates.

`SyncButton` stays in the sidebar's foot.

## Thin clients

A device too small to keep a copy, such as Glass XE or a watch, is the one exception. The first start has a
thin-client mode under Advanced: you choose a host once, the choice is pinned, and the app opens straight onto that
host's copy from then on. It keeps no data of its own and never shows a list of daemons. Of `connections` and
`daemon_link`, only this much remains.

## Users and shared spaces

On a server with several users, each user's devices are a sync group of their own. Signing in as a user links the
device to that user's group. Synced rows carry their owner, a user or a shared space with a list of members, and
`sync_peer` sends a device only its user's rows and the rows of spaces that user belongs to. This is built when a
multi-user app needs it first.

## Moving existing installs

- Each remote daemon in a device's `connections` list becomes the server this device signs in to, keeping its token. If
  there was more than one, the one in use is kept and the others are listed once, to add again by hand.
- Devices already paired stay paired; only the way to add new ones changes.
- An app that was a portal starts with an empty copy, which fills on its first sync.

## Open questions

- **Data that is too big for a phone.** X-Backups' history, X-Nix's build logs and X-Stream's library might need sync to
  leave out some tables or older rows on a phone, which the sync engine cannot do today.
- **Secrets.** X-Control's and X-Nix's host keys and tokens live with their daemon today. Do they sync, or are they kept
  on their own device and left out of sync?
- **Who vouches for a device.** Today the group's device list travels with sync, and any linked device can approve a
  new one. Alternatively, a key per user could sign each device's key, so that any two devices of the same user trust
  each other with no list, and removing one device revokes just its signature.
- **The Application Standard** describes the connection manager and portal apps
  (`src/content/docs/standards/application.mdx`). It needs the same change before apps follow this design.

## Building it

Each phase is its own X-App release, so apps can move one step at a time. Phases 1 to 3 add to what exists and
break nothing. Phase 4 removes Connections and portals, and is the breaking release.

1. **Signing in to a server links the device.** The server gets a route behind its sign-in, `sync/link`. A device
   that signed in with its own device token sends its sync identity (device id, public key, name), and the server adds
   the device as a peer and answers with its own identity and `sync_address`. On the device, `sign_in_to_server`
   (address, name, password) joins the device methods, and the server is kept as a peer marked as a server. Servers
   announce themselves over mDNS like desktops do. Sign-in through the server's page in a browser comes later in this
   phase, once the name and password route works.
2. **Linking a device with a short code.** This replaces `create_pairing_code` and `pair_device` with
   `start_linking` on the new device (it shows the code and the QR code) and `approve_link` on a device already
   linked. The exchange goes through the server when the group has one, or over mDNS when it has none. It starts with
   a spike to choose the PAKE library and to check how it behaves in a phone's WebView.
3. **One Sync section and the first start.** `SyncSettings` takes on the layout described above (status, devices,
   server, Link a device, and Advanced folded). The first start asks where the data lives and the device's name.
   Connections leaves the Settings page, though the code stays until phase 4.
4. **No remote control.** `daemon_router` sends every call to the local daemon. `connections`, the remote side of
   `daemon_link`, `desktop: "portal"`, `phone: "portal"` and `offers_local` go away. A device's saved remote daemon
   becomes its server sign-in. The thin client (b11) keeps a pinned host and a small slice of `daemon_link`, offered
   only on the first start under Advanced.
5. **Requests and live output.** An X-App `requests` feature: a synced table, requests signed with the asking
   device's key and checked against the group, a runner an app registers handlers on, and a `stream` call over the
   peer connection for live output.
6. **Moving the portal apps.** X-Backups, X-Nix, X-Monitor, and the X-Dev, X-Chat and X-Control phone apps keep
   their own copies, and their actions become requests. This needs an answer first to the open question of data too
   big for a phone.
7. **Users and shared spaces**, when a multi-user app needs them first.
