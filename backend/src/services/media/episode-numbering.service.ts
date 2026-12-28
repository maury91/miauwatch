import type { PlaybackRef } from '@miauwatch/service-contracts';

import type { Database } from '@database/database';
import { TVShow } from '@entities/tvshow.entity';
import type { CatalogClientService } from '@services/catalog/catalog-client.service';

type EpisodeRef = Extract<PlaybackRef, { kind: 'episode' }>;
type Numbering = {
  version: string;
  toProvider: Map<string, Numbers>;
  fromProvider: Map<string, Numbers>;
};
type Numbers = { seasonNumber: number; episodeNumber: number };

/** The catalog's numbering isn't the one the local episodes follow, until the show is refreshed. */
export class StaleLayoutError extends Error {}

const MAX_SHOWS = 200;
const at = (season: number, episode: number) => `${season}:${episode}`;

/**
 * Translates episode numbers between the catalog's numbering (what the app shows and stores)
 * and TMDB's (what Trakt speaks), for anime the catalog numbers by AniList entry. Shows that
 * keep TMDB's seasons pass through without a catalog call.
 */
export class EpisodeNumberingService {
  private readonly cache = new Map<number, Numbering>();
  /** Layouts being read, by show and version: whoever asks meanwhile waits for the same one. */
  private readonly loading = new Map<string, Promise<Numbering>>();

  constructor(
    private readonly db: Database,
    private readonly catalogClient: CatalogClientService
  ) {}

  /** The episode in TMDB's numbering. Rejects when a renumbered show's layout is unavailable. */
  async toProvider<T extends PlaybackRef>(ref: T): Promise<T> {
    const provider = await this.lookUp(ref, 'toProvider');
    if (!provider) throw new Error(`${JSON.stringify(ref)} has no toProvider numbering`);
    return provider;
  }

  /**
   * The episode in the catalog's numbering, or null when a renumbered show has no such TMDB
   * episode (or its layout is unavailable): showing it at TMDB's numbers would be wrong.
   */
  async fromProvider<T extends PlaybackRef>(ref: T): Promise<T | null> {
    return this.importRef(ref).catch(() => null);
  }

  /**
   * `fromProvider` for what is kept: null only when there is no such episode. Rejects when that
   * can't be told now, with `StaleLayoutError` if refreshing the show may help.
   */
  async importRef<T extends PlaybackRef>(ref: T): Promise<T | null> {
    return this.lookUp(ref, 'fromProvider');
  }

  /** The layout the show's local episodes follow; null for one that keeps TMDB's seasons. */
  async layoutVersion(showMediaId: number): Promise<string | null> {
    const show = await this.db
      .getRepository(TVShow)
      .findOne({ select: { seasonLayoutVersion: true }, where: { mediaId: showMediaId } });
    return show?.seasonLayoutVersion || null;
  }

  private async lookUp<T extends PlaybackRef>(
    ref: T,
    direction: 'fromProvider' | 'toProvider'
  ): Promise<T | null> {
    if (ref.kind !== 'episode') return ref;
    const episode = ref as EpisodeRef;
    const numbering = await this.numbering(episode.showMediaId);
    if (!numbering) return ref;
    const to = numbering[direction].get(at(episode.seasonNumber, episode.episodeNumber));
    if (to) return { ...ref, ...to };
    // Specials (season 0) keep TMDB's numbers in both.
    return episode.seasonNumber === 0 ? ref : null;
  }

  private async numbering(showMediaId: number): Promise<Numbering | null> {
    const version = await this.layoutVersion(showMediaId);
    if (!version) return null;
    const cached = this.cache.get(showMediaId);
    if (cached?.version === version) return cached;
    const key = `${showMediaId}:${version}`;
    // A failed one is forgotten, so the next to ask tries again
    const load =
      this.loading.get(key) ??
      this.load(showMediaId, version).finally(() => this.loading.delete(key));
    this.loading.set(key, load);
    return load;
  }

  private async load(showMediaId: number, version: string): Promise<Numbering> {
    const layout = await this.catalogClient.getEpisodeLayout(showMediaId);
    // The local episodes follow `version`; a newer catalog layout applies only once the show is
    // renumbered, so until then there is no numbering to translate with.
    if (!layout?.version || layout.version !== version)
      throw new StaleLayoutError(`Episode layout ${version} of show ${showMediaId} unavailable`);
    const numbering: Numbering = {
      version: layout.version,
      toProvider: new Map(),
      fromProvider: new Map(),
    };
    for (const entry of layout.episodes) {
      numbering.toProvider.set(at(entry.seasonNumber, entry.episodeNumber), {
        seasonNumber: entry.providerSeasonNumber,
        episodeNumber: entry.providerEpisodeNumber,
      });
      numbering.fromProvider.set(at(entry.providerSeasonNumber, entry.providerEpisodeNumber), {
        seasonNumber: entry.seasonNumber,
        episodeNumber: entry.episodeNumber,
      });
    }
    if (this.cache.size >= MAX_SHOWS) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(showMediaId, numbering);
    return numbering;
  }
}
