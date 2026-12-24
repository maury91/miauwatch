import { logger } from '@logger';
import { UPGRADE_CLAIM_PREFIX } from '@miauwatch/service-contracts';

import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';

import type { PlaybackTarget } from './playback-target';

/** The stretch a source must download to have recovered: this long, this far ahead of its viewer. */
export const RECOVERY_WINDOW_SECONDS = 120;
export const RECOVERY_LEAD_SECONDS = 240;
/** Downloading for this long without filling it, a source is given up. Time held back is not counted. */
export const RECOVERY_LIMIT_MS = 5 * 60_000;
/** Given up after this long however often it was held back. */
export const RECOVERY_TOTAL_MS = 20 * 60_000;
/** A viewer without a playback for this long is gone. */
const VIEWER_GONE_MS = 2 * 60_000;
const CHECK_MS = 5_000;
/** media-load starts a warmup this much before the point asked for (its `RESUME_LEAD_BYTES`). */
export const WARMUP_LEAD_BYTES = 16 * 1024 * 1024;
/** Claims expire on their own; this renews them well before. */
const RENEW_MS = 5 * 60_000;
/** A recovered source is kept this long, for the search that checks it to claim what it needs. */
const KEEP_MS = 5 * 60_000;
/** A source gets one chance to recover per viewer and title in this time. */
export const RECOVERY_RETRY_MS = 4 * 60 * 60_000;

interface Recovering {
  viewer: string;
  target: PlaybackTarget;
  durationSeconds: number;
  ownerKey: string;
  startedAt: number;
  checkedAt: number;
  downloadingMs: number;
  seenAt: number;
  window?: { startSeconds: number; claimedAt: number; firstPiece: number; lastPiece: number };
  releaseAt?: number;
}

type Driver = Pick<
  MediaLoadClientService,
  'getPlaybackHealth' | 'getRangeProgress' | 'releaseClaims' | 'warmSource'
>;

/**
 * Torrents a viewer was moved off because they couldn't keep up. Each goes on downloading, not
 * where it stopped but ahead of where the viewer is now, and only while the playback can spare
 * the line. One that fills its stretch in time has recovered; one that doesn't is let go.
 */
export class SourceRecovery {
  private readonly recovering = new Map<string, Recovering>();
  private readonly tried = new Map<string, number>();
  private checking = false;

  constructor(
    private readonly mediaLoad: Driver,
    private readonly recovered: (viewer: string, target: PlaybackTarget) => void
  ) {}

  get size(): number {
    return this.recovering.size;
  }

  /**
   * Give a source its chance, from the viewer's `positionSeconds`. Settles once its download is
   * claimed, so the claim it was played with can go without the torrent closing in between.
   */
  async begin(
    viewer: string,
    target: PlaybackTarget,
    positionSeconds: number,
    durationSeconds: number,
    now = Date.now()
  ): Promise<void> {
    const key = `${viewer}|${target.source.id}`;
    for (const [tried, until] of this.tried) if (until <= now) this.tried.delete(tried);
    if (this.tried.has(key) || target.source.transport === 'http') return;
    this.tried.set(key, now + RECOVERY_RETRY_MS);
    // One at a time: the one that failed last was the better pick
    for (const item of [...this.recovering.values()])
      if (item.viewer === viewer) this.drop(item, null);
    const item: Recovering = {
      viewer,
      target,
      durationSeconds,
      ownerKey: `${UPGRADE_CLAIM_PREFIX}recovery:${crypto.randomUUID()}`,
      startedAt: now,
      checkedAt: now,
      downloadingMs: 0,
      seenAt: now,
    };
    this.recovering.set(key, item);
    await this.claim(item, positionSeconds, now);
  }

  /** `positionOf`: where a viewer is in the title; undefined without a playback on another source. */
  async check(
    positionOf: (viewer: string, sourceId: number) => number | undefined,
    now = Date.now()
  ): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      for (const item of [...this.recovering.values()]) {
        if (now - item.checkedAt >= CHECK_MS) await this.checkOne(item, positionOf, now);
      }
    } finally {
      this.checking = false;
    }
  }

  private async checkOne(
    item: Recovering,
    positionOf: (viewer: string, sourceId: number) => number | undefined,
    now: number
  ): Promise<void> {
    const { source, filePath } = item.target;
    const elapsed = now - item.checkedAt;
    item.checkedAt = now;
    if (item.releaseAt !== undefined) {
      if (now >= item.releaseAt) this.drop(item, null);
      return;
    }
    const position = positionOf(item.viewer, source.id);
    if (position !== undefined) item.seenAt = now;
    else if (now - item.seenAt >= VIEWER_GONE_MS) return this.drop(item, 'has no viewer any more');
    const health = await this.mediaLoad.getPlaybackHealth(source.id, filePath).catch(() => null);
    if (health && !health.paused && health.networkProtected !== false)
      item.downloadingMs += elapsed;
    const { window } = item;
    const progress =
      window &&
      (await this.mediaLoad
        .getRangeProgress(source.id, filePath, window.firstPiece, window.lastPiece)
        .catch(() => null));
    if (!this.isHere(item)) return;
    if (progress?.isComplete) {
      logger.info('SourceRecovery', `Source ${source.id} downloads well again`);
      item.releaseAt = now + KEEP_MS;
      this.recovered(item.viewer, item.target);
      return;
    }
    if (item.downloadingMs >= RECOVERY_LIMIT_MS || now - item.startedAt >= RECOVERY_TOTAL_MS)
      return this.drop(item, 'did not recover');
    // The viewer reached it, or went elsewhere: what they passed is of no use to them
    if (
      position !== undefined &&
      (!window ||
        position >= window.startSeconds ||
        window.startSeconds - position > 2 * RECOVERY_LEAD_SECONDS ||
        now - window.claimedAt >= RENEW_MS)
    )
      await this.claim(item, position, now);
  }

  private async claim(item: Recovering, positionSeconds: number, now: number): Promise<void> {
    const { target, durationSeconds, ownerKey } = item;
    const startSeconds = positionSeconds + RECOVERY_LEAD_SECONDS;
    // Too little of the title is left for a switch back to be worth it
    if (startSeconds + RECOVERY_WINDOW_SECONDS >= durationSeconds) return this.drop(item, null);
    const health = await this.mediaLoad
      .getPlaybackHealth(target.source.id, target.filePath)
      .catch(() => null);
    const length = health?.fileLength ?? target.source.size;
    if (!length) return this.drop(item, null);
    const rate = length / durationSeconds;
    // Asked for that much later, so the claim is the stretch itself; what doesn't fit before the
    // end of the file makes it longer instead
    const from = startSeconds * rate + WARMUP_LEAD_BYTES;
    const range = await this.mediaLoad
      .warmSource(
        target,
        Math.ceil(rate * RECOVERY_WINDOW_SECONDS + Math.max(0, from - length)),
        ownerKey,
        Math.min(1, from / length)
      )
      .catch(error => {
        logger.debug('SourceRecovery', `Source ${target.source.id} could not go on`, error);
        return null;
      });
    // Let go meanwhile: the claim just made goes too
    if (!this.isHere(item)) return this.release(item);
    if (range)
      item.window = {
        startSeconds,
        claimedAt: now,
        firstPiece: range.firstPiece,
        lastPiece: range.lastPiece,
      };
  }

  private isHere(item: Recovering): boolean {
    return this.recovering.get(`${item.viewer}|${item.target.source.id}`) === item;
  }

  private drop(item: Recovering, why: string | null): void {
    if (this.isHere(item)) this.recovering.delete(`${item.viewer}|${item.target.source.id}`);
    if (why) logger.info('SourceRecovery', `Source ${item.target.source.id} ${why}`);
    this.release(item);
  }

  private release({ target, ownerKey }: Recovering): void {
    void this.mediaLoad
      .releaseClaims(target.source.id, ownerKey, 'warmup')
      .catch(error => logger.warn('SourceRecovery', 'Failed to release a source', error));
  }
}
