// The play queue's decisions, on NullEngine and a source in memory: what plays next, when a listen counts, repeat and
// shuffle, and what the listener is told when a track cannot play.

import { describe, expect, it } from "vitest";

import { NullEngine } from "../src/playback.ts";
import { counts_as_play, PlayQueue, shuffle_order, type PlayQueueSource, type QueueTrack } from "../src/play_queue.ts";

// ============================================================================
// A library in memory
// ============================================================================

interface Song extends QueueTrack {
  title: string;
}

function library(ids: string[], options: { no_file?: string[]; slow?: boolean } = {}) {
  const songs = new Map(ids.map((id) => [id, { id, title: `Song ${id}`, length_ms: 200_000 } as Song]));
  const plays: string[] = [];
  const skips: string[] = [];
  const later = <Value>(value: Value) => (options.slow ? Promise.resolve(value) : value);
  const source: PlayQueueSource<Song> = {
    track: (id) => later(songs.get(id) ?? null),
    media: (id) => later(songs.has(id) && !options.no_file?.includes(id) ? { id: `m-${id}`, uri: `/music/${id}.flac`, start_ms: null, end_ms: null, gain_db: id === "loud" ? -6 : null } : null),
    missing: (id) => `The file for ${id} is missing.`,
    played: (id) => void plays.push(id),
    skipped: (id) => void skips.push(id),
  };
  return { songs, plays, skips, source };
}

function queue_on(ids: string[], options?: Parameters<typeof library>[1]) {
  const music = library(ids, options);
  const engine = new NullEngine();
  const queue = new PlayQueue(music.source, engine, { now: () => 1000 });
  return { ...music, engine, queue };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// ============================================================================
// Rules
// ============================================================================

describe("counting a listen", () => {
  it("counts half the track or four minutes, and nothing when the length is unknown", () => {
    expect(counts_as_play(99_000, 200_000)).toBe(false);
    expect(counts_as_play(100_000, 200_000)).toBe(true);
    expect(counts_as_play(240_000, 3_600_000)).toBe(true);
    expect(counts_as_play(1000, null)).toBe(false);
  });

  it("shuffles the same way from the same seed, keeping every index", () => {
    expect(shuffle_order(8, 7)).toEqual(shuffle_order(8, 7));
    expect([...shuffle_order(8, 7)].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});

// ============================================================================
// Playing
// ============================================================================

describe("playing a track", () => {
  it("loads the track's file with its gain, starts it and names the next for a gapless join", async () => {
    const { queue, engine } = queue_on(["a", "loud"], { slow: true });
    queue.set_context(["loud", "a"]);
    await queue.play_track("loud", 0);
    await settle();
    expect(engine.loaded).toEqual(["/music/loud.flac"]);
    expect(engine.preloaded).toEqual(["/music/a.flac"]);
    expect(queue.status()).toMatchObject({ state: "playing", track: { title: "Song loud" }, media: { gain_db: -6 }, context_index: 0 });
  });

  it("says why when a track has no file, and refuses one that no longer exists", async () => {
    const { queue, engine } = queue_on(["a"], { no_file: ["a"] });
    await queue.play_track("a");
    expect(queue.status()).toMatchObject({ state: "error", error: "The file for a is missing.", track: { id: "a" } });
    expect(engine.loaded).toEqual([]);
    await expect(queue.play_track("gone")).rejects.toThrow("no longer exists");
  });

  it("turns an engine failure into the error state rather than a rejection", async () => {
    const { queue, engine } = queue_on(["a"]);
    engine.play = async () => {
      throw new Error("no audio device");
    };
    await queue.play_track("a");
    expect(queue.status()).toMatchObject({ state: "error", error: "no audio device" });
  });

  it("starts the track again on play after a failure, and pauses only what is loaded", async () => {
    const { queue, engine } = queue_on(["a"]);
    await queue.pause();
    expect(engine.state).toBe("idle");
    await queue.play_track("a");
    engine.fail("mpv quit");
    await queue.play();
    expect(engine.loaded).toEqual(["/music/a.flac", "/music/a.flac"]);
    await queue.toggle();
    expect(engine.state).toBe("paused");
  });
});

// ============================================================================
// Counting
// ============================================================================

describe("plays and skips", () => {
  it("counts a play once heard past the threshold, once, and never also a skip", async () => {
    const { queue, engine, plays, skips } = queue_on(["a", "b"]);
    queue.set_context(["a", "b"]);
    await queue.play_track("a", 0);
    engine.tick(120_000);
    engine.tick(150_000);
    await queue.next();
    await settle();
    expect(plays).toEqual(["a"]);
    expect(skips).toEqual([]);
  });

  it("counts a skip when left part way, but not when barely begun or sought back", async () => {
    const { queue, engine, skips, plays } = queue_on(["a", "b", "c"]);
    queue.set_context(["a", "b", "c"]);
    await queue.play_track("a", 0);
    engine.tick(1000);
    await queue.next();
    engine.tick(30_000);
    await queue.seek(0);
    await queue.next();
    await settle();
    expect(skips).toEqual(["b"]);
    expect(plays).toEqual([]);
  });

  it("counts a track that plays to its end even when no tick crossed the threshold", async () => {
    const { queue, engine, plays } = queue_on(["a"]);
    queue.set_context(["a"]);
    await queue.play_track("a", 0);
    engine.finish();
    await settle();
    expect(plays).toEqual(["a"]);
    expect(queue.status().state).toBe("idle");
  });

  it("tells on_error when a counted play cannot be kept, and plays on", async () => {
    const music = library(["a", "b"]);
    const errors: unknown[] = [];
    music.source.played = async () => {
      throw new Error("disk full");
    };
    const engine = new NullEngine();
    const queue = new PlayQueue(music.source, engine, { on_error: (error) => errors.push(error) });
    queue.set_context(["a", "b"]);
    await queue.play_track("a", 0);
    engine.finish();
    await settle();
    expect(errors).toHaveLength(1);
    expect(queue.status().track?.id).toBe("b");
  });
});

// ============================================================================
// Order
// ============================================================================

describe("what plays next", () => {
  it("drains the queue before the list, next-queued first", async () => {
    const { queue, engine } = queue_on(["a", "b", "c", "d"]);
    queue.set_context(["a", "b"]);
    await queue.play_track("a", 0);
    queue.enqueue(["c"]);
    queue.enqueue(["d"], "next");
    expect(queue.peek_next()).toBe("d");
    await queue.next();
    await queue.next();
    await queue.next();
    expect(engine.loaded.map((uri) => uri.slice(7, 8))).toEqual(["a", "d", "c", "b"]);
  });

  it("moves, removes and clears queued tracks", () => {
    const { queue } = queue_on(["a", "b", "c"]);
    queue.enqueue(["a", "b", "c"]);
    queue.move_in_queue(0, 9);
    expect(queue.status().queue).toEqual(["b", "c", "a"]);
    queue.dequeue(1);
    expect(queue.status().queue).toEqual(["b", "a"]);
    expect(() => queue.move_in_queue(5, 0)).toThrow("no queued track at 5");
    queue.clear_queue();
    expect(queue.status().queue).toEqual([]);
  });

  it("repeats one track when it ends, but moves on when asked", async () => {
    const { queue, engine } = queue_on(["a", "b"]);
    queue.set_context(["a", "b"]);
    queue.set_repeat("one");
    await queue.play_track("a", 0);
    engine.finish();
    await settle();
    expect(queue.status().track?.id).toBe("a");
    await queue.next();
    expect(queue.status().track?.id).toBe("b");
  });

  it("wraps around with repeat all, and stops at the end without it", async () => {
    const { queue } = queue_on(["a", "b"]);
    queue.set_context(["a", "b"]);
    await queue.play_track("b", 1);
    queue.set_repeat("all");
    await queue.next();
    expect(queue.status().track?.id).toBe("a");
    queue.set_repeat("off");
    await queue.play_track("b", 1);
    await queue.next();
    expect(queue.status()).toMatchObject({ state: "idle", track: null });
  });

  it("walks a shuffled list in the seed's order, every track once, and peeking leaves the order alone", async () => {
    const ids = ["a", "b", "c", "d", "e"];
    const { queue } = queue_on(ids);
    queue.set_context(ids);
    queue.set_shuffle(true);
    const order = shuffle_order(ids.length, 1);
    await queue.play_track(ids[order[0]!]!, order[0]);
    const heard = [queue.status().track!.id];
    for (let step = 1; step < ids.length; step++) {
      const peeked = queue.peek_next();
      await queue.next();
      expect(queue.status().track!.id).toBe(peeked);
      heard.push(queue.status().track!.id);
    }
    expect(heard).toEqual(order.map((index) => ids[index]));
  });

  it("restarts the track on previous once past three seconds, else steps back", async () => {
    const { queue, engine } = queue_on(["a", "b"]);
    queue.set_context(["a", "b"]);
    await queue.play_track("b", 1);
    engine.tick(10_000);
    await queue.previous();
    expect(engine.position_in_milliseconds).toBe(0);
    expect(queue.status().track?.id).toBe("b");
    await queue.previous();
    expect(queue.status().track?.id).toBe("a");
  });

  it("starts the list on play with nothing loaded, and does nothing with an empty one", async () => {
    const { queue, engine } = queue_on(["a"]);
    await queue.play();
    expect(engine.loaded).toEqual([]);
    queue.set_context(["a"]);
    await queue.play();
    expect(queue.status().track?.id).toBe("a");
  });
});

// ============================================================================
// Watching
// ============================================================================

describe("listening to the queue", () => {
  it("publishes the status and positions, reloads the playing track, and stops talking once disposed", async () => {
    const { queue, engine, songs } = queue_on(["a"]);
    const heard: string[] = [];
    const stop = queue.subscribe((event) => heard.push(event));
    await queue.play_track("a");
    engine.tick(5000);
    songs.get("a")!.title = "Renamed";
    await queue.reload_track(["a"]);
    expect(queue.status().track?.title).toBe("Renamed");
    await queue.set_volume(140);
    expect(queue.status().volume).toBe(100);
    expect(heard).toContain("position");
    expect(heard).toContain("status");
    stop();
    const count = heard.length;
    await queue.stop();
    expect(heard).toHaveLength(count);
    await queue.dispose();
  });
});
