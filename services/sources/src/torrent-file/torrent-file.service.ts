import { setTimeout as delay } from 'node:timers/promises';

import type { SourceFileRequest, SourceFileResult } from '@miauwatch/service-contracts';

import type { Store } from '../db/store';
import { isChallenge } from '../http/clearance';
import { ChallengeError, type HttpClient, type HttpOptions } from '../http/http-client';
import { normalizeHash } from '../normalize/magnet';
import type { Registry } from '../providers/registry';
import { MAX_TORRENT_BYTES } from '../providers/torrent-hash';
import { torrentInfoHash } from '../util/bencode';
import { SingleFlight } from '../util/single-flight';
import { FILE_SITES, type FileSite, type SiteAnswer } from './file-sites';
import { type LookupPurpose, type SavedHealth, SiteHealth } from './site-health';

const HEALTH_KEY = 'file-sites';
const HEALTH_TTL_MS = 7 * 24 * 3600_000;
const SAVE_EVERY_MS = 30_000;
/** How long one site gets to answer. */
const ANSWER_TIMEOUT_MS: Record<LookupPurpose, number> = { interactive: 8_000, background: 12_000 };
/** How long a lookup waits for a site it may not ask yet. */
const MAX_WAIT_MS: Record<LookupPurpose, number> = { interactive: 500, background: 10_000 };
/** When a site that has started looking for a file is worth asking again. */
const PENDING_RETRY_MS = 5 * 60_000;
/** When to ask again if some sites do not have the file and others could not be asked. */
const PARTIAL_RETRY_MS = 30 * 60_000;

interface TrackedSite {
  site: FileSite;
  health: SiteHealth;
}
type Asked = SiteAnswer | { kind: 'timeout' };
interface Question {
  tracked: TrackedSite;
  answer: Promise<Asked>;
}

function retryAfterMs(response: Response, now: number): number | null {
  const header = response.headers.get('retry-after');
  if (!header) return null;
  const at = /^\d+$/.test(header.trim()) ? now + Number(header) * 1000 : Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/**
 * Finds the source file of an info hash: at the provider that listed it, then at the sites that
 * have files by hash. Sites are asked in the order expected to give a file soonest, going by how
 * each has been answering (`SiteHealth`). For a viewer the next site is asked too as soon as one
 * takes longer than it should, and the first file wins; background lookups ask one at a time.
 */
export class TorrentFileService {
  private readonly flights = new SingleFlight();
  /** What each site is being asked: lookups of one file that overlap share it. */
  private readonly questions = new SingleFlight();
  private readonly sites: TrackedSite[];
  private savedAt = 0;

  constructor(
    private readonly http: HttpClient,
    private readonly open: (s: string) => string,
    private readonly store: Store,
    private readonly registry: Registry,
    sites: readonly FileSite[] = FILE_SITES
  ) {
    const saved = this.savedHealth();
    this.sites = sites.map(site => ({
      site,
      health: new SiteHealth(site, () => this.store.now(), saved[site.id]),
    }));
  }

  find(request: SourceFileRequest, signal: AbortSignal): Promise<SourceFileResult> {
    const hash = normalizeHash(request.hash);
    if (!hash) return Promise.resolve({ outcome: 'missing', file: null, retryInMs: null });
    const purpose = request.purpose ?? 'interactive';
    // The sites know v1 hashes only
    const sites =
      hash.length === 40
        ? this.sites.filter(({ site }) => site.mayHave?.(request.name) ?? true)
        : [];
    // A viewer never waits for a background lookup of the same file, which takes its time; nor
    // does one lookup answer for another that may ask more sites
    const key = [purpose, hash, ...sites.map(({ site }) => site.id)].join(':');
    return this.flights.runCancelable(key, signal, async shared => {
      const listed = request.fileRef
        ? await this.fromProvider(hash, request.fileRef, purpose, shared)
        : null;
      if (Buffer.isBuffer(listed))
        return { outcome: 'found', file: listed.toString('base64'), retryInMs: null };
      const result = await this.fromSites(hash, sites, purpose, shared);
      // No site has it, but its provider, which may be the only one that does, did not answer
      return result.outcome === 'missing' && listed === 'failed'
        ? { outcome: 'pending', file: null, retryInMs: PARTIAL_RETRY_MS }
        : result;
    });
  }

  /**
   * The file at the provider that listed the source, which may be the only one to have it; null
   * when it gives none, `failed` when it could not be asked or did not answer.
   */
  private async fromProvider(
    hash: string,
    fileRef: string,
    purpose: LookupPurpose,
    signal: AbortSignal
  ): Promise<Buffer | 'failed' | null> {
    let data: { url: string; provider: string };
    try {
      data = JSON.parse(this.open(fileRef));
    } catch {
      return null; // A legacy or invalid reference
    }
    try {
      const provider = (await this.registry.providers()).find(p => p.id === data.provider);
      if (!provider) return null;
      const response = await this.http.request(data.url, {
        signal,
        maxBytes: MAX_TORRENT_BYTES,
        headers: { 'accept-encoding': 'identity' },
        blockInternal: true,
        allowHosts: provider.hosts ?? [],
        ...provider.rate,
        maxRateWaitMs: 1000,
        timeoutMs: ANSWER_TIMEOUT_MS[purpose],
        beforeRequest: () => this.store.reserve(provider.id, provider.rate.dailyBudget, purpose),
      });
      if (!response.ok) return response.status === 429 || response.status >= 500 ? 'failed' : null;
      const bytes = Buffer.from(await response.arrayBuffer());
      const found = torrentInfoHash(bytes);
      // Only a v1 hash can be compared here; the backend checks every file again
      return found && (found === hash || hash.length !== 40) ? bytes : null;
    } catch {
      signal.throwIfAborted();
      return 'failed';
    }
  }

  private async fromSites(
    hash: string,
    sites: readonly TrackedSite[],
    purpose: LookupPurpose,
    signal: AbortSignal
  ): Promise<SourceFileResult> {
    const left = new Set(sites);
    const race = new AbortController();
    const raceSignal = AbortSignal.any([signal, race.signal]);
    const running = new Map<TrackedSite, Promise<{ tracked: TrackedSite; answer: Asked }>>();
    const answers: Asked[] = [];
    try {
      let askNext = true;
      while (left.size || running.size) {
        let latest: TrackedSite | undefined;
        if (askNext) {
          askNext = false;
          const asked = await this.askBest(
            left,
            hash,
            running.size ? 0 : MAX_WAIT_MS[purpose],
            purpose,
            raceSignal
          );
          if (asked) {
            const { tracked } = asked;
            latest = tracked;
            left.delete(tracked);
            running.set(
              tracked,
              asked.answer.then(answer => ({ tracked, answer }))
            );
          }
        }
        if (!running.size) break;
        const done = await this.nextAnswer(
          running,
          purpose === 'interactive' && latest && left.size ? latest.health : null,
          signal
        );
        askNext = true;
        if (!done) continue;
        running.delete(done.tracked);
        if (done.answer.kind === 'hit')
          return { outcome: 'found', file: done.answer.bytes.toString('base64'), retryInMs: null };
        answers.push(done.answer);
      }
    } finally {
      race.abort();
      for (const promise of running.values()) promise.catch(() => undefined);
      this.saveHealth();
    }
    return this.withoutFile(answers, left, sites, purpose);
  }

  /** The first answer, or null once the site asked last takes longer than it should. */
  private async nextAnswer(
    running: Map<TrackedSite, Promise<{ tracked: TrackedSite; answer: Asked }>>,
    hedge: SiteHealth | null,
    signal: AbortSignal
  ): Promise<{ tracked: TrackedSite; answer: Asked } | null> {
    if (!hedge) return Promise.race(running.values());
    const timer = new AbortController();
    const patience = Math.min(2_500, Math.max(400, hedge.expectedMs() * 2));
    try {
      return await Promise.race([
        ...running.values(),
        delay(patience, null, { signal: AbortSignal.any([signal, timer.signal]) }),
      ]);
    } finally {
      timer.abort();
    }
  }

  /**
   * Asks the site expected to give the file soonest, once it may be asked; none within
   * `maxWaitMs`. Its turn is taken at once, before another lookup can choose it too. A site that
   * is being asked for this file already takes no other turn: its one answer serves both lookups
   * and counts once for its health.
   */
  private async askBest(
    left: ReadonlySet<TrackedSite>,
    hash: string,
    maxWaitMs: number,
    purpose: LookupPurpose,
    signal: AbortSignal
  ): Promise<Question | undefined> {
    const deadline = this.store.now() + maxWaitMs;
    const keyOf = ({ site }: TrackedSite) => `${site.id}:${hash}`;
    const waitFor = (tracked: TrackedSite) =>
      this.questions.isRunning(keyOf(tracked)) ? 0 : tracked.health.waitMs(purpose);
    for (;;) {
      signal.throwIfAborted();
      const best = [...left]
        .filter(tracked => waitFor(tracked) <= Math.max(0, deadline - this.store.now()))
        .sort((a, b) => a.health.cost(purpose) - b.health.cost(purpose))[0];
      if (!best) return undefined;
      const wait = waitFor(best);
      if (wait <= 0) {
        const key = keyOf(best);
        if (!this.questions.isRunning(key)) best.health.begin();
        const answer = this.questions.runCancelable(key, signal, shared =>
          this.ask(best, hash, purpose, shared)
        );
        return { tracked: best, answer };
      }
      // Another lookup may take the turn meanwhile: look again after it
      await delay(Math.ceil(wait), undefined, { signal });
    }
  }

  private async ask(
    { site, health }: TrackedSite,
    hash: string,
    purpose: LookupPurpose,
    signal: AbortSignal
  ): Promise<Asked> {
    const { url, options } = site.request(hash);
    const before = health.status;
    const startedAt = this.store.now();
    const elapsed = () => this.store.now() - startedAt;
    const answer = await this.request(site, url, options, hash, purpose, signal).catch(error => {
      // The race is over (another site had the file), or the caller left
      if (signal.aborted) health.overtaken(elapsed());
      else health.troubled();
      throw error;
    });
    if (answer.kind === 'hit' || answer.kind === 'miss' || answer.kind === 'pending')
      health.answered(elapsed(), answer.kind === 'hit');
    else if (answer.kind === 'timeout') health.timedOut(elapsed());
    else if (answer.kind === 'limited') health.limited(answer.retryAfterMs);
    else if (answer.kind === 'refused') health.refused();
    else health.troubled();
    if (health.status !== before) {
      const why = 'why' in answer ? ` (${answer.why})` : '';
      const pause = Math.round(health.waitMs('interactive') / 1000);
      console.info(
        `Sources: file site ${site.id} is ${health.status}${why}${pause ? `, paused ${pause} s` : ''}`
      );
      this.saveHealth(true);
    }
    return answer;
  }

  private async request(
    site: FileSite,
    url: string,
    options: HttpOptions | undefined,
    hash: string,
    purpose: LookupPurpose,
    signal: AbortSignal
  ): Promise<Asked> {
    let response: Response;
    try {
      response = await this.http.request(url, {
        maxBytes: MAX_TORRENT_BYTES,
        // `SiteHealth` decides how often a site is asked
        perMinute: 600,
        blockInternal: true,
        ...options,
        headers: { 'accept-encoding': 'identity' },
        timeoutMs: ANSWER_TIMEOUT_MS[purpose],
        signal,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ChallengeError) return { kind: 'refused', why: 'bot check' };
      if ((error as { name?: string }).name === 'TimeoutError') return { kind: 'timeout' };
      return { kind: 'trouble', why: error instanceof Error ? error.message : 'request failed' };
    }
    const { status } = response;
    if (await isChallenge(response)) return { kind: 'refused', why: 'bot check' };
    if (status === 429 || (status === 503 && response.headers.has('retry-after')))
      return { kind: 'limited', retryAfterMs: retryAfterMs(response, this.store.now()) };
    if ([401, 403, 451].includes(status)) return { kind: 'refused', why: `HTTP ${status}` };
    if (status >= 500) return { kind: 'trouble', why: `HTTP ${status}` };
    return site.read(response, Buffer.from(await response.arrayBuffer()), hash);
  }

  /** Whether the file is nowhere to be found, or worth asking for again, and when. */
  private withoutFile(
    answers: readonly Asked[],
    notAsked: ReadonlySet<TrackedSite>,
    sites: readonly TrackedSite[],
    purpose: LookupPurpose
  ): SourceFileResult {
    const kinds = new Set(answers.map(({ kind }) => kind));
    if (kinds.has('pending') || kinds.has('timeout'))
      return { outcome: 'pending', file: null, retryInMs: PENDING_RETRY_MS };
    const missed = answers.filter(({ kind }) => kind === 'miss').length;
    if (missed === answers.length && !notAsked.size)
      return { outcome: 'missing', file: null, retryInMs: null };
    if (missed) return { outcome: 'pending', file: null, retryInMs: PARTIAL_RETRY_MS };
    const soonest = Math.min(...sites.map(({ health }) => health.waitMs(purpose)));
    return { outcome: 'unavailable', file: null, retryInMs: Math.max(1_000, Math.ceil(soonest)) };
  }

  private savedHealth(): Record<string, SavedHealth | undefined> {
    return (this.store.cache(HEALTH_KEY, HEALTH_KEY) ?? {}) as unknown as Record<
      string,
      SavedHealth | undefined
    >;
  }

  /** Kept across restarts, so a site that refuses or limits us is not asked afresh each time. */
  private saveHealth(changed = false): void {
    const now = this.store.now();
    if (!changed && now - this.savedAt < SAVE_EVERY_MS) return;
    this.savedAt = now;
    const health = Object.fromEntries(this.sites.map(s => [s.site.id, s.health.save()]));
    this.store.putCache(HEALTH_KEY, HEALTH_KEY, health as never, HEALTH_TTL_MS);
  }
}
