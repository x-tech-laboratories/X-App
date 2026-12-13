// Badges, chips and verdicts: short labels whose tone is written out, so meaning never rests on color alone.

import type { CSSProperties, ReactNode } from "react";

export type Tone = "good" | "warn" | "bad" | "info" | "none";

// ── Badges ───────────────────────────────────────────────────────────────────

// A state in its tone, always filled; with no tone, a fact such as "2 hours ago" or "3.2 GB", in the light fact grey.
export function Badge({ tone, title, children }: { tone?: Tone; title?: string; children: ReactNode }) {
  return <span className={tone === undefined ? "badge" : `badge tone-${tone}`} title={title}>{children}</span>;
}

// A label and its value in one badge, as on shields.io, such as Status | Succeeded or Last run | 2 hours ago: the label
// in the fact grey, the value filled in its tone for a state, or white for a plain fact.
export function SplitBadge({ label, tone, title, children }: { label: string; tone?: Tone; title?: string; children: ReactNode }) {
  return (
    <span className="split-badge" title={title}>
      <span className="badge badge-label">{label}</span>
      <Badge tone={tone}>{children}</Badge>
    </span>
  );
}

// A badge for one of a fixed set of states, each named by its text and tone.
export function StateBadge<State extends string>({ labels, state, title }: { labels: Record<State, [text: string, tone: Tone]>; state: State; title?: string }) {
  const [text, tone] = labels[state];
  return <Badge tone={tone} title={title}>{text}</Badge>;
}

// A badge showing a state's own name, such as "running" as Running, in the tone given for it.
export function ToneBadge<State extends string>({ tones, state, title }: { tones: Record<State, Tone>; state: State; title?: string }) {
  return <Badge tone={tones[state]} title={title}>{sentence_case(state)}</Badge>;
}

// Words in sentence case: a raw name's underscores as spaces, a shouted word such as "WARNING" lowered, and the first
// letter raised, so "never_enrolled" reads "Never enrolled" while "TLS only" and "OK" keep their capitals.
export function sentence_case(name: string): string {
  const spaced = name.replaceAll("_", " ");
  const words = spaced.length > 3 && spaced === spaced.toUpperCase() ? spaced.toLowerCase() : spaced;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// ── State words ──────────────────────────────────────────────────────────────

// One vocabulary of state words for every X-app: a badge is a quick status check, so each word is short and general,
// always in sentence case and always in one tone, and the same state reads and looks the same wherever it shows. What is
// particular to one state, such as what a run is waiting for, goes in the badge's detail, shown on hover and read out
// with it, or in the page around it. An app maps its own states onto these words; a missing one is added here.
export const state_words = {
  // Green: healthy, done well or present.
  ok: ["OK", "good"],
  online: ["Online", "good"],
  succeeded: ["Succeeded", "good"],
  connected: ["Connected", "good"],
  active: ["Active", "good"],
  // Amber: needs a look.
  warning: ["Warning", "warn"],
  waiting: ["Waiting", "warn"],
  offline: ["Offline", "warn"],
  not_set_up: ["Not set up", "warn"],
  // Red: broken or gone.
  failed: ["Failed", "bad"],
  error: ["Error", "bad"],
  critical: ["Critical", "bad"],
  lost: ["Lost", "bad"],
  // Blue: under way, or put forward and awaiting a decision.
  running: ["Running", "info"],
  verifying: ["Verifying", "info"],
  proposed: ["Proposed", "info"],
  // Dark grey: waiting its turn, ended by hand, or not there.
  queued: ["Queued", "none"],
  cancelled: ["Cancelled", "none"],
  stopped: ["Stopped", "none"],
  skipped: ["Skipped", "none"],
  retired: ["Retired", "none"],
  not_checked: ["Not checked", "none"],
  none: ["None", "none"],
  // No tone: nothing to see, drawn like a fact in the light fact grey, so a log of Info lines stays quiet and only its
  // warnings and errors draw the eye.
  info: ["Info", undefined],
} as const satisfies Record<string, readonly [text: string, tone: Tone | undefined]>;

export type StateWord = keyof typeof state_words;

// A state as its word from the shared vocabulary, in that word's tone, with what is particular to it as its detail on
// hover, such as "Its host's agent is away" on Waiting. A state too particular for the shared word can override its
// text, such as "waiting for agent"; the override keeps the word's tone and is shown in sentence case like every word.
export function WordBadge({ word, text, detail }: { word: StateWord; text?: string; detail?: string }) {
  const [shared, tone] = state_words[word];
  return <Badge tone={tone} title={detail}>{text === undefined ? shared : sentence_case(text)}</Badge>;
}

// A monitor's status as X-Monitor, X-Nix and X-Backups read it from a check, and its word; null before the first check.
export type MonitorStatus = "online" | "info" | "unavailable" | "warning" | "failed";

export const monitor_status_words: Record<MonitorStatus, StateWord> = { online: "online", info: "ok", warning: "warning", unavailable: "offline", failed: "failed" };

export function MonitorBadge({ status, detail }: { status: MonitorStatus | null; detail?: string }) {
  return <WordBadge word={status === null ? "not_checked" : monitor_status_words[status]} detail={detail} />;
}

// ── Chips ────────────────────────────────────────────────────────────────────

interface ChipProps {
  title?: string;
  // Makes the chip a button that picks what it names, such as a tag to filter by.
  on_click?: () => void;
  class_name?: string;
  // The item's own colour, such as a tag's, which tints and edges the chip.
  color?: string | null;
  // Draws the chip dashed, as one put there by a rule rather than by hand.
  dashed?: boolean;
  // Adds a × button that takes the chip off, named by remove_label.
  on_remove?: () => void;
  remove_label?: string;
  children: ReactNode;
}

// A chip, in its item's colour when it has one, that can pick what it names or be removed.
export function Chip({ title, on_click, class_name, color, dashed = false, on_remove, remove_label = "Remove", children }: ChipProps) {
  const chip_class = ["chip", color && "has-color", dashed && "dashed", class_name].filter(Boolean).join(" ");
  const style = color ? { "--item-color": color } as CSSProperties : undefined;
  if (on_click) return <button type="button" className={chip_class} style={style} title={title} onClick={on_click}>{children}</button>;
  return (
    <span className={chip_class} style={style} title={title}>
      {children}
      {on_remove && <button type="button" className="icon remove" aria-label={remove_label} onClick={on_remove}>×</button>}
    </span>
  );
}

// A dot in an item's own colour, set before its name.
export function ColorDot({ color }: { color: string }) {
  return <span className="color-dot" style={{ "--item-color": color } as CSSProperties} aria-hidden="true" />;
}

// A row of chips or badges, with less space between them when they sit inside a line of text.
export function Chips({ inline = false, children }: { inline?: boolean; children: ReactNode }) {
  return <span className={inline ? "chips inline-chips" : "chips"}>{children}</span>;
}

// ── Verdicts ─────────────────────────────────────────────────────────────────

// A pass, fail or not-yet verdict, such as "checks: pass".
export function Verdict({ ok, label }: { ok: boolean | null | undefined; label: string }) {
  const known = ok !== null && ok !== undefined;
  return <span className={`verdict tone-${known ? (ok ? "good" : "bad") : "none"}`}>{label}: {known ? (ok ? "pass" : "fail") : "no verdict"}</span>;
}

// ── Status pills ─────────────────────────────────────────────────────────────

interface StatusPillProps {
  // The dot's colour; busy makes it pulse while work is under way.
  tone?: Tone;
  busy?: boolean;
  label: ReactNode;
  // A button beside the text, such as Pause or Resume.
  action?: ReactNode;
  title?: string;
}

// A state dot and its text, such as "Idle" or "Researching", with an optional button, for a top bar.
export function StatusPill({ tone = "none", busy = false, label, action, title }: StatusPillProps) {
  return (
    <span className="status-pill" title={title}>
      <span className={busy ? `status-dot tone-${tone} busy` : `status-dot tone-${tone}`} aria-hidden="true" />
      <span className="status-text small">{label}</span>
      {action}
    </span>
  );
}
