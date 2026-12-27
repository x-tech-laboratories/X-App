// The count on the app's icon, such as items due, read from one of the app's own calls at the start, after each change and every minute.

import type { DesktopSettingSpec } from "./protocol.ts";

export const icon_count_setting = "show_icon_count";

// The desktop app's switch for it, which define_app adds to the app's own.
export const icon_count_switch: Readonly<Record<string, DesktopSettingSpec>> = {
  [icon_count_setting]: { default: true, label: "Show a count on the app's icon", hint: "Shows on docks and taskbars that can draw one." },
};

export interface IconCountOptions {
  // The name of the app's call, for the log.
  name: string;
  // Makes the call, whose answer is the count.
  read: () => unknown;
  // Puts a count on the icon, or takes it off for 0; an error or an answer of false says it could not.
  show: (count: number) => unknown;
  every_ms?: number;
}

export interface IconCount {
  // Reads the count again, such as after the data changed.
  refresh(): Promise<void>;
  // Takes the count off and reads it anew, such as after another daemon was chosen.
  start_over(): Promise<void>;
  // Whether it shows at all, as the user's switch says.
  set_shown(is_shown: boolean): void;
  stop(): void;
}

export function keep_icon_count({ name, read, show, every_ms = 60_000 }: IconCountOptions): IconCount {
  let timer: ReturnType<typeof setInterval> | undefined;
  // Nothing until the first answer, since an installed page's icon may still show an earlier visit's count.
  let last: number | null = null;
  let asked = 0;
  let puts = 0;
  let has_logged = false;

  // Whether the icon took the count; one that cannot show it is no reason to disturb the user.
  async function try_show(count: number): Promise<boolean> {
    try {
      return (await show(count)) !== false;
    } catch {
      return false;
    }
  }

  // The count stands as shown while it is on its way, and is forgotten if it failed with no later one sent since, so the next read tries again.
  async function put(count: number): Promise<void> {
    if (count === last) return;
    last = count;
    const putting = ++puts;
    if (!(await try_show(count)) && putting === puts) last = null;
  }

  // An answer that is no number shows no count, and is logged once.
  function count_of(answer: unknown): number {
    if (typeof answer === "number" && Number.isFinite(answer)) return Math.max(0, Math.floor(answer));
    if (!has_logged) console.error(`The count on the app's icon comes from ${name}, which did not answer a number.`);
    has_logged = true;
    return 0;
  }

  // A daemon that does not answer leaves the last count, and an answer that a later one overtook is dropped.
  async function refresh(): Promise<void> {
    if (timer === undefined) return;
    const asking = ++asked;
    let answer: unknown;
    try {
      answer = await read();
    } catch {
      return;
    }
    if (asking === asked && timer !== undefined) await put(count_of(answer));
  }

  async function start_over(): Promise<void> {
    if (timer === undefined) return;
    void put(0);
    await refresh();
  }

  function stop(): void {
    clearInterval(timer);
    timer = undefined;
    void put(0);
  }

  return {
    refresh,
    start_over,
    set_shown: (is_shown) => {
      if (!is_shown) stop();
      else if (timer === undefined) {
        timer = setInterval(() => void refresh(), every_ms);
        void refresh();
      }
    },
    stop,
  };
}
