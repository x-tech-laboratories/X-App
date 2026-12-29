// Notices that fall due at set moments, such as reminders, shown by a daemon whether a window is open or not. Each check
// shows what fell due since the one before; the moment it reached is kept, so a notice that fell while the daemon was
// stopped still shows when it starts, up to half a day late.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ── Shapes ───────────────────────────────────────────────────────────────────

// One notice to show; a newer notice with the same key replaces it on screen.
export interface DueNotice {
  key: string;
  title: string;
  body: string;
  // Opened when the notice is clicked, such as the app's link to the item.
  url?: string;
  // An icon name the notifier knows, such as "app".
  icon?: string;
  // Optional notice kind for DaemonTools.notify.
  kind?: string;
}

// What shows notices: X-App's Notifier, or a stand-in in a test.
export interface NoticeShower {
  show(notice: DueNotice): unknown;
}

export interface ScheduledNoticesOptions {
  // Either a Notifier or a plain callback such as DaemonTools.notify.
  notifier?: NoticeShower;
  notify?: (notice: DueNotice) => unknown;
  // The notices that fell due after one moment and up to another, both in milliseconds since 1970.
  due: (after: number, until: number) => DueNotice[];
  // A folder (such as context.profile) in which to persist checked_until as JSON, when read/write callbacks are omitted.
  profile?: string;
  cursor_file?: string;
  // The moment the last check that showed something reached, or null when none was kept.
  read_checked_until?: () => number | null;
  write_checked_until?: (moment: number) => void;
  // How often to check, so a notice is at most this late; 30 seconds unless set.
  check_ms?: number;
  // How late a notice missed while stopped may still show; half a day unless set.
  most_late_ms?: number;
  // The clock; Date.now unless set.
  now?: () => number;
  // Told when working out or showing the notices failed; the next check tries again.
  on_error?: (error: unknown) => void;
}

// ── Cursor ───────────────────────────────────────────────────────────────────

// Persists the last checked moment in a small JSON file inside a profile folder.
export function checked_until_file(profile: string, file_name = "reminders.json"): { read: () => number | null; write: (moment: number) => void } {
  const file = join(profile, file_name);
  return {
    read: () => (existsSync(file) ? Number((JSON.parse(readFileSync(file, "utf8")) as { checked_until?: unknown }).checked_until) || null : null),
    write: (moment) => writeFileSync(file, JSON.stringify({ checked_until: moment })),
  };
}

// ── Checks ───────────────────────────────────────────────────────────────────

const half_a_day_ms = 12 * 3600 * 1000;

// Checks at once and then on a timer; returns how to stop.
export function keep_giving_scheduled_notices(options: ScheduledNoticesOptions): () => void {
  const deliver = options.notify ?? (options.notifier ? (notice: DueNotice) => options.notifier!.show(notice) : null);
  if (!deliver) throw new Error("keep_giving_scheduled_notices needs either notify or notifier.");
  const cursor = options.profile ? checked_until_file(options.profile, options.cursor_file) : null;
  const read_checked_until = options.read_checked_until ?? cursor?.read;
  const write_checked_until = options.write_checked_until ?? cursor?.write;
  const now = options.now ?? Date.now;
  const report = options.on_error ?? (() => {});
  const started = now();
  const kept = read_checked_until?.() ?? null;
  let checked_until = kept === null ? started : Math.max(kept, started - (options.most_late_ms ?? half_a_day_ms));

  function check(): void {
    const until = now();
    let notices: DueNotice[];
    try {
      notices = options.due(checked_until, until);
    } catch (error) {
      report(error);
      return;
    }
    checked_until = until;
    for (const notice of notices) {
      try {
        void Promise.resolve(deliver!(notice)).catch(report);
      } catch (error) {
        report(error);
      }
    }
    if (notices.length > 0) write_checked_until?.(until);
  }

  check();
  const timer = setInterval(check, options.check_ms ?? 30_000);
  return () => clearInterval(timer);
}
