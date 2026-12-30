const MAX_RETRY_AFTER_MS = 5 * 60_000;

/**
 * Convert Retry-After seconds or a future date into a delay in milliseconds, capped at five minutes.
 * Use five seconds for absent, unparseable, or past date values; now is epoch milliseconds.
 */
export function retryAfterMs(value: string | null, now = Date.now()): number {
  if (value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
    return Math.min(Number(value) * 1000, MAX_RETRY_AFTER_MS);
  const at = value ? Date.parse(value) : NaN;
  if (Number.isFinite(at) && at > now) return Math.min(at - now, MAX_RETRY_AFTER_MS);
  return 5_000;
}

/**
 * One provider's request lane: requests run one at a time, each at least its spacing after the
 * previous one ended, and none before a cooldown (a 429's Retry-After) is over.
 */
export class RequestLane {
  private queue: Promise<unknown> = Promise.resolve();
  private nextRequestAt = 0;
  private cooldownUntil = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** Hold every request until `ms` from now (later cooldowns win). */
  coolDown(ms: number): void {
    this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + ms);
  }

  /**
   * Run `request` once the lane is free, `spacingMs` after the previous one. A request whose
   * `signal` aborts while it waits is dropped without using a slot, and the ones behind it move up.
   */
  run<T>(request: () => Promise<T>, spacingMs: number, signal?: AbortSignal): Promise<T> {
    const pending = this.queue
      .catch(() => undefined)
      .then(async () => {
        for (;;) {
          signal?.throwIfAborted();
          const delay = Math.max(this.nextRequestAt, this.cooldownUntil) - this.now();
          if (delay <= 0) break;
          await new Promise<void>(resolve => {
            const done = () => {
              clearTimeout(timer);
              signal?.removeEventListener('abort', done);
              resolve();
            };
            const timer = setTimeout(done, delay);
            signal?.addEventListener('abort', done, { once: true });
          });
        }
        try {
          return await request();
        } finally {
          this.nextRequestAt = this.now() + spacingMs;
        }
      });
    this.queue = pending;
    return pending;
  }
}

interface Waiting {
  start: () => void;
  background: boolean;
}

/**
 * A request lane that allows bursts: up to `concurrency` requests at once, and at most `limit`
 * started in any `windowMs`. Background requests start only when no other request waits, and use
 * at most half of the window, so they never keep someone waiting for the limit.
 */
export class BurstLane {
  private readonly waiting: Waiting[] = [];
  /** When the requests of the current window started, oldest first. */
  private readonly starts: number[] = [];
  private running = 0;
  private cooldownUntil = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly concurrency: number,
    private readonly limit: number,
    private readonly windowMs: number
  ) {}

  /** Start no request until `ms` from now (later cooldowns win). */
  coolDown(ms: number): void {
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + ms);
  }

  /** Run `request` when the lane allows it. A request whose `signal` aborts while it waits is dropped. */
  run<T>(
    request: () => Promise<T>,
    { signal, background = false }: { signal?: AbortSignal; background?: boolean } = {}
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const leave = () => {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        reject(signal!.reason);
        this.startNext();
      };
      const entry: Waiting = {
        background,
        start: () => {
          signal?.removeEventListener('abort', leave);
          this.running += 1;
          this.starts.push(Date.now());
          request()
            .then(resolve, reject)
            .finally(() => {
              this.running -= 1;
              this.startNext();
            });
        },
      };
      signal?.addEventListener('abort', leave, { once: true });
      this.waiting.push(entry);
      this.startNext();
    });
  }

  private startNext(): void {
    clearTimeout(this.timer);
    while (this.waiting.length && this.running < this.concurrency) {
      const now = Date.now();
      while (this.starts.length && this.starts[0]! + this.windowMs <= now) this.starts.shift();
      const index = Math.max(
        0,
        this.waiting.findIndex(entry => !entry.background)
      );
      const allowed = this.waiting[index]!.background ? Math.ceil(this.limit / 2) : this.limit;
      // With the window full, the next start is when enough of its requests are old
      const oldest = this.starts[this.starts.length - allowed];
      const delay =
        Math.max(this.cooldownUntil, oldest === undefined ? 0 : oldest + this.windowMs) - now;
      if (delay > 0) {
        this.timer = setTimeout(() => this.startNext(), delay);
        return;
      }
      this.waiting.splice(index, 1)[0]!.start();
    }
  }
}

const traktLane = new RequestLane();
/**
 * Trakt counts requests without a user apart from each user's: 500 GETs every 5 minutes for the
 * app at this address (developer.trakt.tv/docs/rate-limiting). Some of it is left unused, as a
 * restart forgets what was sent.
 */
const publicTraktLane = new BurstLane(4, 450, 5 * 60_000);

/** Hold every Trakt request until `ms` from now. */
export const coolDownTrakt = (ms: number): void => {
  traktLane.coolDown(ms);
  publicTraktLane.coolDown(ms);
};

/** Run a GET that names no user (public lists). `background` ones let the others go first. */
export const withPublicTraktRequestSlot = <T>(
  request: () => Promise<T>,
  options?: { signal?: AbortSignal; background?: boolean }
): Promise<T> => publicTraktLane.run(request, options);

/** One lane shared by every account's requests, one at a time. `signal` drops a waiting request. */
export function withTraktRequestSlot<T>(
  method: string,
  request: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  return traktLane.run(request, method === 'GET' ? 300 : 1_000, signal);
}
