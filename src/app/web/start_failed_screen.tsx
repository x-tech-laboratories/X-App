// The screen render_app draws when the app could not start, on any host, or when drawing it failed, so a failure never
// leaves the page empty: what failed, the reason, and Try again. The phone's daemon screen (phone_runtime_screen) draws the same one.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

// ── Text ─────────────────────────────────────────────────────────────────────

export const start_failed_text = {
  title: (name: string) => `${name} could not start`,
  stopped: (name: string) => `${name} stopped`,
  try_again: "Try again",
  trying: "Trying again…",
};

// ── Screen ───────────────────────────────────────────────────────────────────

export interface StartFailedScreenProps {
  title: string;
  reason: string;
  // What else helps, such as how the phone's daemon last ended.
  details?: ReactNode;
  busy?: boolean;
  on_try_again: () => void;
}

export function StartFailedScreen({ title, reason, details, busy = false, on_try_again }: StartFailedScreenProps) {
  return (
    <div className="no-daemon" role="alert" style={{ maxWidth: "34rem", margin: "48px auto", padding: "0 var(--space-5)", display: "grid", gap: "var(--space-3)" }}>
      <h2 style={{ margin: 0, fontSize: "1.3rem", lineHeight: 1.3, color: "var(--text-heading)" }}>{title}</h2>
      <p className="tone-bad small" style={{ margin: 0, overflowWrap: "anywhere" }}>{reason}</p>
      {details}
      <div className="inline-row" style={{ marginTop: "var(--space-4)" }}>
        <button type="button" className="accent solid" disabled={busy} onClick={on_try_again}>{busy ? start_failed_text.trying : start_failed_text.try_again}</button>
      </div>
    </div>
  );
}

// ── Start ────────────────────────────────────────────────────────────────────

export function reason_of(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Draws the screen in place of the app, logging the error; Try again loads the page again.
export function show_start_failure(root: HTMLElement, name: string, error: unknown): void {
  draw_failure(createRoot(root), start_failed_text.title(name), error);
}

function draw_failure(root: Root, title: string, error: unknown): void {
  console.error(title, error);
  root.render(<StartFailedScreen title={title} reason={reason_of(error)} on_try_again={() => location.reload()} />);
}

// Draws the app; an error no part of it caught, which would make React empty the page, draws the screen instead.
export function draw_app(root: HTMLElement, name: string, app: ReactNode): void {
  const drawn = createRoot(root, { onUncaughtError: (error) => draw_failure(drawn, start_failed_text.stopped(name), error) });
  drawn.render(app);
}
