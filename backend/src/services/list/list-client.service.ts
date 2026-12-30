import { isContractError } from '@miauwatch/contract';
import {
  type ConnectionResult,
  lists,
  type ListServiceDefinition,
  type ListServiceDefinitionsPage,
  type ListServicePage,
  type PlaybackEntry,
  type PlaybackProgress,
  type ProviderAssociation,
  type ProviderAuthorization,
  type TraktConnectionSummary,
  type TraktPlay,
  type TraktSettings,
  type TraktSyncAnswer,
  type WatchlistRef,
} from '@miauwatch/service-contracts';

import type { ConfigurationService } from '@services/configuration/configuration.service';
import { RemoteService } from '@services/remote/remote-service';

/** The list service, with the backend's calling conventions. */
export class ListClientService extends RemoteService<typeof lists> {
  constructor(configurationService: ConfigurationService) {
    super(configurationService, {
      serviceName: 'LIST',
      urlKey: 'LIST_SERVICE_URL',
      timeoutKey: 'LIST_SERVICE_TIMEOUT_MS',
      contract: lists,
    });
  }

  getDefinitions(subjectId: string): Promise<ListServiceDefinition[]> {
    return this.client.definitions({ subjectId });
  }

  getPopularDefinitions(page: number, limit: number): Promise<ListServiceDefinitionsPage> {
    return this.client.popularDefinitions({ page, limit });
  }

  /** `background`: nobody waits for this page, so requests someone waits for go first. */
  getPage(
    subjectId: string,
    listId: string,
    page: number,
    background?: boolean
  ): Promise<ListServicePage> {
    return this.client.page({ subjectId, listId, page, ...(background && { background }) });
  }

  beginTraktConnection(subjectId: string): Promise<ProviderAuthorization> {
    return this.client.beginTraktConnection({ subjectId });
  }

  checkTraktConnection(subjectId: string, authorizationId: string): Promise<ConnectionResult> {
    return this.client.checkTraktConnection({ subjectId, authorizationId, settings: true });
  }

  getTraktAssociation(subjectId: string): Promise<ProviderAssociation> {
    return this.client.traktAssociation({ subjectId });
  }

  /** Answer `in_use`: take the account over from the other profile, or drop the new sign-in. */
  moveTraktConnection(
    subjectId: string,
    authorizationId: string,
    accept: boolean
  ): Promise<ConnectionResult> {
    return this.client.moveTraktConnection({ subjectId, authorizationId, accept });
  }

  updateTraktSettings(
    subjectId: string,
    settings: Partial<TraktSettings>
  ): Promise<ProviderAssociation> {
    return this.client.updateTraktSettings({ subjectId, settings });
  }

  /** Exchange with Trakt in the next seconds, at most once a minute. */
  syncTrakt(subjectId: string): Promise<TraktSyncAnswer> {
    return this.client.syncTrakt({ subjectId });
  }

  /** The connections of profiles in use, and those lost; null from a service that can't say. */
  async getTraktConnections(): Promise<TraktConnectionSummary[] | null> {
    try {
      return await this.client.traktConnections();
    } catch (error) {
      if (isContractError(error, 'unsupported')) return null;
      throw error;
    }
  }

  /** The oldest plays not acknowledged yet, of those numbered above `after`. */
  getTraktPlays(subjectId: string, after: number, limit: number): Promise<TraktPlay[]> {
    return this.client.traktPlays({ subjectId, after, limit });
  }

  async acknowledgeTraktPlays(subjectId: string, seqs: number[]): Promise<void> {
    await this.client.acknowledgeTraktPlays({ subjectId, seqs });
  }

  /** Reads all of it from Trakt; null when there is none to synchronize now. */
  getTraktWatchlist(
    subjectId: string
  ): Promise<{ items: WatchlistRef[]; previous: WatchlistRef[] | null; revision: string } | null> {
    return this.client.traktWatchlist({ subjectId });
  }

  /** Whether what was read may be taken over, now that these titles are about to be removed. */
  claimTraktWatchlist(
    subjectId: string,
    revision: string,
    removing: WatchlistRef[]
  ): Promise<boolean> {
    return this.client.claimTraktWatchlist({ subjectId, revision, removing });
  }

  async acknowledgeTraktWatchlist(subjectId: string, revision: string): Promise<void> {
    await this.client.acknowledgeTraktWatchlist({ subjectId, revision });
  }

  async disconnectTrakt(subjectId: string): Promise<void> {
    await this.client.disconnectTrakt({ subjectId });
  }

  /**
   * Submit progress for a backend user ID to the list service’s export queue.
   * A successful response does not guarantee a connected account or delivery to Trakt.
   */
  async syncPlayback(subjectId: string, progress: PlaybackProgress): Promise<void> {
    await this.client.syncPlayback({ subjectId, progress });
  }

  /** Read the list service’s cached playback snapshot for a backend user ID. */
  getPlayback(subjectId: string): Promise<PlaybackEntry[]> {
    return this.client.playback({ subjectId });
  }

  /** The profiles nothing is exchanged with Trakt for; replaces the previous list. */
  async setSuspendedSubjects(subjectIds: string[]): Promise<void> {
    await this.client.setSuspendedSubjects({ subjectIds });
  }

  /**
   * Erase everything the service holds for a user, disconnecting Trakt. A service from before the
   * call only disconnects, then clears the playback data of accounts it no longer knows. What it
   * keeps is a Trakt sign-in never finished, until a version with this call starts there after it expired.
   */
  async purgeSubject(subjectId: string): Promise<void> {
    try {
      await this.client.purgeSubject({ subjectId });
    } catch (error) {
      if (!isContractError(error, 'unsupported')) throw error;
      await this.client.disconnectTrakt({ subjectId });
    }
  }

  async syncWatchlist(
    subjectId: string,
    update: { mediaType: 'movie' | 'tv'; mediaId: number; operation: 'add' | 'remove' }
  ): Promise<void> {
    await this.client.syncWatchlist({ subjectId, ...update });
  }
}
