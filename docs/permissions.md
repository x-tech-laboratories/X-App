# Permissions

**Status: steps 1 to 8 are built** (the lists, following, data checks, commands, streams, secrets, a host without a
page and tokens); 9 (the apps moving) is not. What each device of an install, and each token, is allowed to do. It adds to
[Connecting devices](connecting.md): that plan makes every device a peer in one mesh, and today every peer may do
everything. With this, a device does only what it was granted.

The **mesh** is the set of devices linked to each other. On screen it is "your devices".

## Why

- **A lost device.** A phone in the mesh can read and change all the app's data and, once devices can ask work of each
  other, would be able to ask anything of every other device. Someone who takes the phone gets all of that.
- **Hosts that only do work.** X-Nix, X-Backups and X-Monitor reach their hosts through agents: a host does what the
  server tells it and can tell nobody anything. In one mesh of peers that property is lost unless a device can be
  given less than the others.
- **One vocabulary.** Tokens have their own three kinds today (full, read-only, and an app's `token_scopes`), the fleet
  apps have agents with their own login, and devices have nothing. This replaces the three with one.

## The model

**Each device keeps its own list**: what it allows every other device, and every token made on it. No list belongs to
the mesh, and no device's list is signed or approved by another. This is how Syncthing does it.

- A link between two devices has two halves. Each device sets its own half: what it allows the other.
- A device's list is changed at that device: on its page, or in its configuration file when it has no page. A device
  this one [follows](#following) only adds and removes devices on it; what each may do is set here alone.
- Nothing has to vouch for a list, so there is no key for the mesh and nothing to recover when a device is lost.

An entry in the list is a **grant**. It gives a **holder** a **level** in a **domain**, for a **scope**.

- **Holder.** Another device, or a token made on this device. A token never has more than the device it was made on
  could give.
- **Domain.** What kind of thing the grant is about. There are four, the same in every app.
- **Level.** How much the holder may do in that domain. There are four, the same ladder in every domain.
- **Scope.** A named part of a domain that an app declares, such as X-Control's messages or its remote input. A grant
  without a scope covers every ordinary scope of its domain.
- **Until.** A grant may carry an end time, after which it is gone, such as remote input for one hour.

Written out, a grant is `domain.scope:level`, such as `commands.media:use` or `data:view`. Declarations and the Custom
view use that form.

Nothing is allowed without a grant. A device the mesh knows but this device has not listed gets nothing from it.

## Domains

| Domain | What it covers |
|---|---|
| Data | The app's synced rows and files that this device holds |
| Commands | Work asked of this device, and the live output or input that belongs to it |
| Secrets | Keys, tokens and passwords this device keeps, such as a host's deploy key |
| Devices | This device's list: the devices it knows and what it allows each |

Settings that sync are Data, in a scope of their own. Live streams are not a domain: a stream is opened by a command,
so the command's grant decides it.

## Levels

The ladder is None, View, Use, Manage. Each level includes the ones before it. Every cell says what the holder may do
with this device.

| Level | Data | Commands | Secrets | Devices |
|---|---|---|---|---|
| None | Is sent nothing | Sees and asks nothing | Never sent | Is shown nothing of the list |
| View | Is sent the data; its changes are refused | Sees what was asked and the results | Sees that a secret exists, not its value | Sees the list and this device's state |
| Use | Its changes are accepted | May ask ordinary commands | Is sent the value, to act with it | May propose a device, which someone at this device accepts |
| Manage | May also restore, import, wipe and set how long history is kept | May also ask sensitive commands | May make, change and reveal secrets | May change the list |

A grant may carry **confirm**: this device shows the request and acts only when someone at it accepts. It is for
sensitive commands on a device with a person at it. On a token it means the token proposes and the owner accepts in
the app's page, which suits an AI client that should not change things unasked.

Removing something for good, so that history cannot bring it back, is Manage in every domain.

## Scopes

An app names the parts of a domain that should be granted apart from the rest, and says which are **sensitive**.

- A grant without a scope reaches the ordinary scopes only. A sensitive scope needs a grant that names it, or Manage.
- A scope the app did not declare counts as sensitive, so a mistake in a name refuses rather than allows.
- X-App declares four itself: `own` in Data (the rows about a device), `own` in Secrets (the secrets about a device),
  `settings` in Data (sensitive), and `settings` in Secrets (sensitive: the app's keys and passwords in Settings).
  Of the templates only Full access reaches Secrets `settings`, through Manage.
- A table whose rows are each about one device names the column holding that device's id. For that device, and only
  for it, such a row is also in the scope `own` of the table's domain, besides the scope it is in for everyone: a device
  given Data `own` at View is sent its own rows, and at Use writes them, even without the table's own scope. A row
  naming another device gets nothing from `own`. Execute only relies on it: such a device is sent and writes only the
  rows about itself.
- A table of a device's state, such as its battery, also sets `device_writes_only`. A change to such a row, a
  deletion and a withdrawal included, is then taken only from the device the row names, before and after the change,
  whatever the sender is granted, Full access included; any other is refused and recorded like other refusals. A sealed
  secret of such a row is set only by that device too. Sync cannot tell which device first wrote a change another
  device passes on, so such a row travels only from its own device, directly, on both ends: a device sends only the
  rows naming itself and the removals it made, never passes on or withdraws another device's row, and refuses, and
  records, a copy a third device sends anyway, and a removal of a row it does not hold, since nothing says whose it
  was. A restore claims only the restoring device's own rows of such a table: it removes none from its peers and
  leaves the others' versions as they were, and their own devices keep them current.
- An app keeps this list short. A scope exists because someone would plausibly grant it apart from the rest.
- A Data scope covers a whole table, or some of its rows. For rows, the table names a column whose value picks the
  scope, such as `private` on a task. The check reads that row and no other, so the app sets the column on child rows
  too: a task filed in a private list carries the value itself.
- A row that moves into a scope a peer is not given is withdrawn from that peer (Where each grant is checked, below):
  the peer removes its copy without passing the removal on, when it lets this device write the row.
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

## How long a request waits

A request names the device that should act. If that device is off, the request waits, and each command scope says for
how long.

- The app sets the wait where it declares the scope. Pausing music is useless five minutes later; locking a lost
  phone must still happen when the phone next connects, days later.
- A scope that sets none waits two minutes.
- The device asking may shorten the wait for one request, and never lengthen it.
- The device asked decides whether a request has run out, by its own clock against the time in the sealed request. A
  request asked more than five minutes ahead of its clock is refused and recorded, whatever its scope.
- The device asking sees the state of its request: waiting, done, refused, failed, or ran out. It counts its own
  request as ran out once the time passes with no answer; nothing is written for that.
- X-App's own scope `ping` waits fifteen seconds.

X-Control, for example: `media`, `volume` and `input` two minutes; `power` and `run` ten minutes; `lock` and `find`
seven days.

## Templates

A template is a named set of grants: what this device allows one other device. Choosing one is the usual way to set a
device up; Custom shows every grant.

The page offers, from the least to the most: No access (the device is not listed), View only, Execute only, Standard,
Full access, and Custom. The ids are `view_only`, `execute_only`, `standard` and `full_access`; the ids of 0.224.9
(`read_only`, `managed`, `portable`, `trusted`) are read as these.

| Template | Data | Commands | Secrets | Devices | Given to |
|---|---|---|---|---|---|
| View only | View, ordinary scopes | View | None | View | A wall display, a reporting token |
| Execute only | Use, `own` only | None | Use, its own | None | Servers and hosts that only do work |
| Standard | Use, ordinary scopes | Use | None | View | Phones, glasses, anything that can be lost |
| Full access | Manage | Manage | Manage | Manage | The owner's main computers |

- When two devices link with matching codes, each picks the template it gives the other, Standard unless it says
  otherwise. The same screen offers to follow the other device.
- A host without a page names in its configuration the devices it links with and the device it follows, and compares no
  codes (A host without a page, below). The device linking with it lists the host as Execute only unless it says otherwise.
- Execute only is what an agent is today. It is a template and nothing else: the same daemon, with these grants.

## Following

Linking each new device with every other device one by one does not scale past a few. So a device can **follow**
another: it takes from that device which devices exist, and nothing else. Syncthing calls the followed device an
introducer, and following works as its introducer does: "Once autoconfigured, device-specific settings will currently
not receive any updates from an introducer".

- A device that follows T adds each device T lists and it does not, at Standard, the default for a linked device, marked
  as introduced by T. It does not take what T allows that device: T may give a server Full access, and the follower
  still gives it Standard until someone changes it there.
- An introduced entry is the follower's own from then on. It is changed on the follower like any other, No access
  included, and a later change on T of what that device may do there changes nothing on the follower.
- The device's key comes with it, as for any device the mesh knows, so the two can sync without comparing codes.
- T itself is given nothing for being followed: it keeps what the follower's list gives it, as any other device.
- A device may follow more than one device. A device several of them list is added once and is marked as introduced by
  each.
- Following passes along: a device T was itself introduced to is in T's list, so T's followers are introduced to it too.
- Two devices do not follow each other: a device whose published row says it follows this one cannot be followed. Each
  would keep adding back a device the other had removed.
- Following is chosen on the follower: on its page, or in its configuration file. It is ended the same way, and that
  is always possible, whatever the followed device says. Stopping the follow keeps the devices T introduced, which are
  then no longer removed when T drops them.
- A follower asks T which devices it lists from T itself, over the sealed connection between them (the
  `permission_list` call), never from T's published row, which any device could write. T answers any device its list
  names above No access, whatever its level, so that a host given Execute only, which has no Devices grant, can still
  follow its admin device; the answer is only which devices T lists above No access, by id, with what T allows each
  only when the follower has Devices at View on T, which the published row would show it anyway. The follower asks
  after each sync with T, and whenever T's published row changes, the row being only a hint to ask; while T cannot be
  reached, it keeps the last answer it got.
- Whoever holds the followed device can add devices to its followers, and remove the ones it introduced; it cannot
  raise what any device may do on them. Follow a computer that stays at home, not a phone.

There are no entries T gives one follower and not another: T only says which devices exist, and each follower chooses
what each may do.

A typical mesh: the phone, the glasses and the servers follow the laptop. A new tablet is linked once, with the laptop,
and every follower then lists it at Standard; a follower that should give it more or less is changed on that follower.

## Removing a device

A removal travels to followers, and to nobody else.

- A device removed on T, or set there to No access, is removed on every device that follows T when each next asks T,
  if T introduced it there and no other device it follows still lists it.
- A device the follower linked itself is never removed by a device it follows, nor is a device it follows.
- A device T introduced that the follower sets to No access, or removes, stays there at No access while T still lists
  it: its entry is kept, still marked as introduced by T, with no grants, so it gets nothing and is not added again. A
  follow never raises an entry the follower already has. It is removed once no device the follower follows lists it.
- Removing or unlisting T itself on the follower ends the follow and removes the devices only T introduced.
- A device that follows nobody is changed only at itself, so the removal is made there by hand.
- No device acts on a removal from a device it does not follow, whatever else it allows that device. Trust is given
  by following and nothing goes around it.
- A removal from T takes the device off the follower's list. It stays in the follower's sync until removed there.
- A device that followed T under the earlier rule, which took T's levels as well, keeps every entry it took from T at
  the level it had, now its own and marked as introduced by T; T keeps the Full access it was given then, as an
  ordinary entry the follower may now change. Nothing is raised or lowered by the upgrade, and no migration runs.

## A host without a page

A server whose configuration file has a `sync` section takes from it the devices it links with, what it allows each,
and the devices it follows:

```json
{ "sync": {
  "devices": { "<device id>": "full_access", "<another device id>": ["commands.ping:use", "data:view"] },
  "follow": ["<device id>"]
} }
```

- A device is named by its device id. The id is a hash of the device's key, so naming it pins that device: a device
  with another key has another id. It may be written in groups of eight, as Settings shows it under Sync, Advanced,
  with a button that copies it; the host prints its own id in its log when it starts.
- Each device takes an access name (`no_access`, `view_only`, `execute_only`, `standard`, `full_access`) or grants in
  the written form. An entry that cannot be read is said in the log and the device is left as it is.
- **Linking.** The host takes a link request or an invite only from a device the section names above No access, and
  refuses every other: no one is at a page to compare codes. A request from a device it names it answers and accepts
  at once; an invite it answers by asking to link back, accepted on its side already. It says so in its answer or its
  request, and the device linking with it shows the host's device id in place of the code, to check against the id
  the host printed, and Confirm in place of They match. That device lists the host as Execute only unless it chooses
  otherwise. A device asking to link checks that each answer's key is the one its id is the hash of.
- A device the section names that is already in the mesh the host joined needs no link of its own: the host knows its
  key from the device list, and gives it the access written.
- **Access.** The section is applied at start and again whenever the file changes (it is checked every 3 seconds). Each
  device named gets exactly the access written, as an entry of the host's own: a follow neither introduces it nor
  removes it. A change made to it on the host's page lasts until the file is read again.
- **Taken out.** A device the section named and names no longer, or every one it named when the section is gone, is
  removed as Remove on a page removes it: it leaves the device list, which reaches the other devices with the next
  exchange, and its entry stays at No access while a device the host follows still lists it. The host keeps what the
  section named in `sync-declared.json` beside its database, so a device taken out while the host was stopped is
  removed when it starts.
- **Devices it never named** are left as they are: a device a followed device introduced, at Standard as on any
  follower, and a device linked before the section named any. They are changed as before, on the host's page.
- **Following.** `follow` names the devices the host follows, as in Following above. With a section, the host's follows
  are exactly these: a follow the section does not name is ended. A device whose published row says it follows the
  host is not followed, and the log says so. When the section is gone, only the follows it made are ended.
- A server whose configuration has no `sync` section links and follows as before. Pairing with a one-time code made on
  the host's own page is not limited by the section.

## Where each grant is checked

The device on the receiving end checks, every time, against its own list. A device that was taken or altered cannot
skip a check that does not run on it, and cannot raise what it holds, since that is written on the other devices.

- **Data, going out.** Before a device sends rows to a peer, it leaves out what its list does not let that peer see:
  a row goes only when the peer has View in the row's domain and scope, and may be sent every row it points at by its
  foreign keys, so a peer never gets a row whose parent it lacks. The check is made in one place, as the sync engine
  turns its changes into what it sends, so an exchange either way, a paged one, and the snapshot a restoring device
  matches against all pass through it. A row sent under it goes whole, so a row that comes into view arrives with all
  its values. A peer with Data at Manage and Devices at View is sent exactly what it was before lists existed.
  - When what this device allows a peer changes in any way, the peer is sent everything again: from the start when
    this device calls it, and once from the start when it calls (answered under a generation of its own, so a lost
    answer is repeated). Rows it already has are absorbed by their versions.
  - When a row moves between scopes, here or on arrival, every peer sent only part of the rows is sent everything
    again, so a row that comes into its view arrives with the rows under it.
  - A row that leaves a peer's view, by a scope move, a lowered grant or an `own` row naming another device, is no
    longer sent and is withdrawn: the exchange carries a list of withdrawn rows (table, key and the sender's version of
    each column) beside the changes.
    It is never sent as a deletion, which would travel on and remove the row on devices that may have it.
    - The sender remembers each row it sent a peer under a filter (`sync_sent`). After a scope move or a change in
      what the peer may see, it checks those rows once and queues each one now hidden (`sync_withdrawals`) until the
      peer has dealt with it. A peer that was ever sent everything unfiltered, or that synced before this was built,
      has no record, so its first check withdraws every row now hidden from it; a peer that lacks the row does nothing.
      After a restore or claim every peer's record is marked unknown, so the next check looks at every row again.
    - The peer removes the row only when it lets the sender write that row here (Data at Use in its scope, as for a
      removal) and when no other row points at it; otherwise it is refused and recorded like any other refusal, the
      row stays and the withdrawal ends.
    - A row holding a change the sender lacks (a version newer than the sender's, not yet sent to it) is kept for now
      and nothing is recorded. The peer answers it as kept, the sender keeps it queued and offers it again at later
      exchanges, after the change has gone out, until it is taken or the row is shown to the peer again. A row whose
      rows below were kept this way is kept with them, not refused. A change the sender refused counts as sent.
    - Having removed at least one row, the peer asks every other peer for all their changes again, once per batch: a
      peer it calls is asked from the start of its counter, and a peer that calls it is told to send everything again
      (`send_again`). A row another peer still shows it comes back from that peer, and nothing changes on the others.
      The cost is one full resend, of what each other peer shows it, per batch of withdrawals; rows it holds already
      are absorbed by their versions and are not passed on.
    - The removal is made with the triggers held off, as for changes from elsewhere, and the row's versions in
      `sync_cells` go with it, so nothing is recorded and it never travels on as a deletion: the peer's own list
      still decides what it sends its other peers, and a third device keeps its copy.
    - Shown the row again, the peer is sent it again with the resend that follows, and takes it as new.
    - A file only a withdrawn row named is no longer offered or shown; files are kept until something removes them,
      as for any other file no row names.
    - A removed device gets no exchanges at all, so nothing is withdrawn from it (A lost device, below).
  - A restoring device matches its data only against what each peer shows it, so rows it was not shown are never
    turned into deletions.
  - A row's removal goes to a peer allowed the row's table, since the removed row's own scope can no longer be read.
  - A peer with no access still gets the exchange itself (the device list, link requests, the data layout), wait, and
    the linking calls; its list of changes is empty.
  - A row about the peer, by its table's device column, goes to it with View in `own` as well as with View in the row's
    scope. A row whose device column changes counts as a move between scopes. A history's versions are about the
    device their item names, read from the snapshot or from the item's row.
  - Files follow their rows: see Files below.
- **Data, coming in.** A device refuses a change from a peer whose grants here do not cover that row at Use. The check
  is made at every hop, so a row refused by one device is not passed on by it.
  - The row is judged as this device holds it, in its current scope here, and as it would be after the change, so a
    peer cannot write to a row in a scope it lacks, nor move a row into or out of one. A row this device does not hold
    is judged by the scope the incoming values give it. A row it holds is written only by a peer that may also write
    every row it points at. View is not enough: a View only peer changes nothing.
  - Use in `own` lets a peer write a row about itself, judged the same way before and after: it creates a row only
    naming itself, changes or removes a row only while it names itself, and cannot point a row at another device or
    take over one about another device. Moving a row off itself, or writing a row about another device, needs Use in
    the row's scope. The published lists keep their own rule, below.
  - Removing a row this device does not hold, whose scope it cannot read, needs Use in every scope the table's rows
    can be in.
  - All the changes to one row in one exchange are taken or refused together. A new row pointing at a row refused in
    the same exchange is refused with it, so nothing is left without its parent and nothing is removed as an orphan.
  - A refused change is dropped and counted, and the newest twenty are kept on this device with who sent them (the
    record of a device's list, below, comes later). The sender counts it as sent. When this device later raises what
    the sender may do, everything is taken from it again: from the start of what this device asks it for, and, when
    the sender calls, it is answered under a new generation, which makes it send everything again.
  - What a person will notice: a device takes a scope only from peers it lets write that scope. Two devices that pair
    both start Standard, so the settings and the sensitive scopes pass between them only once each allows the other.
  - A row passed on by a peer is judged by that peer, not by the device that made it: a row of a scope reaches a
    device only through peers it lets write that scope.
  - A grant that waits for someone to accept (confirm) does not let a peer send or write rows: no one is there to
    accept a sync.
  - A device's published list is taken only from that device itself, or from a peer with Devices at Manage here; a
    list passed on by another peer waits until the device it belongs to syncs directly.
  - A peer with Data at Manage and Devices at Manage is taken in exactly as before lists existed.
  - A peer's stale copy of a row that has left its view, written again or stamped newest by a restore, is refused, so
    the newer data on the other devices stays.
- **Data, passed on.** Each device's own list decides what it passes on, for every scope: a row travels as far as
  each hop's grants allow, and no device consults the list of the device the row came from. To keep a scope from a
  device, every device that holds the scope must not list that device for it. Following carries no levels, so this is
  set on each of those devices; a device introduced by a follow comes at Standard, which is sent no sensitive scope.
- **Files.** A file is named by the hash of its bytes and kept beside the rows that name it. An app ties each file to
  the rows that refer to it (`referenced` gives `{ name, table, key }`); a file named without a row counts as the
  ordinary part of Data.
  - A file goes to a peer while at least one row that refers to it may (the rule for rows above, parents included):
    only those are offered and pushed, a peer asking which files this device lacks hears only about those, and asking
    for any other file gets the answer given for a file this device does not hold.
  - A file is taken from a peer, pushed or fetched, only when the peer has Data at Use in the ordinary part here, so a
    peer with no access or View only cannot fill this device's disk. Nothing can be overwritten, as a file's name is
    its content.
  - The zips of plugins added by the owner belong to the synced settings, the sensitive scope `settings`.
  - A peer with Full access moves files exactly as before lists existed.
- **Commands.** A request is a row of the synced table `command_requests` (who asks, who is asked, the command, its scope,
  when it was asked and when it runs out), and its answer a row of `command_results` (the device that answered, done,
  refused, failed or ran out, and when). The arguments and the result travel sealed between the two devices with the
  same box as every peer call, which also repeats every column in the clear, so a device passing them on can neither
  read them nor change or forge them; no other key is needed.
  - Both rows go to the two devices they are between and to any peer this device gives Commands at View. A request is
    taken from any peer this device lists; a row this device is party to is taken only when its seal opens as the
    other device's, from any peer, Full access included; a result for a request to this device is never taken from
    elsewhere.
  - Asking (`ask_device`) and reading the answer (`get_request`) are the page's alone: a token, over a server's
    `/api/sync` or MCP, reaches neither, whatever its grants.
  - The app's own services may ask too, through `HostContext.ask_device(device, command, args, { wait, signal })`, on
    the desktop daemon and on a server that syncs. It writes the same request the page does, through the same sync
    peer, and follows it until it ends: it resolves with the result, and rejects with a `DeviceRequestError` (its
    `state` refused, failed or ran out, its message the reason) or when the device or command is not known here. It is
    a function handed to the app's daemon code, not a call: no API path, MCP tool or token reaches it. The device asked
    checks this device's grants, as for any request.
  - Asking writes the request and starts a sync toward the device asked at once, not on the timer; the device asked
    runs it when it arrives, and at start for any still waiting, then syncs the answer back at once.
  - The device asked checks, when it is about to act: that the asker is in its device list and the seal opens as its,
    that the request has not run out by its own clock and was not asked ahead of it, that it has the command, and that
    it grants the asker Commands at Use in the command's scope as this device declares it, a sensitive scope needing a
    grant naming it or Manage. A grant with confirm refuses with "needs confirming here" until confirming is built.
  - It runs a request once: the run is recorded on this device before the handler starts, and a request with a result
    or a record is never run again, however often it arrives. Every outcome is recorded on this device
    (`command_runs`), refused and failed with a reason in words, which travels sealed to the asker.
  - The rows of both tables are removed a day after they end, by their answer or by running out, on every device.
  - Not yet: confirm, and a token asking.
- **Streams.** A command may be declared as a stream instead of a request: a live two-way channel for pointer and keys,
  a log as it is written, or a file in chunks. Nothing of it is stored, synced or queued, so a device that cannot be
  reached now is an error, not a wait.
  - The device asked checks the opening as it checks a request: the opener is in its device list and the seal opens as
    its, it was made now and not seen before, and this device's own list grants the opener Commands at Use in the
    command's scope, a sensitive scope needing a grant naming it or Manage, one with confirm refused as "needs
    confirming here". A refusal tells the opener why. Each stream refused, run or failed is kept in `command_runs`.
  - The grant is checked again every second while the stream is open: one lowered, run out or taken away, or a device
    removed, ends the stream on both ends.
  - The opening and its answer are sealed with the two devices' keys, as every peer call is, and carry a one-time key
    each. Every message after is sealed with the key those two give, numbered in each direction, so whatever passes it
    on can neither read, change, repeat nor reorder one, and an opening recorded and sent again runs nothing.
  - It travels on a libp2p protocol of its own (`/x-app/<app>/stream/1.0.0`), over whichever connection the two devices
    have, direct or relayed. A server's https route does not carry one: a device whose only address is https is refused
    with an error that says so. A device older than streams is told apart and named as needing an update.
  - A connection upgraded from a relay to a direct one ends the streams that were open on the relayed one, as "lost";
    opening again uses the direct one.
  - The app's services open one with `HostContext.open_stream`, and a page through its own daemon. A token reaches
    neither, over the API or MCP, whatever its grants, and a phone's page opens streams but answers none.
- **Secrets.** Never part of ordinary sync. A secret is sent sealed to each device this device grants Secrets at Use.
  - An app marks a secret where it declares the rest: a setting with `secret` (in its `secret_scope`, the sensitive
    `settings` unless named), or a synced table's `secret_columns`, each column by its Secrets scope. A secret setting
    is a row whole; a secret column is that one value of each row, the row itself going as the Data checks say.
  - `own` means in Secrets what it means in Data. A secret column of a table with a device column is also in `own` for
    the device its row is about, and only in its declared scope for every other device; a secret column of a table
    without one, and a secret setting, is never in `own`. No secret declares `own` itself; define_app refuses it. So
    Execute only, `secrets.own:use`, is sent the secrets about itself and no secret setting.
  - The sending side leaves every secret out of the changes it sends, to every peer, Full access included, and the
    receiving side refuses one that comes as an ordinary change, as from a device older than this, recording it with
    the other refusals.
  - Beside each exchange, either way, a device sends the secrets written since the peer's cursor that it may have:
    Secrets at Use in each one's scope, a sensitive scope needing a grant naming it or Manage. They go as one list
    sealed to that peer with the box every call uses, naming both devices, so a device that passes the exchange on, or
    replays the list, can neither read it nor have it taken as another's. A device passes a secret on only as far as
    each hop's own list allows, never through a device not allowed it.
  - A secret is taken only from a peer given Secrets at Manage in its scope here ("may make, change"); any other is
    refused and recorded, and the value here stays. The newest write wins, by the same time and site as a cell.
  - Lowering what a peer may have stops further sends; what it has stays with it (see A lost device).
  - A device says in each exchange that it takes secrets. One that does not, an older release, is sent none and
    sends its secret settings as ordinary rows, which are refused. A peer first heard to take them is sent everything
    again once, so it gets the secrets it missed.
  - A secret column of a row the peer does not hold yet waits for the row: it arrives with the next resend.
  - A withdrawn row goes with its secret cells. A secret setting is never withdrawn, by the sender or on arrival,
    since only its sealed sends carry it; lowering access just stops them.
  - A resend asked for again, after a withdrawal, carries the secrets from the start like any other; the one-time
    resend on first hearing `takes_secrets` is not repeated.
  - Not yet: View in Secrets showing that a secret exists without its value, and the secrets inside the plugins
    setting, which still travel with the settings in the sensitive Data scope `settings`.
- **Devices.** A device this one follows may add devices to its list at Standard and remove the ones it introduced, and
  nothing more; what a device may do here changes only here, or by a holder with Devices at Manage, who grants only
  what it holds here itself.
- **Tokens.** A token is a holder in the list of the daemon it was made on, with the same grants and the same choices
  (View only, Execute only, Standard, Full access, Custom). That daemon checks it on every API call and every MCP tool
  with the one check above; a token's grants never sync and are not published. A refusal is 403 with a plain reason,
  and the newest twenty are kept on the daemon with the token that was refused.
  - What a call needs is derived, so no app marks every call: a call that only reads needs Data at View and any other
    Data at Use, in every scope the tables of its feature are in, the ordinary part when it keeps none. The synced
    settings are `settings`, sensitive. Exporting a catalogue needs View in every scope a catalogue's table is in, and
    importing one Data at Manage. The device's own calls (sync, listening, the permission list) are Devices, View to
    read and Manage to change. Listing backups is Data at View and making one Data at Use. Any other route needs Data
    at View to GET and Data at Use otherwise.
  - A call's spec may name its own grant instead (`grant: "data:manage"`); define_app refuses one naming a scope no
    one declared.
  - A call of a feature whose table has a secret column also needs Secrets in that column's scope: Use to read,
    since the value comes back, and Manage to write. A catalogue export needs it for every such column. A secret
    setting never needs it: every reader gets it hidden, and exporting it with its value is the page's alone.
  - A table whose rows' scope a column picks counts as every scope that column can give, its own included: a call on
    it needs a grant for each, at the call's level. A table whose scopes cannot be known, such as one taking its
    item's access from a table elsewhere, needs Data at Manage. An app narrows this by naming the grant on the call.
  - The calls only the owner at the page may make stay refused to every token, Full access included.
  - A new token is View only unless the owner chooses otherwise; a device's sign-in token has Full access.
  - A token made before grants is adopted once with what it could do: a full one Full access, a read-only one View in
    every part of Data, the sensitive scopes included, and Devices at View, and one kept to a `token_scopes` scope also
    what its calls need. The upgrade marks those tokens, so only they are adopted this way. A token in the
    configuration takes `grants` in the written form; an entry of the old form is read the same way by its scope.
  - A token's grants live in the daemon's database and the token in its accounts file, so restoring a backup of the
    database can leave a token made later with no grants. Such a token comes back with Full access only if it was made
    with Full access, and otherwise View only, on the ordinary part of Data alone. A restore can so lower a token's
    access; set it again on the account page.

The page leaves out what its device may not do on another, but that is for tidiness: the check is the one above.

## What a device publishes

Each device writes its list into a row that only it can write, and that row syncs to every device it gives Devices at
View. The Devices page puts these rows together and shows the whole mesh: who allows whom what. The rows are for
reading. A device acts on its own list only, never on another device's row.

## The record

Each device keeps a record of the commands it acted on, the ones it refused, and every change to its list, with who
asked and when. A device writes its record itself and no other device can change it. Commands at View reads the
commands in it, Devices at View the changes to the list.

## A lost device

- Until the owner notices, it can do what the other devices allow it and no more. As Standard: no sensitive commands,
  no secrets, no changes to anyone's list, and none of the sensitive data was ever on it.
- The owner removes it on the device the others follow, and each follower that was introduced to it drops it when it
  next asks. On a device that follows nobody, or that linked it itself, the owner removes it there.
- Lowering what it may do, instead of removing it, is made on each device: following carries no levels.
- A device that has not yet heard of the removal still allows it what it did.
- What the lost device already received stays on it: a removed device gets no more exchanges, so nothing can be
  withdrawn from it. That is the reason Standard is not sent sensitive scopes.
- If the lost device is one that others follow, whoever holds it can add devices to their lists at Standard and
  remove the ones it introduced, though not raise what any may do. The owner ends the follow on each follower, at its
  page or in its configuration. This is the reason to follow a computer that stays at home.

## What an app declares

Beside its tables and calls, an app states its scopes, and which scope each table and each command belongs to:

```ts
define_app({
  permission_scopes: {
    data: { status: {}, messages: { sensitive: true, label: "Messages" } },
    commands: { media: {}, power: { sensitive: true, label: "Suspend and shut down", wait: "10m" } },
  },
  // each command names its Commands scope, or none for the ordinary part; a feature can bring its own the same way
  commands: {
    suspend: { scope: "power", handler: async (args, { from, database, services }) => suspend_now() },
  },
});

// A synced table's access: View in a domain (data unless named) and scope (the ordinary part unless named), and a
// column whose value picks a row's scope, a value not in the map leaving the row in the table's own scope.
{ name: "chats", key_columns: ["id"], access: { scope: "status" }, row_scope: { column: "kind", scopes: { dm: "messages" } } }

// A table of rows each about one device names the column holding its id, so that device has them through own.
{ name: "device_status", key_columns: ["id"], device_column: "device" }

// Rows that only the device each names may write, whatever another device is granted.
{ name: "device_status", key_columns: ["id"], device_column: "device", device_writes_only: true }

// A column holding a secret names its Secrets scope; it syncs only sealed. A secret setting does the same.
{ name: "hosts", key_columns: ["id"], secret_columns: { deploy_key: "deploy" } }
settings: { "hosts.token": { secret: true, secret_scope: "deploy" } }
```

A table or command with no scope is in its domain's ordinary part. A command
gives a `handler`, for a request, or a `stream(stream, args, context)`, never both. Either runs on the daemon or server of the device
asked, never in a page, told the device that asked (`from`) and its name as this device's own list of devices has it
(`from_name`, undefined when it has none), this device's id and name, the database and the services.
define_app refuses at start a table, command or secret naming a scope no one declared, a command name a grant could not carry,
and a command offered twice, and a device column in a domain with no `own` (Data has one; Devices does not); opening the store
refuses a device column its table lacks, and the sync engine a table with `device_writes_only` and no device column. define_entity takes `device_column` as one of its fields, and the Drizzle
helper `synced_tables` takes `device_columns` by table name.

X-App's own command is `ping`, in the ordinary Commands scope `ping` ("Check that it answers"): the device answers
with its name and its time. The Access dialog's Ping button asks it. In the same scope is the stream `echo`, which sends
back what it is sent.

X-App's own tables: the synced settings are the sensitive Data scope `settings`, and a `secret` setting is in the
sensitive Secrets scope `settings` unless it names another; the published lists need Devices at
View; a history's versions take their item's access, the scope and the device read from the version's snapshot, or
from the item's row when the snapshot lacks it, and are sent only while the item's parents may be. Calls the page makes
to its own daemon are not checked: the page and its daemon are one device.

## What this replaces

- `token_scopes`, and the full and read-only kinds of token: a token gets grants in the same four domains.
  `token_scopes` is deprecated and still read, a token kept to one adopted with the grants its calls need.
- The agent package's own connection and login (`packages/agent`: hub, client, keys): a host is a device that follows
  its admin device and is listed there as Execute only. The code that does the work on a host stays, as handlers for
  commands.
- "Any linked device can approve a new one" in the connecting plan: a link sets what the two devices allow each
  other, and the rest of the mesh allows the new device only by following or by its own choice.
- It does not bring back users or roles. Grants belong to devices and tokens; an install still has one owner.

## Building it

Each step is its own X-App release, and nothing is removed until the apps have moved.

1. Each device's list, the templates, the published row and the Devices page. Checked in linking first.
2. Following.
3. Data checks: sync sends a peer part of the data and refuses changes outside a peer's grants.
4. Commands: the `command_requests` and `command_results` tables and the runner of the connecting plan, sealed between the two
   devices, with the check, sent at once and not on the timer; `ping` and the Ping button.
5. The `stream` call over the peer connection, opened by a command. Built between daemons and from a page, not over a
   server's https route; no migration step, since a stream stores nothing.
6. Secrets: kept out of sync and sent sealed. Built: secret settings and `secret_columns` leave ordinary sync both ways,
   and go beside each exchange sealed to a peer given Secrets at Use, taken only from one given Manage; no new
   migration step.
7. A daemon that runs without a page and takes the device it follows from its configuration. Built: a server's `sync`
   section names the devices it links with, without codes, what it allows each and the devices it follows, applied at
   start and when the file changes; no new migration step.
8. Tokens take the same grants, checked at the API and over MCP; tokens made before are adopted with what they could
   do; `token_scopes` is deprecated. Built.
9. The apps move: X-Control, X-Nix, X-Backups, X-Monitor. Then the agent package's connection and X-Control's KDE
   Connect code are removed.
