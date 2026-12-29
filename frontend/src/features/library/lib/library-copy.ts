import type { LibraryItem, SaveRefusal } from '@miauwatch/backend';
import type { MessageKey, Translate } from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';

type Copy = Pick<LibraryItem, 'progressPercent' | 'reason' | 'state'>;

const WAITING: Record<string, MessageKey> = {
  quota: 'library.state.waitingQuota',
  disk: 'library.state.waitingDisk',
  queue: 'library.state.waitingQueue',
  permission: 'library.state.waitingPermission',
};

/** How a copy stands, in a few words. */
export function stateLabel(t: Translate, { state, reason, progressPercent }: Copy): string {
  switch (state) {
    case 'ready':
      return t('library.state.ready');
    case 'downloading':
      return progressPercent === null
        ? t('library.state.downloading')
        : t('library.state.downloadingPercent', { percent: progressPercent });
    case 'awaiting_storage':
      return t(WAITING[reason ?? ''] ?? 'library.state.waitingDisk');
    case 'failed':
      return t('library.state.failed');
  }
}

const REFUSALS: Record<SaveRefusal, MessageKey> = {
  no_room: 'library.refused.noRoom',
  no_source: 'library.refused.noSource',
  permission: 'library.refused.permission',
  quota: 'library.refused.quota',
  size_unknown: 'library.refused.noSource',
  unavailable: 'library.refused.unavailable',
};

/** Why nothing was saved. */
export function refusalText(
  t: Translate,
  { reason, missingBytes }: { reason: SaveRefusal; missingBytes: number | null }
): string {
  return t(REFUSALS[reason], { size: formatBytes(missingBytes ?? 0) });
}

/** A copy's name: the movie, or the show with its episode. */
export function itemTitle(
  t: Translate,
  { playable, title }: Pick<LibraryItem, 'playable' | 'title'>
): string {
  if (playable.kind === 'movie') return title;
  return `${title} · ${t('library.episode', {
    season: playable.seasonNumber,
    episode: playable.episodeNumber,
  })}`;
}
