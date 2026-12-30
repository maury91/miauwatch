import { logger } from '@logger';
import { In } from 'typeorm';

import type { Database } from '@database/database';
import type { ContentSource } from '@entities/content-source.entity';
import type { ProfileLibraryItem } from '@entities/profile-library.entity';
import { CHARGED_STATES, type LibraryState } from '@entities/profile-library.entity';
import { User, UserRole } from '@entities/user.entity';
import type {
  LibraryItemState,
  LibraryRemoval,
  LibraryTarget,
  SaveRefusal,
  SaveResult,
} from '@mytypes/library.types';
import { playableFromKey, playableKey, type PlayableRef } from '@mytypes/playable.types';
import type { ContentSourceRepository } from '@repositories/content-source.repository';
import {
  chargeOf,
  isCharged,
  isFromWatchlist,
  isListed,
  type LibraryFile,
  type ProfileLibraryRepository,
  type StillGoing,
} from '@repositories/profile-library.repository';
import type { MediaService } from '@services/media/media.service';
import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';
import type { PlaybackTarget } from '@services/playback/playback-target';
import { applyLimits } from '@services/playback/source-filters';
import type {
  PlayablePreparationService,
  PlaybackPreferences,
} from '@services/preload/playable-preparation.service';
import type { ProfileService } from '@services/profile/profile.service';

import type { StorageNoticesService } from './storage-notices.service';

/** Owner keys of the claims that keep profiles' copies start with this; the copy's id follows. */
export const LIBRARY_CLAIM_PREFIX = 'library:';
export const libraryClaimKey = (id: string): string => `${LIBRARY_CLAIM_PREFIX}${id}`;

/** How long the files found for a season are remembered, for its confirmation. */
const RESOLVED_TTL_MS = 10 * 60 * 1000;
const RESOLVED_LIMIT = 2_000;
/** Episodes of a season looked up at once, and how long looking may take in all. */
const LOOKUP_CONCURRENCY = 4;
const LOOKUP_TIMEOUT_MS = 40_000;

/** How the device that asks plays, so the copy kept is one it can. */
export type SavePreferences = Pick<
  PlaybackPreferences,
  'audioLanguage' | 'audioLanguages' | 'supportedVideoCodecs'
> & { allowHevc: boolean };

interface FoundFile {
  target: PlaybackTarget;
  file: LibraryFile;
}

type Resolution =
  | FoundFile
  | { refused: Extract<SaveRefusal, 'no_room' | 'no_source' | 'size_unknown'> };

export interface ProfileLibraryServiceOptions {
  db: Pick<Database, 'getRepository'>;
  library: ProfileLibraryRepository;
  sources: Pick<ContentSourceRepository, 'findById'>;
  mediaLoad: Pick<
    MediaLoadClientService,
    'isFileComplete' | 'predownload' | 'releaseClaims' | 'resolveLayout' | 'supportsSavedClaims'
  >;
  mediaService: Pick<MediaService, 'getSeason' | 'getTVShowByMediaId'>;
  preparation: Pick<PlayablePreparationService, 'prepare'>;
  profiles: Pick<ProfileService, 'playbackLimits'>;
  notices: Pick<StorageNoticesService, 'removedByAdministrator' | 'usageChanged'>;
  /** Whether the server converts H.265 for clients that can't play it. */
  canConvertHevc?: () => boolean;
  /** Space was freed or granted: copies that wait may start. */
  onRoom: () => void;
  /** Asks for the background download of a movie on a watchlist. */
  downloadMovie: (mediaId: number) => void;
  now?: () => number;
}

/** media-load has no room for the file, or for one more it can't evict. */
export const isNoRoom = (error: unknown): boolean =>
  error instanceof Error && /insufficient .* capacity/i.test(error.message);

/** The source turned out not to hold the file: asking again changes nothing. */
const isFileGone = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === 'source_file_unavailable';

/** What came of claiming a copy's file. */
type StartOutcome = 'no_room' | 'no_source' | 'paused' | 'removed' | 'started';

/** Whether a title is still to be downloaded for a profile; see `automaticNeed`. */
type AutomaticNeed = 'downloading' | 'kept' | 'waiting' | 'wanted';

function needOf(state: LibraryState | undefined): AutomaticNeed {
  switch (state) {
    case undefined:
    case 'failed':
    // Being let go: a new copy takes its place
    case 'removing':
      return 'wanted';
    case 'reserved':
    case 'downloading':
      return 'downloading';
    case 'awaiting_storage':
      return 'waiting';
    default:
      return 'kept';
  }
}

/** The states a client is told of; the rest are the server's own. */
export function clientState(state: LibraryState): LibraryItemState | null {
  if (state === 'reserved') return 'downloading';
  return state === 'removing' || state === 'declined' ? null : state;
}

/**
 * What each profile keeps on the server. A copy is recorded and charged here first, then claimed
 * in media-load; `LibraryReconciler` finishes what a crash or an unreachable service left between
 * the two.
 */
export class ProfileLibraryService {
  private readonly resolved = new Map<string, { found: FoundFile; until: number }>();
  private readonly now: () => number;

  constructor(private readonly options: ProfileLibraryServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  /**
   * Keep a title. Several episodes are only counted the first time (`confirm`); `confirmed`,
   * how many it said would be saved (`fits` and `automatic`), saves them, or asks again when more
   * would be by now.
   */
  async save(
    userId: string,
    target: LibraryTarget,
    preferences: SavePreferences,
    { confirmed, sourceId }: { confirmed?: number; sourceId?: number } = {}
  ): Promise<SaveResult> {
    const user = await this.options.db.getRepository(User).findOneBy({ id: userId });
    if (!user || user.canDownload === false) return refused('permission');
    // An older media-load would take the claim for none, and delete the file
    if (!this.options.mediaLoad.supportsSavedClaims()) return refused('unavailable');
    if (target.kind === 'season' || target.kind === 'show')
      return this.saveEpisodes(user, target, preferences, confirmed);

    const [existing] = await this.options.library.findByPlayable(target, [userId]);
    if (existing && isCharged(existing)) {
      await this.keepForGood(existing);
      return { status: 'saved', saved: 1 };
    }
    const found = await this.resolve(userId, target, preferences, 'interactive', sourceId);
    if ('refused' in found) return refused(found.refused);
    const reservation = await this.options.library.reserve({
      userId,
      playable: target,
      file: found.file,
      origin: 'manual',
    });
    switch (reservation.status) {
      case 'refused':
        return reservation.reason === 'quota'
          ? { status: 'refused', reason: 'quota', missingBytes: reservation.missingBytes }
          : refused('permission');
      case 'kept':
        // Its watchlist got there first, maybe with another file: that one is kept
        if (reservation.promoted) this.restartInBackground(reservation.item);
        break;
      default:
        this.startInBackground(reservation.item, found.target);
    }
    void this.options.notices.usageChanged(userId);
    return { status: 'saved', saved: 1 };
  }

  private async saveEpisodes(
    user: User,
    target: Extract<LibraryTarget, { kind: 'season' | 'show' }>,
    preferences: SavePreferences,
    confirmed: number | undefined
  ): Promise<SaveResult> {
    const episodes = await this.airedEpisodes(target);
    if (!episodes.length) return refused('no_source');
    const items = await this.options.library.findByUser(user.id);
    const kept = items.filter(isCharged);
    const keptByKey = new Map(kept.map(item => [item.playableKey, item]));
    const missing = episodes.filter(episode => !keptByKey.has(playableKey(episode)));
    const found = await this.resolveAll(user.id, missing, preferences);

    const wanted = missing.flatMap(playable => {
      const resolution = found.get(playableKey(playable));
      return resolution ? [{ playable, ...resolution }] : [];
    });
    const usage = chargeOf(kept);
    const quota = user.storageQuotaBytes ?? Number.POSITIVE_INFINITY;
    // In airing order, as many as fit
    const fitting: typeof wanted = [];
    const charged = [...kept.map(asFile)];
    for (const episode of wanted) {
      const next = [...charged, asFile({ ...episode.file, chargedBytes: episode.file.bytes })];
      if (chargeOf(next) > quota) break;
      charged.push(next.at(-1)!);
      fitting.push(episode);
    }
    const bytes =
      chargeOf([...kept, ...wanted.map(({ file }) => ({ ...file, chargedBytes: file.bytes }))]) -
      usage;
    const automatic = episodes.filter(
      episode => keptByKey.get(playableKey(episode))?.origin === 'watchlist'
    ).length;
    if (confirmed === undefined || fitting.length + automatic > confirmed)
      return {
        status: 'confirm',
        total: episodes.length,
        alreadySaved: episodes.length - missing.length - automatic,
        automatic,
        unavailable: missing.length - wanted.length,
        fits: fitting.length,
        fitsBytes: chargeOf(charged) - usage,
        bytes,
        missingBytes: Math.max(0, Number.isFinite(quota) ? usage + bytes - quota : 0),
      };

    let saved = 0;
    let refusal = wanted.length
      ? ({ status: 'refused', reason: 'quota', missingBytes: usage + bytes - quota } as const)
      : refused('no_source');
    const starting: Array<{ item: ProfileLibraryItem; target: PlaybackTarget }> = [];
    for (const episode of episodes) {
      const item = keptByKey.get(playableKey(episode));
      if (!item) continue;
      await this.keepForGood(item);
      saved++;
    }
    for (const { playable, file, target: source } of fitting) {
      const reservation = await this.options.library.reserve({
        userId: user.id,
        playable,
        file,
        origin: 'manual',
      });
      if (reservation.status === 'refused') {
        refusal =
          reservation.reason === 'quota'
            ? { status: 'refused', reason: 'quota', missingBytes: reservation.missingBytes }
            : refused('permission');
        break;
      }
      saved++;
      if (reservation.status === 'reserved')
        starting.push({ item: reservation.item, target: source });
      else if (reservation.status === 'kept' && reservation.promoted)
        this.restartInBackground(reservation.item);
    }
    if (!saved) return refusal;
    // One at a time: they are often files of one source
    void (async () => {
      for (const { item, target: source } of starting) await this.startQuietly(item, source);
    })();
    void this.options.notices.usageChanged(user.id);
    return { status: 'saved', saved };
  }

  /** Every aired episode of a season or show, in order; specials only when their season is asked. */
  private async airedEpisodes(
    target: Extract<LibraryTarget, { kind: 'season' | 'show' }>
  ): Promise<PlayableRef[]> {
    const { mediaService } = this.options;
    let seasons: number[];
    if (target.kind === 'season') seasons = [target.seasonNumber];
    else {
      const show = await mediaService.getTVShowByMediaId(target.showMediaId);
      seasons = (show?.detail.seasons ?? [])
        .map(season => season.seasonNumber)
        .filter(season => season > 0)
        .sort((left, right) => left - right);
    }
    const episodes: PlayableRef[] = [];
    for (const seasonNumber of seasons) {
      const season = await mediaService.getSeason(target.showMediaId, seasonNumber);
      for (const { episodeNumber, airDate } of [...(season?.episodes ?? [])].sort(
        (left, right) => left.episodeNumber - right.episodeNumber
      )) {
        const aired = airDate ? Date.parse(airDate) : NaN;
        if (aired <= this.now())
          episodes.push({
            kind: 'episode',
            showMediaId: target.showMediaId,
            seasonNumber,
            episodeNumber,
          });
      }
    }
    return episodes;
  }

  /** The files of several episodes, by key; those not found in time are left out. */
  private async resolveAll(
    userId: string,
    playables: PlayableRef[],
    preferences: SavePreferences
  ): Promise<Map<string, FoundFile>> {
    const found = new Map<string, FoundFile>();
    const deadline = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
    const queue = [...playables];
    const work = async () => {
      for (let playable = queue.shift(); playable; playable = queue.shift()) {
        if (deadline.aborted) return;
        const result = await this.resolve(
          userId,
          playable,
          preferences,
          'interactive',
          undefined,
          deadline
        ).catch(error => {
          logger.debug('Library', `No file found for ${playableKey(playable!)}`, error);
          return null;
        });
        if (result && !('refused' in result)) found.set(playableKey(playable), result);
      }
    };
    await Promise.all(Array.from({ length: LOOKUP_CONCURRENCY }, work));
    return found;
  }

  /** The source and file a profile would keep of a title, as playing it would choose them. */
  async resolve(
    userId: string,
    playable: PlayableRef,
    preferences: SavePreferences,
    workClass: 'background' | 'interactive',
    sourceId?: number,
    signal?: AbortSignal
  ): Promise<Resolution> {
    const key = `${userId}|${playableKey(playable)}|${sourceId ?? ''}|${JSON.stringify(preferences)}`;
    const known = this.resolved.get(key);
    if (known && known.until > this.now()) return known.found;
    const limits = await this.options.profiles.playbackLimits(userId);
    const prepared = await this.options.preparation.prepare(playable, {
      userId,
      through: 'warm',
      resolveOnly: true,
      selection: 'quality',
      workClass,
      preferences: applyLimits<PlaybackPreferences>(
        {
          quality: 'auto',
          ...preferences,
          allowHevc: preferences.allowHevc || (this.options.canConvertHevc?.() ?? false),
          decodesHevc: preferences.allowHevc,
        },
        limits
      ),
      ...(sourceId ? { sourceId } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!prepared.target) return { refused: prepared.noRoom ? 'no_room' : 'no_source' };
    const file = await this.fileOf(prepared.target);
    if (!file) return { refused: 'size_unknown' };
    const found = { target: prepared.target, file };
    for (const [other, { until }] of this.resolved)
      if (until <= this.now() || this.resolved.size >= RESOLVED_LIMIT) this.resolved.delete(other);
    this.resolved.set(key, { found, until: this.now() + RESOLVED_TTL_MS });
    return found;
  }

  /** What keeping a target charges; null when its size isn't known. */
  async fileOf({ source, filePath }: PlaybackTarget): Promise<LibraryFile | null> {
    const layout = await this.options.mediaLoad.resolveLayout(source);
    const bytes = layout.files.find(file => file.path === filePath)?.length ?? 0;
    return bytes > 0 ? { sourceId: source.id, filePath, bytes } : null;
  }

  /* ---------- claims ---------- */

  /**
   * Claim a reserved copy's file, which downloads it. No room puts the copy back to waiting; any
   * other failure is thrown, leaving it reserved for the reconciler. So is a copy claimed while
   * the network is cut off (`paused`): nothing would download it once the network is back.
   * The profile hears of a title it saved that has to wait. On another `retry` it knows that, and
   * hears when the file turns out to be there.
   */
  async start(
    item: ProfileLibraryItem,
    target: PlaybackTarget,
    { retry = false }: { retry?: boolean } = {}
  ): Promise<StartOutcome> {
    const { library, mediaLoad } = this.options;
    const ownerKey = libraryClaimKey(item.id);
    const kind = item.origin === 'manual' ? 'saved' : 'watchlist';
    try {
      if (!(await mediaLoad.predownload(target, { kind, ownerKey, ttlMs: null }))) {
        if (await library.transition(item.id, CHARGED_STATES, 'reserved')) return 'paused';
        // Removed meanwhile, as below
        await mediaLoad.releaseClaims(target.source.id, ownerKey);
        return 'removed';
      }
    } catch (error) {
      const noRoom = isNoRoom(error);
      if (!noRoom && !isFileGone(error)) throw error;
      await library.transition(item.id, CHARGED_STATES, noRoom ? 'awaiting_storage' : 'failed', {
        stateReason: noRoom ? 'disk' : 'no_source',
        ...(noRoom && !retry && item.origin === 'manual' && { notice: 'waiting' }),
      });
      // Admission may have recorded the claim before it was refused
      await mediaLoad.releaseClaims(target.source.id, ownerKey);
      return noRoom ? 'no_room' : 'no_source';
    }
    const complete = await mediaLoad
      .isFileComplete(target.source.id, target.filePath)
      .catch(() => false);
    const started = await library.transition(
      item.id,
      CHARGED_STATES,
      complete ? 'ready' : 'downloading',
      {
        completedAt: complete ? (item.completedAt ?? new Date(this.now())) : null,
        ...(complete && retry && kind === 'saved' && { notice: 'ready' }),
      }
    );
    // Removed meanwhile: that release may have come before this claim
    if (!started) {
      await mediaLoad.releaseClaims(target.source.id, ownerKey);
      return 'removed';
    }
    if (kind === 'saved') await mediaLoad.releaseClaims(target.source.id, ownerKey, 'watchlist');
    return 'started';
  }

  /** `start` for a stored copy, whose source is read back; a missing one fails it. */
  async restart(item: ProfileLibraryItem): Promise<StartOutcome> {
    const target = await this.storedTarget(item);
    if (target) return this.start(item, target);
    await this.options.library.transition(item.id, CHARGED_STATES, 'failed', {
      stateReason: 'no_source',
    });
    return 'no_source';
  }

  async storedTarget(item: ProfileLibraryItem): Promise<PlaybackTarget | null> {
    if (item.sourceId === null || item.filePath === null) return null;
    const source: ContentSource | null = await this.options.sources.findById(item.sourceId);
    if (!source || source.hasVideo === false) return null;
    return {
      source,
      filePath: item.filePath,
      matchKind: item.playableKind === 'movie' ? 'movie' : 'single',
    };
  }

  private async startQuietly(item: ProfileLibraryItem, target: PlaybackTarget): Promise<void> {
    try {
      await this.start(item, target);
    } catch (error) {
      logger.warn('Library', `Could not start keeping ${item.id}; trying again later`, error);
    }
  }

  private startInBackground(item: ProfileLibraryItem, target: PlaybackTarget): void {
    void this.startQuietly(item, target);
  }

  private restartInBackground(item: ProfileLibraryItem): void {
    void this.restart(item).catch(error =>
      logger.warn('Library', `Could not start keeping ${item.id}; trying again later`, error)
    );
  }

  /** Saving what is kept already: an automatic download now stays, and counts as just asked for. */
  private async keepForGood(item: ProfileLibraryItem): Promise<void> {
    const { playableKey: key, userId, sourceId, filePath, chargedBytes } = item;
    const playable = playableFromKey(key);
    if (!playable || sourceId === null || filePath === null) return;
    const reservation = await this.options.library.reserve({
      userId,
      playable,
      file: { sourceId, filePath, bytes: chargedBytes },
      origin: 'manual',
    });
    if (reservation.status === 'refused' || reservation.status === 'waiting') return;
    if (reservation.status === 'kept' && !reservation.promoted) return;
    this.restartInBackground(reservation.item);
  }

  /* ---------- watchlist downloads ---------- */

  /** Of the profiles with a title on their watchlist, those it downloads by itself for. */
  async automaticProfiles(userIds: string[]): Promise<string[]> {
    if (!userIds.length) return [];
    const users = await this.options.db.getRepository(User).find({
      select: { id: true, storageQuotaBytes: true },
      where: {
        id: In(userIds),
        status: 'active',
        canDownload: true,
        autoDownloadWatchlist: true,
      },
    });
    return users.filter(user => user.storageQuotaBytes !== 0).map(user => user.id);
  }

  /**
   * Whether a title is still to be downloaded for any of these profiles: `kept` when each has it
   * (or turned it down), `downloading` when one is on its way, `waiting` when they wait for room.
   */
  async automaticNeed(playable: PlayableRef, userIds: string[]): Promise<AutomaticNeed> {
    const needs = new Set((await this.automaticNeeds(playable, userIds)).values());
    return (['wanted', 'downloading', 'waiting'] as const).find(need => needs.has(need)) ?? 'kept';
  }

  /** The same for each of these profiles. */
  async automaticNeeds(
    playable: PlayableRef,
    userIds: string[]
  ): Promise<Map<string, AutomaticNeed>> {
    const items = await this.options.library.findByPlayable(playable, userIds);
    const states = new Map(items.map(item => [item.userId, item.state]));
    return new Map(userIds.map(userId => [userId, needOf(states.get(userId))]));
  }

  /** Download a title once for the profiles that want it, charging each. */
  async keepAutomatically(
    playable: PlayableRef,
    userIds: string[],
    target: PlaybackTarget,
    complete: boolean
  ): Promise<Exclude<StartOutcome, 'removed'> | 'size_unknown' | 'waiting'> {
    const file = await this.fileOf(target);
    if (!file) return 'size_unknown';
    let outcome: Exclude<StartOutcome, 'removed'> | 'waiting' = 'waiting';
    for (const userId of userIds) {
      const reservation = await this.options.library.reserve({
        userId,
        playable,
        file: { ...file, complete },
        origin: 'watchlist',
      });
      if (reservation.status !== 'reserved') continue;
      const start = await this.start(reservation.item, target);
      if (start !== 'removed' && outcome !== 'started') outcome = start;
      await this.options.notices.usageChanged(userId);
    }
    return outcome;
  }

  /** A title left a profile's watchlist: what the watchlist downloaded goes with it. */
  async watchlistRemoved(
    userId: string,
    mediaType: 'movie' | 'tv',
    mediaId: number
  ): Promise<void> {
    const prefix = mediaType === 'movie' ? `m:${mediaId}` : `e:${mediaId}:`;
    const items = (await this.options.library.findByUser(userId)).filter(
      item =>
        isFromWatchlist(item) &&
        (mediaType === 'movie' ? item.playableKey === prefix : item.playableKey.startsWith(prefix))
    );
    await this.removeItems(items, { automatic: true });
  }

  /**
   * Automatic downloads were turned on or off, or allowed again. On, the watchlist's movies are
   * looked for (shows are scanned anyway); off, the downloads still waiting are forgotten.
   */
  async automaticChanged(userId: string): Promise<void> {
    if ((await this.automaticProfiles([userId])).length) {
      const keys = (await this.options.library.findWatchlistKeys()).get(userId) ?? [];
      for (const key of keys) {
        const playable = playableFromKey(key);
        if (playable?.kind === 'movie') this.options.downloadMovie(playable.mediaId);
      }
      this.options.onRoom();
      return;
    }
    const user = await this.options.db.getRepository(User).findOneBy({ id: userId });
    if (user?.autoDownloadWatchlist) return;
    const items = (await this.options.library.findByUser(userId)).filter(
      ({ origin, state }) => origin === 'watchlist' && state === 'awaiting_storage'
    );
    await this.removeItems(items, { automatic: true });
  }

  /* ---------- removing ---------- */

  /** Stop keeping titles; `dryRun` only says what that would do. */
  async remove(
    userId: string,
    ids: string[],
    { dryRun = false, role = UserRole.USER }: { dryRun?: boolean; role?: UserRole } = {}
  ): Promise<LibraryRemoval> {
    const chosen = new Set(ids);
    const all = await this.options.library.findByUser(userId);
    const items = all.filter(item => chosen.has(item.id) && clientState(item.state));
    const kept = all.filter(isCharged);
    const removal: LibraryRemoval = {
      items: items.length,
      recoveredBytes: chargeOf(kept) - chargeOf(kept.filter(item => !chosen.has(item.id))),
      // Only administrators: it tells whether someone else keeps the title
      ...(role === UserRole.ADMIN
        ? { reclaimableBytes: await this.reclaimable(userId, items) }
        : {}),
    };
    if (!dryRun) await this.removeItems(items);
    return removal;
  }

  /** Of these copies, the bytes nobody else keeps. */
  async reclaimable(userId: string, items: ProfileLibraryItem[]): Promise<number> {
    const going = new Set(items.map(item => item.id));
    const charged = items.filter(isCharged);
    const others = new Set<string>();
    for (const sourceId of new Set(charged.map(item => item.sourceId!)))
      for (const item of await this.options.library.findBySource(sourceId))
        if (item.userId !== userId || !going.has(item.id))
          others.add(`${item.sourceId}|${item.filePath}`);
    return chargeOf(charged.filter(item => !others.has(`${item.sourceId}|${item.filePath}`)));
  }

  /**
   * Free the profile's space at once, then let media-load's files go. What its watchlist
   * downloaded, or would download again, is remembered as declined. `automatic` clears up after the
   * watchlist: nothing is remembered, and what the profile saved meanwhile stays. `stillGoing`
   * has the last word on what goes. Returns what went.
   */
  async removeItems(
    items: ProfileLibraryItem[],
    { automatic = false, stillGoing }: { automatic?: boolean; stillGoing?: StillGoing } = {}
  ): Promise<ProfileLibraryItem[]> {
    if (!items.length) return [];
    const { library } = this.options;
    const ids = (list: ProfileLibraryItem[]) => list.map(item => item.id);
    let going: ProfileLibraryItem[];
    if (automatic)
      going = await library.markRemoved(ids(items), 'removing', found =>
        found.filter(isFromWatchlist)
      );
    else {
      const watchlists = await library.findWatchlistKeys();
      const declined = items.filter(item => isFromWatchlist(item) || isListed(item, watchlists));
      const others = items.filter(item => !declined.includes(item));
      going = [
        ...(await library.markRemoved(ids(declined), 'declined', stillGoing)),
        ...(await library.markRemoved(ids(others), 'removing', stillGoing)),
      ];
    }
    for (const item of going) {
      try {
        await this.release(item);
        await library.deleteRemoved(item.id);
      } catch (error) {
        logger.warn('Library', `Could not let ${item.id} go yet; trying again later`, error);
      }
    }
    for (const userId of new Set(going.map(item => item.userId)))
      await this.options.notices.usageChanged(userId);
    if (going.some(isCharged)) this.options.onRoom();
    return going;
  }

  async release({ id, sourceId }: Pick<ProfileLibraryItem, 'id' | 'sourceId'>): Promise<void> {
    if (sourceId !== null)
      await this.options.mediaLoad.releaseClaims(sourceId, libraryClaimKey(id));
  }

  /** Release everything a profile keeps, before it is erased. */
  async releaseAll(userId: string): Promise<void> {
    for (const item of await this.options.library.findByUser(userId)) await this.release(item);
  }

  /** An administrator deleted a source's files: nobody keeps them any more, and is told. */
  async sourceRemoved(sourceId: number): Promise<number> {
    const items = await this.options.library.findBySource(sourceId);
    await this.removeItems(items);
    for (const item of items) await this.options.notices.removedByAdministrator(item);
    return new Set(items.map(item => item.userId)).size;
  }
}

const asFile = ({
  sourceId,
  filePath,
  chargedBytes,
}: Pick<ProfileLibraryItem, 'chargedBytes' | 'filePath' | 'sourceId'>) => ({
  sourceId,
  filePath,
  chargedBytes,
});

const refused = (reason: SaveRefusal): SaveResult => ({
  status: 'refused',
  reason,
  missingBytes: null,
});
