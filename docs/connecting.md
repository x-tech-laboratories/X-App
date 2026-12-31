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
  were portals (X-Backups, X-Nix, and the X-Dev, X-Chat, X-Control and X-Music phone apps).
- Each copy is a peer in the sync engine as it is today (`sync_engine`, `sync_peer`). The newest write of each value
  wins, and nothing asks which copy to keep.
- A server is a peer that is always on and reachable. Its extra role is that devices find each other through it, and it
  introduces each new device to the rest of the mesh.
- No window ever shows another device's database. `connections`, `daemon_link`, `daemon_router`, `ConnectionSettings`,
  `desktop: "portal"`, `phone: "portal"` and `offers_local: false` go away, with no exception: an app either runs on
  the device with its own daemon, or is used as the server's page in a browser.

## Where the data lives

The first start, and the Sync section, offer three choices:

1. **This device only.** Nothing syncs. This is the default, so an app works the moment it opens.
2. **Sync with your server.** You choose a server, and every device that signs in to it syncs through it.
3. **Sync with your devices, no server** (under Advanced). Devices reach each other directly on the local network. This
   Desktops let other devices connect from the start, since the mesh needs members that answer; "Let other devices
   connect" and the port sit under Advanced for turning it off or moving it.

Choices 2 and 3 can be combined: a mesh with a server still lets two devices on the same network sync directly.

After choosing, the first start asks for this device's name, filled in from the host name, such as "odin" or
"pinephone". The other devices list it by that name.

## Signing in to a server

1. The app lists X-App servers it finds on the local network (`sync_peer_discovery`, mDNS), with **Enter address
   manually** below them.
2. The server's own sign-in page opens, in the browser on the desktop or in an in-app browser on a phone. That way
   two-factor sign-in and the server's own rules apply, and this device never sees the password. As a fallback, the
   owner can type the password into the app. A server has one owner and no user names (see
   [One owner per install](decisions.md#one-owner-per-install-no-users)).
3. The server gives this device a token of its own, as `connections` does today, and adds the device to the mesh
   at the same time. Signing in is the pairing: there is no second step.
4. Whatever this device already holds merges with the server's copy, the newest write winning. The first sign-in says
   so in one line ("Your tasks on this device will be merged with the server's"), as Obsidian does.

Signing out stops syncing and gives the token back to the server. The data stays on the device.

## Linking a device

This replaces copying an `x-sync:` string from one device to another. It works like verifying a new session in
Element (Matrix): the two devices reach each other through the mesh, both show the same short code, and once both press Accept the
new device is in.

1. **A mesh, not a hub.** Every device answers the others, phones included: a phone opens a port on the local network
   while the app is open, and keeps it while its foreground service runs. So the new device can send its request to any
   linked device it can reach, and that device passes it on to the rest. The server, when there is one, is just one
   more member that is always on and reachable from outside the home network. The new device finds members on the
   network by mDNS (a phone through a Capacitor mDNS plugin), or the user types the other device's IP address or name
   once, or a phone scans the code a computer shows (see [Addresses on screen](#addresses-on-screen)).
   It is enough that one connection works, in either direction: the new device reaching any member, or any member
   reaching the new device. Whichever side connects, the request then travels the mesh to every other member.
2. **The request.** On the new device, **Link a device** sends a linked device it reached a link request: its name, its
   device key, a fresh one-time key, and a hash committing to that one-time key. That device keeps it for ten minutes and passes it on to the mesh.
   **Either device can start.** On a device already in a mesh, Link a device invites the device picked instead (`invite`):
   it sends that device who it is and where to reach it, and shows "Waiting for Pixel to answer" with Cancel. The device
   invited shows "Desktop asks you to link with it" with Link and Ignore. The invite grants nothing: Link sends the
   ordinary link request back to the device that invited it, and everything below follows as if the new device had
   started. A device in a mesh of its own refuses an invite, and the device inviting says to remove its devices on it
   first; two meshes that both have devices never merge. An invite runs out after ten minutes like a request, and a
   device takes one invite at a time from the same device, refusing another within a minute.
   A phone announces nothing, so a daemon lists it among the devices found once the phone has connected to it, at its
   relayed address through that daemon, until the connection closes; a desktop can then invite a phone too.
3. **The prompt.** Every linked device that is open hears of the request through the waiting calls it already holds to
   other members, and shows "Pixel wants to link" in its Sync section. Anyone can start from either side.
4. **The codes.** When a linked device opens the prompt, it sends its own one-time key; the new device then reveals the
   one its hash committed to. Each side derives the same short code from the shared secret of the two one-time keys and
   both device keys: seven emoji, or three groups of four digits for those who prefer numbers. Both screens show it.
5. **Accept.** The user checks the codes match and presses Accept on both devices. Each device sends the other a
   confirmation keyed by the shared secret. Once each has the other's, the linked device adds the new one to the mesh,
   which travels on to every other device, and sends it the mesh's device list. Nothing else is asked.
   What the new device may then do on each device is that device's own choice: see [Permissions](permissions.md).
6. **No match, or Cancel** on either side ends it, and the new device must start again. A request runs out after ten
   minutes, each device keeps a few at a time, and refuses a device that keeps asking.

The commitment matters: any device passing messages on sees every one, but since the new device committed to its one-time
key before it saw the other's, nothing in between can try keys until the codes happen to match. Its one chance of
faking a match is about one in a trillion. Two phones link directly when they share a network.

Signing in to a server (above) stays as the way to join a mesh whose devices are all out of reach, or with no other
device at hand.

## How daemons reach each other

Sync between daemons runs on js-libp2p (`peer_node`, `peer_wire`); see the decision
[Daemons sync over js-libp2p; https is for web UIs](decisions.md#daemons-sync-over-js-libp2p-https-is-for-web-uis).

- **Identity.** Each daemon's libp2p peer ID comes from a key made once and kept beside its data (`sync-peer-key`). A
  device's addresses are multiaddrs ending in that ID, such as `/ip4/192.168.1.5/tcp/3920/p2p/12D3KooW…`, and travel
  with the mesh's device list. They stay inside: the page shows an IP address or name and a port (see
  [Addresses on screen](#addresses-on-screen)).
- **Transports.** A desktop or server daemon listens on TCP for other daemons and on WebRTC-Direct (UDP, same port) for
  phones. A phone's page only dials out, over WebRTC-Direct; the daemon's certificate hash is part of its address, so
  the page needs no certificate trusted. WebRTC-Direct needs node-datachannel's native addon; on a computer where that
  does not load, such as 32-bit ARM Linux, which has no build of it, the daemon says so in its log and other devices
  connect to it over TCP only. A phone's page cannot, so the two share changes through another daemon.
- **Finding each other.** By mDNS on the local network (libp2p's, on the service tag `_<app>._udp`), so a device that moved is
  reached again with no one typing an address. A phone, whose page cannot send mDNS, finds daemons through Android's
  NsdManager, on the `_<app>-sync._udp` service each daemon also announces with its WebRTC-Direct address. Every address a
  device has is tried in turn. A desktop or phone app turns this off with
  [a switch](#find-devices-on-this-network). A server whose config sets `announce_on_network: false` does none of this
  and opens no router port: it is reached at its address or through a code for a phone (see
  [A server that stays quiet on the network](guides/the-server.md#a-server-that-stays-quiet-on-the-network)).
- **Addresses you give a device.** As in Syncthing, Edit… in a device's ⋯ menu takes a list of addresses tried in order
  from the top (an IP address, IP:port, a name or a name and port; without a port the app's sync port is used, and the
  device's peer ID is added once it is known), and "Also find it automatically", on by default, tries the found and announced
  addresses after them. The list is this device's own preference and never travels to the mesh. The device's row says
  which address reached it ("192.168.1.10 · 1st address", "found automatically") or that none of its addresses answered.
- **Hard networks.** Any daemon that can be reached relays for devices that cannot (Circuit Relay v2), such as a phone,
  which keeps a reservation on a linked always-on daemon. A relayed connection is upgraded to a direct one where a hole
  can be punched (DCUtR), and UPnP opens a router port where the router allows it. Every stream is Noise-encrypted end to
  end and every call inside is sealed with the device keys, so a relay reads nothing.
- **Port.** Each app's sync port is from 10000 to 32767 (`sync_port_range`), changed in Settings; the computer's
  firewall must let TCP and UDP in on it. A port the system sets wins: `<PREFIX>_PEER_PORT`, or `sync_port` in a
  headless daemon's config, is the one the node listens on, a port saved in Settings is ignored, and Settings shows it
  without letting it change (`PeerListening.port_fixed`), so the port a firewall opened and the one the app uses can't
  drift apart. On NixOS both sides come from the module: `services.<app>.syncPort` for the headless daemon (one more
  peer, as a Syncthing install on a home server is) and `programs.<app>.syncPort` for the desktop app, whose package is
  wrapped to set `<PREFIX>_PEER_PORT`; each `openFirewall` opens its port on TCP and UDP, the desktop's mDNS too.
  A change to the port, to "Let other devices connect" or to
  [Find devices on this network](#find-devices-on-this-network) starts the desktop daemon again (for the first two
  `set_peer_listening` answers `restarting`, and Settings reads the setting again once it is back), since
  node-datachannel keeps a WebRTC-Direct UDP socket bound
  until its process ends; a starting daemon waits up to 5 seconds for a port the one it replaces still holds, and the
  programs it starts, such as `notify-send --wait`, get none of its descriptors. A headless daemon applies the change
  in place, so its old UDP port stays bound until it restarts. A node started again in the same process on a port that
  process still holds fails at once rather than waiting, and the daemon logs that it is not listening and why.
- **Protocol.** The same sealed calls as before (`GET sync/peer/hello`, `POST sync/peer`), each a stream on
  `/x-app/<app>/sync/1.0.0` carrying a length-prefixed head and body each way. The version in that name is the wire
  version: libp2p agrees on it per stream, so a release that changes the wire adds `2.0.0` beside `1.0.0` rather than
  replacing it (see [The sync contract](#the-sync-contract)).
- **Web UIs are separate.** How a UI reaches its daemon (Electron's preload, the phone's bridge, or https to a headless
  daemon's web UI) has nothing to do with this; the two share no ports or credentials. That side lives in Daemon
  settings: which daemon a window talks to, and "Let other web UIs reach this daemon", always https, with the daemon's
  own certificate trusted on first use by its fingerprint.

### Find devices on this network

A desktop or phone app has this switch in Settings, under Sync, Advanced. It is on unless turned off. The choice belongs
to the one device: it is kept over restarts and never synced. Off, the app:

- announces nothing on the local network and answers nothing there;
- looks for no devices or servers, so none are offered;
- looks for no router, so UPnP opens no port;
- on a phone, lets go of the multicast lock.

It still reaches linked devices at the addresses known or through a relay. What a person does instead:

- **Link from a computer**: enter the other device's IP address or name, or let a phone scan this computer's code.
- **Link from a phone**: with [a daemon of its own](guides/the-phone.md#the-apps-own-daemon), enter the other device's
  IP address or name; without one, scan the code a computer or server shows, so two such phones are linked through a
  computer or a server.
- **When a linked device's address changes**: enter the new one under Edit… in its row.
- **Reach a computer away from home**: forward its sync port on the router by hand, TCP and UDP, or use a server with a
  `sync_address`.

A server has no switch: [its config decides](guides/the-server.md#a-server-that-stays-quiet-on-the-network). An app's
own services are not covered.

## Addresses on screen

Decided 2026-12-15 (see [Addresses are plain](decisions.md#addresses-are-plain-an-ip-or-name-and-a-port-multiaddrs-stay-inside)).
An address the user reads or types is an IP address or a name and, at most, a port: `192.168.1.5`,
`host.example.org:23928`, `[fd00::5]:23928`. Multiaddrs and libp2p peer IDs never reach the screen.

- **Typing one.** Link a device's "Enter an address instead" takes an IP address or a name, with an optional `:port`;
  without one the app's sync port is used. A desktop dials `/ip4/<ip>/tcp/<port>` or `/dns/<name>/tcp/<port>` with no
  `/p2p/` part, and Noise tells it the other node's peer ID during the handshake, so the address is kept whole from then
  on. Every call is sealed with the device keys besides, so whatever else answers there is refused. A Device ID of a
  device found on the network, or a multiaddr pasted whole, still works, but nothing suggests either. A mistake is said
  under the field in plain words ("192.168.1.300 isn't an IP address: each of its four numbers goes up to 255."), and
  so is an address where nothing answered ("Nothing answered at 192.168.1.5:23928. Check that the app is open on that
  device, and that its firewall lets in TCP port 23928.").
- **Showing them.** Device rows, devices found, a device's address list and every error show `IP:port`; an error
  from the node has its multiaddrs put that way (`plain_words`). Advanced shows the Device ID and this device's own
  addresses, one `IP:port` line each with Copy. The libp2p peer ID ("network ID") is not shown.
- **A phone.** A phone's page can only dial WebRTC-Direct, which needs the daemon's certificate hash, so a bare IP
  address is not enough. For a typed IP address it uses a device found on the network at that IP, whose hash it knows,
  and otherwise says: "A phone can't reach a computer by its address alone. On that computer, open Link a device and
  scan its code."
- **The code for a phone.** On a computer or a headless daemon's web UI, Link a device has **Show a code for a
  phone**. It draws a QR code (`QrCode`, the `qrcode` package as SVG) of `x-<app>://link?a=<multiaddrs>`, the
  computer's WebRTC-Direct addresses, IPv4 first and at most four, URL-encoded and parted by commas. The phone's own
  camera opens the app on that link (`x-app-android` gives the main activity an intent filter for the app's scheme,
  and the page follows Capacitor's `appUrlOpen` and launch URL), which asks to link at each address in turn, or invites
  the computer from a mesh, and opens Settings, where both devices then show the codes to compare. The link carries
  addresses only; it grants nothing, since linking still needs the codes to match on both.

## Work only one machine can do

Running a backup, a build, an agent or a command on a host, and an X-Stream download, used to be a call from the window
to the daemon that does the work. Now:

- The request is a row in a synced table: what to do, which device should do it, who asked, and its state (`waiting`,
  `running`, `done` or `failed`, with the result).
- The asking device seals the request to the device asked with its own key, the box every peer call uses. The daemon
  named in the row opens it with the asker's key from the device list before it does anything, so a row that arrived
  through other devices can be neither read nor forged on the way (see [Permissions](permissions.md), Commands).
- The daemon named in the row picks it up when the row reaches it, does the work, and writes the state back. Every other
  copy sees the progress as it syncs. A request for a device that is offline waits and runs when that device is next
  reached, and the page says so ("Queued, runs when glass-xe is back").
- What a machine reports about itself, such as its NixOS generation, its last backup or its disk use, is written by that
  machine alone, in rows keyed by its device id, so two machines never write the same value. Pages show the machine as
  a column or a filter, not as a server to connect to.
- This is a feature of X-App (a `command_requests` table and a runner an app registers handlers on), so every app does it the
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
- **Server**: "Signed in to stream.example.org" with Sign out, or Sign in to a server.
- **Link a device**: the button from the previous section.
- **Advanced**, folded: "Sync with your devices, no server", "Let other devices connect",
  ["Find devices on this network"](#find-devices-on-this-network), the port, trusted
  certificates, the Device ID, and this device's addresses as `IP:port` with Copy.

`SyncButton` stays in the sidebar's foot.

## Users and shared spaces

There are none. Every install belongs to one person, and every device that signs in to its server joins the owner's one
mesh; synced rows carry no owner. Someone else runs their own install. See
[One owner per install](decisions.md#one-owner-per-install-no-users).

## The sync contract

Sync lives in X-App. An app declares what it keeps and where its port is, and gets everything else (the engine, the
libp2p node, linking, discovery, the Sync section and Daemon settings) from X-App. This contract keeps an X-App upgrade
to a version bump and a rebuild for every app, and keeps devices on different releases syncing. See the decision
[Apps and X-App keep one sync contract](decisions.md#apps-and-x-app-keep-one-sync-contract).

**What an app declares.** This is the whole of an app's sync surface:

| Field | What it says |
| --- | --- |
| `ports.peer` | The app's sync port, from 10000 to 32767, fixed per app and listed in [decisions.md](decisions.md) |
| `features[].tables` and `migrations` | The synced tables and how they got their shape; a released migration step is never edited |
| `synced_files` | Files that travel with sync: their folder and which ones the data still refers to |
| `sync: false` | No sync at all, for an app whose one server holds the only copy |
| `data_name` | The data in plain words, such as "budgets", for the Sync section |
| `sync_port` in `nix/app.nix` | The NixOS module's default `syncPort`, the same number as `ports.peer` |

**What X-App promises.**

- **The fields keep their meaning.** Changing one is deprecated for at least one release first (the old form still
  accepted, with a warning) and never shipped together with unrelated breaking changes.
- **A sync change that needs nothing from the app is a patch release,** so updating the dependency and rebuilding is
  the whole upgrade.
- **Old and new devices keep syncing.** The wire version is in the stream's protocol name
  (`/x-app/<app>/sync/<version>`). A release that changes the wire answers and dials the previous version as well,
  newest first, until the next breaking release, so devices can be updated one at a time. The move from https to
  libp2p could not do this; every wire change after it does.
- **Schema gating stays.** A device on an older migration step is refused with a message saying to update it, never
  merged wrongly.
- **X-App's own dependency problems are fixed in X-App,** as the duplicate `@peculiar/x509` was, never by each app.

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
- **The Application Standard** describes the connection manager and portal apps
  (`src/content/docs/standards/application.mdx`). It needs the same change before apps follow this design.

## Building it

Each phase is its own X-App release, so apps can move one step at a time. Phases 1 to 3 add to what exists and
break nothing. Phase 4 removes Connections and portals, and is the breaking release.

1. **Signing in to a server links the device.** The server gets a route behind its sign-in, `sync/link`. A device
   that signed in with its own device token sends its sync identity (device id, public key, name), and the server adds
   the device as a peer and answers with its own identity and `sync_address`. On the device, `sign_in_to_server`
   (address, password) joins the device methods, and the server is kept as a peer marked as a server. Servers
   announce themselves over mDNS like desktops do. Sign-in through the server's page in a browser comes later in this
   phase, once the password route works.
2. **Linking a device with matching codes.** This replaces `create_pairing_code` and `pair_device` with
   `start_linking(address)` on the new device and `list_link_requests`, `answer_link` and `accept_link` on a linked one,
   with `sync/link` calls on every device and a peer call that passes waiting requests on through the mesh. A phone
   answers other devices from the app and its foreground service, and finds them through a Capacitor mDNS plugin.
3. **One Sync section and the first start.** `SyncSettings` takes on the layout described above (status, devices,
   server, Link a device, and Advanced folded). The first start asks where the data lives and the device's name.
   Connections leaves the Settings page, though the code stays until phase 4.
4. **No remote control.** This waits until every app has moved to libp2p sync and no app still needs Connections
   to reach another daemon's data; until then Connections stays, folded under Daemon settings.
   `daemon_router` sends every call to the local daemon. `connections`, the remote side of
   `daemon_link`, `desktop: "portal"`, `phone: "portal"` and `offers_local` go away. A device's saved remote daemon
   becomes its server sign-in.
5. **Requests and live output.** An X-App `requests` feature: a synced table, requests signed with the asking
   device's key and checked against the mesh, a runner an app registers handlers on, and a `stream` call over the
   peer connection for live output.
6. **Moving the portal apps.** X-Backups, X-Nix, X-Monitor, and the X-Dev, X-Chat, X-Control and X-Music phone apps keep
   their own copies, and their actions become requests. This needs an answer first to the open question of data too
   big for a phone.
7. **One owner per server.** The users table, user names at sign-in and roles leave X-App; X-Backups, X-Monitor and
   X-Nix drop their roles and grants. Tokens for devices, agents and MCP callers stay.
