// The <audio> engine on stand-in elements: loading with a part and a gain, the element's events as the engine's, a file
// fetched ahead taking over, and letting go of elements it no longer plays.

import { describe, expect, it } from "vitest";

import type { EngineEvents } from "../src/playback.ts";
import { AudioEngine, type AudioLike } from "../src/web/audio_engine.ts";

// ============================================================================
// A stand-in element
// ============================================================================

class FakeAudio implements AudioLike {
  src = "";
  currentTime = 0;
  duration = Number.NaN;
  volume = 1;
  preload = "";
  error: { code: number; message?: string } | null = null;
  paused = true;
  loads = 0;
  refuse_play: Error | null = null;
  private readonly listeners = new Map<string, Set<() => void>>();

  async play(): Promise<void> {
    if (this.refuse_play) throw this.refuse_play;
    this.paused = false;
    this.fire("playing");
  }

  pause(): void {
    const was_playing = !this.paused;
    this.paused = true;
    if (was_playing) this.fire("pause");
  }

  load(): void {
    this.loads++;
  }

  removeAttribute(name: string): void {
    if (name === "src") this.src = "";
  }

  addEventListener(type: string, listener: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  fire(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }

  listening(): number {
    return [...this.listeners.values()].reduce((total, set) => total + set.size, 0);
  }
}

function engine_on(options: { resolve?: (uri: string) => string | Promise<string> } = {}) {
  const made: FakeAudio[] = [];
  const engine = new AudioEngine({
    make_audio: () => {
      const audio = new FakeAudio();
      made.push(audio);
      return audio;
    },
    position_interval_in_milliseconds: 0,
    ...options,
  });
  const events: { event: string; payload: unknown }[] = [];
  engine.subscribe((event, payload) => events.push({ event, payload }));
  const states = () => events.filter((entry) => entry.event === "state").map((entry) => (entry.payload as EngineEvents["state"]).state);
  return { engine, made, events, states };
}

// ============================================================================
// Playing
// ============================================================================

describe("playing a file on an <audio> element", () => {
  it("loads the resolved address, plays it and reports where it is", async () => {
    const { engine, made, events, states } = engine_on({ resolve: async (uri) => `https://music.example${uri}?link=signed` });
    await engine.load("/api/stream/m1");
    const audio = made[0]!;
    expect(audio.src).toBe("https://music.example/api/stream/m1?link=signed");
    expect(audio.preload).toBe("auto");
    await engine.play();
    audio.duration = 200;
    audio.currentTime = 12.5;
    audio.fire("timeupdate");
    expect(states()).toEqual(["loading", "playing"]);
    expect(events.at(-1)).toEqual({ event: "position", payload: { position_in_milliseconds: 12_500, duration_in_milliseconds: 200_000 } });
    await engine.pause();
    expect(states().at(-1)).toBe("paused");
  });

  it("plays only the part asked for, counting from its start, and ends at its end", async () => {
    const { engine, made, events } = engine_on();
    await engine.load("/cue.flac", { start_in_milliseconds: 60_000, end_in_milliseconds: 90_000 });
    const audio = made[0]!;
    expect(audio.currentTime).toBe(60);
    await engine.play();
    audio.currentTime = 70;
    audio.fire("timeupdate");
    expect(events.at(-1)).toEqual({ event: "position", payload: { position_in_milliseconds: 10_000, duration_in_milliseconds: 30_000 } });
    audio.currentTime = 90.1;
    audio.fire("timeupdate");
    expect(events.at(-1)?.event).toBe("ended");
    expect(audio.paused).toBe(true);
    audio.fire("ended");
    expect(events.filter((entry) => entry.event === "ended")).toHaveLength(1);
    await engine.seek(5000);
    expect(audio.currentTime).toBe(65);
  });

  it("turns a gain into a lower volume, never above the file's own", async () => {
    const { engine, made } = engine_on();
    await engine.set_volume(50);
    await engine.load("/a.flac", { gain_in_decibels: -6 });
    expect(made[0]!.volume).toBeCloseTo(0.5 * 10 ** (-6 / 20));
    await engine.load("/b.flac", { gain_in_decibels: 12 });
    await engine.set_volume(100);
    expect(made[0]!.volume).toBe(1);
  });

  it("says why a file failed, and refuses play when the browser does", async () => {
    const { engine, made, events } = engine_on();
    await engine.load("/a.flac");
    const audio = made[0]!;
    audio.error = { code: 4 };
    audio.fire("error");
    expect(events.at(-1)?.payload).toEqual({ state: "error", error: "This file's format cannot be played here." });
    audio.refuse_play = new Error("NotAllowedError");
    await expect(engine.play()).rejects.toThrow("NotAllowedError");
  });

  it("does nothing on play, pause or seek with nothing loaded", async () => {
    const { engine, events } = engine_on();
    await engine.play();
    await engine.pause();
    await engine.seek(1000);
    expect(events).toEqual([]);
  });
});

// ============================================================================
// Fetching ahead
// ============================================================================

describe("the next file fetched ahead", () => {
  it("takes over when the same file is loaded next, and the old element is let go", async () => {
    const { engine, made } = engine_on();
    await engine.load("/a.flac");
    await engine.play();
    await engine.preload("/b.flac");
    const [first, ahead] = made;
    expect(ahead!.src).toBe("/b.flac");
    await engine.load("/b.flac");
    expect(made).toHaveLength(2);
    expect(first!.src).toBe("");
    expect(first!.listening()).toBe(0);
    expect(ahead!.listening()).toBeGreaterThan(0);
  });

  it("is let go when another file is loaded instead", async () => {
    const { engine, made } = engine_on();
    await engine.load("/a.flac");
    await engine.preload("/b.flac");
    await engine.load("/c.flac");
    expect(made[1]!.src).toBe("");
    expect(made[0]!.src).toBe("/c.flac");
  });

  it("stops with a fresh element and lets go of everything when disposed", async () => {
    const { engine, made, states } = engine_on();
    await engine.load("/a.flac");
    await engine.preload("/b.flac");
    await engine.stop();
    expect(states().at(-1)).toBe("idle");
    expect(made[0]!.src).toBe("");
    await engine.dispose();
    expect(made.every((audio) => audio.src === "")).toBe(true);
  });
});
