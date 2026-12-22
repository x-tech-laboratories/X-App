// Runs each watched item's cycle on its own timer: every `interval` (or its own idle interval), or every `job_poll` while a long run is going.

// ── Shapes ───────────────────────────────────────────────────────────────────

// What the poller drives; every item needs an id no other item takes, so their timers never collide.
export interface Watched {
  readonly id: string;
  readonly settings: { interval: number; job_poll: number };
  cycle(options?: { force_eval?: boolean }): Promise<void>;
  busy(): boolean;
  // How soon a busy one is polled again, when sooner than its job_poll.
  poll_interval?(): number;
  // How soon an idle one is cycled again, when not its interval.
  idle_interval?(): number;
}

// Where a failing cycle is reported, such as Fastify's logger.
export interface PollerLog {
  error(details: { err: unknown; id: string }, message: string): void;
}

// ── Settings ─────────────────────────────────────────────────────────────────

// How soon an item is polled after an action, so a started job's output shows without waiting a whole interval.
const soon_in_seconds = 2;

// The longest delay a Node timer holds; a longer one fires at once, which would cycle an item in a loop. A longer
// interval waits this long, cycles, and waits again, so a cycle that finds nothing to do soon is all it costs.
const longest_delay_in_seconds = Math.floor(2_147_483_647 / 1000);

// ── Poller ───────────────────────────────────────────────────────────────────

export class CyclePoller<Item extends Watched = Watched> {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly items: () => Iterable<Item>;
  private readonly log: PollerLog | null;
  private running = false;
  // The cycles running now, so stop can wait for them.
  private readonly in_flight = new Set<Promise<void>>();

  constructor(items: () => Iterable<Item>, log: PollerLog | null = null) {
    this.items = items;
    this.log = log;
  }

  start(): void {
    this.running = true;
    for (const item of this.items()) void this.tick(item);
  }

  // Starts no more cycles, and resolves once those already running have settled, so a server can close its store after.
  async stop(): Promise<void> {
    this.running = false;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    await Promise.allSettled([...this.in_flight]);
  }

  // Runs a cycle now, as a person asking for fresh facts, and starts the timer over from it.
  async refresh(item: Item): Promise<void> {
    clearTimeout(this.timers.get(item.id));
    await this.tick(item, true);
  }

  // Polls soon after an action.
  soon(item: Item): void {
    this.schedule(item, soon_in_seconds);
  }

  private tick(item: Item, force_eval = false): Promise<void> {
    const running = this.run_cycle(item, force_eval);
    this.in_flight.add(running);
    return running.finally(() => this.in_flight.delete(running));
  }

  private async run_cycle(item: Item, force_eval: boolean): Promise<void> {
    try {
      await item.cycle({ force_eval });
    } catch (error) {
      this.log?.error({ err: error, id: item.id }, "Cycle failed");
    }
    this.schedule(item, item.busy() ? (item.poll_interval?.() ?? item.settings.job_poll) : (item.idle_interval?.() ?? item.settings.interval));
  }

  private schedule(item: Item, delay_in_seconds: number): void {
    if (!this.running) return;
    clearTimeout(this.timers.get(item.id));
    const delay = Math.min(Math.max(delay_in_seconds, 0), longest_delay_in_seconds);
    this.timers.set(item.id, setTimeout(() => void this.tick(item), delay * 1000));
  }
}
