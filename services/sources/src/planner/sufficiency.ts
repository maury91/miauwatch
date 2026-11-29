import type { SourceCandidate, SourceSearchRequest } from '@miauwatch/service-contracts';
export function isSufficient(
  request: SourceSearchRequest,
  candidates: SourceCandidate[],
  cfg: { minSeeders: number; movieMinHealthy: number; anime?: boolean }
): boolean {
  const healthy = candidates.filter(c => c.broadcasters >= cfg.minSeeders || c.release === 'best');
  if (request.media.kind === 'movie')
    return (
      (healthy.length >= cfg.movieMinHealthy &&
        healthy.some(c => /FHD|4K|1080|2160/i.test(c.quality ?? ''))) ||
      new Set(candidates.filter(c => c.matchedBy !== 'title').map(c => c.provider)).size >= 2
    );
  // An anime pack is enough only when it is known to hold the episode: its files are listed, or
  // an addon picked its file. Anime sites list complete-series packs (and spin-offs' packs) for
  // every episode, whose files must be fetched from peers before anything plays.
  const holdsEpisode = (c: SourceCandidate) =>
    !cfg.anime ||
    !!c.files?.length ||
    (c.streamFile?.season === request.season && c.streamFile?.episode === request.episode);
  return healthy.some(
    c =>
      c.season === request.season && (c.episode === request.episode || (c.batch && holdsEpisode(c)))
  );
}
