import type { ContentSource } from '@entities/content-source.entity';
import type { SourceMetadata } from '@services/sources-client/source-candidate';
import {
  estimateReleaseLanguages,
  type ReleaseLanguageContext,
  titleSpans,
} from '@utils/release-language-estimate.util';
import { calculateStreamingScore } from '@utils/streaming-score.util';

/**
 * Utility functions for transforming data between formats
 */

type ProviderSourceRow = Omit<
  ContentSource,
  // hasVideo is learned from the file list, never reported by a provider.
  'createdAt' | 'episodes' | 'fileLookups' | 'hasVideo' | 'id' | 'movies' | 'updatedAt'
>;

/** A date no stats check reaches (year 9999). */
const NEVER = new Date(253402214400000);

/** Info hashes are case-insensitive hex; the `ih` column stores this canonical form. */
export const normalizeInfoHash = (hash: string): string => hash.trim().toLowerCase();

/**
 * The languages a direct link names, or null when it names none. It has just those, whatever the
 * title's own language is, so a start needn't wait for what the catalog knows of the title.
 * "Dual" and "Multi" stand for the original language too, which isn't known here.
 */
const namedByLink = (releaseName: string, title?: string) => {
  const titles = title ? [{ language: 'en', title }] : [];
  // Not in the title itself ("Multiverse")
  const spans = titleSpans(releaseName, titles);
  const several = [...releaseName.matchAll(/\b(?:dual|multi)/gi)].some(
    ({ index }) => !spans.some(([from, to]) => index >= from && index < to)
  );
  if (several) return null;
  const named = estimateReleaseLanguages(
    releaseName,
    { anime: false, originalLanguage: null, titles },
    true
  );
  return named.audio.length ? named : null;
};

/**
 * Transform a provider source to a database entity format. With the title's language context, its
 * audio and subtitle languages are estimated from the release name; without, they're left as they
 * are, except those a direct link names itself.
 */
export const providerSourceToEntity = (
  providerSource: SourceMetadata,
  providerName?: string,
  languageContext?: ReleaseLanguageContext | null,
  /** The title searched for, whose words are no languages. */
  title?: string
): ProviderSourceRow => {
  const http = providerSource.transport === 'http';
  const estimate =
    languageContext && providerSource.releaseName
      ? estimateReleaseLanguages(providerSource.releaseName, languageContext, http)
      : http && providerSource.releaseName
        ? namedByLink(providerSource.releaseName, title)
        : null;
  const row = {
    hash: providerSource.hash,
    magnetLink: http ? '' : providerSource.magnetLink,
    transport: http ? ('http' as const) : ('torrent' as const),
    filename: http ? (providerSource.filename ?? null) : null,
    quality: providerSource.quality,
    size: providerSource.size,
    videoCodec: providerSource.videoCodec,
    languages: providerSource.language ?? null,
    ...(estimate ? { audioLangEstimate: estimate.audio, subLangEstimate: estimate.subtitles } : {}),
    broadcasters: providerSource.broadcasters,
    watchers: providerSource.watchers,
    // The sources service reports an unknown upload date as the Unix epoch; scoring treats a
    // missing date as unknown, not as 56 years old.
    sourceUploadedAt:
      providerSource.uploadDate.getTime() > 0 ? providerSource.uploadDate : undefined,
    // A torrent's sealed .torrent reference, or an http source's sealed link reference.
    url: (http ? providerSource.httpRef : providerSource.fileRef) ?? null,
    source: providerSource.provider ?? providerName ?? 'unknown',
    sourceType: providerSource.source,
    // An http source has no swarm to count; its stats check never comes due.
    nextStatsCheckAt: http ? NEVER : new Date(),
  };
  return { ...row, streamingScore: calculateStreamingScore(row) };
};

/**
 * Transform multiple provider sources to database entity format
 */
export const providerSourcesToEntities = (
  sources: SourceMetadata[],
  providerName?: string,
  languageContext?: ReleaseLanguageContext | null,
  title?: string
): ProviderSourceRow[] => {
  return sources.map(source =>
    providerSourceToEntity(source, providerName, languageContext, title)
  );
};
