import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import EncryptedChunkStore from '../../../src/chunk-stores/encrypted-chunk-store/encrypted-chunk-store';
import { TimeCoverageReader } from '../../../src/engine/download/time-coverage';
import type { TorrentAttacher } from '../../../src/engine/download/torrent-attacher';
import type { SegmentTimeline } from '../../../src/engine/download/types';
import type { StorageService } from '../../../src/storage/storage.service';
import { createMockStorage, testConfig } from '../../helpers/engine';

// ---- A Matroska file: a cluster every 10 s, sized as given, cues at the end ----

const bytes = (value: number, length: number) => {
  const buffer = Buffer.alloc(length);
  buffer.writeUIntBE(value, 0, length);
  return buffer;
};
const element = (id: string, content: Buffer) => {
  const size = bytes(content.length, 4);
  size[0]! |= 0x10;
  return Buffer.concat([Buffer.from(id, 'hex'), size, content]);
};
const uint = (id: string, value: number, length = 4) => element(id, bytes(value, length));

const matroska = (clusters: number[], step = 10) => {
  const duration = Buffer.alloc(8);
  duration.writeDoubleBE(clusters.length * step * 1000);
  const info = element(
    '1549a966',
    Buffer.concat([uint('2ad7b1', 1_000_000), element('4489', duration)])
  );
  const track = (number: number, type: number) =>
    element('ae', Buffer.concat([uint('d7', number, 1), uint('83', type, 1)]));
  const tracks = element('1654ae6b', Buffer.concat([track(1, 1), track(2, 2), track(3, 17)]));
  const seekHead = (position: number) =>
    element(
      '114d9b74',
      element('4dbb', Buffer.concat([uint('53ab', 0x1c53bb6b), uint('53ac', position)]))
    );
  const head = (position: number) => Buffer.concat([seekHead(position), info, tracks]);
  let position = head(0).length;
  const offsets = clusters.map(size => {
    const at = position;
    position += size;
    return at;
  });
  const cue = (time: number, number: number, at: number) =>
    element(
      'bb',
      Buffer.concat([
        uint('b3', time),
        element('b7', Buffer.concat([uint('f7', number, 1), uint('f1', at)])),
      ])
    );
  const cues = element(
    '1c53bb6b',
    Buffer.concat(
      offsets.flatMap((at, index) => [
        cue(index * step * 1000, 1, at),
        // A subtitle's cue is no keyframe
        cue(index * step * 1000 + 500, 3, at),
      ])
    )
  );
  const media = clusters.map(size => element('1f43b675', Buffer.alloc(size - 8)));
  const segment = Buffer.concat([head(position), ...media, cues]);
  const ebml = element('1a45dfa3', Buffer.alloc(4));
  const base = ebml.length + 8;
  return {
    data: Buffer.concat([ebml, element('18538067', segment)]),
    offsets: offsets.map(at => at + base),
    cuesAt: base + position,
  };
};

// ---- An MP4 file: one video sample and one audio sample a second, a keyframe every 10 ----

const box = (type: string, ...content: Buffer[]) => {
  const data = Buffer.concat(content);
  return Buffer.concat([bytes(data.length + 8, 4), Buffer.from(type, 'latin1'), data]);
};
const words = (...values: number[]) => Buffer.concat(values.map(value => bytes(value, 4)));

const mp4 = (seconds: number, videoSize: number, audioSize: number) => {
  const ftyp = box('ftyp', Buffer.alloc(8));
  const mediaStart = ftyp.length + 8;
  const stride = videoSize + audioSize;
  const at = Array.from({ length: seconds }, (_, index) => mediaStart + index * stride);
  const trak = (handler: string, size: number, offsets: number[], keyframes?: number[]) =>
    box(
      'trak',
      box(
        'mdia',
        box('mdhd', words(0, 0, 0, 1000, seconds * 1000, 0)),
        box('hdlr', words(0, 0), Buffer.from(handler, 'latin1'), Buffer.alloc(12)),
        box(
          'minf',
          box(
            'stbl',
            box('stts', words(0, 1, seconds, 1000)),
            box('stsz', words(0, size, seconds)),
            box('stsc', words(0, 1, 1, 1, 1)),
            box('stco', words(0, offsets.length, ...offsets)),
            ...(keyframes ? [box('stss', words(0, keyframes.length, ...keyframes))] : [])
          )
        )
      )
    );
  const keyframes = Array.from({ length: Math.ceil(seconds / 10) }, (_, index) => index * 10 + 1);
  return {
    data: Buffer.concat([
      ftyp,
      box('mdat', Buffer.alloc(seconds * stride)),
      box(
        'moov',
        trak('vide', videoSize, at, keyframes),
        trak(
          'soun',
          audioSize,
          at.map(offset => offset + videoSize)
        )
      ),
    ]),
    at,
  };
};

const PIECE = 1024;
const OFFSET = 300;
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true });
});

/** The file stored encrypted in a pack, `OFFSET` bytes in, with only `ranges` of it verified. */
const stored = async (
  data: Buffer,
  name: string,
  ranges: Array<[number, number]>,
  timeline?: SegmentTimeline
) => {
  const location = await mkdtemp(path.join(os.tmpdir(), 'miauwatch-coverage-'));
  directories.push(location);
  const files = [
    { path: 'before.txt', length: OFFSET, offset: 0 },
    { path: name, length: data.length, offset: OFFSET },
  ];
  const layout = { storeName: 'store', filenameSalt: 'salt', pieceLength: PIECE, files };
  const config = testConfig();
  const store = new EncryptedChunkStore(PIECE, {
    path: location,
    name: 'store',
    files,
    encryptionKey: config.getOrThrow('SOURCE_SECURITY_KEY'),
    encryptionVersion: 1,
    filenameSalt: 'salt',
  });
  const all = Buffer.concat([Buffer.alloc(OFFSET), data]);
  const pieces = new Uint8Array(Math.ceil(all.length / PIECE / 8));
  const storage = createMockStorage({
    location,
    encryptedLayout: layout,
    downloadedPieces: pieces,
  });
  const verify = async ([start, end]: [number, number]) => {
    const last = Math.floor((OFFSET + end - 1) / PIECE);
    for (let piece = Math.floor((OFFSET + start) / PIECE); piece <= last; piece++) {
      if (pieces[piece >> 3]! & (0x80 >> piece % 8)) continue;
      await new Promise<void>((resolve, reject) =>
        store.put(piece, all.subarray(piece * PIECE, (piece + 1) * PIECE), error =>
          error ? reject(error) : resolve()
        )
      );
      pieces[piece >> 3]! |= 0x80 >> piece % 8;
    }
  };
  for (const range of ranges) await verify(range);
  const reader = new TimeCoverageReader(
    {
      getStorageBySource: async () => storage,
      getFiles: async () => [],
    } as unknown as StorageService,
    config,
    { torrentAt: () => (timeline ? { timeline } : undefined) } as unknown as TorrentAttacher
  );
  return {
    verify,
    read: (seconds: number, length = 120) => reader.read(1, name, { seconds }, length),
    readFraction: (fraction: number, length = 120) => reader.read(1, name, { fraction }, length),
  };
};

describe('TimeCoverageReader', () => {
  // A quiet first half and a second half ten times the bitrate: an average rate says nothing here
  const sizes = Array.from({ length: 60 }, (_, index) => (index < 30 ? 2_000 : 20_000));

  it('measures a variable-bitrate Matroska file by its cues', async () => {
    const file = matroska(sizes);
    const index: Array<[number, number]> = [
      [0, 300],
      [file.cuesAt, file.data.length],
    ];
    // From the cluster at 300 s to just before the one at 430 s
    const { read, verify } = await stored(file.data, 'film.mkv', [
      ...index,
      [file.offsets[30]!, file.offsets[42]!],
    ]);
    // 305 s starts on the keyframe at 300 s and needs what plays until 425 s
    const short = await read(305);
    expect(short).toMatchObject({ covered: false, durationSeconds: 600 });
    expect(short.verifiedThroughSeconds).toBeGreaterThan(415);
    expect(short.verifiedThroughSeconds).toBeLessThan(425);
    expect(short.ranges.some(range => range.end >= file.offsets[43]!)).toBe(true);

    await verify([file.offsets[42]!, file.offsets[43]!]);
    expect((await read(305)).covered).toBe(true);
    expect((await read(316)).covered).toBe(false);
  });

  it('stops at a hole in the middle, however much follows it', async () => {
    const file = matroska(sizes);
    const { read } = await stored(file.data, 'film.mkv', [
      [0, file.offsets[33]!],
      [file.offsets[35]!, file.data.length],
    ]);
    const coverage = await read(300);
    expect(coverage.covered).toBe(false);
    expect(coverage.verifiedThroughSeconds).toBeLessThanOrEqual(330);
  });

  it('asks for the index first, and claims to know nothing without it', async () => {
    const file = matroska(sizes);
    const { read, verify } = await stored(file.data, 'film.mkv', [[0, file.cuesAt - PIECE * 2]]);
    const coverage = await read(0);
    expect(coverage).toMatchObject({ covered: false, verifiedThroughSeconds: null });
    expect(coverage.ranges).toHaveLength(1);
    expect(coverage.ranges[0]!.start).toBeGreaterThanOrEqual(file.cuesAt - 12);
    await verify([file.cuesAt - PIECE * 2, file.data.length]);
    expect((await read(0)).covered).toBe(true);
  });

  it('ends at the end of the file, and starts from a fraction of it', async () => {
    const file = matroska(sizes);
    const { read, readFraction } = await stored(file.data, 'film.mkv', [
      [0, 300],
      [file.offsets[50]!, file.data.length],
    ]);
    expect(await read(550)).toMatchObject({ covered: true, verifiedThroughSeconds: 600 });
    expect((await readFraction(0.9)).covered).toBe(true);
    expect((await readFraction(0.5)).covered).toBe(false);
    expect((await read(700)).covered).toBe(false);
  });

  it('needs an MP4 file’s audio as well as its picture', async () => {
    const file = mp4(300, 3 * PIECE, 3 * PIECE);
    const moov = file.at.at(-1)! + 6 * PIECE;
    const { read, verify } = await stored(file.data, 'film.mp4', [
      [0, 64],
      [moov, file.data.length],
      // 100 s to 230 s, but for the middle of one second's audio
      [file.at[100]!, file.at[150]! + 3 * PIECE],
      [file.at[151]!, file.at[230]!],
    ]);
    const coverage = await read(105);
    expect(coverage).toMatchObject({ covered: false, durationSeconds: 300 });
    expect(coverage.verifiedThroughSeconds).toBe(150);
    await verify([file.at[150]!, file.at[151]!]);
    expect(await read(105)).toMatchObject({ covered: true, verifiedThroughSeconds: 230 });
    // The keyframe before 99 s is at 90 s, which isn't here
    expect((await read(99)).covered).toBe(false);
  });

  it('starts a segment earlier in an HLS stream that does not say its segments stand alone', async () => {
    const segment = 4 * PIECE;
    const data = Buffer.alloc(30 * segment);
    const points = Array.from({ length: 30 }, (_, index) => ({
      time: index * 10,
      offset: index * segment,
    }));
    // From 100 s to the end
    const from100: Array<[number, number]> = [[10 * segment, data.length]];
    const timeline = { points, duration: 300, independent: true };
    const independent = await stored(data, 'film.ts', from100, timeline);
    expect((await independent.read(105)).covered).toBe(true);

    const other = await stored(data, 'film.ts', from100, { ...timeline, independent: false });
    const coverage = await other.read(105);
    expect(coverage.covered).toBe(false);
    expect(coverage.ranges[0]!.start).toBe(9 * segment);
    expect((await other.read(115)).covered).toBe(true);
  });

  it('knows nothing of a file whose index is said to be past its end', async () => {
    const file = matroska(sizes);
    // The seek head's position of the cues: the last 4 bytes before the info element
    const at = file.data.indexOf(Buffer.from('1549a966', 'hex')) - 4;
    file.data.writeUInt32BE(file.data.length * 2, at);
    const { read } = await stored(file.data, 'film.mkv', [[0, 300]]);
    expect(await read(0)).toMatchObject({ covered: false, durationSeconds: null, ranges: [] });
  });

  it('knows nothing of a file with no usable index', async () => {
    const data = Buffer.alloc(20 * PIECE);
    const { read } = await stored(data, 'film.avi', [[0, data.length - PIECE]]);
    expect(await read(0)).toEqual({
      verifiedThroughSeconds: null,
      covered: false,
      durationSeconds: null,
      ranges: [],
    });
    const damaged = await stored(Buffer.alloc(20 * PIECE), 'film.mkv', [[0, 19 * PIECE]]);
    expect((await damaged.read(0)).covered).toBe(false);
  });
});
