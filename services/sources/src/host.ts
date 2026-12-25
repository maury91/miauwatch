import { join } from 'node:path';

import { createSourcesService } from './service';

export function createHost() {
  const DATA_DIR = process.env.SOURCES_DATA_DIR ?? process.env.DATA_DIR ?? './data';
  const KEY_FILE = process.env.SOURCES_KEY_FILE ?? join(DATA_DIR, '.sources-key');

  const { service } = createSourcesService({
    dataDir: DATA_DIR,
    keyFile: KEY_FILE,
    encryptionKey: process.env.SOURCES_ENCRYPTION_KEY || undefined,
    useGit: process.env.SOURCES_USE_GIT !== 'false',
    preloadProviders: process.env.SOURCES_PRELOAD_PROVIDERS || undefined,
    disableProviders: process.env.SOURCES_DISABLE_PROVIDERS || undefined,
    // Anime ids come from public lists online (test environments point at mocks). Unset uses the
    // public URLs; an empty value turns that lookup off.
    animeListsUrl: process.env.SOURCES_ANIME_LISTS_URL,
    aniZipUrl: process.env.SOURCES_ANI_ZIP_URL,
    kitsuUrl: process.env.SOURCES_KITSU_URL,
  });

  return { service };
}
