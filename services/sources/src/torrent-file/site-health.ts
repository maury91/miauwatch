/** `background` work leaves part of a site's requests to someone waiting to watch. */
export type LookupPurpose = 'interactive' | 'background';
export type SiteStatus = 'healthy' | 'slow' | 'limited' | 'refusing';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const BACKGROUND_SHARE = 0.8;
/** One slow answer is about the file asked for; this many in a row are about the site. */
const TIMEOUTS_WHEN_SLOW = 3;
/** Answers without a complaint, in minutes' worth of requests, before a site is asked more. */
const MINUTES_BEFORE_MORE = 5;
/** How fast a bad measure is forgotten, so a site that was slow gets another chance. */
const FORGET_MS = 10 * MINUTE;

/** What is kept across restarts. */
export interface SavedHealth {
  status: SiteStatus;
  /** Recent and long-term answer times. */
  recentMs: number;
  usualMs: number;
  measuredAt: number;
  /** Fading counts: about the last 50 answers. */
  answers: number;
  hits: number;
  /** What it is asked at most a minute now. */
  perMinute: number;
  untroubled: number;
  cooldownUntil: number;
  timeouts: number;
  limitedTimes: number;
  refusedTimes: number;
  troubledTimes: number;
}

/**
 * How a site is doing, learned from its answers, and when it may be asked next.
 *
 * - It limits us: half the requests from then on, and a pause (its own, when it names one).
 *   Requests grow back slowly once it stops complaining.
 * - It is slow or failing: a short pause, longer each time.
 * - It refuses us: a long pause, up to a day.
 *
 * After any pause one request tries it out before the rest follow.
 */
export class SiteHealth {
  private readonly state: SavedHealth;
  private readonly asked: number[] = [];
  private asking = 0;
  /** When it was last paused. */
  private pausedAt = -Infinity;

  constructor(
    private readonly site: { perMinute: number; typicalMs: number; typicalHitRate: number },
    private readonly now: () => number = Date.now,
    saved?: SavedHealth
  ) {
    this.state = {
      status: 'healthy',
      recentMs: site.typicalMs,
      usualMs: site.typicalMs,
      measuredAt: 0,
      answers: 0,
      hits: 0,
      perMinute: site.perMinute,
      untroubled: 0,
      cooldownUntil: 0,
      timeouts: 0,
      limitedTimes: 0,
      refusedTimes: 0,
      troubledTimes: 0,
      ...saved,
    };
    this.state.perMinute = Math.min(site.perMinute, Math.max(1, this.state.perMinute));
  }

  get status(): SiteStatus {
    return this.state.status;
  }

  save(): SavedHealth {
    return { ...this.state };
  }

  /** How long until it may be asked. */
  waitMs(purpose: LookupPurpose): number {
    const now = this.now();
    const pause = this.state.cooldownUntil - now;
    if (pause > 0) return pause;
    // Trying it out after a pause: the others wait for how that goes
    if (this.state.status !== 'healthy' && this.asking) return this.expectedMs();
    while (this.asked.length && this.asked[0] <= now - MINUTE) this.asked.shift();
    const background = purpose === 'background';
    const limit = background
      ? Math.max(1, Math.floor(this.state.perMinute * BACKGROUND_SHARE))
      : this.state.perMinute;
    const oldest = this.asked[this.asked.length - limit];
    const full = oldest === undefined ? 0 : oldest + MINUTE - now;
    // Background requests are spread over the minute rather than sent in one burst
    const last = this.asked[this.asked.length - 1];
    const spaced = background && last !== undefined ? last + MINUTE / limit - now : 0;
    return Math.max(0, full, spaced);
  }

  /** What an answer is expected to take; a bad recent measure fades back to the usual. */
  expectedMs(): number {
    const age = Math.max(0, this.now() - this.state.measuredAt);
    const { recentMs, usualMs } = this.state;
    return usualMs + (recentMs - usualMs) * Math.exp(-age / FORGET_MS);
  }

  hitRate(): number {
    // Starts from the expected rate and moves to the measured one within some ten answers
    const weight = 5;
    return (
      (this.state.hits + this.site.typicalHitRate * weight + 0.1) / (this.state.answers + weight)
    );
  }

  /** The expected time to get a file by asking this site next: the lowest goes first. */
  cost(purpose: LookupPurpose): number {
    return (this.waitMs(purpose) + this.expectedMs()) / this.hitRate();
  }

  begin(): void {
    this.asking++;
    this.asked.push(this.now());
  }

  /** Dropped `ms` after it was asked: another site had the file first, or the viewer left. */
  overtaken(ms: number): void {
    this.asking--;
    if (ms > this.expectedMs()) this.measure(ms);
  }

  answered(ms: number, hit: boolean): void {
    this.asking--;
    this.measure(ms);
    const { state } = this;
    state.answers = state.answers * 0.98 + 1;
    state.hits = state.hits * 0.98 + (hit ? 1 : 0);
    // Asked before the pause, it says nothing about whether the site is over it
    if (this.now() - ms <= this.pausedAt) return;
    state.cooldownUntil = 0;
    state.timeouts = 0;
    state.refusedTimes = 0;
    state.troubledTimes = 0;
    state.status = 'healthy';
    if (++state.untroubled >= state.perMinute * MINUTES_BEFORE_MORE) {
      state.untroubled = 0;
      state.limitedTimes = 0;
      state.perMinute = Math.min(this.site.perMinute, state.perMinute + 2);
    }
  }

  timedOut(ms: number): void {
    this.asking--;
    this.measure(ms);
    if (++this.state.timeouts >= TIMEOUTS_WHEN_SLOW) this.slowDown();
  }

  /** A failure on the site's side. */
  troubled(): void {
    this.asking--;
    this.slowDown();
  }

  limited(retryAfterMs: number | null): void {
    this.asking--;
    const { state } = this;
    state.untroubled = 0;
    state.perMinute = Math.max(2, Math.floor(state.perMinute / 2));
    state.status = 'limited';
    this.pause(
      retryAfterMs === null
        ? Math.min(6 * HOUR, MINUTE * 2 ** state.limitedTimes)
        : Math.min(24 * HOUR, Math.max(5_000, retryAfterMs))
    );
    state.limitedTimes++;
  }

  refused(): void {
    this.asking--;
    this.state.status = 'refusing';
    this.pause(Math.min(24 * HOUR, MINUTE * 5 ** this.state.refusedTimes++));
  }

  private slowDown(): void {
    this.state.status = 'slow';
    this.pause(Math.min(15 * MINUTE, 30_000 * 2 ** this.state.troubledTimes++));
  }

  private pause(ms: number): void {
    this.pausedAt = this.now();
    // Requests sent together fail together: a shorter pause never replaces a longer one
    this.state.cooldownUntil = Math.max(this.state.cooldownUntil, this.now() + ms);
  }

  private measure(ms: number): void {
    const { state } = this;
    state.recentMs = this.expectedMs() * 0.7 + ms * 0.3;
    state.usualMs = state.usualMs * 0.98 + ms * 0.02;
    state.measuredAt = this.now();
  }
}
