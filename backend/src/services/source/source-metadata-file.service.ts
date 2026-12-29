import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';

const PEER_LOOKUP_TIMEOUT_MS = 15_000;
/** Playback lookups at once: as many as a start tries sources by default. */
const PLAYBACK_LOOKUPS = 5;

/**
 * What a source's peers and trackers tell of it, through media-load: its file, and how many
 * share it. Lookups are few at a time and end in time, since one no peer answers keeps looking
 * for more. The sites that have files by hash are the sources service's (`sourceFile`).
 */
export class SourceMetadataFileService {
  private readonly playbackMetadataResolutions = new Map<string, Promise<Buffer | null>>();

  constructor(
    private readonly mediaLoad: Pick<MediaLoadClientService, 'getSourceMetadataFile' | 'swarmStats'>
  ) {}

  /** One source's file from its peers. Null or a rejection when none sends it in time. */
  public getPlaybackTorrentMetadataFile(sourceLink: string, hash: string): Promise<Buffer | null> {
    const normalizedHash = hash.toLowerCase();
    const existing = this.playbackMetadataResolutions.get(normalizedHash);
    if (existing) return existing;
    // Keep interactive work bounded: a few lookups at once, side by side, so a slow swarm
    // costs one timeout rather than one per candidate. Others wait for a slot, again if another
    // caller takes it first: a source without its file is given up. Every lookup ends in time.
    if (this.playbackMetadataResolutions.size >= PLAYBACK_LOOKUPS) {
      return Promise.race(
        [...this.playbackMetadataResolutions.values()].map(lookup => lookup.catch(() => null))
      ).then(() => this.getPlaybackTorrentMetadataFile(sourceLink, hash));
    }

    const resolution = this.mediaLoad.getSourceMetadataFile(
      sourceLink,
      normalizedHash,
      PEER_LOOKUP_TIMEOUT_MS
    );
    this.playbackMetadataResolutions.set(normalizedHash, resolution);
    void resolution.then(
      () => this.playbackMetadataResolutions.delete(normalizedHash),
      () => this.playbackMetadataResolutions.delete(normalizedHash)
    );
    return resolution;
  }

  /**
   * Swarm size from the media-load service: its trackers, the ones `magnetLink` names, and the
   * DHT when no tracker reports anyone.
   */
  public async getStats(
    hash: string,
    magnetLink?: string
  ): Promise<{ broadcasters: number; watchers: number }> {
    return this.mediaLoad.swarmStats(hash, magnetTrackers(magnetLink));
  }
}

/** The trackers a magnet link names (`tr`), as given. */
export function magnetTrackers(magnetLink?: string): string[] {
  if (!magnetLink?.startsWith('magnet:?')) return [];
  try {
    return new URLSearchParams(magnetLink.slice('magnet:?'.length)).getAll('tr').filter(Boolean);
  } catch {
    return [];
  }
}
