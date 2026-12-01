// What plays and what plays next, for a music or podcast player: the queue drained before the standing list, repeat and
// shuffle, when a listen counts as a play rather than a skip, and the next file named ahead for a gapless join. It
// decides and the PlaybackEngine plays, so the same queue runs in a daemon on mpv and in a page on an <audio> element.
// What a track is, which of its files plays and where a play is counted are the app's, through its PlayQueueSource,
// whose calls may answer at once or later, as a page's calls to its server do. No `node:` or DOM imports.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { EngineEvents, EngineState, LoadOptions, PlaybackEngine } from "./playback.ts";

// ── Types ────────────────────────────────────────────────────────────────────

export type RepeatMode = "off" | "one" | "all";

// The least a queue knows of a track.
export interface QueueTrack {
  id: string;
  length_ms: number | null;
}

// The file that plays a track: where it is, which part of it, and its loudness change.
export interface QueueMedia {
  id: string;
  uri: string;
  start_ms: number | null;
  end_ms: number | null;
  gain_db: number | null;
}

type Maybe<Value> = Value | Promise<Value>;

// The app's side of the queue.
export interface PlayQueueSource<Track extends QueueTrack> {
  track: (id: string) => Maybe<Track | null>;
  // The file that plays the track now, or null when none can, such as when its drive is unplugged.
  media: (id: string) => Maybe<QueueMedia | null>;
  // Why a track with no media cannot play, in words for the listener.
  missing: (id: string) => Maybe<string>;
  // A listen that counted as a play, or one abandoned part of the way through, at a time in Unix milliseconds.
  played: (id: string, at: number) => Maybe<void>;
  skipped: (id: string, at: number) => Maybe<void>;
}

export interface PlayQueueStatus<Track extends QueueTrack> {
  state: EngineState;
  track: Track | null;
  media: QueueMedia | null;
  position_ms: number;
  duration_ms: number | null;
  // From 0 to 100.
  volume: number;
  repeat: RepeatMode;
  shuffle: boolean;
  // The tracks put ahead of the standing list, next first.
  queue: string[];
  context_length: number;
  context_index: number;
  error?: string;
}

export interface PlayQueueEvents<Track extends QueueTrack> {
  status: PlayQueueStatus<Track>;
  position: { position_ms: number; duration_ms: number | null };
}

export type PlayQueueListener<Track extends QueueTrack> = <Name extends keyof PlayQueueEvents<Track>>(event: Name, payload: PlayQueueEvents<Track>[Name]) => void;

// ── Rules ────────────────────────────────────────────────────────────────────

// A listen counts as a play once half the track or four minutes were heard, the usual thresholds; less, abandoned past
// the first few seconds, is a skip.
export const PLAY_THRESHOLD_RATIO = 0.5;
export const PLAY_THRESHOLD_MS = 240_000;
const SKIP_AFTER_MS = 3000;
// Previous starts the track again rather than stepping back once this far in.
const RESTART_AFTER_MS = 3000;

export function counts_as_play(position_ms: number, duration_ms: number | null): boolean {
  if (position_ms >= PLAY_THRESHOLD_MS) return true;
  if (duration_ms === null || duration_ms <= 0) return false;
  return position_ms / duration_ms >= PLAY_THRESHOLD_RATIO;
}

// A shuffled order of indexes from a seed, so an order can be made again and tested.
export function shuffle_order(length: number, seed: number): number[] {
  const order = Array.from({ length }, (_, index) => index);
  let state = seed | 0 || 1;
  for (let index = length - 1; index > 0; index--) {
    state ^= state << 13;
    state |= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state |= 0;
    const other = Math.abs(state) % (index + 1);
    [order[index], order[other]] = [order[other]!, order[index]!];
  }
  return order;
}

const load_options = (media: QueueMedia): LoadOptions => ({ start_in_milliseconds: media.start_ms, end_in_milliseconds: media.end_ms, gain_in_decibels: media.gain_db });

// ── The queue ────────────────────────────────────────────────────────────────

export interface PlayQueueOptions {
  // What a counted play or skip that failed to be kept is told to, such as the log; dropped unless set.
  on_error?: (error: unknown) => void;
  now?: () => number;
}

export class PlayQueue<Track extends QueueTrack> {
  private readonly listeners = new Set<PlayQueueListener<Track>>();
  private readonly unsubscribe: () => void;

  private context: string[] = [];
  private context_index = -1;
  private order: number[] | null = null;
  private queue: string[] = [];

  private current_track: Track | null = null;
  private current_media: QueueMedia | null = null;
  private state: EngineState = "idle";
  private position_ms = 0;
  private duration_ms: number | null = null;
  private volume = 80;
  private error: string | undefined;

  repeat: RepeatMode = "off";
  shuffle = false;

  // The furthest point heard in the current track, so seeking back cannot make a play.
  private furthest_ms = 0;
  // A track ends as a play, a skip or neither, never both.
  private settled = false;
  private seed = 1;

  private readonly source: PlayQueueSource<Track>;
  private readonly engine: PlaybackEngine;
  private readonly options: PlayQueueOptions;

  constructor(source: PlayQueueSource<Track>, engine: PlaybackEngine, options: PlayQueueOptions = {}) {
    this.source = source;
    this.engine = engine;
    this.options = options;
    this.unsubscribe = engine.subscribe((event, payload) => {
      if (event === "position") {
        const position = payload as EngineEvents["position"];
        this.position_ms = position.position_in_milliseconds;
        this.duration_ms = position.duration_in_milliseconds ?? this.duration_ms;
        this.furthest_ms = Math.max(this.furthest_ms, position.position_in_milliseconds);
        this.count_play_when_heard();
        this.emit("position", { position_ms: this.position_ms, duration_ms: this.duration_ms });
      } else if (event === "state") {
        const state = payload as EngineEvents["state"];
        this.state = state.state;
        this.error = state.error;
        this.publish();
      } else if (event === "ended") {
        void this.on_ended();
      }
    });
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  // Keeps a counted play or skip, its failure told to on_error rather than stopping the music.
  private keep(work: () => Maybe<void>): void {
    void Promise.resolve()
      .then(work)
      .catch((error: unknown) => this.options.on_error?.(error));
  }

  // ── Counting ─────────────────────────────────────────────────────────────

  private count_play_when_heard(): void {
    if (this.settled || !this.current_track) return;
    if (!counts_as_play(this.furthest_ms, this.duration_ms ?? this.current_track.length_ms)) return;
    this.settled = true;
    const id = this.current_track.id;
    const at = this.now();
    this.keep(() => this.source.played(id, at));
  }

  // A track left before it counted as played; one barely begun is neither.
  private count_skip(): void {
    if (this.settled || !this.current_track || this.furthest_ms < SKIP_AFTER_MS) return;
    this.settled = true;
    const id = this.current_track.id;
    const at = this.now();
    this.keep(() => this.source.skipped(id, at));
  }

  // ── Order ────────────────────────────────────────────────────────────────

  private rebuild_order(): void {
    this.order = this.shuffle ? shuffle_order(this.context.length, this.seed) : null;
  }

  private order_position(): number {
    return this.order ? this.order.indexOf(this.context_index) : this.context_index;
  }

  private context_at(position: number): string | null {
    if (position < 0 || position >= this.context.length) return null;
    const index = this.order ? this.order[position]! : position;
    return this.context[index] ?? null;
  }

  private next_from_context(step: 1 | -1): { track_id: string; index: number } | null {
    if (this.context.length === 0) return null;
    let next = this.order_position() + step;
    if (next >= this.context.length || next < 0) {
      if (this.repeat !== "all") return null;
      next = step === 1 ? 0 : this.context.length - 1;
      // Another pass through a shuffled list takes a new order.
      if (this.shuffle) {
        this.seed = (this.seed * 1103515245 + 12345) | 0;
        this.rebuild_order();
      }
    }
    const track_id = this.context_at(next);
    if (track_id === null) return null;
    return { track_id, index: this.order ? this.order[next]! : next };
  }

  // ── The list and the queue ───────────────────────────────────────────────

  // The standing list that plays after the queue, such as the tracks a view shows, with the one playing at start_index.
  set_context(track_ids: readonly string[], start_index = -1): void {
    this.context = [...track_ids];
    this.context_index = start_index;
    this.rebuild_order();
    this.publish();
  }

  enqueue(track_ids: readonly string[], position: "end" | "next" = "end"): void {
    this.queue = position === "next" ? [...track_ids, ...this.queue] : [...this.queue, ...track_ids];
    this.publish();
  }

  dequeue(index: number): void {
    this.queue = this.queue.filter((_, place) => place !== index);
    this.publish();
  }

  // Takes the queued track at index out and puts it at to_index, or at the end when to_index is past it.
  move_in_queue(index: number, to_index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.queue.length) throw new Error(`no queued track at ${index}`);
    const rest = this.queue.filter((_, place) => place !== index);
    const to = Math.min(Math.max(0, Math.trunc(to_index)), rest.length);
    this.queue = [...rest.slice(0, to), this.queue[index]!, ...rest.slice(to)];
    this.publish();
  }

  clear_queue(): void {
    this.queue = [];
    this.publish();
  }

  // Reads the playing track again when one of these changed, so its rating and tags show as they are now.
  async reload_track(track_ids: readonly string[]): Promise<void> {
    if (!this.current_track || !track_ids.includes(this.current_track.id)) return;
    this.current_track = (await this.source.track(this.current_track.id)) ?? this.current_track;
    this.publish();
  }

  // ── Playing ──────────────────────────────────────────────────────────────

  async play_track(track_id: string, context_index = -1): Promise<void> {
    this.count_skip();
    const track = await this.source.track(track_id);
    if (!track) throw new Error(`track ${track_id} no longer exists`);
    const media = await this.source.media(track_id);
    if (!media) {
      this.current_track = track;
      this.current_media = null;
      this.state = "error";
      this.error = await this.source.missing(track_id);
      this.publish();
      return;
    }
    this.current_track = track;
    this.current_media = media;
    this.position_ms = 0;
    this.furthest_ms = 0;
    this.settled = false;
    this.duration_ms = track.length_ms;
    this.error = undefined;
    if (context_index >= 0) this.context_index = context_index;
    const started = await this.drive(async () => {
      await this.engine.load(media.uri, load_options(media));
      await this.engine.play();
    });
    if (!started) return;
    this.publish();
    // A hint that fails only costs the gapless join.
    void this.preload_next().catch(() => undefined);
  }

  // Runs an engine call, its failure becoming the error the listener sees rather than a rejection.
  private async drive(work: () => Promise<void>): Promise<boolean> {
    try {
      await work();
      return true;
    } catch (error) {
      this.state = "error";
      this.error = error instanceof Error ? error.message : String(error);
      this.publish();
      return false;
    }
  }

  private async preload_next(): Promise<void> {
    if (!this.engine.preload) return;
    const upcoming = this.peek_next();
    if (upcoming === null) return;
    const media = await this.source.media(upcoming);
    if (media) await this.engine.preload(media.uri, load_options(media));
  }

  // The track that plays after this one, without moving on.
  peek_next(): string | null {
    if (this.queue.length > 0) return this.queue[0]!;
    if (this.repeat === "one" && this.current_track) return this.current_track.id;
    const order = this.order;
    const seed = this.seed;
    const next = this.next_from_context(1)?.track_id ?? null;
    // Peeking past the end of a shuffled list must not take the new pass's order.
    this.order = order;
    this.seed = seed;
    return next;
  }

  async next(asked = true): Promise<void> {
    if (asked) this.count_skip();
    if (this.queue.length > 0) {
      const [head, ...rest] = this.queue;
      this.queue = rest;
      await this.play_track(head!);
      return;
    }
    if (this.repeat === "one" && this.current_track && !asked) {
      await this.play_track(this.current_track.id);
      return;
    }
    const target = this.next_from_context(1);
    if (!target) {
      await this.stop();
      return;
    }
    await this.play_track(target.track_id, target.index);
  }

  async previous(): Promise<void> {
    if (this.position_ms > RESTART_AFTER_MS && this.current_track) {
      await this.seek(0);
      return;
    }
    this.count_skip();
    const target = this.next_from_context(-1);
    if (!target) {
      await this.seek(0);
      return;
    }
    await this.play_track(target.track_id, target.index);
  }

  private async on_ended(): Promise<void> {
    // Reaching the end is a whole listen, even when no position report crossed the threshold.
    if (!this.settled && this.current_track) {
      this.furthest_ms = this.duration_ms ?? this.current_track.length_ms ?? PLAY_THRESHOLD_MS;
      this.count_play_when_heard();
    }
    await this.next(false);
  }

  async play(): Promise<void> {
    if (!this.current_track) {
      if ((this.queue[0] ?? this.context_at(0)) == null) return;
      await this.next(false);
      return;
    }
    // After a failure, or once the engine stopped by itself, play starts the track again.
    if (this.state === "error" || this.state === "idle") {
      await this.play_track(this.current_track.id);
      return;
    }
    await this.drive(() => this.engine.play());
  }

  async pause(): Promise<void> {
    if (this.state === "idle" || this.state === "error") return;
    await this.drive(() => this.engine.pause());
  }

  async toggle(): Promise<void> {
    if (this.state === "playing") await this.pause();
    else await this.play();
  }

  async stop(): Promise<void> {
    this.count_skip();
    await this.drive(() => this.engine.stop());
    this.current_track = null;
    this.current_media = null;
    this.position_ms = 0;
    this.state = "idle";
    this.publish();
  }

  async seek(position_ms: number): Promise<void> {
    if (!(await this.drive(() => this.engine.seek(position_ms)))) return;
    this.position_ms = position_ms;
  }

  async set_volume(volume: number): Promise<void> {
    this.volume = Math.max(0, Math.min(100, volume));
    await this.drive(() => this.engine.set_volume(this.volume));
    this.publish();
  }

  set_repeat(mode: RepeatMode): void {
    this.repeat = mode;
    this.publish();
  }

  set_shuffle(on: boolean): void {
    this.shuffle = on;
    this.rebuild_order();
    this.publish();
  }

  // ── Watching ─────────────────────────────────────────────────────────────

  status(): PlayQueueStatus<Track> {
    return {
      state: this.state,
      track: this.current_track,
      media: this.current_media,
      position_ms: this.position_ms,
      duration_ms: this.duration_ms,
      volume: this.volume,
      repeat: this.repeat,
      shuffle: this.shuffle,
      queue: [...this.queue],
      context_length: this.context.length,
      context_index: this.context_index,
      ...(this.error === undefined ? {} : { error: this.error }),
    };
  }

  subscribe(listener: PlayQueueListener<Track>): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private emit: PlayQueueListener<Track> = (event, payload) => {
    for (const listener of this.listeners) listener(event, payload);
  };

  private publish(): void {
    this.emit("status", this.status());
  }

  async dispose(): Promise<void> {
    this.unsubscribe();
    this.listeners.clear();
    await this.engine.dispose();
  }
}
