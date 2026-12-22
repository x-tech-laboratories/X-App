---
title: Media
description: A player split into a play queue and an engine, streaming from a server, playlist files and drawing the player.
sidebar:
  order: 18
---

# Media

For an app that plays sound or video, such as music or podcasts. X-App splits a player in two: a `PlayQueue` decides
what plays and what plays next, and a `PlaybackEngine` plays one file at a time. The same queue runs in a daemon on
mpv and in a page on an `<audio>` element, and a server streams the files with ranges and signed links.

## What the app writes

The app's side of the queue is a `PlayQueueSource`: what a track is, which file plays it, and where a play is counted.
Each call may answer at once or with a promise, as a page's calls to its server do.

```ts
import { PlayQueue, type PlayQueueSource, type QueueTrack } from "@x-tech-laboratories/x-app/play_queue";
import { MpvEngine } from "@x-tech-laboratories/x-app/mpv";

interface Track extends QueueTrack {
  title: string;
}

const source: PlayQueueSource<Track> = {
  track: (id) => read_track(id), // the app's own: { id, length_ms, title } or null
  media: (id) => ({ id, uri: path_of(id), start_ms: null, end_ms: null, gain_db: null }),
  missing: () => "The drive holding this track is not connected.",
  played: (id, at) => count_play(id, at),
  skipped: (id, at) => count_skip(id, at),
};

const queue = new PlayQueue(source, new MpvEngine({ socket_name: "x-music" }));
queue.set_context(album_track_ids);
await queue.play_track(album_track_ids[0]!, 0);
```

`QueueMedia` can play part of a file (`start_ms`, `end_ms`), such as one track of a CUE sheet, and carry a loudness
change (`gain_db`), such as a ReplayGain.

## What the queue does by itself

- Plays the queue (`enqueue(ids, "end" | "next")`, `dequeue`, `move_in_queue`, `clear_queue`) before the standing list
  set with `set_context`, such as the tracks a view shows.
- `set_repeat("off" | "one" | "all")` and `set_shuffle(on)`; a shuffled order comes from a seed, so it can be made again.
- Counts a listen as a play once it reaches half the track or four minutes (`counts_as_play`), and calls `played`;
  a track left after three seconds or more, before it counted, calls `skipped`.
- `previous()` starts the track again once three seconds in, rather than stepping back.
- Names the next file to the engine ahead of time, so the join is gapless where the engine allows.
- `status()` and `subscribe(listener)` give the state, track, position, volume, repeat, shuffle and queue for the
  page to draw; `play`, `pause`, `toggle`, `stop`, `seek`, `next` and `set_volume` drive it.

## Engines

- `mpv`: `MpvEngine` runs mpv as a program of its own over its JSON IPC socket, so an app gets every format, precise
  seeking and gapless playback without a native library. mpv starts on first use and restarts after it fails or exits.
  Sound only unless `video: true`, which shows mpv's own window. `find_mpv` finds the program.
- `web/audio_engine`: `AudioEngine` plays on the page's own `<audio>` element, for a browser or a phone where there is
  no mpv. `resolve(uri)` turns a file's address into one the element can fetch, such as a signed link (below). A gain
  becomes a lower volume, since an element cannot play louder than its file, and the next file loads on a second
  element that takes over.
- `playback`: the `PlaybackEngine` interface the two share, and `NullEngine`, which plays nothing and remembers what it
  was asked, for testing an app's player without mpv.

## Streaming from a server

An `<audio>` or `<video>` element cannot send a token, and it seeks by asking for byte ranges. The app streams media
through a route of its own and names its path start in `routes.media_prefixes` (see
[services and jobs](./services-and-jobs.md)):

```ts
import { send_file_ranges } from "@x-tech-laboratories/x-app/server/file_ranges";

await run_server(app, {
  web_folder,
  routes: {
    media_prefixes: ["/api/stream/"],
    register: (server) => {
      server.get<{ Params: { id: string } }>("/api/stream/:id", (request, reply) => send_file_ranges(request, reply, path_of(request.params.id)));
    },
  },
});
```

- `server/file_ranges`: `send_file_ranges(request, reply, path)` answers a range with 206, the whole file with 200,
  HEAD with the size alone and a range past the end with 416. The media type comes from the extension unless `type` is
  set. The route decides which file a request may have; this only sends it.
- `server/media_links`: the server makes links that carry their own sign-in for the paths under `media_prefixes`. Each
  lets a GET of that one path in, read-only, for twelve hours; a restart ends every link.
- The page asks for one with `page().media_src("/api/stream/" + id)`: the path itself in a browser, whose sign-in it
  carries, and a signed link on a device working on the server from elsewhere. It is unset where no server streams.
  An `AudioEngine` takes it as its `resolve`:

```ts
const engine = new AudioEngine({ resolve: (uri) => page().media_src!(uri) });
```

## Playlist files

`playlist_files` reads and writes M3U and M3U8, PLS and XSPF, with nothing of Node or a DOM, so a page, a phone and a
server read them alike. `read_playlist_file(text, path)` gives the file's `name` and its `entries` resolved against
the playlist's own folder; `write_playlist_file(format, name, entries)` writes `PlaylistEntry` rows (`path`, `title`,
`artist`, `length_ms`). `playlist_format(path)` names the format from the extension.

## Drawing it

The cover, tile and grid widgets in `web/react/media` and the `VolumeButton` in `web/react/volume` are listed in the
widgets guide. A player bar or a now-playing page draws from the queue's `status()`.

## Modules

- `play_queue`, `playback`, `mpv`, `web/audio_engine`
- `server/file_ranges`, `server/media_links`, `app/services` (`media_prefixes`)
- `playlist_files`
- `web/react/media`, `web/react/volume`
