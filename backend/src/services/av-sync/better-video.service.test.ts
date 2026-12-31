import { ContractError } from '@miauwatch/contract';
import type { SyncMapPiece, TimeCoverage } from '@miauwatch/service-contracts';

import type { ContentSource } from '@entities/content-source.entity';
import type { ProbeResult } from '@services/playback/audio-playback.service';
import type { PlaybackTarget } from '@services/playback/playback-target';

import {
  AHEAD_SECONDS,
  AHEAD_TIMEOUT_MS,
  type BetterVideoRequest,
  BetterVideoService,
  FRAGILE_AHEAD_SECONDS,
  HANDOFF_SECONDS,
  LENGTH_TOLERANCE_SECONDS,
  MAX_CANDIDATES,
  MAX_PROBES,
  PAUSED_LIMIT_MS,
  sameLength,
  SPEED_WATCH_MS,
  toVideoTime,
} from './better-video.service';

const source = (
  id: number,
  quality: string | null,
  size = 4_000_000_000,
  extra: Partial<ContentSource> = {}
) => ({ id, quality, size, streamingScore: 0, transport: 'torrent', ...extra }) as ContentSource;

const target = (item: ContentSource): PlaybackTarget => ({
  source: item,
  filePath: `film-${item.id}.mkv`,
  matchKind: 'movie',
});

const probe = (height: number, duration: number, ...languages: string[]): ProbeResult => ({
  format: { duration: String(duration) },
  streams: [
    { codec_type: 'video', height },
    ...languages.map(language => ({ codec_type: 'audio', tags: { language } })),
  ],
});

const RUNTIME = 7_980;
const MB = 1024 * 1024;

/** `held` of the `seconds` asked for from `start` are stored; the rest is one range. */
const covers = (start: number, held: number, seconds: number): TimeCoverage => ({
  verifiedThroughSeconds: held > 0 ? start + held : null,
  covered: held >= seconds,
  durationSeconds: RUNTIME,
  ranges: [{ start: 1000 * MB, end: 1080 * MB }],
});

describe('sameLength', () => {
  it('matches one edition across a PAL speed-up, and not another edition', () => {
    expect(sameLength(RUNTIME, RUNTIME + 20)).toBe(true);
    expect(sameLength(RUNTIME, (RUNTIME * 23.976) / 25)).toBe(true);
    expect(sameLength((RUNTIME * 23.976) / 25, RUNTIME)).toBe(true);
    expect(sameLength(RUNTIME, RUNTIME + LENGTH_TOLERANCE_SECONDS + 600)).toBe(false);
    expect(sameLength(null, RUNTIME)).toBe(true);
  });
});

describe('BetterVideoService', () => {
  const b = source(1, 'HD', 1_100_000_000);

  const setup = ({
    candidates,
    probes,
    speeds = {},
    outcomes = {},
    original = 'en',
    unplayable = [],
    failed = [],
    speedAt,
    readyAfter = {},
    position = async () => 0.4,
    fileLengths = {},
    coverage,
    pieces = [{ aStart: 0, aEnd: RUNTIME, bStart: 0, rate: 1 }],
    paused = () => false,
    fastest,
  }: {
    candidates: ContentSource[];
    probes: Record<number, ProbeResult>;
    speeds?: Record<number, number>;
    outcomes?: Record<number, 'failed' | 'playable' | 'rejected'>;
    original?: string | null;
    unplayable?: number[];
    failed?: number[];
    /** A source's speed over time, instead of `speeds`. */
    speedAt?: (id: number, clock: number) => number;
    /** When a source's window ahead of the viewer is downloaded (clock ms); at once otherwise. */
    readyAfter?: Record<number, number>;
    position?: () => Promise<number>;
    /** A file's length as media-load reports it; unknown otherwise. */
    fileLengths?: Record<number, number>;
    /** What a file's verified bytes hold from `start` (seconds), instead of `readyAfter`. */
    coverage?: (id: number, start: number, seconds: number, clock: number) => TimeCoverage;
    pieces?: SyncMapPiece[];
    /** What a source's fastest peer sends of its speed. */
    fastest?: Record<number, number>;
    /** When a source is held back for the viewer's playback. */
    paused?: (clock: number) => boolean;
  }) => {
    let clock = 0;
    const prepare = jest.fn(async (_playable: unknown, options: { sourceId: number }) => {
      // A source this client can't play: preparation falls back to another
      if (unplayable.includes(options.sourceId)) return { source: b, target: target(b) };
      const pinned = candidates.find(item => item.id === options.sourceId) ?? null;
      return { source: pinned, target: pinned ? target(pinned) : null };
    });
    const mediaLoad = {
      getStorageState: jest.fn(async () => null),
      predownload: jest.fn(async (_target: PlaybackTarget, _claim?: unknown) => true),
      isFileComplete: jest.fn(async (_id: number) => false),
      getTimeCoverage: jest.fn(
        async (id: number, _path: string, start: { seconds: number }, seconds: number) =>
          coverage
            ? coverage(id, start.seconds, seconds, clock)
            : covers(start.seconds, clock >= (readyAfter[id] ?? 0) ? seconds : 0, seconds)
      ),
      warmSource: jest.fn(
        async (_target: PlaybackTarget, _bytes: number, _owner: string, _fraction?: number) => ({
          firstPiece: 0,
          lastPiece: 10,
        })
      ),
      getRangeProgress: jest.fn(async (_id: number) => ({ isComplete: false, verifiedBytes: 0 })),
      getWarmupTargetBytes: () => 64_000_000,
      getPlaybackHealth: jest.fn(async (id: number) => ({
        downloadSpeed: speedAt ? speedAt(id, clock) : (speeds[id] ?? 0),
        fileLength: fileLengths[id] ?? null,
        paused: paused(clock),
        ...(fastest?.[id] !== undefined ? { fastestPeerSpeed: fastest[id] } : {}),
      })),
      releaseClaims: jest.fn(async (_id: number, _owner?: string, _kind?: string) => undefined),
      removeStorageWithResult: jest.fn(async (_id: number, _conditions?: unknown) => ({
        status: 'removed',
      })),
    };
    const measure = jest.fn(
      async (a: ContentSource, _b?: ContentSource, _request?: unknown) =>
        outcomes[a.id] ?? 'rejected'
    );
    const service = new BetterVideoService({
      preparation: { prepare } as never,
      audio: { probeFile: async (item: PlaybackTarget) => probes[item.source.id]! } as never,
      mediaLoad: mediaLoad as never,
      pairing: { measure, pieces: async () => pieces } as never,
      originalLanguage: async () => original,
      sources: async () => [b, ...candidates],
      hasFailed: id => failed.includes(id),
      sleep: async ms => {
        clock += ms;
      },
      now: () => clock,
    });
    const request = (overrides: Partial<BetterVideoRequest> = {}): BetterVideoRequest => ({
      key: 'k',
      viewer: 'user',
      playable: { kind: 'movie', mediaId: 7 } as never,
      b: target(b),
      language: 'it',
      preferences: { quality: 'auto', allowHevc: true },
      position,
      wanted: () => true,
      ...overrides,
    });
    /** Time passing in something other than the search's own waits. */
    const pass = (ms: number) => (clock += ms);
    return { service, request, prepare, mediaLoad, measure, pass };
  };

  // 4 GB over 7 980 s needs ~0.5 MB/s, 0.6 MB/s with the margin
  const FAST = 2_000_000;

  it.each([
    ['one peer sends nearly all of it', FAST - 50_000, FRAGILE_AHEAD_SECONDS],
    ['it is fast enough without its fastest peer', FAST / 4, AHEAD_SECONDS],
  ])('needs more of a source stored when %s', async (_when, fastestPeer, needed) => {
    let held = 0;
    const { service, request } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'ita') },
      speeds: { 2: FAST },
      fastest: { 2: fastestPeer },
      // Each check finds 40 s more
      coverage: (_id, start, seconds) => covers(start, (held += 40), seconds),
    });
    const found = await service.search(request());
    expect(found?.target.source.id).toBe(2);
    expect(held).toBeGreaterThanOrEqual(needed + HANDOFF_SECONDS);
    expect(held).toBeLessThan(needed + HANDOFF_SECONDS + 40);
  });

  it.each([
    ['one peer sends all of it', FAST, FRAGILE_AHEAD_SECONDS],
    ['it has other peers', FAST / 4, AHEAD_SECONDS],
  ])('judges a source done before its speed is sampled when %s', async (_when, peer, needed) => {
    let held = 0;
    const { service, request, mediaLoad } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'ita') },
      speeds: { 2: FAST },
      fastest: { 2: peer },
      coverage: (_id, start, seconds) => covers(start, (held += 40), seconds),
    });
    // All that was asked for is there at the first look
    mediaLoad.getRangeProgress
      .mockResolvedValueOnce({ isComplete: false, verifiedBytes: 0 })
      .mockResolvedValueOnce({ isComplete: true, verifiedBytes: 64_000_000 });
    expect((await service.search(request()))?.target.source.id).toBe(2);
    expect(mediaLoad.getRangeProgress).toHaveBeenCalledTimes(2);
    expect(held).toBeGreaterThanOrEqual(needed + HANDOFF_SECONDS);
    expect(held).toBeLessThan(needed + HANDOFF_SECONDS + 40);
  });

  it('checks a recovered source alone, though it was avoided', async () => {
    const { service, request, prepare } = setup({
      candidates: [source(2, '4K'), source(3, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 3: probe(2160, RUNTIME, 'ita') },
      speeds: { 3: FAST },
    });
    const found = await service.search(request({ avoidSourceIds: [3], recoveredSourceId: 3 }));
    expect(found?.target.source.id).toBe(3);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('takes for a standby one as good, in step and with the viewer’s own audio', async () => {
    const { service, request } = setup({
      candidates: [2, 3, 4, 5].map(id => source(id, id === 2 ? 'HD' : 'FHD')),
      probes: {
        1: probe(1080, RUNTIME, 'ita'),
        2: probe(720, RUNTIME, 'ita'), // a lesser picture
        3: probe(1080, RUNTIME, 'eng'), // not their language
        4: probe(1080, RUNTIME + 40, 'ita'), // out of step
        5: probe(1080, RUNTIME, 'ita'),
      },
      speeds: { 2: FAST, 3: FAST, 4: FAST, 5: FAST },
    });
    expect(await service.search(request())).toBeNull();
    const found = await service.search(request({ standby: true }));
    expect(found?.target.source.id).toBe(5);
  });

  it('tries original-audio sources one after the other and takes the first that passes', async () => {
    const sources = [2, 3, 4, 5, 6].map(id => source(id, '4K'));
    const { service, request, prepare, mediaLoad, measure } = setup({
      candidates: sources,
      probes: {
        1: probe(720, RUNTIME, 'ita'),
        2: probe(2160, RUNTIME + 1200, 'eng'), // another edition
        3: probe(2160, RUNTIME, 'eng'), // too slow
        4: probe(2160, RUNTIME, 'fre'), // no original audio
        5: probe(2160, RUNTIME, 'eng'), // can't be synced
        6: probe(2160, RUNTIME, 'eng'),
      },
      speeds: { 3: 100_000, 5: FAST, 6: FAST },
      outcomes: { 5: 'rejected', 6: 'playable' },
    });
    const found = await service.search(request());
    expect(found?.target.source.id).toBe(6);
    // Asked for the original language, the playing file left out
    expect(prepare.mock.calls[0]![1]).toMatchObject({
      sourceId: 2,
      resolveOnly: true,
      preferences: { audioLanguage: 'it' },
    });
    expect(measure.mock.calls.map(([a]) => a.id)).toEqual([5, 6]);
    expect(measure.mock.calls[1]![2]).toMatchObject({
      a: { target: { sourceId: 6 }, audioIndex: 0 },
      b: { target: { sourceId: 1 }, audioIndex: 0 },
    });
    // Warmed where the viewer is
    expect(mediaLoad.warmSource).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: 'film-3.mkv' }),
      64_000_000,
      expect.stringMatching(/^better-video:/),
      0.4
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    // Losers are released and their probe data removed; the winner is released after a while
    expect(mediaLoad.releaseClaims.mock.calls.map(([id]) => id).sort()).toEqual([2, 3, 4, 5, 6]);
    expect(mediaLoad.removeStorageWithResult.mock.calls.map(([id]) => id).sort()).toEqual([
      2, 3, 4, 5,
    ]);
  });

  it('tries the winner of the race behind the playing file first', async () => {
    const { service, request, prepare } = setup({
      candidates: [source(2, '4K'), source(3, 'FHD')],
      probes: {
        1: probe(720, RUNTIME, 'ita'),
        2: probe(2160, RUNTIME, 'ita'),
        3: probe(1080, RUNTIME, 'ita'),
      },
      speeds: { 2: FAST, 3: FAST },
    });
    const found = await service.search(request({ firstSourceId: 3 }));
    expect(found?.target.source.id).toBe(3);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('shares a search between requests alike, not with another viewer or other limits', async () => {
    const { service, request } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'ita') },
      speeds: { 2: FAST },
    });
    const first = service.search(request());
    expect(service.search(request())).toBe(first);
    expect(service.search(request({ viewer: 'other' }))).not.toBe(first);
    const limited = service.search(
      request({ preferences: { quality: 'auto', allowHevc: true, maxVideoQuality: 'FHD' } })
    );
    expect((await first)?.target.source.id).toBe(2);
    expect(await limited).toBeNull();
  });

  it('takes a better picture with the viewer’s own language without syncing it', async () => {
    const { service, request, measure } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng', 'ita') },
      speeds: { 2: FAST },
    });
    const found = await service.search(request());
    expect(found).toMatchObject({ target: { source: { id: 2 } }, native: true });
    expect(measure).not.toHaveBeenCalled();
  });

  it('takes the playing file’s only track, untagged, for the language it is expected in', async () => {
    const one = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'und'), 2: probe(2160, RUNTIME, 'eng') },
      speeds: { 2: FAST },
      outcomes: { 2: 'playable' },
    });
    expect(await one.service.search(one.request())).toMatchObject({ native: false });
    expect(one.measure).toHaveBeenCalledTimes(1);
    // Which of two is meant can't be told
    const two = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'und', 'und'), 2: probe(2160, RUNTIME, 'ita') },
      speeds: { 2: FAST },
    });
    expect(await two.service.search(two.request())).toBeNull();
  });

  it('takes a copy’s only track, untagged, for the one language its release is in', async () => {
    const find = async (estimate: string[] | null, ...languages: string[]) => {
      const { service, request, measure } = setup({
        candidates: [source(2, '4K', undefined, { audioLangEstimate: estimate })],
        probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, ...languages) },
        speeds: { 2: FAST },
        outcomes: { 2: 'playable' },
      });
      const found = await service.search(request());
      return { native: found?.native, measured: measure.mock.calls.length };
    };
    expect(await find(['it'], 'und')).toEqual({ native: true, measured: 0 });
    // In the original language: the viewer's audio is synced onto it
    expect(await find(['en'], 'und')).toEqual({ native: false, measured: 1 });
    // Another language, or one that can't be told
    for (const args of [
      [['fr'], 'und'],
      [['it', 'fr'], 'und'],
      [null, 'und'],
    ] as const)
      expect((await find(args[0] && [...args[0]], args[1])).native).toBeUndefined();
    expect((await find(['it'], 'und', 'und')).native).toBeUndefined();
  });

  it('does not count candidates it could not inspect, or with neither language', async () => {
    const lost = Array.from({ length: MAX_CANDIDATES }, (_, index) => source(10 + index, '4K'));
    const deaf = Array.from({ length: 2 }, (_, index) => source(30 + index, '4K'));
    const good = source(40, 'FHD');
    const probes: Record<number, ProbeResult> = {
      1: probe(720, RUNTIME, 'ita'),
      40: probe(1080, RUNTIME, 'eng'),
    };
    for (const item of deaf) probes[item.id] = probe(2160, RUNTIME, 'fre');
    // `lost` has no probe: it can't be inspected
    const { service, request } = setup({
      candidates: [...lost, ...deaf, good],
      probes,
      speeds: { 40: FAST },
      outcomes: { 40: 'playable' },
    });
    expect((await service.search(request()))?.target.source.id).toBe(40);
  });

  it('leaves out torrents nobody seeds and sources that failed here, and ranks by swarm', async () => {
    const dead = source(2, '4K', undefined, { broadcasters: 0 });
    const failedHere = source(3, '4K', undefined, { broadcasters: 50 });
    const few = source(4, '4K', undefined, { broadcasters: 2 });
    const many = source(5, '4K', undefined, { broadcasters: 40 });
    const link = source(6, '4K', undefined, { broadcasters: 0, transport: 'http' } as never);
    const { service, request, prepare } = setup({
      candidates: [dead, failedHere, few, many, link],
      probes: { 1: probe(720, RUNTIME, 'ita') },
      failed: [3],
    });
    await service.search(request());
    expect(prepare.mock.calls.map(([, options]) => options.sourceId)).toEqual([5, 4, 6]);
  });

  it('judges the speed on its average, not a burst', async () => {
    const burst = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng', 'ita') },
      // Fast for a moment after the swarm is found, then a trickle
      speedAt: (_id, clock) => (clock <= 8_000 ? 2_500_000 : 100_000),
    });
    expect(await burst.service.search(burst.request())).toBeNull();
    const steady = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng', 'ita') },
      speedAt: () => FAST,
    });
    expect(await steady.service.search(steady.request())).not.toBeNull();
  });

  it('waits until two minutes past the viewer are downloaded, following them as they watch', async () => {
    let at = 0.4;
    const { service, request, mediaLoad } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng', 'ita') },
      speeds: { 2: FAST },
      coverage: (_id, start, seconds, clock) => ({
        ...covers(start, clock >= SPEED_WATCH_MS + 60_000 ? seconds : 0, seconds),
        ranges: [{ start: Math.round(start) * MB, end: Math.round(start + seconds) * MB }],
      }),
      position: async () => {
        at += 0.001; // ~8 s of a 2 h 13 film per look
        return at;
      },
    });
    const found = await service.search(request());
    expect(found?.native).toBe(true);
    expect(found!.window.endSeconds - found!.window.startSeconds).toBeGreaterThanOrEqual(
      AHEAD_SECONDS
    );
    const claims = mediaLoad.predownload.mock.calls
      .map(([, claim]) => claim as { ownerKey: string; rangeStart?: number })
      .filter(claim => claim.rangeStart);
    // Claimed again as the viewer moved on, always by the same upgrade owner
    expect(new Set(claims.map(claim => claim.rangeStart)).size).toBeGreaterThan(1);
    expect(new Set(claims.map(claim => claim.ownerKey)).size).toBe(1);
    expect(claims[0]!.ownerKey).toMatch(/^better-video:.+:0$/);
  });

  it.each([
    [119, false],
    // Two minutes, but nothing for the time the switch takes
    [120, false],
    [AHEAD_SECONDS + HANDOFF_SECONDS, true],
  ])('with %s verified seconds ahead, offers: %s', async (held, offered) => {
    const { service, request } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'ita') },
      speeds: { 2: FAST },
      coverage: (_id, start, seconds) => covers(start, held, seconds),
    });
    expect(!!(await service.search(request()))).toBe(offered);
  });

  it('gives up at once when the file cannot show how much time it holds', async () => {
    const unknown = () => ({
      verifiedThroughSeconds: null,
      covered: false,
      durationSeconds: null,
      ranges: [],
    });
    const older = () => {
      throw new ContractError('unsupported', 'media-load is older than timeCoverage');
    };
    for (const coverage of [unknown, older]) {
      const { service, request, mediaLoad } = setup({
        candidates: [source(2, '4K')],
        probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'ita') },
        speeds: { 2: FAST },
        coverage,
      });
      expect(await service.search(request())).toBeNull();
      expect(mediaLoad.getTimeCoverage).toHaveBeenCalledTimes(1);
    }
  });

  it('checks again where the viewer is after a seek during the check', async () => {
    let position = 0.4;
    const starts: number[] = [];
    const { service, request } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'ita') },
      speeds: { 2: FAST },
      position: async () => position,
      coverage: (_id, start, seconds) => {
        starts.push(start);
        position = 0.6; // They seek while the first answer is on its way
        return covers(start, seconds, seconds);
      },
    });
    const found = await service.search(request());
    expect(starts[0]).toBeCloseTo(0.4 * RUNTIME);
    expect(found!.window.startSeconds).toBeCloseTo(0.6 * RUNTIME);
  });

  it('checks a synced source where its map puts the viewer, and both files hold it', async () => {
    const pieces = [
      { aStart: 0, aEnd: 1000, bStart: 0, rate: 1 },
      { aStart: 1030, aEnd: RUNTIME, bStart: 1000, rate: 1 },
    ];
    expect(toVideoTime(pieces, 2000)).toBe(2030);
    expect(toVideoTime([{ aStart: 10, aEnd: 100, bStart: 0, rate: 0.5 }], 20)).toBe(50);
    // Past the first piece and before the second: a cut
    expect(toVideoTime([{ ...pieces[0]! }, { ...pieces[1]!, bStart: 1005 }], 1002)).toBeNull();
    const starts = new Map<number, number>();
    const run = (audioHeld: number) =>
      setup({
        candidates: [source(2, '4K')],
        probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng') },
        speeds: { 2: FAST },
        outcomes: { 2: 'playable' },
        position: async () => 0.5,
        pieces,
        coverage: (id, start, seconds) => {
          starts.set(id, start);
          return covers(start, id === 1 ? audioHeld : seconds, seconds);
        },
      });
    const good = run(150);
    const found = await good.service.search(good.request());
    expect(found).toMatchObject({ native: false, pieces });
    expect(starts.get(1)).toBeCloseTo(RUNTIME / 2);
    expect(starts.get(2)).toBeCloseTo(RUNTIME / 2 + 30);
    const silent = run(60);
    expect(await silent.service.search(silent.request())).toBeNull();
  });

  it('judges a synced source by the playing time its bytes cover', async () => {
    const run = (pieces: SyncMapPiece[]) => {
      const { service, request } = setup({
        candidates: [source(2, '4K')],
        probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng') },
        speeds: { 2: FAST },
        outcomes: { 2: 'playable' },
        position: async () => 0.5,
        pieces,
        coverage: (id, start, seconds) => covers(start, id === 1 ? seconds : 150, seconds),
      });
      return service.search(request());
    };
    const at = RUNTIME / 2;
    expect(await run([{ aStart: 0, aEnd: RUNTIME, bStart: 0, rate: 1 }])).not.toBeNull();
    // A minute of the 150 seconds is a scene the playing file doesn't have: 90 are left
    expect(
      await run([
        { aStart: 0, aEnd: at + 20, bStart: 0, rate: 1 },
        { aStart: at + 80, aEnd: RUNTIME, bStart: at + 20, rate: 1 },
      ])
    ).toBeNull();
  });

  it('does not count time held back for the viewer against the source', async () => {
    const run = (paused: (clock: number) => boolean) =>
      setup({
        candidates: [source(2, '4K')],
        probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'ita') },
        speedAt: (_id, clock) => (paused(clock) ? 0 : FAST),
        paused,
      });
    const once = run(clock => clock <= 40_000);
    expect(await once.service.search(once.request())).not.toBeNull();
    const always = run(() => true);
    expect(await always.service.search(always.request())).toBeNull();
    expect(always.mediaLoad.getPlaybackHealth.mock.calls.length).toBeLessThanOrEqual(
      PAUSED_LIMIT_MS / 2_000 + 1 // and one for its bitrate
    );
    // Fast in the few moments it was let go: it was held back for as long as it may be
    const mostly = run(clock => clock > 12_000);
    expect(await mostly.service.search(mostly.request())).toBeNull();
  });

  it('counts the time its lookups take against the source', async () => {
    const context = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'ita') },
      speeds: { 2: 0 },
    });
    let call = 0;
    context.mediaLoad.getRangeProgress.mockImplementation(async () => {
      const done = call++ % 2 === 1;
      // 20 MB in forty seconds is slower than the file plays
      if (done) context.pass(38_000);
      return { isComplete: done, verifiedBytes: done ? 20_000_000 : 0 };
    });
    expect(await context.service.search(context.request())).toBeNull();
  });

  it('passes over what was downloaded before, and measures what is missing', async () => {
    const run = (missingFrom: number, speed: number) => {
      const context = setup({
        candidates: [source(2, '4K')],
        probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'ita') },
        speeds: { 2: speed },
      });
      let from = 0;
      context.mediaLoad.warmSource.mockImplementation(async (_target, _bytes, _owner, fraction) => {
        from = fraction ?? 0;
        return { firstPiece: 0, lastPiece: 10 };
      });
      context.mediaLoad.getRangeProgress.mockImplementation(async () =>
        from < missingFrom
          ? { isComplete: true, verifiedBytes: 64_000_000 }
          : { isComplete: false, verifiedBytes: 0 }
      );
      return context.service.search(context.request());
    };
    // Many stretches are here, and the next one doesn't arrive
    expect(await run(0.8, 0)).toBeNull();
    expect(await run(0.8, FAST)).not.toBeNull();
    // Everything to the end is here
    expect(await run(2, 0)).not.toBeNull();
  });

  it('judges windows that finish early by what they brought, not by the idle speed after', async () => {
    const run = (bytes: number) => {
      const context = setup({
        candidates: [source(2, '4K')],
        probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'ita') },
        speeds: { 2: 0 },
      });
      let call = 0;
      context.mediaLoad.getRangeProgress.mockImplementation(async () => {
        const done = call++ % 2 === 1; // Empty when claimed, complete at the next sample
        return { isComplete: done, verifiedBytes: done ? bytes : 0 };
      });
      return context;
    };
    const fast = run(64_000_000);
    expect(await fast.service.search(fast.request())).not.toBeNull();
    // A window so small says nothing: the idle speed is all there is
    const tiny = run(1_000);
    tiny.mediaLoad.getRangeProgress.mockResolvedValue({ isComplete: false, verifiedBytes: 0 });
    expect(await tiny.service.search(tiny.request())).toBeNull();
  });

  it('lines up a native source of another length by its audio', async () => {
    // 20 s of logos the playing file lacks
    const pieces = [{ aStart: 20, aEnd: RUNTIME + 20, bStart: 0, rate: 1 }];
    const starts = new Map<number, number>();
    const run = (outcome: 'playable' | 'rejected') =>
      setup({
        candidates: [source(2, '4K')],
        probes: { 1: probe(720, RUNTIME, 'eng', 'ita'), 2: probe(2160, RUNTIME + 20, 'ita') },
        speeds: { 2: FAST },
        outcomes: { 2: outcome },
        position: async () => 0.5,
        pieces,
        coverage: (id, start, seconds) => {
          starts.set(id, start);
          return covers(start, seconds, seconds);
        },
      });
    const { service, request, measure } = run('playable');
    expect(await service.search(request())).toMatchObject({ native: true, pieces });
    expect(measure.mock.calls[0]![2]).toMatchObject({
      a: { target: { sourceId: 2 }, audioIndex: 0 },
      b: { target: { sourceId: 1 }, audioIndex: 1 },
    });
    expect(starts.get(2)).toBeCloseTo(RUNTIME / 2 + 20);
    // It has its own audio: nothing is asked of the playing file
    expect(starts.has(1)).toBe(false);
    const unlike = run('rejected');
    expect(await unlike.service.search(unlike.request())).toBeNull();
  });

  it('leaves out sources of another edition, and those the player failed to play', async () => {
    const { service, request, prepare, measure } = setup({
      candidates: [source(2, '4K'), source(3, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME + 900, 'ita') },
      speeds: { 2: FAST },
    });
    expect(await service.search(request({ avoidSourceIds: [3] }))).toBeNull();
    expect(measure).not.toHaveBeenCalled();
    expect(prepare.mock.calls.map(([, options]) => options.sourceId)).toEqual([2]);
  });

  it('syncs the same single episode, never a file of several', async () => {
    const run = (matchKind: 'combined' | 'single') => {
      const context = setup({
        candidates: [source(2, '4K')],
        probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng') },
        speeds: { 2: FAST },
        outcomes: { 2: 'playable' },
        fileLengths: { 2: 4_000_000_000 },
      });
      context.prepare.mockImplementation(async () => ({
        source: source(2, '4K'),
        target: { ...target(source(2, '4K')), matchKind },
      }));
      return {
        ...context,
        found: context.service.search(
          context.request({
            playable: { kind: 'episode', showMediaId: 1, seasonNumber: 1, episodeNumber: 2 },
            b: { ...target(b), matchKind },
          })
        ),
      };
    };
    const single = run('single');
    expect((await single.found)?.native).toBe(false);
    expect(single.measure.mock.calls[0]![2]).toMatchObject({
      a: { target: { matchKind: 'single' } },
      b: { target: { matchKind: 'single' } },
    });
    expect(await run('combined').found).toBeNull();
  });

  it.each([119, 120, 121])('checks %s seconds remaining on a verified movie', async remaining => {
    const { service, request, mediaLoad } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, 240, 'ita'), 2: probe(2160, 240, 'ita') },
      position: async () => (240 - remaining) / 240,
    });
    mediaLoad.isFileComplete.mockResolvedValue(true);
    expect(!!(await service.search(request()))).toBe(remaining >= 120);
    expect(mediaLoad.warmSource).not.toHaveBeenCalled();
  });

  it('moves on from a source that never gets two minutes ahead', async () => {
    const { service, request } = setup({
      candidates: [source(2, '4K'), source(3, 'FHD')],
      probes: {
        1: probe(720, RUNTIME, 'ita'),
        2: probe(2160, RUNTIME, 'eng', 'ita'),
        3: probe(1080, RUNTIME, 'eng', 'ita'),
      },
      speeds: { 2: FAST, 3: FAST },
      readyAfter: { 2: Number.POSITIVE_INFINITY },
    });
    expect((await service.search(request()))?.target.source.id).toBe(3);
    expect(AHEAD_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it('watches a slow source for its whole window before giving up on it', async () => {
    const { service, request, mediaLoad } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng') },
      speeds: { 2: 100_000 },
    });
    expect(await service.search(request())).toBeNull();
    expect(mediaLoad.getPlaybackHealth.mock.calls.length).toBeGreaterThanOrEqual(
      SPEED_WATCH_MS / 2_000 - 1
    );
  });

  it('tries the best label first, and skips equal or lower labels and sources that cannot play here', async () => {
    const hd = source(2, 'HD');
    const sd = source(3, 'SD');
    const fhd = source(4, 'FHD');
    const uhd = source(5, '4K');
    const { service, request, prepare, mediaLoad } = setup({
      candidates: [hd, sd, fhd, uhd],
      probes: {
        1: probe(720, RUNTIME, 'ita'),
        2: probe(720, RUNTIME, 'eng'),
        4: probe(1080, RUNTIME, 'eng'),
        5: probe(2160, RUNTIME, 'eng'),
      },
      unplayable: [5],
    });
    expect(await service.search(request())).toBeNull();
    // HD and SD are not above the playing HD file: never prepared or probed
    expect(prepare.mock.calls.map(([, options]) => options.sourceId)).toEqual([5, 4]);
    expect(mediaLoad.predownload.mock.calls.map(([item]) => item.source.id)).toEqual([4]);
  });

  it('judges an unlabelled playing file by its picture, a widescreen one by its width', async () => {
    const unlabelled = source(1, null, 1_100_000_000);
    const fhd = source(2, 'FHD');
    const uhd = source(3, '4K');
    const wide = (width: number, height: number, language: string): ProbeResult => ({
      format: { duration: String(RUNTIME) },
      streams: [
        { codec_type: 'video', width, height },
        { codec_type: 'audio', tags: { language } },
      ],
    });
    const { service, request, prepare } = setup({
      candidates: [fhd, uhd],
      probes: { 1: wide(1920, 800, 'ita'), 3: wide(3840, 1600, 'eng') },
      speeds: { 3: FAST },
      outcomes: { 3: 'playable' },
    });
    const found = await service.search(request({ b: target(unlabelled) }));
    expect(found?.target.source.id).toBe(3);
    // A 1920×800 file is 1080p: the FHD copy is no better and is never tried
    expect(prepare.mock.calls.map(([, options]) => options.sourceId)).toEqual([3]);
  });

  it("stays within the viewer's picture class, by label and then by picture", async () => {
    const uhd = source(2, '4K');
    const fhd = source(3, 'FHD');
    const unlabelled = source(4, null);
    const { service, request, prepare, measure } = setup({
      candidates: [uhd, fhd, unlabelled],
      probes: {
        1: probe(720, RUNTIME, 'ita'),
        3: probe(1080, RUNTIME, 'eng'),
        4: probe(2160, RUNTIME, 'eng'),
      },
      speeds: { 3: FAST, 4: FAST },
    });
    const limited = { quality: 'auto' as const, allowHevc: true, maxVideoQuality: 'FHD' as const };
    expect(await service.search(request({ preferences: limited }))).toBeNull();
    // The 4K label is never tried; the unlabelled 2160p file is dropped once probed
    expect(prepare.mock.calls.map(([, options]) => options.sourceId)).toEqual([3, 4]);
    expect(measure.mock.calls.map(([a]) => a.id)).toEqual([3]);
  });

  it("does not look when the playing file is already at the viewer's picture class", async () => {
    const { service, request, prepare } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(1080, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng') },
    });
    const playing = target(source(1, 'FHD', 2_000_000_000));
    const limited = { quality: 'auto' as const, allowHevc: true, maxVideoQuality: 'FHD' as const };
    expect(await service.search(request({ b: playing, preferences: limited }))).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
  });

  it("stays within the viewer's bitrate, by size and then by the file's length", async () => {
    // Over 7 980 s: 20 GB is ~20 Mbit/s, 12 GB ~12 Mbit/s, 4 GB ~4 Mbit/s
    const heavy = source(2, '4K', 20_000_000_000);
    const unsized = source(3, '2K', 0);
    const lean = source(4, 'FHD');
    const { service, request, prepare } = setup({
      candidates: [heavy, unsized, lean],
      probes: {
        1: probe(720, RUNTIME, 'ita'),
        3: probe(1440, RUNTIME, 'eng', 'ita'),
        4: probe(1080, RUNTIME, 'eng', 'ita'),
      },
      speeds: { 3: FAST, 4: FAST },
      fileLengths: { 3: 12_000_000_000 },
    });
    const capped = { quality: 'auto' as const, allowHevc: true, maxBitrateKbps: 8_000 };
    const found = await service.search(request({ preferences: capped }));
    expect(found?.target.source.id).toBe(4);
    expect(prepare.mock.calls.map(([, options]) => options.sourceId)).toEqual([3, 4]);
  });

  it('leaves a good 1080p file for a 4K one only when it has the data to look better', async () => {
    const found = async (length: number) => {
      const { service, request } = setup({
        candidates: [source(2, '4K')],
        probes: { 1: probe(1080, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng', 'ita') },
        speeds: { 2: FAST },
        // About 5.9 Mbit/s playing
        fileLengths: { 1: 5_900_000_000, 2: length },
      });
      const playing = target(source(1, 'FHD', 5_900_000_000));
      return (await service.search(request({ b: playing })))?.target.source.id;
    };
    // About 3.4 and 12 Mbit/s
    expect(await found(3_400_000_000)).toBeUndefined();
    expect(await found(12_000_000_000)).toBe(2);
  });

  it('leaves out a copy whose file has too little data for its picture, whatever its listed size', async () => {
    const setupWith = (fileLengths: Record<number, number>) =>
      setup({
        // Listed at 296 MB, ~0.3 Mbit/s over 7 980 s
        candidates: [source(2, '4K', 296_000_000), source(3, 'FHD')],
        probes: {
          1: probe(720, RUNTIME, 'ita'),
          2: probe(2160, RUNTIME, 'ita'),
          3: probe(1080, RUNTIME, 'ita'),
        },
        speeds: { 2: 10 * FAST, 3: FAST },
        fileLengths,
      });
    const find = async (fileLengths: Record<number, number>) => {
      const { service, request } = setupWith(fileLengths);
      return (await service.search(request()))?.target.source.id;
    };
    expect(await find({ 2: 296_000_000 })).toBe(3);
    // The listing was wrong, or the length is unknown
    expect(await find({ 2: 27_000_000_000 })).toBe(2);
    expect(await find({})).toBe(2);
  });

  it('counts only taller pictures toward its budget, and caps the probes', async () => {
    const tall = Array.from({ length: MAX_CANDIDATES + 2 }, (_, index) => source(10 + index, '4K'));
    const short = Array.from({ length: MAX_PROBES + 2 }, (_, index) => source(40 + index, '4K'));
    const probes: Record<number, ProbeResult> = { 1: probe(720, RUNTIME, 'ita') };
    for (const item of tall) probes[item.id] = probe(2160, RUNTIME, 'eng');
    for (const item of short) probes[item.id] = probe(720, RUNTIME, 'eng');
    // Taller ones all fail to sync: the budget of taller pictures ends the search
    const first = setup({
      candidates: tall,
      probes,
      speeds: Object.fromEntries(tall.map(item => [item.id, FAST])),
    });
    expect(await first.service.search(first.request())).toBeNull();
    expect(first.measure).toHaveBeenCalledTimes(MAX_CANDIDATES);
    // Labels that promise more than their pictures: only the probe cap ends it
    const second = setup({ candidates: short, probes });
    expect(await second.service.search(second.request())).toBeNull();
    expect(second.mediaLoad.predownload).toHaveBeenCalledTimes(MAX_PROBES);
    expect(second.measure).not.toHaveBeenCalled();
  });

  it('finds native upgrades even if the viewer hears the original language or it is unknown', async () => {
    for (const [language, original] of [
      ['en', 'en'],
      ['it', null],
    ] as const) {
      const { service, request, prepare } = setup({
        candidates: [source(2, '4K')],
        probes: { 1: probe(720, RUNTIME, 'ita', 'eng'), 2: probe(2160, RUNTIME, language) },
        speeds: { 2: FAST },
        original,
      });
      expect((await service.search(request({ language })))?.native).toBe(true);
      expect(prepare).toHaveBeenCalled();
    }
  });

  it('shares one search per key, and stops once no viewer wants it', async () => {
    const { service, request, prepare } = setup({
      candidates: [source(2, '4K')],
      probes: { 1: probe(720, RUNTIME, 'ita'), 2: probe(2160, RUNTIME, 'eng') },
    });
    const first = service.search(request({ wanted: () => false }));
    const second = service.search(request({ wanted: () => false }));
    expect(await first).toBeNull();
    expect(await second).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
  });
});
