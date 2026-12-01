// A PlaybackEngine on the page's own <audio> element, for a page that plays what its server streams, such as a music
// app in a browser or on a phone, where there is no mpv: the same PlayQueue then runs in the page. A part of a file
// plays from its start to its end with positions counted from that start, a gain becomes a lower volume (an element
// cannot play louder than its file), and the next file is fetched ahead on a second element, which takes over when it
// is loaded, so the join is as short as the browser allows.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { EngineListener, EngineState, LoadOptions, PlaybackEngine } from "../playback.ts";

// ── Types ────────────────────────────────────────────────────────────────────

// The part of an HTMLAudioElement the engine uses, so tests can hand in a stand-in.
export interface AudioLike {
  src: string;
  currentTime: number;
  readonly duration: number;
  volume: number;
  preload: string;
  readonly error: { code: number; message?: string } | null;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface AudioEngineOptions {
  // Makes an element; new Audio() unless set.
  make_audio?: () => AudioLike;
  // Turns a file's address into one the element can fetch, such as a signed link to the server; as it is unless set.
  resolve?: (uri: string) => string | Promise<string>;
  // How often the position is reported at most, in milliseconds; 250 unless set.
  position_interval_in_milliseconds?: number;
}

// What MediaError's codes mean, in words for the listener.
const media_errors: Record<number, string> = {
  1: "Playing was stopped before the file loaded.",
  2: "The file could not be fetched; check the connection to the server.",
  3: "The file could not be decoded.",
  4: "This file's format cannot be played here.",
};

// ── The engine ───────────────────────────────────────────────────────────────

interface Loaded {
  uri: string;
  start_ms: number;
  end_ms: number | null;
  gain: number;
}

export class AudioEngine implements PlaybackEngine {
  private readonly listeners = new Set<EngineListener>();
  private readonly options: AudioEngineOptions;
  private audio: AudioLike;
  private next: { audio: AudioLike; loaded: Loaded } | null = null;
  private loaded: Loaded | null = null;
  private volume = 100;
  private state: EngineState = "idle";
  private last_report = -Infinity;
  private detach: () => void = () => undefined;

  constructor(options: AudioEngineOptions = {}) {
    this.options = options;
    this.audio = this.make();
  }

  private make(): AudioLike {
    const audio = this.options.make_audio?.() ?? (new Audio() as unknown as AudioLike);
    audio.preload = "auto";
    return audio;
  }

  private emit: EngineListener = (event, payload) => {
    for (const listener of this.listeners) listener(event, payload);
  };

  private set_state(state: EngineState, error?: string): void {
    this.state = state;
    this.emit("state", error === undefined ? { state } : { state, error });
  }

  private duration_ms(): number | null {
    if (!this.loaded) return null;
    if (this.loaded.end_ms !== null) return this.loaded.end_ms - this.loaded.start_ms;
    const duration = this.audio.duration;
    return Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) - this.loaded.start_ms : null;
  }

  private apply_volume(): void {
    this.audio.volume = Math.max(0, Math.min(1, (this.volume / 100) * (this.loaded?.gain ?? 1)));
  }

  // Listens to the element now playing, and stops listening to the one before.
  private attach(audio: AudioLike): void {
    this.detach();
    const on: Record<string, () => void> = {
      playing: () => this.set_state("playing"),
      pause: () => {
        if (this.state === "playing") this.set_state("paused");
      },
      timeupdate: () => this.on_time(),
      ended: () => this.finish(),
      error: () => {
        if (!this.loaded) return;
        const error = audio.error;
        this.set_state("error", (error && media_errors[error.code]) ?? error?.message ?? "The file could not be played.");
      },
      loadedmetadata: () => {
        if (this.loaded && this.loaded.start_ms > 0 && audio.currentTime * 1000 < this.loaded.start_ms) audio.currentTime = this.loaded.start_ms / 1000;
      },
    };
    for (const [type, listener] of Object.entries(on)) audio.addEventListener(type, listener);
    this.detach = () => {
      for (const [type, listener] of Object.entries(on)) audio.removeEventListener(type, listener);
    };
  }

  private on_time(): void {
    if (!this.loaded) return;
    const absolute = this.audio.currentTime * 1000;
    if (this.loaded.end_ms !== null && absolute >= this.loaded.end_ms) {
      this.finish();
      return;
    }
    const position = Math.max(0, Math.round(absolute - this.loaded.start_ms));
    const interval = this.options.position_interval_in_milliseconds ?? 250;
    if (Math.abs(position - this.last_report) < interval) return;
    this.last_report = position;
    this.emit("position", { position_in_milliseconds: position, duration_in_milliseconds: this.duration_ms() });
  }

  private finish(): void {
    if (this.state === "ended" || !this.loaded) return;
    this.audio.pause();
    this.state = "ended";
    this.emit("ended", {});
  }

  private async describe(uri: string, options: LoadOptions | undefined): Promise<Loaded> {
    return {
      uri: await (this.options.resolve?.(uri) ?? uri),
      start_ms: options?.start_in_milliseconds ?? 0,
      end_ms: options?.end_in_milliseconds ?? null,
      gain: options?.gain_in_decibels == null ? 1 : 10 ** (options.gain_in_decibels / 20),
    };
  }

  async load(uri: string, options?: LoadOptions): Promise<void> {
    const loaded = await this.describe(uri, options);
    const ahead = this.next;
    this.next = null;
    // The file before stops without telling the listener it paused.
    this.detach();
    this.audio.pause();
    if (ahead && ahead.loaded.uri === loaded.uri && ahead.loaded.start_ms === loaded.start_ms) {
      // The file fetched ahead takes over.
      this.drop(this.audio);
      this.audio = ahead.audio;
    } else {
      if (ahead) this.drop(ahead.audio);
      this.audio.src = loaded.uri;
      this.audio.load();
    }
    this.loaded = loaded;
    this.last_report = -Infinity;
    this.attach(this.audio);
    if (loaded.start_ms > 0) this.audio.currentTime = loaded.start_ms / 1000;
    this.apply_volume();
    this.set_state("loading");
  }

  async preload(uri: string, options?: LoadOptions): Promise<void> {
    const loaded = await this.describe(uri, options);
    if (this.next) this.drop(this.next.audio);
    const audio = this.make();
    audio.src = loaded.uri;
    audio.load();
    if (loaded.start_ms > 0) audio.currentTime = loaded.start_ms / 1000;
    this.next = { audio, loaded };
  }

  async play(): Promise<void> {
    if (!this.loaded) return;
    await this.audio.play();
    if (this.state !== "playing") this.set_state("playing");
  }

  async pause(): Promise<void> {
    if (!this.loaded) return;
    this.audio.pause();
    this.set_state("paused");
  }

  async stop(): Promise<void> {
    this.loaded = null;
    this.drop(this.audio);
    this.audio = this.make();
    this.set_state("idle");
  }

  async seek(position_in_milliseconds: number): Promise<void> {
    if (!this.loaded) return;
    this.audio.currentTime = (this.loaded.start_ms + Math.max(0, position_in_milliseconds)) / 1000;
    this.last_report = -Infinity;
    this.emit("position", { position_in_milliseconds, duration_in_milliseconds: this.duration_ms() });
  }

  async set_volume(volume: number): Promise<void> {
    this.volume = Math.max(0, Math.min(100, volume));
    this.apply_volume();
  }

  subscribe(listener: EngineListener): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  // Lets go of an element, so it stops fetching.
  private drop(audio: AudioLike): void {
    if (audio === this.audio) this.detach();
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }

  async dispose(): Promise<void> {
    if (this.next) this.drop(this.next.audio);
    this.next = null;
    this.loaded = null;
    this.drop(this.audio);
    this.listeners.clear();
  }
}
