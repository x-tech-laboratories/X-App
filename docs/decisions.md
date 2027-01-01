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

## No thin clients: small devices run the daemon too

Decided 2026-12-22 (the user's choice). This withdraws the exception decided on 2026-12-13, which gave a device too
small for a copy, such as Glass XE or a watch, a thin-client mode pinned to one host.

There is no thin client and no portal. An app either runs on the device with its own daemon and its own copy, or is
used as the server's page in a browser. So
[Every device keeps its own copy](#every-device-keeps-its-own-copy-there-is-no-remote-control-of-another-daemon) has no
exception.

**Why.** Glass XE is meant to run the full daemon; that is half the reason X-DE is being built.

**Ruled out.** The thin-client mode for small devices. Keeping portals as a lasting mode on phones and desktops.

## Each user's devices form their own sync group

Decided 2026-12-13 (the user's choice).

A server with several users keeps a sync group per user. A device linked by signing in as a user syncs only that
user's rows. Data that two or more people share lives in a shared space, with a list of members, and only the members'
devices sync it. Synced rows carry their owner, a user or a space, and `sync_peer` sends a device only the rows of its
user and that user's spaces. This is built when a multi-user app first needs it, such as X-Chat or a household
X-Budget.

**Why.** With one group per app, a household server would hand every user's rows to every linked device.

**Ruled out.** A server whose sync copy belongs to one person only. Leaving the question undecided.

## One owner per install; no users

Decided 2026-12-14 (the user's choice). Replaces "Each user's devices form their own sync group" (2026-12-13) and the
server's accounts and roles: the users table, a user name at sign-in, roles such as X-Backups' viewer, operator and
admin, and per-job grants.

Every install of an X-app belongs to one person. A server has one owner and one password, and every device that signs
in to it is that owner's device, in one sync group. Synced rows carry no owner, and nothing is shared between people
through an app's own server. Someone else who wants an X-app runs their own install. Tokens for programs stay: a device's
own token, an agent's token, a read-only token and MCP callers each limit what a program may do, not who is using it.

**Why.** Every X-app is a personal tool, and every device keeps its own copy. Per-user sync groups would put an owner on
every synced row, filter sync by it and keep member lists for shared spaces, and were never built. The app named as
needing them, X-Chat, is a Matrix client whose homeserver already deals with other people. Nobody but the owner signs
in to X-Backups, X-Monitor or X-Nix, so their roles protect nothing.

**Ruled out.** Keeping roles as an option for X-Backups, X-Monitor and X-Nix. Keeping accounts and roles, with per-user
sync groups built when an app first needs them.

## Linking a device works like verifying a session in Element

Decided 2026-12-13 (the user's choice). Replaces typing a short code shown on the new device, which the entry
[Devices link with a short code shown on the new device](#devices-link-with-a-short-code-shown-on-the-new-device-serverless-sync-stays)
set out. Serverless sync stays.

The new device sends a link request to a relay both devices reach: the server, or a desktop that lets other devices
connect. Every linked device shows the request. Both devices then show the same short code, derived from both devices'
keys. The user checks the codes match and presses Accept on both, and the device is linked with nothing more asked. See
[Connecting devices](connecting.md#linking-a-device).

**Why.** A phone cannot accept connections or look for devices on the network. So a code shown on a new phone had no way
to reach the device approving it. Matrix solves the same problem with a relay (the homeserver) and codes to compare. That
also leaves the user nothing to type, and a hash commitment keeps the relay from faking a match.

**Ruled out.**
- Typing the code into the approving device, over CPace: the CPace implementation of 6b22d93 is dropped.
- Keeping today's direction, where the reachable device shows a code.
- Code linking through a server only.

## Either device can start a link; an invite grants nothing

Decided 2026-12-14 (the user's choice). Adds to [Linking a device works like verifying a session in Element](#linking-a-device-works-like-verifying-a-session-in-element).

A device already in a group can start linking a device it found outside the group: Link a device sends that device an
invite, which says who is inviting and where to reach it. The invite grants nothing. The device invited shows it with
Link and Ignore, and Link sends the ordinary link request back, so both still show the same code and the user still
accepts on both. A device in a group of its own refuses an invite: two groups that both have devices do not merge, and
one side removes its devices first. Invites run out after ten minutes, and a device takes one at a time from the same
device, refusing another within a minute, so no device can fill another's settings with them. See
[Connecting devices](connecting.md#linking-a-device).

**Why.** Only the new device could start before, so the user had to walk to it even when the device at hand was the one
in the group. With an invite either side starts, and the codes and the commitment stay exactly as they were.

**Ruled out.** Letting the device in the group add the other one directly, which would grant access without the other
side's codes; and merging two groups that both have devices.

## Devices form a mesh, phones included

Decided 2026-12-13 (the user's choice).

Every device answers the others, not only desktops and servers: a phone opens a port on the local network while the app
is open and while its foreground service runs. Any linked device can take a link request and pass it on, two phones link
and sync directly when they share a network, and the server is one more always-on member rather than a hub. Devices find
each other by mDNS, a phone through X-App's own Android plugin on NsdManager, or by a QR code holding the address. Linking needs only
that one device can reach one other, in either direction; the mesh carries the rest.

**Why.** No device should be needed for others to link or sync. A home with only phones, or a laptop and a phone away
from home, should work the same as one with a server.

**Ruled out.** Phones that only reach out, which left phone-to-phone needing a server or a desktop between them.

## Desktops let other devices connect unless turned off

Decided 2026-12-13 (the user's choice).

A desktop daemon opens its sync port before anyone chose: "Let other devices connect" is on by default, and the switch and
the port stay under Advanced for turning it off or moving the port. Every call on that port is sealed between two devices
of the group, and a device not in it can only ask to link, which a user must accept on both screens.

**Why.** The mesh relies on members that answer. With the port closed a phone could neither find the desktop nor reach
it, so linking and syncing without a server would need a setting most people never open.

**Ruled out.** Off until the user turns it on, as before the mesh.

## Daemons sync over js-libp2p; https is for web UIs

Decided 2026-12-14 (the user's choice). Replaces "Every device answers over https, phones included" (2026-12-13), which
read the user's "always use https" more widely than meant, and the https port, self-signed certificate and bonjour
discovery a desktop daemon answered other devices with.

Sync between daemons runs on js-libp2p, as Syncthing's runs on its own stack: every daemon is a libp2p node with a peer
ID from a key made once, connections are encrypted end to end by Noise and multiplexed by yamux, daemons find each other
on the local network by mDNS, any daemon that can be reached relays for those that cannot (Circuit Relay v2), and a
relayed connection is upgraded to a direct one where a hole can be punched (DCUtR); UPnP opens a router port where
allowed. Phones run libp2p in the app's page and reach daemons over WebRTC-Direct, whose address carries the daemon's
certificate hash, since a page can neither listen nor trust a self-signed certificate on a WebSocket. X-App keeps its
own sync protocol and storage on top: the same sealed calls, carried as frames on the app's own libp2p protocol.

https is for web UIs: anything with a web UI is served over https, never plain http, and on Android the app can check a
daemon's certificate and trust it on first connection and sign-in. How a UI reaches its daemon is a separate matter
from how daemons sync, and the two share no addresses, ports or credentials.

**Why.** libp2p already does what Syncthing does for files, for any protocol: device IDs, local and global discovery,
NAT traversal and encrypted relays, in a library that runs in Node and in a browser. Writing NAT traversal and relaying
ourselves would take years to make reliable. Noise authenticates a peer by its ID, so the self-signed certificate
prompts between devices go away.

**Ruled out.** Hyperswarm (no relay for traffic when hole-punching fails, and no browser transport), Iroh (relays are a
separate server rather than any reachable peer), rolling our own transport, and keeping https between devices with
libp2p only for discovery.


## Sync ports sit from 10000 to 32767, and can be changed

Decided 2026-12-14 (the user's choice).

Each app's sync port, which its daemon's libp2p node listens on (TCP for daemons, UDP for phones over WebRTC-Direct),
is picked from 10000 to 32767: the upper half of IANA's registered (user) ports, clear of the well-known ports, of the
dynamic ports from 49152 and of the low registered ports other programs often take, as Syncthing's 22000 is.
`define_app` refuses a `ports.peer` outside that range. The port can be changed: in Settings (Port, under "Let other
devices connect"), or for a whole install by `<PREFIX>_PEER_PORT`, such as from a NixOS module that also opens it in
the firewall. A firewall on the computer must let TCP and UDP in on it, which Settings says next to the port.

The apps move their ports up by 20000, keeping them apart: X-Tasks 23928, X-Chat 23926, X-Control 23933, X-Dev 23934,
X-Backups 27711, X-Nix 27721, X-Budget 27741, X-Movies 27751, X-Stream 27791, X-Books 27811, X-Games 27821,
X-Monitor 28081, X-Fitness 23931, CODEX 27771, X-Music 27801. X-Movies is X-Media-Tracker renamed; X-Books and X-Games split from it.

**Why.** On a phone test the computer's firewall dropped every connection from the phone, and the first port tried
was already held by a running copy of the app. A known range with a stated rule keeps ports apart and easy to open.

## Sync only between devices on the same data layout

Decided 2026-12-14 (the user's choice). Devices sync only when every feature's layout version (its migration count)
matches; any difference stops sync until each device runs the same version, and each keeps its own edits meanwhile.
This is the least chance of data loss and keeps the sync and storage layers simple. Ruled out: letting devices sync
across an added column or table, which would need cells for unknown columns kept and replayed on upgrade, and rules for
which changes are safe, all to maintain in sync.

## One UI design for every app, kept in ui-design.md

Decided 2026-12-13 (the user's choices, made one widget family at a time). Forms and settings are one structure of
setting rows in card sections; numbers carry spelled-out units; tables align quantities right, draw one Actions column
with icon buttons, move rows by a grip and resize everywhere; tags and pictures have their own pickers; badges use one
vocabulary of state words. Each rule and what it replaced is in [UI design](ui-design.md).

**Why.** The apps had grown their own versions of each widget; one version of each, carried by X-App and Halon, makes
them look and behave alike and puts a fix in one place.

## Apps declare their UI as data; X-App draws it

Decided 2026-12-13 (the user's choice). No app builds its UI in JSX in the end: it pieces together X-App components
and data matrices through specs, the way a low-code framework's app is a set of definitions. Forms come first, as a
`FormSpec` drawn by `SpecForm`, with X-Fitness's four edit forms moving onto it; lists, record pages, navigation and
dialogs follow, and the entity layer later generates the specs. See [Apps declare their UI](low-code.md#apps-declare-their-ui-x-app-draws-it).

**Why.** The point of the work is to remove what is app-specific. Moving the look into X-App and Halon left each app
still placing the pieces by hand in JSX; specs move the placing too, so every app's forms and lists are drawn the same
way and a fix lands once.

**Ruled out.** Building the entity layer first: larger and riskier (migrations under sync), with no form moving for many
passes. Keeping app JSX for forms with X-App only supplying the widgets.

## X-App becomes our own low-code framework

X-App grows from a shared base into a low-code framework: an app describes its entities, views and actions, and X-App
generates the data layer and the UI from them, as planned in [low-code](low-code.md). The user's choice, 2026-12-13.

**Why.** The X-apps keep rewriting the same tables, calls, lists, forms, filters and settings pages, each in its own way.
Generating them standardizes the UI and the data storage across apps and puts each fix in one place.

**Ruled out.** Moving the apps onto Appsmith, NocoDB, Frappe or Corteza. They are server-centric, so the apps would lose
local-first data and sync between devices, the desktop and phone apps, host agents, MCP and the media work, and every
app would have to be rewritten in another stack.

## App definitions are code-first metadata

An app's entities, views and actions are plain, serializable data kept in its own repository and released with it. A
visual builder that edits the same definitions may come later. The user's choice, 2026-12-13.

**Why.** Definitions stay in git, reviewed and released through pull requests and Nix. A schema change ships as a
release, so sync between devices works as it does today. Keeping the definitions as data leaves the way open to a
builder.

**Ruled out.** A runtime builder, where apps are defined in the UI and stored as synced data, as in NocoDB or Appsmith,
for now: every schema change would land on every device live, which makes migrations and sync much harder, and the
definitions would leave git. Building both at once was ruled out as twice the work before any app benefits.

## Consolidate and distil every generic feature

Every capability the apps have grown in more than one form, or that another app could use, is consolidated into one
version in the framework: the overlap removed, the best feature and the best design taken from each variant, and every
app's own variant deleted. This is the framework's main aim, and its measure is less code overall. The user's choice,
2026-12-13.

**Why.** The apps have overlapping tables, widgets and helpers, each with features the others lack. Merging them gives
every app the best of each, keeps the code DRY and cuts bloat, where copying each app's feature into X-App as it is
would only move the duplication there.

**How.** [The inventory](low-code-inventory.md) groups the variants by capability and compares them. A capability moves
in its merged form, with tests and a README row, and is done only when no app keeps a variant. X-App's open issues
for shared pieces fold into the inventory.

Where variants do the same job in ways that can live together, the merged version offers both, such as a column
filter with a search box and a list of the column's values, from X-Nix and X-Tasks. Only designs that exclude each other
are chosen between. The user's guidance, 2026-12-13.

Only behaviours an app uses today are carried over, and none is dropped without asking the user first. The user's
choice, 2026-12-13, over a review's proposal to default to one design.

**Ruled out.** Adding each app's feature to X-App beside the others, and keeping per-app variants of a capability the
framework has.

## X-Tasks is the reference look

The framework's views and widgets look and behave as close to X-Tasks as they can, and X-Tasks' list view is the model
for every list. The user's choice, 2026-12-13.

**Why.** X-Tasks' UI is the most intuitive of the apps. Others, such as CODEX's list view, miss padding and scatter their
controls. One reference keeps the generated views consistent and gives every comparison a clear base.

**How.** In a consolidation, X-Tasks' design of a UI piece is the base and other variants' behaviours are added in its
style. The look lives in Halon and X-App. A generated view is compared with X-Tasks in screenshots before it replaces a
hand-written one.

## Number settings use the −/+ stepper

A number setting is drawn with X-App's `NumberField`, with − and + buttons, the arrow keys and a phone's number keys, in
every app, X-Tasks included. The user's choice, 2026-12-13.

**Why.** Seven apps use it already, it works better on a phone, and X-App has it. X-Tasks' small plain number box, the
one place where X-Tasks' look gives way, would have dropped the buttons from the others.

## A table's controls sit in a row above it

Every DataTable draws its controls in a control row above the table: the app's own tools first, such as Clear checked,
then the table's own at the far end (Clear filters, Group, Columns, Add). The icons in the actions column's header are
gone. The user's choice, 2026-12-14.

**Why.** The header icons were hard to find, could not show what is on (a grouped list looked like any other), and on a
phone floated above the first card. Pages also put their own controls above their tables in their own JSX, such as
X-Fitness's Group by category. One row owned by the table, in X-Tasks' style, gives every table the same controls and
gives the apps a place for theirs as data. One placement only, not an option beside the header icons, so there is one
look and one code path.

**Which side.** The left side acts on the data: Add first, then the search box, the app's own actions and Clear
filters. The right side changes how the table shows all of it, without picking out any rows: the app's view controls
(`view_tools`, such as Table or Grid), then Group and Columns. Searching and adding are things the user does to the data;
Table/Grid, Group and Columns only change its representation. The user's rule, 2026-12-14.

**How.** `tools` puts the app's actions in the row and `view_tools` its view controls; `toolbar={false}` leaves the row out for a small table set in a page,
with a comment saying why. A form table's row holds only its Add button. The Actions column keeps each row's own buttons.
Halon draws the row with `.table-bar` and `.table-bar-end`.

**Spacing.** A page's title sits the same gap above the control row as the control row sits above its table: Halon's
`.table-block` holds the row and the table with `--space-6` between them, and a page head keeps `--space-6` above what
follows. The user's choice, 2026-12-14, after the title looked scrunched against the row.

## Grouping by a tree column nests its headings by level

Group by a column whose values sit in a tree, such as categories, gives each level its own heading, indented under its
parent and folding on its own, with each heading counting every row below it; a row in several places shows under each.
Group also offers grouping down to a level, such as the top level only (Protein and None, not Meat). The user's choices,
2026-12-15, after the foods and recipes lost their own category grouping to the table's.

## A record table shows an empty value as a dash, and deletes with the red bin

A record table's empty cell shows "—", and its row's delete button is the red bin, named Delete, as in every menu. Only a
form table keeps the ×, named Remove, because it takes a row out of the list being edited (an ingredient from a recipe)
rather than deleting a record. The user's choices, 2026-12-14, when Exercises moved onto its entity.

**Why.** A blank cell reads as missing or not loaded; a dash reads as empty. One delete look across the apps, matching
the danger Delete in menus; × also reads as close or clear.

## A table's grid is a second view of the same rows

A table given a `grid` shows Table and Grid at the start of its control row's right side. The grid draws each row as a
tile and keeps every control the table has: search, filters, Group (tiles under headings) and Columns (which values a
tile shows), with Sort standing in for the headings. The user's choice, 2026-12-14.

**The tile.** The first shown column is the title; the other shown columns' values run on under it, parted by a bold
dot, over two lines at most. Show labels in the Columns menu names each value by its column ("Equipment Barbell"); the
app sets the default with `grid.labels` and the user's choice is remembered. An app keeps a column off the tiles with
`tile: false`. The user's choice, 2026-12-14, after mockups of badges, facts and one labelled run.

**Why.** Exercises drew its own grid with its own toolbar, so search, filters and grouping vanished in grid mode. One
table with two views keeps the controls the same and leaves the app only data: the picture, the link and the menu.

**Groups as cards.** Grouped tiles sit in one card per group. Grouped by a tree column, each top-level group is a card
that folds, and its deeper levels are folding headings inside it, so tiles keep their width at every depth. The user's
choice, 2026-12-14, over cards nested in cards (each level narrows the tiles) and flat cards titled with full paths.

**Flat cards.** Cards, panels, tiles and tables lie flat, bounded by their hairline border alone; only what floats over
the page (menus, dialogs, toasts) keeps a shadow. The user's choice, 2026-12-14 (Halon 0.50.1): the hairline already
separates them, and dropping the shadow lightens rendering on weak GPUs such as the PinePhone and Glass.

## A record table's words come from its entity's names

An entity has a name on screen and its plural, `label` and `plural_label` ("Grocery item", "Grocery items"), the plural
following the usual English endings unless given. A record table built from the entity words itself from them: caption
"Grocery items", "Add grocery item" on its Add button and dialog, "No grocery items yet" while empty. The user's choice,
2026-12-14.

**Why.** Every page wrote its own words for the same things ("Add to the list", "Grocery list"), which is app-specific
UI the low-code plan removes. One rule gives every app the same wording.

**How.** `entity_records(entity, options)` hands SpecRecords its columns, form, caption, add label and empty text. An
app overrides one with a comment saying why. A changed caption moves the table's remembered layout once, as its layout
is kept under its caption.


## X-Media-Tracker's shared layer moves on the low-code path

Decided 2026-12-14 (the user's choice). Replaces the order in `tracker-plan.md`, which put the layer into X-App as
`tracker/*` modules before X-Media-Tracker split.

X-Media-Tracker splits into X-Movies, X-Books and X-Games first, each keeping its own copy of the tracked-item layer.
The layer then moves into X-App through [the inventory](low-code-inventory.md), part by part, as field types, views and
actions, each pull request moving all three apps. The catalogue clients stay bundled plugins of the one app each
serves; X-App keeps the contract and the machinery around them.

**Why.** The low-code plan, decided the same week, brings capabilities in by kind, from the best variant across all the
apps and without stored data first. `tracker/*` modules would have been shaped around one app family and replaced by
the entity layer. The split needs nothing from X-App, since the three features share no code, so it no longer waits on
the entity layer.

**Ruled out.** Building the `tracker/*` modules as planned. Consolidating first on the low-code path, which would hold
the split back until the entity layer reaches stored tags, images and merging. Catalogue clients as packages of their
own, since each serves only one app.

## An entity generates its Drizzle table

The entity owns the schema in every app: `drizzle_table(entity)` generates the Drizzle table, drizzle-kit writes the
migrations from it, and drizzle-kit generating no change proves the two match. The user's choice, over keeping
hand-written Drizzle tables beside the entity. A new app starts this way, with no SQL of its own.

**Why.** One definition per table, so the form, the table and the schema cannot drift apart.

## A record table's rows open their form in a dialog

Record tables (`SpecRecords`) show rows as read-only text; clicking a row, or Add, opens the entity's form in a dialog,
or the app's own dialog with `dialog`. Rows are not edited in place, except a switch column, which ticks in place. The
user's choice on X-Budget's transactions, over editing every cell in place.

**Why.** A row stays readable and sortable as text, and one form serves adding and editing.

## A page title stands alone

A page's title has no section name under it ("Workouts" under Exercises). The sidebar already says where the page
sits. The user's choice, on X-Fitness.

## Pictures are never circles

Avatars, covers, thumbnails and every other picture are rounded rectangles or squares, never circles. An avatar is a
rounded square, its first letter on a quiet square when it has no picture. Small status dots and colour swatches are not
pictures and stay round. The user's rule, 2026-12-14 (Halon 0.50.3); `picture_column`'s shapes are `avatar` and
`thumbnail`.

## Connections stays until the last app has moved

Connections keeps working, folded under Daemon settings, while the X-apps move to libp2p sync one at a time. Phase 4
removes it in one release once no app needs it. The user's choice, 2026-12-14.

**Why.** Apps such as X-Control, X-Backups and X-Nix reach a server's data through Connections today and keep no copy
of their own. Removing Connections in the libp2p release would stop them working until each gets a local copy and the
requests feature (phases 5 and 6).

## A device's addresses are tried in order, then it is found automatically

Decided 2026-12-14 (the user's choice). As in Syncthing, a device can be given a list of addresses on another device:
IP addresses, names with a port, or libp2p addresses, tried from the top, LAN first and then a VPN, say. Finding it
automatically, by mDNS and the addresses the group passes on, is on by default and tried after the list; turned off,
only the list is tried. The list belongs to the device that keeps it and is never passed on to the group, since another
device may reach the same machine at other addresses.

**Why.** A home server reached over a VPN, or a laptop behind a router mDNS does not cross, cannot be found
automatically; the user knows where it is.

**Ruled out.** Sending the list to the group, and replacing automatic finding instead of adding to it.

## Daemon settings: how a web UI reaches its daemon, https only

Decided 2026-12-14 (the user's choice). Connections and Other devices become Daemon settings, folded at the end of
Settings: which daemon this window talks to (this computer's own at its socket, or another at its https address, with
Use another daemon… and Use this computer's own) and whether other web UIs may reach this daemon. A daemon serves its web
UI over https only: with the user's own certificate, or else one it makes itself, whose fingerprint Daemon settings shows
with Copy, and which a browser or the phone app trusts on first use ("Trust this daemon?") and remembers. When a window's
daemon does not answer, the window shows Daemon settings by itself (Start it, Try again, Connect to another daemon…), and
a page served by a daemon that stopped answering says so and tries again every 10 seconds. While another daemon's data is
shown, a notice at the top of Settings says whose, with the way back. On a phone, Daemon settings shows what the app
talks to and, where it keeps no data, Use another daemon…. None of this touches sync between daemons.

**Why.** Most people never change which daemon a window talks to, so it no longer sits beside Sync; plain http sent the
owner password as it is.

**Ruled out.** Keeping a plain-http option for a VPN or a reverse proxy.

## Cards: a table's third view, opt-in

Beside Table and Grid, a table can offer Cards: each row a wide card, its picture on the left and its words on the
right, with every control the grid has. It is general, for any rows with pictures (search results with photos, a
playlist), and shows only when the app sets `grid.cards`. Named Cards, not List, which X-Tasks' task list will use. The
user's choice, 2026-12-15.

## Addresses are plain: an IP or name and a port; multiaddrs stay inside

Decided 2026-12-15 (the user's choice: "why is the address schema so complicated? I expected all you'd need was an
address, at worst the address and port"). Replaces asking for, and showing, libp2p multiaddrs such as
`/ip4/192.168.1.5/udp/23928/webrtc-direct/certhash/…/p2p/12D3KooW…` and the "network ID" (the libp2p peer ID).

Everything the user reads or types is an IP address or a name and, at most, a port. A desktop dials a typed address
over TCP with no peer ID and learns it from the Noise handshake. A phone, which can only dial WebRTC-Direct and needs
the daemon's certificate hash, uses a device found on the network at that IP, or scans a QR code the computer shows,
whose `x-<app>://link` holds the computer's multiaddrs. See [Addresses on screen](connecting.md#addresses-on-screen).

**Why.** A multiaddr is libp2p's wiring, not something a person can read, check or type; Syncthing and every other
app the user knows take an address and a port.

**Ruled out.** Typing a certificate hash on the phone. Showing multiaddrs under Advanced for those who want them: a
pasted one still works, but nothing shows or suggests it.

## A grid tile's number sits before its title

A tile's `lead`, such as its place in a playlist, shows in quiet grey before the tile's title in the grid, and before
the picture in Cards, so the picture stays uncovered and the number reads the same way in every view. The user's
choice, 2026-12-15, over a badge on the picture's corner.

## Menu items that tick show a checkbox

A menu item that ticks on and off, such as a group a channel is in or a column in Columns, carries a checkbox before
its words, ticked or not, so what is picked shows at once and the menu says several may be picked. A `MenuButton` can
show words and a caret in place of its ⋮, for a picker such as a channel's groups. The user's choice, 2026-12-15, over
a tick beside picked items only.

## Every fold is a chevron

Everything that folds (cards, trees, sidebars, table rows and group headings, grid group cards) shows a chevron, pointing
down while open and right while folded, drawn by `FoldIcon` from the icon set X-App already uses, in place of the ▸/▾
triangles. A menu button's caret is a different control and stays. The user's choice, 2026-12-15.

## A number or date column filters by a list of ranges

A column with `ranges` filters by a short list picked one at a time, like any other menu: Any, the app's ranges (Under
10K, Over 1M; Today, This week), the ranges the user kept, and Custom… last, which asks for From and To only when exact
bounds are wanted and keeps them under a name when one is given, remembered with the table's layout. It filters on the
column's sort value while the cells keep their friendly text. The user's choice, 2026-12-15, over a From/to form with
chips ("clunky"), one typed field, or a slider.

## No "Loading more…" line on tables

A table whose rows arrive in pieces, such as a channel's videos fetched page by page, shows no running "Loading
more… 120 of 770" line. Apps keep such rows on the device after the first fetch, so later visits open the whole list
at once; the first visit shows the usual loading state, and refreshes add rows quietly. The user's choice, 2026-12-15.

## One Plugins page in every app

Every app has X-App's Plugins page: all its plugins in one table, searched and grouped by the kinds the app
takes (such as title catalogues and importers), each with its kind, where it came from (Built in or Added), version,
state and on switch. A plugin opens in a dialog with its description, its settings and, when it was added, Remove.
Plugins are fully encapsulated: their settings and controls live in the plugin, not scattered over the app's pages,
and on/off and settings are kept in one synced setting so every device agrees, secrets hidden. Plugins can be added
from a folder, a file, a web address and a shared X-Tech catalogue, and an added plugin is copied to the owner's other
devices. The plugins an app ships stay built in but not baked in: each is its own package loaded the same way, with no
app code reaching into it. In X-Monitor the check types are the plugins and the monitors are items made from them on
its own page. The user's choices, 2026-12-15.

## @peculiar/x509 is a peer dependency, so every app has one copy

X-App makes certificates with @peculiar/x509, and @libp2p/webrtc uses it too. Both copies register their ASN.1
schemas in one shared container, so two copies in an app's node_modules break certificate generation ("Cannot get
schema for 'AlgorithmIdentifier' target") and the daemon doesn't start. electron-builder's older @peculiar/asn1-schema
could make npm nest a copy under X-App, which every app then fixed by adding @peculiar/x509 itself. X-App now lists it
as a peer dependency instead: npm installs peers at the app's own top level, so the one copy is guaranteed without the
app naming it. An app that already depends on it directly may keep or drop that line.

## Apps and X-App keep one sync contract

Sync already lived entirely in X-App, yet moving to libp2p sync cost every app its own pull request: X-App changed the
fields apps declare and the wire between devices in one release, so each app was edited and every device had to be
updated together. From now on an app declares only `ports.peer`, its tables and migrations, `synced_files`,
`sync: false`, `data_name` and its NixOS `sync_port`. X-App keeps their meaning (a change is deprecated for a release
first and never bundled with unrelated breaks), ships a sync change that needs nothing from apps as a patch release,
answers the previous wire version beside a new one until the next breaking release (the version is in the libp2p
protocol name, `/x-app/<app>/sync/<version>`), keeps refusing a peer on an older migration step, and fixes its own
dependency problems itself. The details are in [The sync contract](connecting.md#the-sync-contract); the Application
Standard says the same for every app. The user's choice, 2026-12-17.

## One nix-cache signing key for the organisation

The apps' binary caches were signed with x-apps-1, a key each repository held as its own `NIX_CACHE_PRIVATE_KEY`
secret, so a new repository such as X-Books or X-Games had none until someone copied it over, and its nix-cache runs
failed. The key is now x-apps-2 (`x-apps-2:kUrwnRenKvETykNXzrH0nsKULkydJltliI8Nv7AeK7U=`), held once as an
organisation secret every repository sees; the per-repository secrets are deleted. The shared nix-cache workflow
trusts x-apps-2 and, until the old builds are pruned from the releases, x-apps-1. A host that installs an app from its
flake adds x-apps-2 to its trusted public keys. The user's choice, 2026-12-17.

## A sync port the system sets is the one the app uses

A desktop app's NixOS host opened the app's new sync port in the firewall, while the app kept listening on the port
its older version had saved in Settings, so no other device could reach it. Nothing tied the two together: X-App's
module only covered the headless daemon, and `<PREFIX>_PEER_PORT` was a default a saved port overrode. Now a port the
system sets (`<PREFIX>_PEER_PORT`, or a headless daemon's `sync_port`) always wins, Settings shows it as set by the
system and cannot change it, and the NixOS module gains `programs.<app>` for the desktop app, whose `syncPort` sets the
variable through a wrapper and whose `openFirewall` opens that same port. The user's choice, 2026-12-17.

## A sync listening change starts the desktop daemon again

Decided 2026-12-18. node-datachannel's `IceUdpMuxListener`, which libp2p's WebRTC-Direct listens through, keeps its
UDP socket bound after `stop()` once it has run for about a second, and the socket is not close-on-exec, so programs
the daemon starts hold it too. Turning "Let other devices connect" off or moving the port therefore left the old port
taken until the daemon ended. The daemon now saves the change, answers, and starts a fresh copy of itself (through the
desktop's daemon runner where there is one), which frees everything the native code held. Closing the leaked
descriptor by number from JavaScript was turned down: it is Linux-only and the native code may still use it. Programs
the daemon starts get /dev/null over every inherited descriptor (`agent/child_descriptors`), as the daemon itself
already did from Electron.

## Sync stays in each app; there is no X-Link

Decided 2026-12-19 (the user's choice). Proposed: an X-Link daemon, one per device, holding the device's identity,
linking and connections for every X-app, with each app sending its changes through a channel of it and merging them
itself.

Each app keeps its own link process, its own sync port and its own connections, all of it X-App's code. Apps already
declare their sync ports and sync on their own once linked, so linking a new device once per app costs the user little.

**Why not.** An app runs on its own and needs no other X-app (the Application Standard's "Nothing is locked in"). A
shared daemon would be something every app needs before it can sync, or would have to be embedded as well, which is two
paths to keep working. It would also move working sync code out of X-App while X-App is being stabilised.

**Ruled out.**

- X-Link that also stores and merges the data: one place would hold everything and would have to know every app's
  tables.
- "Link once", where approving a device in one app links the other X-apps on it: each app would have to know that the
  others exist, which is the same dependence in a smaller form, and fragile.

**Where convergence belongs.** X-DE, whose shared runtime already holds one copy of X-App for every app, is the place
for one identity and one connection per device.

## Every feature's tables are a catalogue, and a format never touches the database

Decided 2026-12-19 (the user's choice, [#581](https://github.com/x-tech-laboratories/X-App/issues/581)).

Each feature of an app is a catalogue: its synced tables as they are, rows by column name. X-App exports and imports
every catalogue as JSON and CSV with nothing declared, and runs every import through the same steps: the file is read
into rows, each row is matched by its table's key, the rows that differ are shown, a backup is made, and the rows are
written in one transaction. A format, JSON and CSV included, only turns tables into a file or a file into tables
(`ExportFormat`, `ImportFormat` in `catalogues`).

Settings has one "Import and export" section: a row per format with Export and Import…, a plugin's format one more row,
and the settings file last (the user's choice, 2026-12-19). It replaced a row per catalogue placed with the page named
for it: every app has the section, so one place is easier to find, and a plugin has an obvious place to appear.

**Why.** X-App had no catalogue export at all; four apps carried their own copy of one and the rest had none, and no
import anywhere backed up first. Taking the tables from the feature means an app cannot forget a catalogue, and keeping
formats away from the database means the backup, the matching and the choice cannot be skipped by a format, whoever
wrote it.

**Ruled out.** A `catalogues` list each app declares: it is one more thing to forget, and the feature already says
which tables are its own. Formats that write rows themselves, as the apps' importers do today: each would have to back
up and ask by itself. A per-field choice in the first version: the choice is per row, as the standard asks, and the
dialog shows the fields that differ.

## Every app takes import and export plugins

Decided 2026-12-19 (the user's choice, [#581](https://github.com/x-tech-laboratories/X-App/issues/581)).

`export` and `import` are plugin kinds X-App defines for every app. A plugin provides an `ExportFormat` or an
`ImportFormat`, the same contract JSON and CSV meet, and X-App runs it beside the data on the server, the desktop daemon
and the phone, so the calls, MCP and Settings all reach its format. An app ships its subject's formats as built-in
plugins (`define_app({ transfer_plugins })`); anyone adds another on the Plugins page. So every app now takes plugins:
the plugins setting, the plugin_installs table and synced files for added zips come with no `plugin_kinds`, and since
2026-12-26 `render_app` adds the Plugins page too, which until then showed only in an app that passed it a host.

**Why.** "Nothing is locked in" asks that leaving be practical, which needs formats other programs read. As a framework
guarantee no app has to be asked for it, and a missing format is a plugin anyone can write.

**Ruled out.** Formats as code in each app: each would have to be asked for and would skip the shared import steps.
Network importers such as Trakt as import plugins: they fetch with a sign-in rather than read a file, so they keep their
own kind and feed the same import steps in their apps' own issues.


## Settings and forms: the Off/On switch, controls sized to their content, card rules and short descriptions

Decided 2026-12-20 (the owner's choice, [#597](https://github.com/x-tech-laboratories/X-App/issues/597),
[#598](https://github.com/x-tech-laboratories/X-App/issues/598), [#600](https://github.com/x-tech-laboratories/X-App/issues/600),
[#601](https://github.com/x-tech-laboratories/X-App/issues/601), [Halon #155](https://github.com/x-tech-laboratories/Halon/issues/155)).
Replaces, in [UI design](ui-design.md#forms-and-settings): the 20rem control column every control fills, a number's
unit as wide as the stepper, rows parted by a line under each row, the switch drawn as a checkbox with `role="switch"`,
and "labels above controls" among the ruled out.

- An on/off value in a settings or form row is the Off/On switch; a checkbox stays for selection.
- In settings the control sits beside the text at the right edge, as wide as its own content; in a form (a dialog with
  fields, a spec's form) it sits below its label. X-App draws the layout, and the app does not choose.
- Two or three options in a row are a segmented button, four or more a select, picked by X-App from the count.
- A stepper's field is as wide as the largest number its range holds; a stepper whose 0 means off shows the app's word.
- The card draws one rule between every two neighbouring sections; apps draw none.
- A description is one sentence, shown in two lines at most, cut with an ellipsis and whole on hover; the `descriptions`
  check warns over 150 characters once it is switched on.

**Why.** On a settings page the control column held 32px steppers and fields, and an on/off setting drawn as a lone
16px checkbox at the edge was the smallest thing in the column. The widest control (the Density segmented button) set
the width of the column for every row, so a switch or a short select became a 320px slab and the description beside it
was squeezed: the longest one on X-Tasks' settings page wrapped to seven lines. Two or three options keep the control
narrow: it never has to hold more than three short labels. A pressed Off is filled `border-default` because
`surface-navigation-hover`, tried first, is darker than the unpressed half in the dark scheme and reads as not pressed.
The unit stays a box so the same place can hold a select of units. In X-Tasks' settings a block of examples between
two rows left out the rule after it, since each row drew its own line under itself. Long explanation in a row belongs in
a tooltip, a help page or the documentation; two lines is the room a one-sentence description has, so a sentence that
fits one line on a wide window is not cut when the row is narrower.

**Ruled out.** The switch stretched to the control column (88px instead). A pill switch. `surface-navigation-hover`
for a pressed Off. Equal-width segmented buttons. A description cut to one line.

## A port the process itself still holds is not waited for

Decided 2026-12-20 ([#603](https://github.com/x-tech-laboratories/X-App/issues/603)). Corrects the finding in
[A sync listening change starts the desktop daemon again](#a-sync-listening-change-starts-the-desktop-daemon-again):
node-datachannel 0.33.7's `IceUdpMuxListener.stop()` (libdatachannel 0.24.6, libjuice) leaves libjuice's mux socket and
its "juice mux" thread in place, often from the first listener in a process and however briefly it ran, so the UDP port
stays bound until the process ends; a new listener on that port then fails. TCP is released. Since 0.221.0 a start
waits up to 5 seconds for a port in use, so a node started, stopped and started again on one port in one process (a
test, or a headless daemon applying a change in place) waited the full time for a port that would never be freed.

`start_daemon_node` now checks, through `/proc`, whether this process itself still holds the port, and if so fails at
once with an error that says so instead of `EADDRINUSE`; `keep_listening_for_peers` then runs the node without a
listening port, as before 0.221.0, and logs that it is not listening and why. A node's `stop()` logs a port this process
still holds after it. A daemon started again as a new process, as a listening change does, gets the port as soon as the
old process has ended.

The cause is a stop flag that libdatachannel 0.24.6 never initialises, fixed in 0.24.7
([libdatachannel #1662](https://github.com/paullouisageneau/libdatachannel/pull/1662)). A STUN request to a port a
stopped listener still holds crashes the process, and node-datachannel's `cleanup()` does not release it.
node-datachannel has no release with the fix yet
([node-datachannel #479](https://github.com/murat-dogan/node-datachannel/pull/479)).

Since 2027-01-01 a stopped node therefore leaves its WebRTC-Direct socket open, and a request to it is refused instead of
crashing the process. The open socket keeps the process running, so `run_server` ends it with `process.exit` on SIGINT
and SIGTERM. Both go once node-datachannel has the fix.

**Ruled out.** Waiting in `stop()` until the port is free: it is never freed while the process runs. Closing the leaked
descriptor from JavaScript, again: libjuice's thread still polls it. Reusing libp2p's listener for the next node: the
leaked registry keeps the old listener's callback, so a new one cannot register. Patching node-datachannel in
`node_modules`. Where `/proc` is missing nothing is detected and a start waits as before.

## A widget is declared from an entity, and Android draws rows the app hands it

Decided 2026-12-26 (the user's choice). A widget names the entity it shows (`shows` in `define_app`'s `widgets`), and
X-App draws it everywhere from the entity's fields through the same `entity_columns` its lists use: a page as a table or
a self-saving text, Android's home screen as rows. The app works the rows out (`app/home_widgets`), in its page or in
its own daemon on the phone, and Android keeps the last ones (`HomeWidget`), so the Java side knows nothing of entities,
filters or Markdown.

A tick changed on the home screen is kept by Android and saved by whichever of the two keeps the data. Everything else
opens the app.

**Why.** Android draws a home-screen widget in the launcher, with the app closed, from a few native views only, so a
React view cannot be shown there and the data must already be on the Android side. Entities, their default views, the
filter tree and item links already said everything a widget needs.

**Ruled out.** A widget vocabulary of its own (text, list, count) beside the entity schema: a second way to say the same
thing. A picture of the page as the widget: no scrolling, no taps on a row, blurred when resized. Reading the app's
database from Java: a phone that keeps its own copy keeps it inside the page's storage. A page loaded unseen to save a
tick while the app is closed: two pages at once would each save the whole database over the other's, and an app that
wants this runs its daemon. Writing text over the home screen in a sheet: since Android lets no widget hold a text
field, something must open for it anyway, and the app does as well.

## An app is one object, and X-App supplies its entry points

Decided 2026-12-26 (the user's choice). An app is one `define_app` object, its manifest: who it is, its records,
commands, pages and widgets, and its own functions under where they run (`daemon`, `server`, `web`, `desktop`) and what
runs them (a schedule, an event, a key). X-App writes the entry points and build configs from it at each build. A whole
app can be one file, and splitting it is for the reader alone. See [the guide](guides/manifest.md).

Each host's build takes the other hosts' parts out of the object, then what only they used, so the parts have to be
written out in it. `app.json` repeats the names and ports for Nix, which reads no TypeScript, and a build refuses one
that is out of date.

**Why.** Each app held about 20 files, some 200 lines, that only called X-App with its own name and port, and those
names were written again in up to seven files. Work beside the data was a function the app wrote to start, time, watch
and stop its own jobs.

**Ruled out.** Finding parts by their file's name, such as `src/daemon.ts`: the split would then carry meaning, and a
small app could not be one file. Keeping `define_app` and only supplying the entry points: jobs and events would stay
hand-written. Node running the server from `.ts` files as before: it cannot run a manifest that holds React views, so
the server is built like the rest. Typing a command's arguments with no `command(…)` round it: TypeScript does not work
out what `run` is given from the same object's `takes`. Reading the names from `package.json`: the manifest would no
longer say everything about the app.

## A record that is part of another is a record of its own

Decided 2026-12-27. A chore's steps or a workout's sets are entries in `records` like any other, with `part_of` naming
the link to their owner. The owner's history keeps them, and they are no item of their own. See
[the schema](guides/schema.md#records-that-are-part-of-another).

**Why.** The apps already keep such rows in tables of their own with cascading links, and their histories already hold
them by table, so an app moves by describing what is there.

**Ruled out.** Nesting the parts inside their owner's entry: a third level would nest again, and every function that
takes a record by its name would need a path. Working it out from any cascading link: a transaction deleted with its
budget is still an item people look for.

## A one-object app keeps no file X-App can stand in for

Decided 2026-12-27 (the user's choice). An app that is one object needs no `config.example.json`, `config/vitest.config.ts`,
`tests/conformance.test.ts`, `config/conformance-baseline.json`, `nix/shell.nix` or `resources/icon.png`. X-App does the
work of each, and one the app has wins. See [the guide](guides/manifest.md#what-the-app-still-has).

- The conformance checks run as a test inside `x-app test`, so what they reach counts towards coverage.
- The coverage floor is `coverage_floor` in `package.json`, under the key the change checks already read.
- The server's extra settings are `dev.server_config`, and `x-app config` prints the whole config.
- The desktop build draws the icon into `out/main/`, which every package already takes whole.
- No baseline means an empty one for a one-object app alone. Every other repository without the file skips the lint and
  tree checks as it did, since reading it as empty would fail them all at once.

**Why.** The files were the same in every app but for a name or a number, and their copies drifted apart.

**Ruled out.** Running the conformance checks in `x-app-check`: an app whose only test they were would cover nothing.
Drawing the icon into `resources/icon.png`: an ignored copy left from an older drawing would win over a new one. Letting
Vitest raise the floor: it only writes to a config file.

## A page's text comes from one catalogue on Lingui, with the English in the code as its key

Decided 2026-12-27 (Lingui is the user's choice). Text is written as `i18n._("Close")`, and `src/message_catalogue.ts`
makes the one `i18n` every part of an app reads. Messages are ICU messages, read in the page as they are first shown, so
a catalogue is plain JSON with no build step. Components redraw through `use_language`. See
[the guide](guides/translations.md).

It costs a page about 9 kB gzipped: X-Pad's main file is 397,786 bytes without it and 406,873 with it. Most of that is
the ICU parser. The catalogue is a file of its own, so a page that only picks a locale with `i18n`, such as the
documentation site's, loads none of it.

**Why.** The text stays readable where it is used, a language that lacks a message shows the English, and plurals, the
extractor and the check for missing messages come with the library. X-App makes its own instance because an app with a
second copy of Lingui would otherwise have two languages at once, and because Lingui throws while a page draws when a
translation's plural has no `other`; X-App's shows the English instead.

**Ruled out.** Lingui's macros: `tsc` builds X-App, and they need Babel or a bundler. Compiled catalogues: they leave
the parser out of the page, about 6.5 kB, but then the English needs a compiled catalogue in the page too, and every app
a step to make its own. `@lingui/react`: its provider would have to wrap every page and test, and a hook of a few lines
redraws as well. Dropping `labels`: an app may still want other words than X-App's. The documentation site keeps
`create_translator` and its named keys until its frame moves onto the catalogue.

## X-App writes the files a repository has to hold

Decided 2026-12-27 (the user's choice). GitHub, Nix and editors read workflows, `dependabot.yml`, `flake.nix` and the like
from each repository, so in an app that is one object `x-app files` writes them, from the templates `x-app-new` uses. See
[the guide](guides/manifest.md#the-files-x-app-writes).

- X-App rewrites only what a comment marks as its own, a part or a whole file; everything else is the app's, and a file
  without the marks is kept until a person says otherwise. One rule covers YAML, Nix, Markdown and `.gitignore`, and an
  addition stands where the tool reading the file needs it.
- The `files` check compares what is marked before and after the change. A change that altered it fails; one that is only
  behind is a warning, since Dependabot merges X-App updates and cannot run the command.
- The weekly upgrade issue stays open while a file is behind, since after such a merge nothing else says so.
- What an app writes below a part may change X-App's job above it, such as `continue-on-error`. That is accepted: the
  repository is the app's, and its review sees the line.
- `nix/flake.nix` lays the app's own outputs over X-App's with `recursiveUpdate`, so an app adds one package without
  repeating the rest.

**Why.** The copies in the apps had drifted apart: at the time 16 apps held 12 versions of `ci.yml`.

**Ruled out.** Failing on any file that differs: every X-App release that changes a template would block every app's
updates. Additions as settings in `package.json`: each kind would need a setting of its own, and YAML inside JSON. Merging
parsed YAML: it loses the comments, and cannot tell a line X-App dropped from one the app added.

## Plugins are a section of Settings, and every settings section has an address

Decided 2026-12-28 (that Plugins sit in Settings and the sync button opens the Sync section is the user's choice). Replaces,
in [One Plugins page in every app](#one-plugins-page-in-every-app) and
[Every app takes import and export plugins](#every-app-takes-import-and-export-plugins), the Plugins page and its row in the
sidebar. What the page held is unchanged: the table, Add plugin…, Remove and each plugin's dialog.

- `render_app` draws the section in every app, from the app's own host or a default one. An app that draws its plugins
  itself, on a page or in a settings section with the id `plugins`, keeps its own and gets no second one.
- `#/settings/<section id>`, such as `#/settings/sync`, opens Settings with that section in view, and an id that is not
  there just opens Settings. The sidebar's sync button goes to Sync that way, and `#/plugins` opens the Plugins section.
- The section is held in view until the reader scrolls, clicks or types.
- The Shell sets `--covered-height` to the top bar's height, or to nothing where only the page scrolls, and a settings
  section's scroll margin adds it.

**Why.** Plugins and Sync both need a section opened from outside Settings, so one address serves both. Settings loads in
pieces, so a single jump lands in the wrong place once the sections above have grown. The top bar stays over the window as
it scrolls and hid the heading of a section jumped to.

**Ruled out.** A flag for sync alone. Taking the section out of the address once shown: a reload, such as the one after
adding a plugin, would lose the place. `scroll-padding-top` on the page's root: the top bar lies in the padded area, so
typing in its search or moving focus there scrolled the page.

## A self-saving field knows how old the text it is given is

Decided 2026-12-29 ([#865](https://github.com/x-tech-laboratories/X-App/issues/865)). A resource says when its data was last
known to be current (`current_at`), and `use_autosave` ignores a text older than its own last save.

- That moment is when the load landed. If the resource heard of a change while loading, or follows no watch, it is when the
  load began, since the data may lack that change.
- An app that gives no `value_at` keeps the field as it was: any loaded text is taken while nothing is unsaved.

**Why.** Typing on top of an older text that came back saved it again, and what had been saved in between was lost from the
field.

**Ruled out.** Dropping every load during which a change was heard: on a page that hears of changes more often than its server
answers, nothing would ever show. Comparing only when the load began: the load after a save begins a moment before the field
knows that save is done, so a change made elsewhere that it brings could be ignored for good.

## Apps use X-App's actions at @main

Decided 2026-12-29. An app's workflows use X-App's shared actions and reusable workflows at `@main`, not at a commit.
`code-analysis.yml` hands CodeQL a model pack that names `x-tech-laboratories` as a trusted owner, so `actions/unpinned-tag`
still reports everybody else's.

**Why.** A repaired check reaches every app at once. The rule guards against code changed by someone else, and X-App's actions
are this organisation's own.

**Ruled out.** Switching the rule off: an unpinned action of someone else would go unseen. Dropping the results by the words of
their message: CodeQL has a setting for trusted owners, and the words can change.

## One package for X-DE on every processor

Decided 2026-12-29. The `x-de` output is the WPE-Node package's app folder with nothing in it that belongs to a processor.
It has no Node and no WebKit, since X-DE brings those, and its launcher only runs scripts with X-DE's Node.

- npm's own prune leaves the optional packages out, among them X-App's optional peers, which are the build tools. Peers that
  are not optional stay, since the certificate and WebRTC code need some of them.
- esbuild follows the app's imports in the built and in the smaller folder, and a file reached only in the first fails the
  build.
- `emojibase-data`, about 50 MB that only the page's build uses, stays in, as npm counts it among what X-App needs.
- The names esbuild gives the modules of a preload's bundle hold store paths, which are taken out; two modules that would
  then share a name fail the build.
- An app asks for the output with `x_de`, so an app that does not run in X-DE builds and publishes nothing more.

**Why.** An app's own code is JavaScript, so a 32-bit Arm device can take what a 64-bit machine built. Copied as it is, the
folder would bring the build machine's Node and Python with it.

**Ruled out.** Cross-building each app for armv7l: it would build the same JavaScript again. Leaving out every package that
the import check does not reach: a name worked out as the app runs would be missed.

## Unsaved words stay in the browser until the server has them

Decided 2026-12-29. A record's text has one saver for as long as the page is open (`record_text_saver` in `web/text_saver`),
which outlives the field, sends its saves in order and tries a failed one again. The browser's storage keeps a copy until
the save is confirmed (`web/kept_words`).

- Every save is made only over a text the words were typed on. `update_<name>` of a record kept once takes the hashes of
  those texts as `typed_on`, and checks them in the same transaction as it writes.
- Two people typing at once still save over each other, as before: refused, words typed in the last 5 seconds are sent again,
  three times at most, naming the text they were refused over. So that save too replaces nothing written after it. Not so for
  words that waited behind another save or for another try, those of a page shown again or the next one, and those used from
  the notice.
- Each text typed has an id, `save_id`, and the store remembers the ids of the saves it made (`app/saves_made`). A save it has
  made leaves nothing to do, whatever the text is by then. Any other that meets another text is refused and the words are set
  aside: the person reads them, uses them or throws them away. An id forgotten, or lost with a restored backup, gives a
  notice too many, never words too few.
- The store keeps a hash of the change beside the id, and refuses the id with another change. Programs are not offered these
  two arguments: one that used an id twice would be told that its change was saved.
- A server older than `typed_on` would ignore it and save over anything, so it is sent by name, which that server refuses. It
  still saves what the person typed or chose in the last 5 seconds; anything else is set aside.
- No first save goes out unchecked, since a browser may deliver one late, and Chrome sends one again by itself when its
  connection broke.
- Each page's unsent text, and each text set aside, is an item of its own, so nothing typed later writes over one.
- A page keeps out of the words another open page still has, only to spare the person notices about them. A page put away
  says so; one that says nothing for 130 seconds, longer than a browser holds back a hidden page's timers, counts as gone.
- A page that is hidden during a save sends the newer text beside it, as it may not get another chance, and tries it once
  more when both have ended, under an id of its own, since the older one may have arrived last.
- Tries stop when the server refuses for good, such as a text that is too long, and the status says why.
- The copy is tied to the server the page works on, by address and connection. An install has one owner, so that is their
  account. It stays after signing out, since nothing else has the words.

**Why.** Words typed while saves failed, or after the session had ended, were lost with the field, without a message and
without a version in the history.

**Ruled out.** Saving kept words over a text that has changed since: words days old would replace newer ones on every
device. Asking the history whether the record had the words: it folds typing into fewer versions, so their absence says
nothing, and other words may hold the same ones. Asking by the text or its hash: taking a word away often gives a text the
record had before, so a deletion that never arrived would be dropped. Comparing with the text the page loaded last: a
change can arrive between that and the write. Web Locks to tell whether a tab is still open: they need HTTPS, and a page
holding one is not kept for the Back button.
