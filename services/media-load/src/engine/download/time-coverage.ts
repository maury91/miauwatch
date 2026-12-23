import type { TimeCoverage } from '@miauwatch/service-contracts';

import type { StorageService } from '../../storage/storage.service';
import type { EncryptedStorageLayout, Storage } from '../../storage/types';
import { isPieceInBitfield } from '../download.utils';
import { EncryptedFileReader } from '../encrypted-file-reader';
import type { EngineConfig } from '../engine-config';
import { isFileStored } from './layout';
import {
  type ByteRange,
  keyframeIndex,
  mergeRanges,
  MissingBytesError,
  readTimeIndex,
  type TimeIndex,
} from './time-index';
import type { TorrentAttacher } from './torrent-attacher';

const UNKNOWN: TimeCoverage = {
  verifiedThroughSeconds: null,
  covered: false,
  durationSeconds: null,
  ranges: [],
};
/** Indexes kept: a check is repeated every few seconds while a window fills. */
const INDEX_CACHE = 16;
/** Claims are made per range: ones this close are asked for together. */
const RANGE_GAP_BYTES = 4 * 1024 * 1024;
/** Asked for around a missing part of the index, so it doesn't arrive a header at a time. */
const INDEX_READ_BYTES = 1024 * 1024;

/** Answers how much playback time a source's verified pieces hold. It downloads nothing. */
export class TimeCoverageReader {
  /** By storage location and path: a removed source's next storage has another location. */
  private readonly indexes = new Map<string, TimeIndex | null>();

  constructor(
    private readonly storageService: StorageService,
    private readonly config: EngineConfig,
    private readonly torrents: TorrentAttacher
  ) {}

  async read(
    sourceId: number,
    filePath: string,
    start: { seconds: number } | { fraction: number },
    seconds: number
  ): Promise<TimeCoverage> {
    const storage = await this.storageService.getStorageBySource(sourceId);
    const layout = storage?.encryptedLayout;
    const file = layout?.files.find(candidate => candidate.path === filePath);
    if (!storage || !layout || !file || !(file.length > 0) || !(seconds > 0)) return UNKNOWN;
    const has = this.verifiedBytes(
      storage,
      layout,
      file,
      isFileStored(storage, layout, filePath, await this.storageService.getFiles(sourceId))
    );
    let index: TimeIndex | null;
    try {
      index = await this.indexOf(storage, layout, file, has);
    } catch (error) {
      if (!(error instanceof MissingBytesError)) throw error;
      const range = error.range;
      return {
        ...UNKNOWN,
        ranges: [
          {
            start: Math.max(0, range.start),
            end: Math.min(file.length, Math.max(range.end, range.start + INDEX_READ_BYTES)),
          },
        ],
      };
    }
    if (!index) return UNKNOWN;
    const from = 'seconds' in start ? start.seconds : start.fraction * index.duration;
    if (!Number.isFinite(from) || from < 0 || from >= index.duration)
      return { ...UNKNOWN, durationSeconds: index.duration };
    const to = Math.min(index.duration, from + seconds);
    const inFile = ({ start: first, end }: ByteRange) => ({
      start: Math.max(0, first),
      end: Math.min(file.length, end),
    });
    const ranges = mergeRanges([...index.header, ...index.rangesFor(from, to)].map(inFile));
    const headerHere = index.header.every(range => has(inFile(range)));
    const through = headerHere ? index.verifiedThrough(from, has) : null;
    return {
      verifiedThroughSeconds: through,
      covered: through !== null && through >= to && ranges.every(has),
      durationSeconds: index.duration,
      ranges: mergeRanges(ranges, RANGE_GAP_BYTES),
    };
  }

  /** Whether a byte range of the file is wholly in verified pieces. */
  private verifiedBytes(
    storage: Storage,
    layout: EncryptedStorageLayout,
    file: { offset: number },
    stored: boolean
  ): (range: ByteRange) => boolean {
    if (stored) return () => true;
    const bitfield = this.torrents.torrentAt(storage.location)?.bitfield;
    const hasPiece = (piece: number) =>
      bitfield?.get(piece) || isPieceInBitfield(storage.downloadedPieces, piece);
    return ({ start, end }) => {
      const last = Math.floor((file.offset + Math.max(start, end - 1)) / layout.pieceLength);
      for (
        let piece = Math.floor((file.offset + start) / layout.pieceLength);
        piece <= last;
        piece++
      )
        if (!hasPiece(piece)) return false;
      return true;
    };
  }

  private async indexOf(
    storage: Storage,
    layout: EncryptedStorageLayout,
    file: { path: string; length: number; offset: number },
    has: (range: ByteRange) => boolean
  ): Promise<TimeIndex | null> {
    const key = JSON.stringify([storage.location, file.path]);
    const known = this.indexes.get(key);
    if (known !== undefined) return known;
    const timeline = this.torrents.torrentAt(storage.location)?.timeline;
    let index: TimeIndex | null;
    if (timeline)
      // A segment holds its own time, audio included. One not said to start on a keyframe may
      // open on pictures that need the keyframe inside the segment before it.
      index = keyframeIndex(timeline.points, timeline.duration, file.length, [], {
        interleave: 0,
        lead: timeline.independent ? 0 : 1,
      });
    else {
      const reader = new EncryptedFileReader(
        storage.location,
        layout,
        file.path,
        this.config.getOrThrow('SOURCE_SECURITY_KEY')
      );
      let last: { index: number; piece: Buffer } | null = null;
      try {
        index = await readTimeIndex(
          {
            length: file.length,
            read: async (start, end) => {
              // Damaged: no download would ever bring these bytes
              if (!(start >= 0 && start <= end && end <= file.length))
                throw new RangeError('The index points outside the file');
              if (!has({ start, end })) throw new MissingBytesError({ start, end });
              const parts: Buffer[] = [];
              for (let at = start; at < end; ) {
                const position = file.offset + at;
                const piece = Math.floor(position / layout.pieceLength);
                if (last?.index !== piece)
                  last = { index: piece, piece: await reader.readPiece(piece) };
                const offset = position % layout.pieceLength;
                const part = last.piece.subarray(offset, offset + end - at);
                if (!part.length) throw new Error('Encrypted media ended before its index');
                parts.push(part);
                at += part.length;
              }
              return Buffer.concat(parts);
            },
          },
          file.path
        );
      } finally {
        await reader.close().catch(() => undefined);
      }
      // An HLS source not attached now may bring its segments' times later
      if (!index && !/\.(mkv|webm|mp4|m4v|mov)$/i.test(file.path)) return null;
    }
    this.indexes.set(key, index);
    if (this.indexes.size > INDEX_CACHE) this.indexes.delete(this.indexes.keys().next().value!);
    return index;
  }
}
