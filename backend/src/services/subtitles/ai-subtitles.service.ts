import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { logger } from '@logger';

import type { ConfigService, ServiceInstanceStatus } from '@mytypes/configuration';
import type { CatalogClientService } from '@services/catalog/catalog-client.service';
import type { RequestService } from '@services/request/request.service';

import {
  characterLimit,
  CONTEXT_CUES,
  cueRanges,
  type MovieContext,
  normalizeText,
  parseSourceCues,
  PROMPT_VERSION,
  RANGE_SECONDS,
  rangeOf,
  rememberFacts,
  rememberNames,
  restoreTurns,
  ROLES_PROMPT,
  type SourceCue,
  sourceHash,
  TARGET_LANGUAGES,
  type TargetLanguage,
  translatePrompt,
  turns,
  withGenders,
  wrapText,
} from './ai-subtitle-text';
import {
  abortableSleep,
  FailedAnswerError,
  type OpenRouterAnswer,
  OpenRouterClient,
  SpendingLedger,
  type TranslationPause,
  TranslationPausedError,
} from './openrouter.client';

const SCOPE = 'AiSubtitles';
/** Works out who speaks: right for more lines than the other model tried. */
const ANALYSIS_MODEL = 'deepseek/deepseek-v4.1-flash-1214';
const DEFAULT_MODEL = 'openai/gpt-6-luna';
/** Ranges translated past the one a viewer is in: about 8 minutes. */
const RANGES_AHEAD = 4;
/** Paid requests for one stage of one range, repairs included. */
const MAX_ATTEMPTS = 4;
/** A range whose attempts were used up may be tried again after this long. */
const RETRY_FAILED_AFTER_MS = 60 * 60_000;
/** A viewer who stopped asking is no longer translated for. */
const VIEWER_TTL_MS = 35_000;
/** How long a track waits after its account, limit or provider stopped it. */
const PAUSE_MS = 60_000;
/** Before a range whose text couldn't be read yet (mostly: not downloaded) is tried again. */
const RETRY_READ_MS = 5000;
const IDLE_TRACK_TTL_MS = 10 * 60_000;
const MAX_CAST = 60;
const MAX_PARSED = 8;

export type TranslationRangeStatus = 'failed' | 'idle' | 'pending' | 'ready';

export interface AiTranslation {
  /** The translated cues around the position; ranges still missing have none. */
  cues: { start: number; end: number; text: string }[];
  /**
   * The ranges around the position that hold dialogue, in seconds. Of a windowed track, ranges
   * ahead whose text wasn't read yet are left out.
   */
  ranges: { start: number; end: number; status: TranslationRangeStatus }[];
  /** Why nothing new is being translated, although it was asked for. */
  paused: TranslationPause | null;
}

/** A track inside the video, whose text can only be read a stretch at a time. */
export interface WindowedText {
  /** Identifies the track for good: the same ID always has the same text. */
  id: string;
  /**
   * The normalized WebVTT of `RANGE_SECONDS` from `start`, or null when it can't be read yet.
   * `atPlayhead` may wait for the video there; other stretches are read only once downloaded.
   */
  read: (start: number, atPlayhead: boolean) => Promise<string | null>;
}

/** What is watched. Its details help the translation. */
export type TranslatedTitle =
  | { kind: 'episode'; showMediaId: number; seasonNumber: number; episodeNumber: number }
  | { kind: 'movie'; mediaId: number; title: string };

export interface TranslationRequest {
  /** The English track: its whole text as normalized WebVTT, or how to read it. */
  text: WindowedText | string;
  language: TargetLanguage;
  title: TranslatedTitle;
  /** The playhead, in seconds. */
  position: number;
  /** Identifies the playback asking. */
  viewer: string;
  /** The viewer chose this track: translate what is missing. Otherwise only stored text is read. */
  generate: boolean;
}

/** Paid attempts at a stage of a range that brought nothing. */
interface Attempts {
  count: number;
  at: number;
}

interface StoredRoles {
  roles: string[];
  /** Facts about the characters, gathered up to and including the range. */
  registry: Record<string, string>;
}

interface StoredTranslation {
  texts: string[];
  /** Names and their renderings, gathered up to and including the range. */
  glossary: Record<string, string>;
}

/** The ranges of one stage of a track: what is stored, and what failed. */
interface Stage<T> {
  /** File names start with it; it names everything the result depends on besides the source. */
  prefix: string;
  done: Map<number, T>;
  attempts: Map<number, Attempts>;
}

/** An English track. Who speaks is worked out once, for every language it is translated into. */
interface Source {
  directory: string;
  /** The cues starting in each range. A windowed track's ranges are added as they are read. */
  ranges: Map<number, SourceCue[]>;
  /** Reads a windowed track's text; null when `ranges` is the whole track. */
  read: WindowedText['read'] | null;
  reading: Map<number, Promise<void>>;
  /** When a range that couldn't be read may be tried again. */
  readAgainAt: Map<number, number>;
  analysis: Stage<StoredRoles>;
  analyzing: Map<number, Promise<StoredRoles | null>>;
  /** What couldn't be written, by file name: kept to be written before more is paid for. */
  unsaved: Map<string, unknown>;
  context: Promise<MovieContext> | null;
}

interface Track {
  source: Source;
  language: TargetLanguage;
  model: string;
  translation: Stage<StoredTranslation>;
  /** The range each is in, and `wanted`: the ones each needs, the most urgent first. */
  viewers: Map<string, { range: number; wanted: number[]; seenAt: number }>;
  working: Promise<void> | null;
  paused: TranslationPause | null;
  resumeAt: number;
  usedAt: number;
}

/** The value of the nearest range before `range`: what a range translated after a seek builds on. */
function nearestBefore<T>(done: ReadonlyMap<number, T>, range: number): T | undefined {
  let nearest = -1;
  for (const index of done.keys()) if (index < range && index > nearest) nearest = index;
  return done.get(nearest);
}

const isTextRecord = (value: unknown): value is Record<string, string> =>
  !!value &&
  typeof value === 'object' &&
  Object.values(value).every(entry => typeof entry === 'string');

const isTextList = (value: unknown, length: number): value is string[] =>
  Array.isArray(value) &&
  value.length === length &&
  value.every(entry => typeof entry === 'string' && entry);

const isCueList = (value: unknown): value is SourceCue[] =>
  Array.isArray(value) &&
  value.every(
    cue =>
      Number.isFinite(cue?.start) &&
      Number.isFinite(cue?.end) &&
      typeof cue?.text === 'string' &&
      !!cue.text
  );

/** Files of a windowed track's text, by range. The version covers how its cues are read. */
const CUES_PREFIX = `cues-v${PROMPT_VERSION}`;

const windowedHash = (id: string): string =>
  createHash('sha256').update(`windowed:${id}`).digest('hex').slice(0, 40);

export interface AiSubtitlesServiceOptions {
  config: ConfigService;
  requestService: Pick<RequestService, 'request'>;
  catalog: Pick<
    CatalogClientService,
    'getEpisodeCast' | 'getMovie' | 'getMovieCast' | 'getSeason' | 'getTVShow'
  >;
  now?: () => number;
  sleep?: typeof abortableSleep;
}

/**
 * Translates English subtitle tracks while they are watched. A track is cut into fixed ranges;
 * the ranges at and just after each viewer's playhead are translated, nearest first, and stored
 * for good. Work happens only while a viewer who chose the track keeps asking for it, so it needs
 * no queue that outlives the server: the next request carries on from what is stored.
 */
export class AiSubtitlesService {
  readonly testable = true as const;
  private status: ServiceInstanceStatus = { status: 'ready' };
  private readonly config: ConfigService;
  private readonly catalog: AiSubtitlesServiceOptions['catalog'];
  private readonly now: () => number;
  private readonly sleep: typeof abortableSleep;
  private readonly client: OpenRouterClient;
  private readonly tracks = new Map<string, Promise<Track>>();
  private readonly sources = new Map<string, Promise<Source>>();
  /** Recently asked tracks by their text, which the subtitle service keeps in memory. */
  private readonly parsed = new Map<string, { hash: string; cues: SourceCue[] }>();
  private readonly stopping = new AbortController();

  constructor({ config, requestService, catalog, now, sleep }: AiSubtitlesServiceOptions) {
    this.config = config;
    this.catalog = catalog;
    this.now = now ?? Date.now;
    this.sleep = sleep ?? abortableSleep;
    this.client = new OpenRouterClient({
      requestService,
      apiKey: () => this.apiKey(),
      monthlyLimit: () => config.get('AI_SUBTITLES_MONTHLY_LIMIT') ?? 0,
      ledger: new SpendingLedger(() => join(this.directory(), 'spending.json'), this.now),
      sleep: this.sleep,
    });
  }

  /** Whether AI tracks are offered. */
  enabled(): boolean {
    return !!this.apiKey();
  }

  getStatus(): ServiceInstanceStatus {
    return this.status;
  }

  async testConfiguration() {
    const key = this.apiKey();
    if (!key) return { success: true, message: 'AI subtitles are off: no OpenRouter key is set.' };
    const accepted = await this.client.checkKey(key);
    return {
      success: accepted === true,
      mode: 'live' as const,
      message:
        accepted === true
          ? 'OpenRouter accepted the key.'
          : accepted === false
            ? 'OpenRouter rejected the key.'
            : 'OpenRouter could not be reached.',
    };
  }

  /** Applies saved settings. Only a key OpenRouter rejects fails: an outage says nothing about it. */
  async reload(): Promise<void> {
    const key = this.apiKey();
    const rejected = !!key && (await this.client.checkKey(key)) === false;
    this.status = rejected
      ? { status: 'error', errorMessage: 'OpenRouter rejected the key.', error: null }
      : { status: 'ready' };
    for (const pending of this.tracks.values()) {
      const track = await pending.catch(() => null);
      if (track) track.resumeAt = 0;
    }
  }

  async close(): Promise<void> {
    this.stopping.abort();
    const tracks = await Promise.allSettled(this.tracks.values());
    await Promise.allSettled(
      tracks.map(async track => {
        if (track.status !== 'fulfilled') return;
        await track.value.working;
        await this.writeUnsaved(track.value.source);
      })
    );
  }

  /** What is translated around the position, setting off what is missing when `generate`. */
  async translate(request: TranslationRequest): Promise<AiTranslation> {
    const { text } = request;
    const { hash, cues } =
      typeof text === 'string' ? this.parse(text) : { hash: windowedHash(text.id), cues: null };
    this.dropIdleTracks();
    const model = this.config.get('AI_SUBTITLES_MODEL') ?? DEFAULT_MODEL;
    const track = await this.track(hash, cues, request.language, model);
    // The latest request's: it reads through the playback that is asking
    if (typeof text !== 'string') track.source.read = text.read;
    const range = rangeOf(request.position);
    const wanted = this.wantedRanges(track.source, request.position);
    track.usedAt = this.now();
    if (request.generate) {
      track.viewers.set(request.viewer, { range, wanted, seenAt: this.now() });
      this.start(track, request.title);
    }
    return this.view(track, wanted, range, request.generate);
  }

  /**
   * The ranges needed at `position`, the most urgent first: its own, earlier ones with a cue
   * still up, then the ones ahead. Those known to have no dialogue are left out.
   */
  private wantedRanges(source: Source, position: number): number[] {
    const current = rangeOf(position);
    const stillUp = [...source.ranges]
      .filter(([range, cues]) => range < current && cues.some(cue => cue.end > position))
      .map(([range]) => range)
      .sort((left, right) => right - left);
    const ahead = Array.from({ length: RANGES_AHEAD }, (_, index) => current + index + 1);
    return [current, ...stillUp, ...ahead].filter(range => this.mayHaveDialogue(source, range));
  }

  /** Whether a range has dialogue, as far as is known: a windowed track's may not be read yet. */
  private mayHaveDialogue({ ranges, read }: Source, range: number): boolean {
    const cues = ranges.get(range);
    return cues ? cues.length > 0 : !!read;
  }

  private view(
    track: Track,
    wanted: readonly number[],
    current: number,
    generate: boolean
  ): AiTranslation {
    const { source, translation } = track;
    const paused = generate && !track.working ? track.paused : null;
    const result: AiTranslation = { cues: [], ranges: [], paused };
    // The range before too, if stored: a viewer who delays the subtitles still sees its last cues
    const shown = [...new Set([current - 1, ...wanted])].sort((left, right) => left - right);
    for (const range of shown) {
      const cues = source.ranges.get(range);
      if (cues ? !cues.length : !(source.read && range === current)) continue;
      const stored = translation.done.get(range);
      let status: TranslationRangeStatus = 'idle';
      if (stored) status = 'ready';
      else if (this.gaveUp(source.analysis, range) || this.gaveUp(translation, range))
        status = 'failed';
      else if (generate && !paused && wanted.includes(range)) status = 'pending';
      result.ranges.push({
        start: range * RANGE_SECONDS,
        end: (range + 1) * RANGE_SECONDS,
        status,
      });
      stored?.texts.forEach((text, index) => {
        const cue = cues![index];
        result.cues.push({ start: cue.start, end: cue.end, text: wrapText(text) });
      });
    }
    return result;
  }

  /* ------------------------------------------------------------------ work */

  private start(track: Track, title: TranslatedTitle): void {
    if (track.working || this.stopping.signal.aborted || this.now() < track.resumeAt) return;
    if (this.nextRange(track) === undefined && !track.source.unsaved.size) {
      track.paused = null;
      return;
    }
    track.working = this.work(track, title).finally(() => {
      track.working = null;
    });
  }

  /** The missing range most urgent to a viewer still watching. */
  private nextRange(track: Track): number | undefined {
    let next: number | undefined;
    let closest = Infinity;
    for (const [viewer, { wanted, seenAt }] of track.viewers) {
      if (this.now() - seenAt > VIEWER_TTL_MS) {
        track.viewers.delete(viewer);
        continue;
      }
      for (const [order, candidate] of wanted.entries()) {
        if (order >= closest) break;
        if (
          !this.mayHaveDialogue(track.source, candidate) ||
          (!track.source.ranges.has(candidate) && this.readsLater(track.source, candidate)) ||
          track.translation.done.has(candidate) ||
          this.gaveUp(track.translation, candidate) ||
          this.gaveUp(track.source.analysis, candidate)
        )
          continue;
        next = candidate;
        closest = order;
      }
    }
    return next;
  }

  private async work(track: Track, title: TranslatedTitle): Promise<void> {
    try {
      await this.writeUnsaved(track.source);
      track.paused = null;
      let range: number | undefined;
      while ((range = this.nextRange(track)) !== undefined) {
        this.stopping.signal.throwIfAborted();
        if (!track.source.ranges.has(range)) {
          const atPlayhead = [...track.viewers.values()].some(viewer => viewer.range === range);
          await this.readRange(track.source, range, atPlayhead);
          continue;
        }
        // What comes next helps to tell who speaks: used when it is at hand
        if (!this.readsLater(track.source, range + 1))
          await this.readRange(track.source, range + 1, false);
        await this.translateRange(track, range, title);
        track.paused = null;
      }
    } catch (error) {
      if (this.stopping.signal.aborted) return;
      track.paused = error instanceof TranslationPausedError ? error.reason : 'unavailable';
      track.resumeAt = this.now() + PAUSE_MS;
      logger.warn(
        SCOPE,
        `Translation into ${TARGET_LANGUAGES[track.language]} stopped for now`,
        error instanceof Error ? error.message : error
      );
    }
  }

  private readsLater(source: Source, range: number): boolean {
    return this.now() < (source.readAgainAt.get(range) ?? 0);
  }

  /** Reads a windowed track's range, unless it is known or can't be read yet. */
  private readRange(source: Source, range: number, atPlayhead: boolean): Promise<void> {
    const { read, ranges, reading } = source;
    if (!read || ranges.has(range)) return Promise.resolve();
    const pending = reading.get(range);
    if (pending) return pending;
    const task = (async () => {
      const vtt = await read(range * RANGE_SECONDS, atPlayhead).catch((error: unknown) => {
        logger.debug(
          SCOPE,
          `Range ${range} can't be read yet`,
          error instanceof Error ? error.message : error
        );
        return null;
      });
      if (vtt === null) {
        source.readAgainAt.set(range, this.now() + RETRY_READ_MS);
        return;
      }
      const cues = parseSourceCues(vtt).filter(cue => rangeOf(cue.start) === range);
      ranges.set(range, cues);
      // Kept with its translation, which can then be shown without reading the video again
      await this.write(source, `${CUES_PREFIX}-${range}.json`, cues);
    })().finally(() => reading.delete(range));
    reading.set(range, task);
    return task;
  }

  /** Who speaks in the range, worked out once however many languages ask at the same time. */
  private analyze(
    source: Source,
    range: number,
    title: TranslatedTitle
  ): Promise<StoredRoles | null> {
    const stored = source.analysis.done.get(range);
    if (stored) return Promise.resolve(stored);
    const pending = source.analyzing.get(range);
    if (pending) return pending;
    const analyzing = (async () => {
      const context = await this.titleContext(source, title);
      const target = source.ranges.get(range)!;
      const registry = nearestBefore(source.analysis.done, range)?.registry ?? {};
      const answer = await this.attempt(source, source.analysis, range, () =>
        this.client.ask(
          {
            model: ANALYSIS_MODEL,
            system: ROLES_PROMPT,
            payload: {
              movie: context,
              registry,
              before: this.contextBefore(source, range),
              target: Object.fromEntries(target.entries()),
              after: this.contextAfter(source, range),
            },
            field: 'roles',
            extra: 'updates',
          },
          this.stopping.signal
        )
      );
      if (!answer) return null;
      const result: StoredRoles = {
        roles: target.map((_, index) => answer.texts[index]),
        registry: rememberFacts(
          registry,
          answer.extra,
          target.map(cue => cue.text)
        ),
      };
      await this.store(source, source.analysis, range, result);
      return result;
    })().finally(() => source.analyzing.delete(range));
    source.analyzing.set(range, analyzing);
    return analyzing;
  }

  private async translateRange(track: Track, range: number, title: TranslatedTitle): Promise<void> {
    const { source, translation, language, model } = track;
    const analysis = await this.analyze(source, range, title);
    if (!analysis) return;
    const context = await this.titleContext(source, title);
    const cues = source.ranges.get(range)!;
    const glossary = nearestBefore(translation.done, range)?.glossary ?? {};
    const target = cues.map((cue, index) => ({
      ...cue,
      roles: withGenders(analysis.roles[index], context.actor_gender_hints),
      max_chars: characterLimit(cue),
    }));
    const ask = (entries: Record<string, (typeof target)[number]> | typeof target) =>
      this.client.ask(
        {
          model,
          system: translatePrompt(TARGET_LANGUAGES[language]),
          payload: {
            movie: context,
            registry: analysis.registry,
            glossary,
            before: this.contextBefore(source, range, translation),
            target: Object.fromEntries(Object.entries(entries)),
            after: this.contextAfter(source, range),
          },
          field: 'translations',
          extra: 'names',
        },
        this.stopping.signal
      );
    const read = (answer: OpenRouterAnswer, index: number): string =>
      restoreTurns(cues[index].text, normalizeText(answer.texts[index]));

    const answer = await this.attempt(source, translation, range, async () => {
      const found = await ask(target);
      // Only markup or control characters is no translation
      if (!cues.every((_, index) => read(found, index)))
        throw new FailedAnswerError(`${model} left a cue empty`);
      return found;
    });
    if (!answer) return;
    const texts = cues.map((_, index) => read(answer, index));

    // A cue with fewer speakers than its source may have lost a line: those are asked for once more
    const lacksTurn = (index: number, text: string) =>
      turns(text).length < turns(cues[index].text).length;
    const lacking = texts.flatMap((text, index) => (lacksTurn(index, text) ? [index] : []));
    if (lacking.length && this.attemptsAt(translation, range) + 2 <= MAX_ATTEMPTS) {
      try {
        const repaired = await ask(
          Object.fromEntries(lacking.map(index => [index, target[index]]))
        );
        for (const index of lacking) {
          const text = read(repaired, index);
          if (text && !lacksTurn(index, text)) texts[index] = text;
        }
      } catch (error) {
        // The first answer has every cue, and is used as it is
        this.stopping.signal.throwIfAborted();
        if (!(error instanceof FailedAnswerError || error instanceof TranslationPausedError))
          throw error;
      }
    }

    await this.store(source, translation, range, {
      texts,
      glossary: rememberNames(
        glossary,
        answer.extra,
        cues.map(cue => cue.text),
        texts
      ),
    });
  }

  /** The cues before a range, with their roles and (for a translation) how they were translated. */
  private contextBefore(source: Source, range: number, translation?: Stage<StoredTranslation>) {
    const found: (SourceCue & { roles?: string; translated?: string })[] = [];
    for (let before = range - 1; before >= 0 && found.length < CONTEXT_CUES; before--) {
      const cues = source.ranges.get(before);
      // Past a stretch that wasn't read, the dialogue is another scene's
      if (!cues && source.read) break;
      found.unshift(
        ...(cues ?? []).map((cue, index) => {
          const roles = source.analysis.done.get(before)?.roles[index];
          const translated = translation?.done.get(before)?.texts[index];
          return { ...cue, ...(roles ? { roles } : {}), ...(translated ? { translated } : {}) };
        })
      );
    }
    return found.slice(-CONTEXT_CUES);
  }

  private contextAfter(source: Source, range: number): SourceCue[] {
    const found: SourceCue[] = [];
    const last = Math.max(...source.ranges.keys());
    for (let after = range + 1; after <= last && found.length < CONTEXT_CUES; after++) {
      const cues = source.ranges.get(after);
      if (!cues && source.read) break;
      found.push(...(cues ?? []));
    }
    return found.slice(0, CONTEXT_CUES);
  }

  /** The title, synopsis and cast; what the catalog can't give is left out. */
  private titleContext(source: Source, title: TranslatedTitle): Promise<MovieContext> {
    source.context ??= (async () => {
      const unavailable = (error: unknown) => {
        logger.warn(
          SCOPE,
          'Translating without some of the title’s details',
          error instanceof Error ? error.message : error
        );
        return null;
      };
      const { name, synopsis, cast } =
        title.kind === 'movie'
          ? await this.movieDetails(title, unavailable)
          : await this.episodeDetails(title, unavailable);
      const genders = { female: 'F', male: 'M', nonbinary: 'nonbinary', unknown: '?' };
      return {
        title: name,
        synopsis,
        actor_gender_hints: Object.fromEntries(
          (cast ?? []).slice(0, MAX_CAST).map(member => [member.character, genders[member.gender]])
        ),
      };
    })();
    return source.context;
  }

  private async movieDetails(
    { mediaId, title }: Extract<TranslatedTitle, { kind: 'movie' }>,
    unavailable: (error: unknown) => null
  ) {
    const [details, cast] = await Promise.all([
      this.catalog.getMovie(mediaId, 'en').catch(unavailable),
      this.catalog.getMovieCast(mediaId).catch(unavailable),
    ]);
    return { name: details?.title || title, synopsis: details?.overview ?? '', cast };
  }

  private async episodeDetails(
    { showMediaId, seasonNumber, episodeNumber }: Extract<TranslatedTitle, { kind: 'episode' }>,
    unavailable: (error: unknown) => null
  ) {
    const [show, season] = await Promise.all([
      this.catalog.getTVShow(showMediaId, 'en').catch(unavailable),
      this.catalog.getSeason(showMediaId, seasonNumber, 'en').catch(unavailable),
    ]);
    const episode = season?.episodes.find(entry => entry.episodeNumber === episodeNumber);
    // The cast is TMDB's, whose numbers differ for a show numbered by AniList entry
    const cast = await this.catalog
      .getEpisodeCast(
        showMediaId,
        episode?.providerSeasonNumber ?? seasonNumber,
        episode?.providerEpisodeNumber ?? episodeNumber
      )
      .catch(unavailable);
    return {
      name: `${show?.name ?? 'TV series'}, season ${seasonNumber} episode ${episodeNumber}${episode?.name ? `: ${episode.name}` : ''}`,
      synopsis: [show?.overview, episode?.overview].filter(Boolean).join('\n'),
      cast,
    };
  }

  /* -------------------------------------------------------------- attempts */

  private attemptsAt(stage: Stage<unknown>, range: number): number {
    const attempts = stage.attempts.get(range);
    if (!attempts || this.now() - attempts.at > RETRY_FAILED_AFTER_MS) return 0;
    return attempts.count;
  }

  private gaveUp(stage: Stage<unknown>, range: number): boolean {
    return this.attemptsAt(stage, range) >= MAX_ATTEMPTS;
  }

  /** Asks until an answer is usable or the range's paid attempts are used up (then null). */
  private async attempt<A>(
    source: Source,
    stage: Stage<unknown>,
    range: number,
    ask: () => Promise<A>
  ): Promise<A | null> {
    while (!this.gaveUp(stage, range)) {
      try {
        return await ask();
      } catch (error) {
        if (!(error instanceof FailedAnswerError)) throw error;
        const attempts = { count: this.attemptsAt(stage, range) + 1, at: this.now() };
        stage.attempts.set(range, attempts);
        await this.write(source, `${stage.prefix}-${range}.failed.json`, attempts);
        logger.warn(SCOPE, `Range ${range}, attempt ${attempts.count}: ${error.message}`);
        if (attempts.count < MAX_ATTEMPTS)
          await this.sleep(1000 * 2 ** attempts.count, this.stopping.signal);
      }
    }
    return null;
  }

  /* --------------------------------------------------------------- storage */

  private directory(): string {
    return resolve(this.config.getOrThrow('DATA_DIR'), 'subtitles', 'ai');
  }

  private async write(source: Source, name: string, value: unknown): Promise<void> {
    source.unsaved.set(name, value);
    const filename = join(source.directory, name);
    const temporary = `${filename}.${randomBytes(8).toString('hex')}.tmp`;
    await mkdir(source.directory, { recursive: true, mode: 0o700 });
    try {
      await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      await rename(temporary, filename);
      if (source.unsaved.get(name) === value) source.unsaved.delete(name);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  /** Writes what an earlier try couldn't: it is paid for, and only in memory until then. */
  private async writeUnsaved(source: Source): Promise<void> {
    for (const [name, value] of [...source.unsaved]) await this.write(source, name, value);
  }

  /** Keeps a range's result: from here on it is final, and never paid for again. */
  private async store<T>(source: Source, stage: Stage<T>, range: number, value: T): Promise<void> {
    stage.done.set(range, value);
    await this.write(source, `${stage.prefix}-${range}.json`, value);
  }

  private async read(filename: string): Promise<unknown> {
    try {
      return JSON.parse(await readFile(filename, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      if (!(error instanceof SyntaxError)) throw error;
      logger.warn(SCOPE, 'A stored translation is damaged and will be made again');
      return null;
    }
  }

  private async loadStage<T>(
    { directory, ranges }: Pick<Source, 'directory' | 'ranges'>,
    prefix: string,
    valid: (value: unknown, cues: number) => value is T
  ): Promise<Stage<T>> {
    const stage: Stage<T> = { prefix, done: new Map(), attempts: new Map() };
    await Promise.all(
      [...ranges].map(async ([range, cues]) => {
        if (!cues.length) return;
        const stored = await this.read(join(directory, `${prefix}-${range}.json`));
        if (valid(stored, cues.length)) {
          stage.done.set(range, stored);
          return;
        }
        const failed = (await this.read(
          join(directory, `${prefix}-${range}.failed.json`)
        )) as Partial<Attempts> | null;
        if (Number.isFinite(failed?.count) && Number.isFinite(failed?.at))
          stage.attempts.set(range, failed as Attempts);
      })
    );
    return stage;
  }

  /** The ranges of a windowed track read before, by any viewer. */
  private async storedRanges(directory: string): Promise<Source['ranges']> {
    const ranges: Source['ranges'] = new Map();
    const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    await Promise.all(
      names.map(async name => {
        const range = new RegExp(`^${CUES_PREFIX}-(\\d+)\\.json$`).exec(name);
        if (!range) return;
        const cues = await this.read(join(directory, name));
        if (isCueList(cues)) ranges.set(Number(range[1]), cues);
      })
    );
    return ranges;
  }

  private parse(vtt: string): { hash: string; cues: SourceCue[] } {
    let parsed = this.parsed.get(vtt);
    if (!parsed) {
      const cues = parseSourceCues(vtt);
      parsed = { hash: sourceHash(cues), cues };
      this.parsed.set(vtt, parsed);
      if (this.parsed.size > MAX_PARSED) this.parsed.delete(this.parsed.keys().next().value!);
    }
    return parsed;
  }

  /** The one value of `key`, loaded once; a failed load is tried again the next time. */
  private once<T>(
    values: Map<string, Promise<T>>,
    key: string,
    load: () => Promise<T>
  ): Promise<T> {
    let value = values.get(key);
    if (!value) {
      value = load().catch(error => {
        values.delete(key);
        throw error;
      });
      values.set(key, value);
    }
    return value;
  }

  private track(
    hash: string,
    /** Null for a windowed track. */
    cues: SourceCue[] | null,
    language: TargetLanguage,
    model: string
  ): Promise<Track> {
    return this.once(this.tracks, `${hash}:${language}:${model}`, async () => {
      const source = await this.once(this.sources, hash, async () => {
        const directory = join(this.directory(), hash);
        const ranges = cues ? cueRanges(cues) : await this.storedRanges(directory);
        const base = { directory, ranges };
        const analysis = await this.loadStage(
          base,
          `roles-v${PROMPT_VERSION}`,
          (value, count): value is StoredRoles =>
            isTextList((value as StoredRoles | null)?.roles, count) &&
            isTextRecord((value as StoredRoles).registry)
        );
        return {
          ...base,
          read: null,
          reading: new Map(),
          readAgainAt: new Map(),
          analysis,
          analyzing: new Map(),
          unsaved: new Map(),
          context: null,
        };
      });
      const translation = await this.loadStage(
        source,
        `${language}-${model.replace(/[^\w.-]+/g, '_')}-v${PROMPT_VERSION}`,
        (value, count): value is StoredTranslation =>
          isTextList((value as StoredTranslation | null)?.texts, count) &&
          isTextRecord((value as StoredTranslation).glossary)
      );
      return {
        source,
        language,
        model,
        translation,
        viewers: new Map(),
        working: null,
        paused: null,
        resumeAt: 0,
        usedAt: this.now(),
      };
    });
  }

  private dropIdleTracks(): void {
    const kept = new Set<string>();
    const loaded = [...this.tracks].map(async ([key, pending]) => {
      const track = await pending.catch(() => null);
      const hash = key.slice(0, key.indexOf(':'));
      if (
        !track ||
        track.working ||
        track.source.unsaved.size ||
        this.now() - track.usedAt <= IDLE_TRACK_TTL_MS
      )
        kept.add(hash);
      else if (this.tracks.get(key) === pending) this.tracks.delete(key);
      return hash;
    });
    void Promise.all(loaded).then(hashes => {
      for (const hash of hashes)
        if (!kept.has(hash) && ![...this.tracks.keys()].some(key => key.startsWith(`${hash}:`)))
          this.sources.delete(hash);
    });
  }

  private apiKey(): string | undefined {
    return this.config.get('OPENROUTER_API_KEY')?.trim() || undefined;
  }
}
