import type { CatalogJobPayloads } from '@miauwatch/service-contracts';

export interface BackgroundJobPayloads {
  'list.refresh.plan': { slug: string; maxPages: number; subjectId: string };
  'list.page.stage': {
    slug: string;
    listId: number;
    generation: string;
    page: number;
    pageSize: number;
    subjectId: string;
  };
  'list.generation.activate': { listId: number; generation: string };
  'source.discover': { movieId?: number; movieMediaId?: number; priority?: number };
  'source.metadata': { sourceId?: number };
  'source.stats': { sourceId?: number };
  /** Drop the torrent files of sources that do not keep one. */
  'source.files.prune': Record<string, never>;
  /** Delete the extra downloads of titles that have a complete one. */
  'storage.duplicates.prune': Record<string, never>;
  /** Estimate the languages of stored sources that have none yet. */
  'source.languages': Record<string, never>;
  /** Check whether a source, or a movie's candidates, hold real video. */
  'source.verify': { sourceId?: number; movieId?: number };
  /** Look again for sources of what users asked to be notified about. */
  'availability.check': Record<string, never>;
  'watchlist.movie.download': { movieMediaId: number };
  'watchlist.tv.scan': Record<string, never>;
  'watchlist.tv.acquire': { showMediaId: number };
  /** Stop keeping what profiles watched, where they chose so. */
  'library.cleanup': Record<string, never>;
  /** Bring what profiles keep and what media-load holds for them back together. */
  'library.reconcile': Record<string, never>;
  'watchlist.sync': {
    subjectId: string;
    mediaType: 'movie' | 'tv';
    mediaId: number;
  };
  /** Take over what the list service brought from Trakt, of one user or of everyone. */
  /** `attempt`: how often a sync that was asked for has waited for Trakt's history. */
  'trakt.sync': { subjectId?: string; attempt?: number };
  'cache.cleanup': Record<string, never>;
  /** Reclaim watch-once files left pending by completion or abandoned by all viewers. */
  'watchOnce.cleanup': Record<string, never>;
  /** Delete expired auth rows and audit logs past retention. */
  'security.cleanup': Record<string, never>;
}

export type AllBackgroundJobPayloads = BackgroundJobPayloads & CatalogJobPayloads;

export type BackgroundJobName = keyof AllBackgroundJobPayloads;

export type BackgroundJobSchedule<K extends BackgroundJobName = BackgroundJobName> = {
  job: K;
  id: string;
  intervalSeconds: number;
  payload: AllBackgroundJobPayloads[K];
  priority?: number;
  runOnStart?: boolean;
};

/**
 * Catalog maintenance jobs (hydration, change scans, season sync) are consumed by
 * the media-catalog service on its own queues (`miauflix-catalog-*`); the legacy
 * `miauflix-media-hydration` / `miauflix-catalog-scan` / `miauflix-season-hydration`
 * queues are no longer consumed here.
 */
export const BACKGROUND_JOB_QUEUES: Record<BackgroundJobName, string> = {
  'list.refresh.plan': 'miauflix-list-refresh',
  'list.page.stage': 'miauflix-list-pages',
  'list.generation.activate': 'miauflix-list-refresh',
  'source.discover': 'miauflix-source-discovery',
  'source.metadata': 'miauflix-source-metadata',
  'source.stats': 'miauflix-source-stats',
  'source.files.prune': 'miauflix-maintenance',
  'storage.duplicates.prune': 'miauflix-maintenance',
  'source.languages': 'miauflix-source-languages',
  'source.verify': 'miauflix-source-verify',
  'availability.check': 'miauflix-source-verify',
  'watchlist.movie.download': 'miauflix-watchlist-downloads',
  'watchlist.tv.scan': 'miauflix-watchlist-downloads',
  'watchlist.tv.acquire': 'miauflix-watchlist-downloads',
  'watchlist.sync': 'miauflix-watchlist-sync',
  'library.cleanup': 'miauwatch-library',
  'library.reconcile': 'miauwatch-library',
  'trakt.sync': 'miauwatch-trakt',
  'cache.cleanup': 'miauflix-maintenance',
  // Own queue: a sweep must not overlap itself and race release()/deleteByIds().
  'watchOnce.cleanup': 'miauflix-watch-once-cleanup',
  'security.cleanup': 'miauflix-maintenance',
  'catalog.movie-changes.scan': 'miauflix-catalog-movie-changes',
  'catalog.show-changes.scan': 'miauflix-catalog-show-changes',
  'catalog.season-sync.seed': 'miauflix-catalog-season-sync',
};
