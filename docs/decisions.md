# Decisions

What has been decided about X-App, why, and what was ruled out. A decision changes only by a new entry that says what
replaced it and why.

## Every device keeps its own copy; there is no remote control of another daemon

Decided 2026-12-13 (the user's choice). Replaces the Connections section (`connections`, `daemon_link`,
`daemon_router`, `ConnectionSettings`), where a window could switch to another host's daemon and show that daemon's
data, keeping none of its own.

Every app on every device keeps its own database and syncs it with the others. A server is one more copy that syncs, not
a place a window looks into. Work a daemon does, such as an X-Stream download, is asked for through synced data and
carried out by the daemon that owns it. See [Connecting devices](connecting.md).

**Why.** Settings showed two unrelated ways to reach a server: Connections, with an address, a user name and a password,
and Sync, with pairing codes and a port. A server could be both a connection and a sync peer at the same time. No
mainstream app works this way. Actual, Obsidian Sync, Joplin and Bitwarden all keep a local copy and sync it with the
server they sign in to. Remote control of a daemon, as in Deluge's thin-client mode, is a niche mode that Deluge itself
hides behind its "Classic mode" setting.

**Ruled out.** Keeping remote control as an advanced mode that is off by default. Keeping it only for portal apps: see
the next entry.

## Portal apps keep local copies too

Decided 2026-12-13 (the user's choice). Replaces `desktop: "portal"`, `phone: "portal"` and
`create_connections({ offers_local: false })`.

X-Backups, X-Nix, and the X-Dev, X-Chat and X-Control phone apps keep their own synced copy like every other app. Work
that only one machine can do, such as running a backup, a build, an agent or a command on a host, becomes a request in
the synced data. The daemon on that machine carries it out and writes back what happened.

**Why.** It gives every app one model: the same sign-in, the same Sync section, the same offline behaviour.

**Ruled out.** Portal apps that only sign in to one server, the way the Home Assistant and Bitwarden apps do. Leaving
portal apps as they are and deciding app by app later.

## Devices link with a short code shown on the new device; serverless sync stays

Decided 2026-12-13 (the user's choice). Replaces pasting a long `x-sync:` pairing code from one device into another.

To add a device, the new device shows a short code and a QR code, and a device that is already linked approves it. This
is how Jellyfin Quick Connect and Signal's Link device work. Where a server is in the group, the server introduces the
new device to the rest. Syncing between devices with no server stays, as a choice under Advanced, together with the
port and "Let other devices connect" settings.

**Why.** Copying a long string between devices is the step that makes pairing feel like setting up Syncthing. A short
code or a QR scan, approved on a device you already trust, is what people know from other apps. Keeping serverless sync
keeps offline sync between devices for people with no server.

**Ruled out.** Dropping serverless sync, so that a server is the only hub. Keeping serverless sync with its current
pairing unchanged.
