import { backfillMediaVariants } from './backfill-media-variants.migration';
import { backfillProbedLanguages } from './backfill-probed-languages.migration';
import { backfillProviderLanguageStats } from './backfill-provider-language-stats.migration';
import { backfillSourceVideoVerdicts } from './backfill-source-video-verdicts.migration';
import { backfillStreamingScores } from './backfill-streaming-scores.migration';
import { backfillWatchEvents } from './backfill-watch-events.migration';
import { clearBrokenTorrentFiles } from './clear-broken-torrent-files.migration';
import { dropAssumedDirectAudio } from './drop-assumed-direct-audio.migration';
import { dropOtherWorkLinks } from './drop-other-work-links.migration';
import { dropRetiredHomeLists } from './drop-retired-home-lists.migration';
import { dropSpecialEpisodeFiles } from './drop-special-episode-files.migration';
import { dropSurplusSourceFiles } from './drop-surplus-source-files.migration';
import { dropUntitledSpecialLinks } from './drop-untitled-special-links.migration';
import { encryptSensitiveColumns } from './encrypt-sensitive-columns.migration';
import { generateMissingAvatars } from './generate-missing-avatars.migration';
import { lowercaseProbeTags } from './lowercase-probe-tags.migration';
import { mergeLanguageAliases } from './merge-language-aliases.migration';
import type { Migration } from './migration.types';
import { reestimateDutchAudio } from './reestimate-dutch-audio.migration';
import { rejectUnnamedDirectLinks } from './reject-unnamed-direct-links.migration';
import { rescoreDirectLinks } from './rescore-direct-links.migration';
import { rescoreUnseededSources } from './rescore-unseeded-sources.migration';
import { resetPackMovieFiles } from './reset-pack-movie-files.migration';
import { resetSourceServiceSearches } from './reset-source-service-searches.migration';
import { restoreMisjudgedSources } from './restore-misjudged-sources.migration';
import { vacuumPlaintext } from './vacuum-plaintext.migration';

/**
 * Data migrations in the order they run. Append only: a released entry is never edited,
 * reordered or removed, because a database's version is its index into this list.
 */
export const migrations: readonly Migration[] = [
  backfillStreamingScores,
  encryptSensitiveColumns,
  vacuumPlaintext,
  backfillSourceVideoVerdicts,
  resetSourceServiceSearches,
  generateMissingAvatars,
  backfillMediaVariants,
  rescoreUnseededSources,
  dropSpecialEpisodeFiles,
  dropUntitledSpecialLinks,
  clearBrokenTorrentFiles,
  dropOtherWorkLinks,
  backfillProbedLanguages,
  backfillProviderLanguageStats,
  restoreMisjudgedSources,
  dropSurplusSourceFiles,
  dropRetiredHomeLists,
  rescoreDirectLinks,
  dropAssumedDirectAudio,
  rejectUnnamedDirectLinks,
  lowercaseProbeTags,
  reestimateDutchAudio,
  mergeLanguageAliases,
  resetPackMovieFiles,
  backfillWatchEvents,
];
