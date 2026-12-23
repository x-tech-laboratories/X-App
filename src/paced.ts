// Requests paced for services that ask for one at a time or a gap between them, such as Wikidata or MobyGames, and a
// fetch that waits out a 429's Retry-After and tries again. One pacer is shared by every client of a service.

export interface PacerOptions {
  // The least time between the starts of two requests, in milliseconds.
  gap_ms?: number;
  // Each request waits for the one before to finish, not only to start.
  one_at_a_time?: boolean;
  // The clock and the wait, for tests.
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

export type Pacer = <Result>(work: () => Promise<Result>) => Promise<Result>;

const sleep_for = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

// Runs each piece of work in its turn: a gap after the start of the one before, and after its end with one_at_a_time.
export function create_pacer({ gap_ms = 0, one_at_a_time = false, now = () => performance.now(), sleep = sleep_for }: PacerOptions = {}): Pacer {
  let next_slot = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const wait_turn = async (): Promise<void> => {
    const at = Math.max(now(), next_slot);
    next_slot = at + gap_ms;
    const wait = at - now();
    if (wait > 0) await sleep(wait);
  };
  return <Result>(work: () => Promise<Result>): Promise<Result> => {
    if (!one_at_a_time) return wait_turn().then(work);
    const next = queue.then(async () => {
      await wait_turn();
      return work();
    });
    queue = next.catch(() => undefined);
    return next;
  };
}

export type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface RetryOptions {
  retries?: number;
  // The longest a Retry-After is waited, in milliseconds; a longer one is cut to it.
  longest_wait_ms?: number;
  // The wait when a 429 names none, in milliseconds.
  default_wait_ms?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}

// How long a Retry-After asks for, in milliseconds, from its seconds or its HTTP date; null when it names neither.
export function retry_after_ms(header: string | null, now = Date.now()): number | null {
  if (header === null || header.trim() === "") return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

// A fetch that, told 429 Too Many Requests, waits as long as the service says and tries again, the last answer handed on.
export function patient_fetch(fetcher: Fetcher, { retries = 3, longest_wait_ms = 30_000, default_wait_ms = 5_000, sleep = sleep_for, now = Date.now }: RetryOptions = {}): Fetcher {
  return async (input, init) => {
    for (let attempt = 0; ; attempt++) {
      const response = await fetcher(input, init);
      if (response.status !== 429 || attempt >= retries) return response;
      await sleep(Math.min(longest_wait_ms, retry_after_ms(response.headers.get("retry-after"), now()) ?? default_wait_ms));
    }
  };
}
