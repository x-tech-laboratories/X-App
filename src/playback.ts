// What an app's player drives: one file at a time, with the next named ahead for a gapless join. MpvEngine (mpv) plays
// it through mpv on a computer, AudioEngine (web/audio_engine) through an <audio> element in a page, and NullEngine
// plays nothing for tests. No `node:` or DOM imports.

// ── The engine ───────────────────────────────────────────────────────────────

export type EngineState = "idle" | "loading" | "playing" | "paused" | "ended" | "error";

export interface LoadOptions {
  // Plays only part of the file, such as one track of a CUE sheet or a chapter.
  start_in_milliseconds?: number | null;
  end_in_milliseconds?: number | null;
  // A loudness change, such as a ReplayGain, applied as a volume filter.
  gain_in_decibels?: number | null;
  // More of mpv's options for this file alone, such as `{ "sub-file": path }`.
  mpv_options?: Record<string, string>;
}

export interface EngineEvents {
  // At most once per position interval while playing.
  position: { position_in_milliseconds: number; duration_in_milliseconds: number | null };
  state: { state: EngineState; error?: string };
  // The file played to its end, rather than being replaced or stopped.
  ended: Record<string, never>;
}

export type EngineListener = <Name extends keyof EngineEvents>(event: Name, payload: EngineEvents[Name]) => void;

// What an app's player drives: one file at a time, with the next one named ahead for a gapless join.
export interface PlaybackEngine {
  load(uri: string, options?: LoadOptions): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  seek(position_in_milliseconds: number): Promise<void>;
  // From 0 to 100.
  set_volume(volume: number): Promise<void>;
  preload?(uri: string, options?: LoadOptions): Promise<void>;
  subscribe(listener: EngineListener): () => void;
  dispose(): Promise<void>;
}

// ── An engine for tests ──────────────────────────────────────────────────────

// Plays nothing and remembers what it was asked, for testing an app's player without mpv.
export class NullEngine implements PlaybackEngine {
  private readonly listeners = new Set<EngineListener>();
  state: EngineState = "idle";
  uri: string | null = null;
  position_in_milliseconds = 0;
  volume = 100;
  readonly loaded: string[] = [];
  readonly preloaded: string[] = [];

  private emit: EngineListener = (event, payload) => {
    for (const listener of this.listeners) listener(event, payload);
  };

  private set_state(state: EngineState): void {
    this.state = state;
    this.emit("state", { state });
  }

  async load(uri: string): Promise<void> {
    this.uri = uri;
    this.loaded.push(uri);
    this.position_in_milliseconds = 0;
    this.set_state("loading");
  }

  async play(): Promise<void> {
    this.set_state("playing");
  }

  async pause(): Promise<void> {
    this.set_state("paused");
  }

  async stop(): Promise<void> {
    this.uri = null;
    this.set_state("idle");
  }

  async seek(position_in_milliseconds: number): Promise<void> {
    this.position_in_milliseconds = position_in_milliseconds;
    this.emit("position", { position_in_milliseconds, duration_in_milliseconds: null });
  }

  async set_volume(volume: number): Promise<void> {
    this.volume = volume;
  }

  async preload(uri: string): Promise<void> {
    this.preloaded.push(uri);
  }

  subscribe(listener: EngineListener): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  async dispose(): Promise<void> {
    this.listeners.clear();
  }

  // Reports a position, as mpv does while playing.
  tick(position_in_milliseconds: number, duration_in_milliseconds: number | null = 200_000): void {
    this.position_in_milliseconds = position_in_milliseconds;
    this.emit("position", { position_in_milliseconds, duration_in_milliseconds });
  }

  // Plays the file to its end.
  finish(): void {
    this.state = "ended";
    this.emit("ended", {});
  }

  fail(message: string): void {
    this.state = "error";
    this.emit("state", { state: "error", error: message });
  }
}

