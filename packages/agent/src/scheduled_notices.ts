// Notices that fall due at set moments, such as reminders, shown by a daemon whether a window is open or not. Each check
// shows what fell due since the one before; the moment it reached is kept, so a notice that fell while the daemon was
// stopped still shows when it starts, up to half a day late. On a host that sleeps, such as a phone, keep_notices_ahead
// also hands the notices still to come to the system, which shows them on time by itself.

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
  // How much it asks for attention; "normal" unless set.
  urgency?: "low" | "normal" | "critical";
  // The moment it falls due, in milliseconds since 1970; only a notice that names it can be handed to a phone ahead of time.
  at?: number;
}

// A notice whose moment is known, so the system can show it by itself.
export type TimedNotice = DueNotice & { at: number };

// What shows notices: X-App's Notifier, or a stand-in in a test.
export interface NoticeShower {
  show(notice: DueNotice): unknown;
}

export interface ScheduledNoticesOptions {
  // Either a Notifier or a plain callback such as DaemonTools.notify.
  notifier?: NoticeShower;
  notify?: (notice: DueNotice) => unknown;
  // Every notice falling due after one moment and up to another, however far apart, both in milliseconds since 1970. A phone's daemon also asks for the days to come.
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

// Checks at once and then on a timer; returns how to stop. Its notices with a moment are handed over ahead of time while a keep_notices_ahead runs in the same process.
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

  // From the last check on, so a notice that falls due between two checks stays with the system until it is shown.
  const source: NoticeSource = (horizon_ms) => {
    const until = now() + horizon_ms;
    return options.due(checked_until, until).filter((notice): notice is TimedNotice => notice.at !== undefined && notice.at > checked_until && notice.at <= until);
  };

  check();
  sources.add(source);
  keeper?.changed();
  const timer = setInterval(() => {
    check();
    keeper?.changed();
  }, options.check_ms ?? 30_000);
  return () => {
    clearInterval(timer);
    if (sources.delete(source)) keeper?.changed();
  };
}

// ── Ahead of time ────────────────────────────────────────────────────────────

type NoticeSource = (horizon_ms: number) => TimedNotice[];

export interface NoticesAheadOptions<Chosen> {
  // How far ahead notices are handed over.
  horizon_ms: number;
  // Which of the notices still to come are handed over, and in what shape.
  choose: (notices: TimedNotice[]) => Chosen[];
  // Replaces the whole set the system holds; asked again after the next change or check when it fails.
  hand_over: (notices: Chosen[]) => unknown;
  // How long changes close together are waited for; half a second unless set.
  delay_ms?: number;
  on_error?: (error: unknown) => void;
}

export interface NoticesAhead {
  // The data or the switches changed, so the notices are read again soon.
  changed: () => void;
  // Hands over a last change and then stops for good; what the system holds stays there and still shows.
  stop: () => Promise<void>;
}

// What keep_giving_scheduled_notices runs in this process, and who hands its notices over.
const sources = new Set<NoticeSource>();
let keeper: NoticesAhead | null = null;

// How long a stop waits for the system to take the last set.
const longest_last_hand_over_ms = 3000;

// Hands the notices still to come from every keep_giving_scheduled_notices in this process to the system, again after each change and check, whenever the set differs from the last; nothing before there is one to ask.
export function keep_notices_ahead<Chosen>(options: NoticesAheadOptions<Chosen>): NoticesAhead {
  const report = options.on_error ?? (() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: string | null = null;
  let stopped = false;
  // One at a time, so an older set never replaces a newer one.
  let running = Promise.resolve();

  async function hand_over(given: NoticeSource[]): Promise<void> {
    if (given.length === 0 && last === null) return;
    try {
      const chosen = options.choose(given.flatMap((source) => source(options.horizon_ms)));
      const text = JSON.stringify(chosen);
      if (text === last) return;
      last = text;
      await options.hand_over(chosen);
    } catch (error) {
      // An empty text equals no set, so the next one is handed over whatever it holds.
      last = "";
      report(error);
    }
  }

  const own: NoticesAhead = {
    changed: () => {
      // What changes while the rest of the daemon stops is left for its next start.
      if (stopped) return;
      timer ??= setTimeout(() => {
        timer = undefined;
        running = running.then(() => hand_over([...sources]));
      }, options.delay_ms ?? 500);
    },
    stop: async () => {
      if (keeper === own) keeper = null;
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      // Those of this moment, since the services that give them stop next.
      const given = [...sources];
      running = running.then(() => hand_over(given));
      // A system that never answers does not keep the daemon from stopping.
      let give_up: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([running, new Promise<void>((resolve) => (give_up = setTimeout(resolve, longest_last_hand_over_ms)))]);
      clearTimeout(give_up);
    },
  };
  keeper = own;
  own.changed();
  return own;
}
