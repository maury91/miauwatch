import { join } from 'node:path';

import { ANILIST_URL, AniListLists, ANIME_LISTS_URL } from './anilist';
import { createListService } from './service';

export function createHost() {
  const DATA_DIR = process.env.LIST_SERVICE_DATA_DIR ?? process.env.DATA_DIR ?? './data';
  const KEY_FILE = process.env.LIST_SERVICE_KEY_FILE ?? join(DATA_DIR, '.list-service-key');

  const { service } = createListService({
    dataDir: DATA_DIR,
    keyFile: KEY_FILE,
    encryptionKey: process.env.LIST_SERVICE_ENCRYPTION_KEY || undefined,
    // AniList's anime rankings and the AniList → TMDB ids (test environments point at mocks).
    aniList: new AniListLists(DATA_DIR, fetch, Date.now, {
      anilist: process.env.ANILIST_API_URL || ANILIST_URL,
      animeLists: process.env.ANIME_LISTS_URL || ANIME_LISTS_URL,
    }),
  });

  return { service };
}
