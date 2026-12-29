import { isContractError } from '@miauwatch/contract';
import {
  type AddCatalogRequest,
  type CardigannCatalog,
  type CardigannCatalogQuery,
  type CardigannSyncStatus,
  type CatalogBrowseQuery,
  type CatalogBrowseResult,
  type CatalogPreview,
  type CatalogView,
  type HttpLink,
  type ProviderSearchHour,
  type ProviderView,
  type RepositoryView,
  type SourceFileRequest,
  type SourceFileResult,
  sources,
  type SourceSearchItem,
  type SourceSearchRequest,
} from '@miauwatch/service-contracts';

import type { ConfigurationService } from '@services/configuration/configuration.service';
import { recordSearch } from '@services/diagnostics/search-journey';
import { RemoteService } from '@services/remote/remote-service';

/** Backend access to source websites is exclusively mediated by this service. */
export class SourcesClientService extends RemoteService<typeof sources> {
  constructor(configuration: ConfigurationService) {
    super(configuration, {
      serviceName: 'SOURCES',
      urlKey: 'SOURCES_SERVICE_URL',
      timeoutKey: 'SOURCES_SERVICE_TIMEOUT_MS',
      contract: sources,
    });
  }

  /**
   * A transport search accepts http sources only for the http transport, never for torrent.
   * Without a transport (background searches) every search accepts them: the backend resolves
   * their links and stores no URL.
   */
  search(request: SourceSearchRequest, signal?: AbortSignal): AsyncIterable<SourceSearchItem> {
    return recordSearch(
      request,
      this.client.search(
        { ...request, acceptHttp: request.transport ? request.transport === 'http' : true },
        { signal }
      )
    );
  }

  /** The current link of an http source, from its sealed reference (`ContentSource.url`). */
  resolveHttp(ref: string): Promise<HttpLink> {
    return this.client.resolveHttp({ ref });
  }

  /** A fresh link for an http source whose link expired: its provider is asked again. */
  renewHttp(ref: string): Promise<HttpLink> {
    return this.client.renewHttp({ ref });
  }

  /**
   * A source's file. A sources service older than contract 1.12 can't tell why it has none:
   * asked again as for any file no site has.
   */
  async sourceFile(
    request: SourceFileRequest
  ): Promise<Omit<SourceFileResult, 'file'> & { file: Buffer | null }> {
    try {
      const { file, ...result } = await this.client.sourceFile(request);
      return { ...result, file: file === null ? null : Buffer.from(file, 'base64') };
    } catch (error) {
      if (!isContractError(error, 'unsupported')) throw error;
      const file = await this.torrentFile(request.hash, request.fileRef);
      return { outcome: file ? 'found' : 'missing', file, retryInMs: null };
    }
  }

  async torrentFile(hash: string, fileRef?: string): Promise<Buffer | null> {
    const result = await this.client.torrentFile({ hash, fileRef });
    return result === null ? null : Buffer.from(result, 'base64');
  }

  providers(): Promise<ProviderView[]> {
    return this.client.providers();
  }

  /** Hourly search counts from `since` (epoch ms), of one provider or all (rejects `unsupported` before 1.10). */
  searchHistory(since: number, providerId?: string): Promise<ProviderSearchHour[]> {
    return this.client.searchHistory({ since, ...(providerId ? { providerId } : {}) });
  }

  updateProvider(input: {
    id: string;
    enabled?: boolean;
    priority?: number;
    settings?: Record<string, boolean | string>;
  }): Promise<ProviderView> {
    return this.client.updateProvider(input);
  }

  reorderProviders(ids: string[]): Promise<ProviderView[]> {
    return this.client.reorderProviders({ ids });
  }

  testProvider(id: string): Promise<{ success: boolean; message: string }> {
    return this.client.testProvider({ id });
  }

  repositories(): Promise<RepositoryView[]> {
    return this.client.repositories();
  }

  addRepository(url: string): Promise<RepositoryView> {
    return this.client.addRepository({ url });
  }

  removeRepository(id: string): Promise<void> {
    return this.client.removeRepository({ id });
  }

  refreshRepository(id: string): Promise<RepositoryView> {
    return this.client.refreshRepository({ id });
  }

  cardigannDefinitions(query: CardigannCatalogQuery): Promise<CardigannCatalog> {
    return this.client.cardigannDefinitions(query);
  }

  syncCardigannDefinitions(): Promise<CardigannSyncStatus> {
    return this.client.syncCardigannDefinitions();
  }

  addCardigannProvider(input: { id: string; source?: string }): Promise<ProviderView> {
    return this.client.addCardigannProvider(input);
  }

  addTorznabProvider(input: {
    name: string;
    baseUrl: string;
    apiKey?: string;
  }): Promise<ProviderView> {
    return this.client.addTorznabProvider(input);
  }

  addStremioProvider(input: { url: string; name?: string }): Promise<ProviderView> {
    return this.client.addStremioProvider(input);
  }

  removeProvider(id: string): Promise<void> {
    return this.client.removeProvider({ id });
  }

  catalogs(): Promise<CatalogView[]> {
    return this.client.catalogs();
  }

  previewCatalog(input: AddCatalogRequest): Promise<CatalogPreview> {
    return this.client.previewCatalog(input);
  }

  addCatalog(input: AddCatalogRequest): Promise<CatalogView> {
    return this.client.addCatalog(input);
  }

  refreshCatalog(id: string): Promise<CatalogView> {
    return this.client.refreshCatalog({ id });
  }

  removeCatalog(id: string): Promise<void> {
    return this.client.removeCatalog({ id });
  }

  browseCatalog(query: CatalogBrowseQuery): Promise<CatalogBrowseResult> {
    return this.client.browseCatalog(query);
  }

  installCatalogEntry(input: {
    catalogId: string;
    referenceId: string;
    upstreamId: string;
    revision: string;
  }): Promise<ProviderView> {
    return this.client.installCatalogEntry(input);
  }
}
