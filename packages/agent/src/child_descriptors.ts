// Descriptors a started program would otherwise inherit. Node opens its own sockets close-on-exec, but native code may
// not: the WebRTC-Direct UDP socket node-datachannel opens is one, and a program such as notify-send --wait, which runs
// until its notification closes, would hold the app's sync port for as long.

// ── Imports ──────────────────────────────────────────────────────────────────

import { closeSync, openSync, readdirSync } from "node:fs";

// ── Descriptors ──────────────────────────────────────────────────────────────

// Extra stdio entries for spawn giving each slot from 3 up `nothing` (an open /dev/null); none without /proc.
export function covered_descriptors(nothing: number, fd_folder = "/proc/self/fd"): number[] {
  let highest = 2;
  try {
    for (const name of readdirSync(fd_folder)) highest = Math.max(highest, Number(name) || 0);
  } catch {
    return [];
  }
  return Array.from({ length: highest - 2 }, () => nothing);
}

// Runs `start` with entries covering every inherited descriptor, closing its /dev/null once started.
export function with_covered_descriptors<Started>(start: (covered: number[]) => Started): Started {
  const nothing = openSync("/dev/null", "r");
  try {
    return start(covered_descriptors(nothing));
  } finally {
    closeSync(nothing);
  }
}
