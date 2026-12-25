import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

import { connect, createClient, management } from '@miauwatch/contract';
import { mediaLoad } from '@miauwatch/service-contracts';

import { MediaLoadConfigService } from '../src/config/config.service';
import Store, {
  CURRENT_ENCRYPTION_VERSION,
  randomStoreSalt,
} from '../src/chunk-stores/encrypted-chunk-store/encrypted-chunk-store';

// Run only in a disposable network-services container. The test owns its storage.
const content = Buffer.from(await Bun.file('/tmp/test.mp4').arrayBuffer());
assert.equal(process.env.MEDIA_LOAD_DATA_DIR, '/tmp/playback-smoke');
const conn = connect({ url: 'http://127.0.0.1:3004', ticketKey: randomBytes(32).toString('hex') });
await conn.ready(8000);
const cli = createClient(mediaLoad, conn.transport);
const admin = createClient(management, conn.transport);
const securityKey = randomBytes(32).toString('base64');
await cli.attach({ securityKey });
const downloads = '/tmp/videos';
// The container has no network. Empty lists served here keep download errors out of the log.
const lists = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
const applied = await admin.applyConfig({
  values: {
    ...new MediaLoadConfigService().defaults(),
    DOWNLOAD_PATH: downloads,
    BEST_TRACKERS_DOWNLOAD_URL: `${lists.url}trackers.txt`,
    BLACKLISTED_TRACKERS_DOWNLOAD_URL: `${lists.url}blocklist.txt`,
    DISABLE_DISCOVERY: 'true',
    MEDIA_LOAD_DISABLE_VPN_CHECK: 'true',
  },
});
assert.equal(applied.success, true, JSON.stringify(applied));

// Store the generated clip in the same format as a completed download.
const size = content.length;
const pieceLength = 16384;
const totalPieces = Math.ceil(size / pieceLength);
const location = downloads + '/0000000000000001';
const files = [{ path: 'movie.mp4', offset: 0, length: size }];
mkdirSync(location, { recursive: true });
const layout = {
  storeName: 'store-1',
  pieceLength,
  filenameSalt: randomStoreSalt(),
  contentSalt: randomStoreSalt(),
  encryptionVersion: CURRENT_ENCRYPTION_VERSION,
  files,
};
const store = new Store(pieceLength, {
  ...layout,
  path: location,
  name: layout.storeName,
  encryptionKey: securityKey,
});
for (let i = 0; i < totalPieces; i++)
  await new Promise((ok, fail) =>
    store.put(i, content.subarray(i * pieceLength, (i + 1) * pieceLength), e =>
      e ? fail(e) : ok()
    )
  );
await new Promise((ok, fail) => store.close(e => (e ? fail(e) : ok())));
const hash = '1'.repeat(40);
const now = new Date().toISOString();
const item = {
  source: { id: 1, hash, magnetLink: 'magnet:?xt=urn:btih:' + hash, size },
  storage: {
    location,
    size,
    totalPieces,
    pieceLength,
    downloadedPieces: Buffer.alloc(Math.ceil(totalPieces / 8), 255).toString('base64'),
    logicalBytes: size,
    verifiedBytes: size,
    allocatedBytes: size,
    reservedBytes: 0,
    downloaded: size,
    localOnly: true,
    encryptedLayout: layout,
    lastInterestAt: null,
    videoCompletedAt: now,
    lastAccessAt: now,
    lastWriteAt: now,
    createdAt: now,
    updatedAt: now,
  },
  files: [{ ...files[0], completedAt: now }],
  claims: [],
};
assert.deepEqual(await cli.importStorage({ items: [item] }), { imported: 1, skipped: 0 });
await cli.completeImport();

// A seek across a piece boundary must return just those bytes. The full response
// must match the input and decode cleanly with FFmpeg.
const target = { sourceId: 1, filePath: 'movie.mp4', matchKind: 'movie' };
const partial = await cli.read.open({ target }, { headers: { range: 'bytes=12000-19999' } });
assert.equal(partial.status, 206);
assert.deepEqual(Buffer.from(await partial.arrayBuffer()), content.subarray(12000, 20000));
const video = await cli.read.open({ target });
assert.equal(video.status, 200);
const bytes = Buffer.from(await video.arrayBuffer());
assert.deepEqual(bytes, content);
await Bun.write('/tmp/play.mp4', bytes);
console.log('Verified range and full response', size);
conn.close();
await lists.stop(true);
