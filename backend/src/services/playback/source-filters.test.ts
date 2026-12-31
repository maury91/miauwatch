import { createMockContentSource } from '@__test-utils__/mocks/movie.mock';
import { configureFakerSeed } from '@__test-utils__/utils';
import { Quality, VideoCodec } from '@miauwatch/source-metadata-extractor';

import {
  applyLimits,
  estimatedBitrateKbps,
  filterHevcSources,
  filterSources,
  filterStreamableSources,
  filterVideoCodecSources,
  fitsQuality,
  isStarved,
  isStarvedPicture,
  pictureStep,
  preferWithinBitrate,
  preferWithinQuality,
  withinLimits,
} from './source-filters';

describe('source-filters', () => {
  beforeAll(() => {
    configureFakerSeed();
  });

  describe('filterStreamableSources', () => {
    it('offers an http source without a .torrent once its file and link reference are known', () => {
      const http = createMockContentSource({
        file: undefined,
        transport: 'http',
        filename: 'a.mp4',
        url: 'sealed',
        hasVideo: null,
      });
      const fake = createMockContentSource({ ...http, hasVideo: false });
      const nameless = createMockContentSource({ ...http, filename: undefined });
      const unlinked = createMockContentSource({ ...http, url: undefined });
      expect(filterStreamableSources([http, fake, nameless, unlinked])).toEqual([http]);
    });

    const sourceWithFile1 = createMockContentSource({ file: Buffer.from('mock file 1 ') });
    const sourceWithFile2 = createMockContentSource({ file: Buffer.from('mock file 2 ') });
    const sourceWithFile3 = createMockContentSource({ file: Buffer.from('mock file 3 ') });
    const sourceWithoutFile1 = createMockContentSource({ file: undefined });
    const sourceWithoutFile2 = createMockContentSource({ file: undefined });

    it.each([
      [[sourceWithFile1, sourceWithoutFile1], [sourceWithFile1]],
      [[sourceWithoutFile1, sourceWithoutFile2], []],
      [
        [sourceWithFile1, sourceWithFile2],
        [sourceWithFile1, sourceWithFile2],
      ],
      [
        [sourceWithFile1, sourceWithoutFile1, sourceWithFile2, sourceWithoutFile2, sourceWithFile3],
        [sourceWithFile1, sourceWithFile2, sourceWithFile3],
      ],
      [[], []],
    ])('should return only streamable sources', (sources, expected) => {
      const result = filterStreamableSources(sources);
      expect(result).toEqual(expected);
    });
  });

  describe('filterHevcSources', () => {
    const h264Source = createMockContentSource({
      videoCodec: VideoCodec.X264,
    });
    const hevcSource = createMockContentSource({
      videoCodec: VideoCodec.X265,
    });
    const hevc10BitSource = createMockContentSource({
      videoCodec: VideoCodec.X265_10BIT,
    });
    const av1Source = createMockContentSource({
      videoCodec: VideoCodec.AV1,
    });
    const undefinedSource = createMockContentSource({
      videoCodec: undefined,
    });

    it.each([
      [
        [h264Source, hevcSource, hevc10BitSource, av1Source],
        [h264Source, av1Source],
      ],
      [
        [h264Source, undefinedSource, av1Source],
        [h264Source, undefinedSource, av1Source],
      ],
      [[hevcSource, hevc10BitSource], []],
      [[hevcSource, hevc10BitSource, undefinedSource], [undefinedSource]],
      [[undefinedSource], [undefinedSource]],
      [[], []],
    ])('should return only non-hevc sources', (sources, expected) => {
      const result = filterHevcSources(sources, false);
      expect(result).toEqual(expected);
    });

    it.each([
      [
        [h264Source, hevcSource, hevc10BitSource, av1Source],
        [h264Source, hevcSource, hevc10BitSource, av1Source],
      ],
      [
        [h264Source, hevcSource, hevc10BitSource, undefinedSource],
        [h264Source, hevcSource, hevc10BitSource, undefinedSource],
      ],
      [[], []],
    ])('should return all sources when allowHevc is true', (sources, expected) => {
      const result = filterHevcSources(sources, true);
      expect(result).toEqual(expected);
    });
  });

  describe('filterVideoCodecSources', () => {
    const h264 = createMockContentSource({ videoCodec: VideoCodec.X264 });
    const hevc = createMockContentSource({ videoCodec: VideoCodec.X265 });
    const av1 = createMockContentSource({ videoCodec: VideoCodec.AV1_10BIT });
    const vp9 = createMockContentSource({ videoCodec: VideoCodec.VP9 });
    const unknown = createMockContentSource({ videoCodec: undefined });
    const all = [h264, hevc, av1, vp9, unknown];

    it('keeps every source when the client reported no codecs', () => {
      expect(filterVideoCodecSources(all, { allowHevc: true })).toEqual(all);
    });

    it('drops sources whose video the TV reported it does not decode', () => {
      expect(
        filterVideoCodecSources(all, { allowHevc: true, supportedVideoCodecs: ['h264', 'hevc'] })
      ).toEqual([h264, hevc, unknown]);
    });

    it('leaves HEVC to allowHevc, which a conversion can satisfy', () => {
      // HEVC can be converted for a TV without it: allowHevc says whether it may be.
      expect(
        filterVideoCodecSources(all, { allowHevc: true, supportedVideoCodecs: ['h264', 'av1'] })
      ).toEqual([h264, hevc, av1, unknown]);
      expect(
        filterVideoCodecSources(all, { allowHevc: false, supportedVideoCodecs: ['h264', 'av1'] })
      ).toEqual([h264, av1, unknown]);
    });
  });

  describe('filterSources', () => {
    const streamableH264Source = createMockContentSource({
      file: Buffer.from('h264 file'),
      videoCodec: VideoCodec.X264,
      quality: Quality.FHD,
      streamingScore: 85,
    });
    const streamableHevcSource = createMockContentSource({
      file: Buffer.from('hevc file'),
      videoCodec: VideoCodec.X265,
      quality: Quality['4K'],
      streamingScore: 95,
    });
    const nonStreamableH264Source = createMockContentSource({
      file: undefined,
      videoCodec: VideoCodec.X264,
      quality: Quality.HD,
      streamingScore: 75,
    });
    const nonStreamableHevcSource = createMockContentSource({
      file: undefined,
      videoCodec: VideoCodec.X265,
      quality: Quality['2K'],
      streamingScore: 90,
    });

    it.each([
      [
        [
          streamableH264Source,
          nonStreamableH264Source,
          streamableHevcSource,
          nonStreamableHevcSource,
        ],
        [streamableHevcSource, streamableH264Source],
      ],
      [[nonStreamableH264Source, nonStreamableHevcSource], []],
      [[], []],
    ])('should filter streamable sources, and sort by streaming score', (sources, expected) => {
      const result = filterSources(sources, { allowHevc: true });
      expect(result).toEqual(expected);
    });

    it('ranks a recently played source above an equal one, and an old play below a better one', () => {
      jest.useFakeTimers({ now: new Date('2026-10-29T12:00:00Z') });
      try {
        const unproven = createMockContentSource({
          file: Buffer.from('a'),
          streamingScore: 3_000,
          lastPlayedOn: null,
        });
        const proven = createMockContentSource({
          file: Buffer.from('b'),
          streamingScore: 3_000,
          lastPlayedOn: '2026-10-28',
        });
        const better = createMockContentSource({
          file: Buffer.from('c'),
          streamingScore: 3_100,
          lastPlayedOn: null,
        });
        const playedLongAgo = createMockContentSource({
          file: Buffer.from('d'),
          streamingScore: 3_000,
          lastPlayedOn: '2026-04-01',
        });

        expect(filterSources([unproven, proven])).toEqual([proven, unproven]);
        expect(filterSources([playedLongAgo, better])).toEqual([better, playedLongAgo]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should default allowHevc to true', () => {
      const sources = [streamableH264Source, streamableHevcSource];
      const result = filterSources(sources);
      expect(result).toEqual([streamableHevcSource, streamableH264Source]);
    });
  });

  describe('bitrate cap', () => {
    const HOUR = 3600;
    const sized = (id: number, size: number) => createMockContentSource({ id, size });

    it('estimates the average bitrate from size and runtime', () => {
      // 4.5 GB over an hour is 10 Mbit/s
      expect(estimatedBitrateKbps(sized(1, 4.5e9), HOUR)).toBe(10_000);
      expect(estimatedBitrateKbps(sized(1, 0), HOUR)).toBeNull();
      expect(estimatedBitrateKbps(sized(1, 4.5e9), 0)).toBeNull();
    });

    it('keeps sources within the cap in order, then the rest from the leanest', () => {
      const fitsA = sized(1, 3e9);
      const overHeavy = sized(2, 20e9);
      const fitsB = sized(3, 1e9);
      const overLight = sized(4, 9e9);
      // Cap at 8 Mbit/s over an hour: 3.6 GB
      expect(
        preferWithinBitrate([fitsA, overHeavy, fitsB, overLight], 8_000, HOUR).map(s => s.id)
      ).toEqual([1, 3, 4, 2]);
    });

    it('treats a source of unknown size as fitting', () => {
      const unknown = sized(1, 0);
      const over = sized(2, 20e9);
      expect(preferWithinBitrate([over, unknown], 8_000, HOUR)).toEqual([unknown, over]);
    });

    it('measures the bytes a source plays, like one episode of a season pack', () => {
      const pack = sized(1, 40e9);
      const single = sized(2, 6e9);
      const episodeFile = new Map([
        [1, 1.5e9],
        [2, 6e9],
      ]);
      const sizeOf = (source: { id: number }) => episodeFile.get(source.id) ?? null;
      expect(estimatedBitrateKbps(pack, HOUR, sizeOf)).toBeCloseTo(3_333.3, 1);
      expect(preferWithinBitrate([single, pack], 8_000, HOUR, sizeOf).map(s => s.id)).toEqual([
        1, 2,
      ]);
      expect(preferWithinBitrate([pack, single], 8_000, HOUR, () => null)).toEqual([pack, single]);
    });
  });

  describe('playback limits', () => {
    const HOUR = 3600;
    const GB = 2 ** 30;
    const of = (quality: Quality | null, sizeGb = 2) =>
      createMockContentSource({ quality, size: sizeGb * GB });

    it('keeps a source within the class, or of unknown class', () => {
      expect(fitsQuality(of(Quality.FHD), 'FHD')).toBe(true);
      expect(fitsQuality(of(Quality.HD), 'FHD')).toBe(true);
      expect(fitsQuality(of(null), 'FHD')).toBe(true);
      expect(fitsQuality(of(Quality['2K']), 'FHD')).toBe(false);
      expect(fitsQuality(of(Quality['4K']), '2K')).toBe(false);
    });

    it('ranks sources above the class last, lowest first', () => {
      const uhd = of(Quality['4K']);
      const qhd = of(Quality['2K']);
      const fhd = of(Quality.FHD);
      expect(preferWithinQuality([uhd, qhd, fhd], 'FHD')).toEqual([fhd, qhd, uhd]);
    });

    it('holds a source to both limits, the bitrate only when the runtime is known', () => {
      // 2 GB over an hour is about 4.8 Mbit/s
      const fhd = of(Quality.FHD);
      expect(withinLimits(fhd, { maxVideoQuality: 'FHD', maxBitrateKbps: 5_000 }, HOUR)).toBe(true);
      expect(withinLimits(fhd, { maxBitrateKbps: 4_000 }, HOUR)).toBe(false);
      expect(withinLimits(fhd, { maxBitrateKbps: 4_000 }, undefined)).toBe(true);
      expect(withinLimits(fhd, { maxVideoQuality: 'HD' }, HOUR)).toBe(false);
    });

    it('finds a picture starved of data, allowing newer codecs half as much', () => {
      const starved = (quality: Quality | null, mb: number | null, codec?: VideoCodec) =>
        isStarved(
          // Its listed size says nothing
          createMockContentSource({ quality, videoCodec: codec ?? null, size: 1 }),
          2 * HOUR,
          mb && mb * 1_000_000
        );
      // 296 MB over two hours is about 0.33 Mbit/s, 2.7 GB about 3 Mbit/s
      expect(starved(Quality['4K'], 296)).toBe(true);
      expect(starved(Quality['4K'], 2_700, VideoCodec.X264)).toBe(true);
      expect(starved(Quality['4K'], 2_700, VideoCodec.X265)).toBe(false);
      expect(starved(Quality['4K'], 2_700)).toBe(false);
      expect(starved(Quality.HD, 700, VideoCodec.X264)).toBe(false);
      expect(starved(Quality.SD, 100)).toBe(false);
      // Unknown class, length or runtime
      expect(starved(null, 100)).toBe(false);
      expect(starved(Quality['4K'], null)).toBe(false);
      expect(isStarved(of(Quality['4K']), undefined, 1_000)).toBe(false);
      expect(isStarvedPicture(4, 3_000, 'h264')).toBe(true);
      expect(isStarvedPicture(4, 3_000, 'hevc')).toBe(false);
      expect(isStarvedPicture(-1, 10, 'h264')).toBe(false);
    });

    it('compares pictures by their data as well as their class', () => {
      const step = pictureStep;
      // A 1.4 GB "4K" episode against 1080p ones, then a real 4K
      expect(step(4, 3_400, 'hevc')).toBeLessThan(step(2, 5_900, 'hevc'));
      expect(step(4, 3_400, 'hevc')).toBeGreaterThan(step(2, 1_900, 'hevc'));
      expect(step(4, 7_800, 'hevc')).toBeGreaterThan(step(2, 20_000, 'hevc'));
      // An older codec needs twice the data
      expect(step(2, 4_000, 'h264')).toBe(step(2, 2_000, 'hevc'));
      // Too close to see, or more than the class can use
      expect(step(4, 7_000, 'hevc')).toBe(step(4, 7_300, 'hevc'));
      expect(step(4, 60_000, 'hevc')).toBe(step(4, 20_000, 'hevc'));
      // Unknown data leaves the order of the classes
      const unknown = [0, 1, 2, 3, 4, 5].map(rank => step(rank, null, null));
      expect(unknown).toEqual([...unknown].sort((a, b) => a - b));
      expect(new Set(unknown).size).toBe(6);
      expect(step(-1, 5_000, 'hevc')).toBe(-1);
    });

    it("replaces the device's limits with the viewer's, keeping the ones they did not set", () => {
      const device = { allowHevc: true, maxBitrateKbps: 8_000 };
      expect(applyLimits(device, { maxBitrateKbps: 11_000 })).toEqual({
        allowHevc: true,
        maxBitrateKbps: 11_000,
      });
      expect(applyLimits(device, { maxVideoQuality: 'FHD' })).toEqual({
        allowHevc: true,
        maxBitrateKbps: 8_000,
        maxVideoQuality: 'FHD',
      });
    });
  });
});
