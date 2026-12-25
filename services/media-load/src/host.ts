import { setDefaultResultOrder } from 'node:dns';

import { createMediaLoadService } from './service';

export function createHost() {
  // Trackers and DHT use IPv4 sockets.
  setDefaultResultOrder('ipv4first');
  const DATA_DIR = process.env.MEDIA_LOAD_DATA_DIR ?? process.env.DATA_DIR ?? './data';

  const { service } = createMediaLoadService({
    dataDir: DATA_DIR,
    defaultDownloadPath: process.env.MEDIA_LOAD_DEFAULT_DOWNLOAD_PATH,
    legacyDownloadPath: process.env.MEDIA_LOAD_LEGACY_DOWNLOAD_PATH,
  });

  return { service };
}
