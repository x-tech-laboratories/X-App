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
  `desktop: "portal"`, `phone: "portal"` and `offers_local: false` go away.

## Where the data lives

The first start, and the Sync section, offer three choices:

1. **This device only.** Nothing syncs. This is the default, so an app works the moment it opens.
2. **Sync with your server.** You choose a server, and every device that signs in to it syncs through it.
3. **Sync with your devices, no server** (under Advanced). Devices reach each other directly on the local network. This
   is the only choice that shows "Let other devices connect" and the port.

Choices 2 and 3 can be combined: a group with a server still lets two devices on the same network sync directly.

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
4. With no server, the new device announces the code over mDNS on the local network, and the approving device finds it
   there. The code is the shared secret that lets the two devices check each other's keys before they trade them, so
   someone else on the network cannot take its place.
5. The code works once and for a few minutes only.

## Work only one machine can do

Running a backup, a build, an agent or a command on a host, and an X-Stream download, used to be a call from the window
to the daemon that does the work. Now:

- The request is a row in a synced table: what to do, which device should do it, who asked, and its state (`waiting`,
  `running`, `done` or `failed`, with the result).
- The daemon named in the row picks it up when the row reaches it, does the work, and writes the state back. Every other
  copy sees the progress as it syncs.
- This is a feature of X-App (a `requests` table and a runner an app registers handlers on), so every app does it the
  same way.

## The Sync section

One section in Settings, named Sync, replaces Connections and Sync:

- **Status**: synced, syncing, offline or failed, and how many changes are waiting.
- **Devices**: this device first, then the server, then the other devices, each with when it was last reached and
  Remove.
- **Server**: "Signed in to stream.example.org as alice" with Sign out, or Sign in to a server.
- **Link a device**: the button from the previous section.
- **Advanced**, folded: "Sync with your devices, no server", "Let other devices connect", the port, and trusted
  certificates.

`SyncButton` stays in the sidebar's foot.

## Moving existing installs

- Each remote daemon in a device's `connections` list becomes the server this device signs in to, keeping its token. If
  there was more than one, the one in use is kept and the others are listed once, to add again by hand.
- Devices already paired stay paired; only the way to add new ones changes.
- An app that was a portal starts with an empty copy, which fills on its first sync.

## Open questions

- **Live output.** Logs, terminal output and progress that change many times a second are too much to sync as rows.
  These might stream straight from the device doing the work while it can be reached, with only the final state synced.
- **Data that is too big for a phone.** X-Backups' history, X-Nix's build logs and X-Stream's library might need sync to
  leave out some tables or older rows on a phone, which the sync engine cannot do today.
- **Secrets.** X-Control's and X-Nix's host keys and tokens live with their daemon today. Do they sync, or are they kept
  on their own device and left out of sync?
- **The Application Standard** describes the connection manager and portal apps
  (`src/content/docs/standards/application.mdx`). It needs the same change before apps follow this design.
