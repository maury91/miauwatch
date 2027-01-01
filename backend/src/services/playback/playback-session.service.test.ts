import { logger } from '@logger';
import { Quality, VideoCodec } from '@miauwatch/source-metadata-extractor';

import type { Database } from '@database/database';
import type { SourceJourney } from '@entities/source-journey.entity';
import { AuthError } from '@errors/auth.errors';
import { SourceJourneyRecorder } from '@services/diagnostics/source-journey.recorder';

import {
  AudioConversionRequiredError,
  AudioPlaybackError,
  deliveryFromProbe,
  type ProbeResult,
} from './audio-playback.service';
import { ClamAvUnavailableError } from './clamav.service';
import { PlaybackSessionService, PlaybackUnavailableError } from './playback-session.service';
import {
  WatchOnceRejectedError,
  WatchOnceSizeRejectedError,
  WatchOnceTimeoutError,
} from './watch-once.service';

const movie = <T>(source: T) => ({ source, filePath: 'movie.mkv', matchKind: 'movie' as const });

describe('PlaybackSessionService', () => {
  it.each([
    // Retried later: nothing to tell the client yet
    [new AudioPlaybackError('busy'), []],
    // Final: the client learns that the direct stream stands
    [new AudioPlaybackError('duration missing', 422), [{ type: 'unprobed' }]],
  ])('keeps direct playback available on inspection failure: %s', async (error, updates) => {
    const grants = { create: jest.fn() };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => grants } as never,
      preparation: {
        prepare: async () => ({ source: { id: 1 }, target: movie({ id: 1 }), state: 'cold' }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue(null),
        inspect: jest.fn().mockRejectedValue(error),
      } as never,
    });
    const listener = jest.fn();
    service.onDeliveryUpdate(listener);
    const session = await service.create(
      'user',
      { kind: 'movie', mediaId: 1 },
      { quality: 'auto', allowHevc: false }
    );
    await new Promise(resolve => setImmediate(resolve));
    expect(session?.streamUrl).not.toContain('/audio');
    expect(session?.deliveryPending).toBe(true);
    expect(grants.create).toHaveBeenCalled();
    expect(listener.mock.calls.map(([event]) => event.update)).toEqual(updates);
  });

  describe('better picture search', () => {
    const offer = {
      sourceId: 9,
      filePath: 'film.4k.mkv',
      audioTrackIndex: 1,
      video: { quality: '4K', language: 'en' },
      audio: { quality: '720p', language: 'it' },
    };
    const window = { startSeconds: 0, endSeconds: 180 };
    const pieces = [{ aStart: 5, aEnd: 100, bStart: 0, rate: 1 }];
    const setup = (
      found: unknown,
      synced = true,
      language = 'it',
      betterTracks?: Array<Record<string, unknown>>,
      { estimate, tracks = 1 }: { estimate?: string[]; tracks?: number } = {}
    ) => {
      const playing = {
        mode: 'direct',
        defaultAudioTrackIndex: 0,
        audioTracks: Array.from({ length: tracks }, (_, index) => ({ index, language })),
      };
      const better = {
        mode: 'direct',
        audioTracks: betterTracks ?? [{ index: 0 }, { index: 1, synced }],
      };
      const knownDelivery = jest.fn(async (target: { source: { id: number } }) =>
        target.source.id === 9 ? better : playing
      );
      const search = jest.fn().mockResolvedValue(found);
      const prepare = jest.fn(async (_playable: unknown, _options: unknown) => ({
        source: { id: 1 },
        target: movie({ id: 1, audioLangEstimate: estimate }),
        state: 'warm',
      }));
      const offerFor = jest.fn().mockResolvedValue(offer);
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
        preparation: { prepare } as never,
        config: { getOrThrow: () => 60000 } as never,
        audioPlaybackService: {
          knownDelivery,
          inspect: knownDelivery,
          knownProbe: async () => ({
            streams: [{ codec_type: 'video', width: 3840, height: 1600 }],
          }),
        } as never,
        dualSource: { offerFor },
        betterVideo: { search },
      });
      const listener = jest.fn();
      service.onDeliveryUpdate(listener);
      const create = async (
        options: { dualSourceOffer?: boolean } = {},
        audioLanguage?: string
      ) => {
        const playable = { kind: 'movie', mediaId: 1 } as const;
        const session = await service.create(
          'user',
          playable,
          { quality: 'auto', allowHevc: false, ...(audioLanguage ? { audioLanguage } : {}) },
          options
        );
        expect(search).not.toHaveBeenCalled();
        for (const positionSeconds of [1, 2]) {
          service.noteProgress('user', {
            playable,
            positionSeconds,
            durationSeconds: 100,
            state: 'playing',
            streamingKey: session!.streamingKey,
          });
        }
        return session;
      };
      return { service, create, search, listener, offerFor, prepare };
    };

    it('looks while the viewer watches, and switches them once one plays their audio', async () => {
      const { create, search, listener, offerFor } = setup({
        target: movie({ id: 9 }),
        native: false,
        window,
        pieces,
      });
      const session = await create({ dualSourceOffer: true });
      await new Promise(resolve => setImmediate(resolve));
      expect(search).toHaveBeenCalledWith(
        expect.objectContaining({
          key: expect.stringMatching(/:1:movie\.mkv:it$/),
          language: 'it',
          b: expect.objectContaining({ filePath: 'movie.mkv' }),
        })
      );
      const request = search.mock.calls[0]![0] as {
        wanted: () => boolean;
        position: () => Promise<number>;
      };
      expect(request.wanted()).toBe(true);
      expect(await request.position()).toBeCloseTo(0.02, 2);
      // The offer is the map from the copy the search validated, not any synced map of B
      expect(offerFor).toHaveBeenCalledWith(expect.anything(), 'it', {
        sourceId: 9,
        filePath: 'movie.mkv',
      });
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          playbackId: session!.playbackId,
          update: { type: 'better-video', offer: { ...offer, window, timeline: pieces } },
        })
      );
    });

    it('takes an only track without a language for the one its release is in', async () => {
      const found = { target: movie({ id: 9 }), native: false, window, pieces };
      const { create, search, offerFor, listener } = setup(found, true, 'und', undefined, {
        estimate: ['it'],
      });
      await create({ dualSourceOffer: true });
      await new Promise(resolve => setImmediate(resolve));
      expect(search).toHaveBeenCalledWith(expect.objectContaining({ language: 'it' }));
      expect(offerFor).toHaveBeenCalledWith(expect.anything(), 'it', expect.anything());
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ update: expect.objectContaining({ type: 'better-video' }) })
      );
    });

    it('goes on while the viewer reports the language they chose for an untagged track', async () => {
      const { service, create, search } = setup(null, true, 'und', undefined, {
        estimate: ['it'],
      });
      const session = await create({ dualSourceOffer: true }, 'it');
      await new Promise(resolve => setImmediate(resolve));
      const { wanted } = search.mock.calls[0]![0] as { wanted: () => boolean };
      const report = (audioLanguage: string) =>
        service.noteProgress('user', {
          playable: { kind: 'movie', mediaId: 1 },
          positionSeconds: 3,
          durationSeconds: 100,
          state: 'playing',
          streamingKey: session!.streamingKey,
          audioLanguage,
        });
      report('it');
      expect(wanted()).toBe(true);
      report('en');
      expect(wanted()).toBe(false);
    });

    it('takes it for the viewer’s chosen language when the release may be in several', async () => {
      const { create, search } = setup(null, true, 'und', undefined, { estimate: ['it', 'fr'] });
      await create({ dualSourceOffer: true }, 'it');
      await new Promise(resolve => setImmediate(resolve));
      expect(search).toHaveBeenCalledWith(expect.objectContaining({ language: 'it' }));
    });

    it.each([
      ['the release may be in several languages', { estimate: ['hi', 'en'] }],
      ['nothing is known of the release', {}],
      ['the file has several tracks', { estimate: ['it'], tracks: 2 }],
    ])('does not guess an untagged track when %s', async (_reason, options) => {
      const { create, search } = setup(null, true, 'und', undefined, options);
      await create({ dualSourceOffer: true });
      await new Promise(resolve => setImmediate(resolve));
      expect(search).not.toHaveBeenCalled();
    });

    it('offers a copy with the viewer’s language on its own track', async () => {
      const { create, listener } = setup(
        { target: movie({ id: 9 }), native: true, window },
        true,
        'it',
        [
          { index: 0, language: 'en', isDefault: true },
          { index: 1, language: 'it' },
        ]
      );
      await create({ dualSourceOffer: true });
      await new Promise(resolve => setImmediate(resolve));
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          update: {
            type: 'better-video',
            offer: {
              sourceId: 9,
              filePath: 'movie.mkv',
              audioTrackIndex: 1,
              ownAudio: true,
              video: { quality: '4K', language: 'it' },
              audio: { quality: '4K', language: 'it' },
              window,
            },
          },
        })
      );
    });

    it.each([
      [['it'], [{ index: 0, language: 'und' }], 0],
      [['it'], [{ index: 0 }, { index: 1, language: 'it', synced: true }], 0],
      [['it', 'fr'], [{ index: 0, language: 'und' }], null],
      [['fr'], [{ index: 0, language: 'und' }], null],
      [['it'], [{ index: 0 }, { index: 1 }], null],
    ])('offers a copy in %j with the tracks %j on track %p', async (estimate, tracks, index) => {
      const { create, listener } = setup(
        { target: movie({ id: 9, audioLangEstimate: estimate }), native: true, window },
        true,
        'it',
        tracks
      );
      await create({ dualSourceOffer: true });
      await new Promise(resolve => setImmediate(resolve));
      const offers = listener.mock.calls.map(([event]) => event.update.offer);
      expect(offers).toEqual(
        index === null
          ? []
          : [
              expect.objectContaining({
                sourceId: 9,
                audioTrackIndex: index,
                audio: { quality: '4K', language: 'it' },
              }),
            ]
      );
    });

    it('starts on the first link that works, and looks once the race behind it ends', async () => {
      const { service, create, search, prepare } = setup({
        target: movie({ id: 9 }),
        native: true,
        window,
      });
      const upgrade: { over: boolean; sourceId?: number; stop: () => void } = {
        over: false,
        stop: jest.fn(),
      };
      prepare.mockImplementation(
        async () =>
          ({ source: { id: 1 }, target: movie({ id: 1 }), state: 'warming', upgrade }) as never
      );
      const session = await create({ dualSourceOffer: true });
      expect(prepare.mock.calls[0]![1]).toMatchObject({ playFirstLink: true });
      expect(search).not.toHaveBeenCalled();
      Object.assign(upgrade, { over: true, sourceId: 9 });
      service.noteProgress('user', {
        playable: { kind: 'movie', mediaId: 1 },
        positionSeconds: 3,
        durationSeconds: 100,
        state: 'playing',
        streamingKey: session!.streamingKey,
      });
      expect(search).toHaveBeenCalledWith(expect.objectContaining({ firstSourceId: 9 }));
      expect(upgrade.stop).not.toHaveBeenCalled();
    });

    it('does not look for viewers who turned it off', async () => {
      const { create, prepare, search } = setup({
        target: movie({ id: 9 }),
        native: false,
        window,
      });
      await create();
      expect(search).not.toHaveBeenCalled();
      // Nor is one started on a poorer link it could not be moved from
      expect(prepare.mock.calls[0]![1]).not.toHaveProperty('playFirstLink');
    });

    it("sends nothing when nothing is found, or the client's delivery lacks the track", async () => {
      for (const [found, synced] of [
        [null, true],
        [{ target: movie({ id: 9 }), native: false, window }, false],
      ] as const) {
        const { create, listener } = setup(found, synced);
        await create({ dualSourceOffer: true });
        await new Promise(resolve => setImmediate(resolve));
        expect(listener).not.toHaveBeenCalled();
      }
    });

    it('lets go of a find the viewer moved away from, and looks again later', async () => {
      const found = { target: movie({ id: 9 }), native: false, window, pieces };
      const { service, create, search, listener } = setup(found);
      let finish!: (value: unknown) => void;
      search.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
      const now = jest.spyOn(Date, 'now');
      try {
        const session = await create({ dualSourceOffer: true });
        const report = (positionSeconds: number, state: 'paused' | 'playing' = 'playing') =>
          service.noteProgress('user', {
            playable: { kind: 'movie', mediaId: 1 },
            positionSeconds,
            durationSeconds: 100,
            state,
            streamingKey: session!.streamingKey,
          });
        const { wanted } = search.mock.calls[0]![0] as { wanted: () => boolean };
        const start = Date.now();
        // A pause, or a seek back, doesn't end the search
        report(1, 'paused');
        now.mockReturnValue(start + 120_000);
        expect(wanted()).toBe(true);
        now.mockReturnValue(start + 11 * 60_000);
        expect(wanted()).toBe(false);
        report(80); // Outside what was checked
        finish(found);
        await new Promise(resolve => setImmediate(resolve));
        expect(listener).not.toHaveBeenCalled();
        report(10);
        report(11);
        expect(search).toHaveBeenCalledTimes(1);
        now.mockReturnValue(start + 13 * 60_000);
        report(12);
        await new Promise(resolve => setImmediate(resolve));
        expect(search).toHaveBeenCalledTimes(2);
        expect(listener).toHaveBeenCalledTimes(1);
      } finally {
        now.mockRestore();
      }
    });
  });

  it("passes on an out-of-sync report for the viewer's own playback only", async () => {
    const report = jest.fn().mockResolvedValue('remeasuring');
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: {
        prepare: async () => ({ source: { id: 4 }, target: movie({ id: 4 }), state: 'warm' }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue({ mode: 'direct' }),
        inspect: jest.fn().mockResolvedValue({ mode: 'direct' }),
      } as never,
      syncReports: { report },
    });
    const session = await service.create(
      'user',
      { kind: 'movie', mediaId: 1 },
      { quality: 'auto', allowHevc: false }
    );

    expect(await service.reportOutOfSync('someone-else', session!.playbackId, 9, 'it')).toBe(false);
    expect(await service.reportOutOfSync('user', 'unknown', 9, 'it')).toBe(false);
    expect(report).not.toHaveBeenCalled();

    expect(await service.reportOutOfSync('user', session!.playbackId, 9, 'it')).toBe(true);
    expect(report).toHaveBeenCalledWith(
      { sourceId: 4, filePath: 'movie.mkv', matchKind: 'movie' },
      9,
      'it'
    );
    report.mockResolvedValueOnce(null);
    expect(await service.reportOutOfSync('user', session!.playbackId, 9, 'it')).toBe(false);
  });

  it('inspects again while the session plays after a failed inspection', async () => {
    jest.useFakeTimers();
    const audio = {
      knownDelivery: jest.fn().mockResolvedValue(null),
      inspect: jest
        .fn()
        .mockRejectedValueOnce(new AudioPlaybackError('could not be inspected'))
        .mockResolvedValueOnce({ mode: 'audio-transcode', durationSeconds: 60 }),
    };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: {
        prepare: async () => ({ source: { id: 1 }, target: movie({ id: 1 }), state: 'cold' }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: audio as never,
    });
    const listener = jest.fn();
    service.onDeliveryUpdate(listener);
    const session = await service.create(
      'user',
      { kind: 'movie', mediaId: 1 },
      { quality: 'auto', allowHevc: false }
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(listener).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(audio.inspect).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        playbackId: session?.playbackId,
        update: expect.objectContaining({ type: 'delivery' }),
      })
    );
    jest.useRealTimers();
  });

  it('shares each candidate it tries with the viewer and returns the one it plays', async () => {
    type Attempt = { sourceId: number; position: number; total: number };
    const prepare = jest.fn(
      async (_playable: unknown, options: { onSourceAttempt: (attempt: Attempt) => void }) => {
        options.onSourceAttempt({ sourceId: 1, position: 1, total: 3 });
        options.onSourceAttempt({ sourceId: 2, position: 2, total: 3 });
        return { source: { id: 2, broadcasters: 5 }, target: movie({ id: 2 }), state: 'cold' };
      }
    );
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: { prepare } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue({ mode: 'direct' }),
      } as never,
    });
    const attempts = jest.fn();
    service.onSourceAttempt(attempts);

    const session = await service.create(
      'user',
      { kind: 'movie', mediaId: 1 },
      { quality: 'auto', allowHevc: false },
      { sessionId: 'tab' }
    );

    expect(attempts.mock.calls.map(([event]) => event.attempt.position)).toEqual([1, 2]);
    expect(attempts).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user',
        sessionId: 'tab',
        playable: { kind: 'movie', mediaId: 1 },
      })
    );
    expect(session?.sourceAttempt).toEqual({ position: 2, total: 3 });
  });

  it("tells only the streaming key's own playback where its stream is", async () => {
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: {
        prepare: jest.fn().mockResolvedValue({
          source: { id: 2, broadcasters: 5 },
          target: movie({ id: 2 }),
          state: 'cold',
        }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue({ mode: 'direct' }),
      } as never,
    });
    const stages = jest.fn();
    service.onStreamStage(stages);
    const create = () =>
      service.create(
        'user',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: false },
        { sessionId: 'tab' }
      );
    await create();
    const session = await create();

    service.reportStreamStage(session!.streamingKey, 'downloading');
    service.reportStreamStage('unknown-key', 'converting');

    expect(stages.mock.calls).toEqual([
      [{ userId: 'user', sessionId: 'tab', playbackId: session!.playbackId, stage: 'downloading' }],
    ]);
  });

  it.each([
    ['every source proved fake', { exhausted: true }, 'exhausted'],
    ['no source fits in storage', { noRoom: true }, 'insufficient_storage'],
  ] as const)('reports unavailability when %s', async (_case, outcome, reason) => {
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: {
        prepare: async () => ({ source: null, target: null, state: 'cold', ...outcome }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
    });

    await expect(
      service.create('user', { kind: 'movie', mediaId: 1 }, { quality: 'auto', allowHevc: false })
    ).rejects.toEqual(new PlaybackUnavailableError(reason));
  });

  it('leaves out the sources the player already failed to play', async () => {
    const prepare = jest.fn(async () => ({
      source: { id: 2, broadcasters: 5 },
      target: movie({ id: 2 }),
      state: 'cold',
    }));
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: { prepare } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue({ mode: 'direct' }),
      } as never,
    });

    await service.create(
      'user',
      { kind: 'movie', mediaId: 1 },
      { quality: 'auto', allowHevc: false },
      { avoidSourceIds: [1] }
    );

    expect(prepare).toHaveBeenCalledWith(
      { kind: 'movie', mediaId: 1 },
      expect.objectContaining({ avoidSourceIds: [1] })
    );
  });

  it('still avoids what the previous playback did when the list of avoided sources is full', async () => {
    const prepare = jest.fn(async () => ({
      source: { id: 1000, broadcasters: 5 },
      target: movie({ id: 1000 }),
      state: 'cold',
    }));
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: { prepare } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue({ mode: 'direct' }),
      } as never,
    });
    const ids = (first: number, count: number) =>
      Array.from({ length: count }, (_, index) => first + index);
    const create = (
      avoidSourceIds: number[],
      previousPlaybackId?: string,
      { user = 'user', mediaId = 1 } = {}
    ) =>
      service.create(
        user,
        { kind: 'movie', mediaId },
        { quality: 'auto', allowHevc: false },
        { avoidSourceIds, previousPlaybackId }
      );
    const avoided = () =>
      (prepare.mock.lastCall as unknown as [unknown, { avoidSourceIds: number[] }])[1]
        .avoidSourceIds;

    const first = await create(ids(1, 500));
    const second = await create(ids(2, 500), first!.playbackId);
    expect([...avoided()].sort((a, b) => a - b)).toEqual(ids(1, 501));
    // It builds up from one playback to the next
    await create(ids(3, 500), second!.playbackId);
    expect([...avoided()].sort((a, b) => a - b)).toEqual(ids(1, 502));

    // A retry takes back what failed for a passing reason, listed last (502)
    await create([...ids(2, 499), 503], second!.playbackId);
    expect(avoided()).toEqual([...ids(1, 500), 503]);

    // With room to spare the client's list is complete: it may have taken some back
    await create([2], second!.playbackId);
    expect(avoided()).toEqual([2]);
    // Another viewer's playback, or another title's, doesn't count
    await create(ids(2, 500), first!.playbackId, { user: 'other' });
    expect(avoided()).toEqual(ids(2, 500));
    await create(ids(2, 500), first!.playbackId, { mediaId: 2 });
    expect(avoided()).toEqual(ids(2, 500));
  });

  it('warms the file where the viewer will resume', async () => {
    const prepare = jest.fn(async () => ({
      source: { id: 1 },
      target: movie({ id: 1 }),
      state: 'cold',
    }));
    const progress = {
      findByKey: jest.fn().mockResolvedValue({
        positionSeconds: 1_800,
        durationSeconds: 7_200,
        state: 'paused',
      }),
    };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: { prepare } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue({ mode: 'direct' }),
      } as never,
      progress,
    });

    await service.create(
      'user',
      { kind: 'movie', mediaId: 1 },
      { quality: 'auto', allowHevc: false }
    );

    expect(progress.findByKey).toHaveBeenCalledWith('user', 'm:1');
    expect(prepare).toHaveBeenCalledWith(
      { kind: 'movie', mediaId: 1 },
      expect.objectContaining({ through: 'warm', resumeFraction: 0.25 })
    );
  });

  it('streams an unprobed file directly and pushes the delivery its background probe finds', async () => {
    const grants = { create: jest.fn() };
    const audio = {
      knownDelivery: jest.fn().mockResolvedValue(null),
      inspect: jest.fn().mockResolvedValue({ mode: 'audio-transcode', durationSeconds: 60 }),
    };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => grants } as never,
      preparation: {
        prepare: async () => ({ source: { id: 1 }, target: movie({ id: 1 }), state: 'cold' }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: audio as never,
    });
    const listener = jest.fn();
    service.onDeliveryUpdate(listener);
    const session = await service.create(
      'user',
      { kind: 'movie', mediaId: 1 },
      { quality: 'auto', allowHevc: false },
      { sessionId: 'session' }
    );
    expect(session).toMatchObject({ deliveryPending: true, delivery: undefined });
    expect(session?.streamUrl).toBe(`/api/stream/${session?.streamingKey}`);
    await new Promise(resolve => setImmediate(resolve));
    expect(audio.inspect).toHaveBeenCalledWith(movie({ id: 1 }), expect.anything());
    expect(listener).toHaveBeenCalledWith({
      userId: 'user',
      sessionId: 'session',
      playbackId: session?.playbackId,
      update: {
        type: 'delivery',
        delivery: { mode: 'audio-transcode', durationSeconds: 60 },
        streamUrl: `/api/stream/${session?.streamingKey}/audio`,
      },
    });
  });

  describe('external skip from http sources', () => {
    const probe: ProbeResult = {
      format: { duration: '3600' },
      chapters: [
        { start_time: '10', tags: { title: 'Intro' } },
        { start_time: '40', tags: { title: 'Part1' } },
        { start_time: '3000', tags: { title: 'Credits' } },
        { start_time: '3300', tags: { title: 'Epilogue' } },
      ],
      streams: [
        { codec_type: 'video', codec_name: 'h264', extradata: '\n00000000: 0164 0028 ffe1 00ab' },
        { codec_type: 'audio', codec_name: 'aac' },
      ],
    };
    const skipLink = {
      url: 'https://example.invalid/movie.mkv',
      headers: {},
      skip: {
        intro: { start: 5, end: 35 },
        credits: { start: 3500, end: 9999 },
      },
    };
    const chapterSkip = {
      introStartSeconds: 10,
      introEndSeconds: 40,
      creditsStartSeconds: 3000,
      creditsEndSeconds: 3300,
    };

    const sessionWith = (
      source: Record<string, unknown>,
      resolveHttp: jest.Mock,
      knownDelivery: jest.Mock
    ) =>
      new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
        preparation: {
          prepare: async () => ({ source, target: movie(source), state: 'cold' }),
        } as never,
        config: { getOrThrow: () => 60000 } as never,
        audioPlaybackService: { knownDelivery } as never,
        sourcesClient: { resolveHttp } as never,
      });

    it('resolves skip for the selected http source and replaces the chapters once known', async () => {
      const resolveHttp = jest.fn().mockResolvedValue(skipLink);
      const knownDelivery = jest.fn(async (_target: unknown, prefs: never) =>
        deliveryFromProbe(probe, prefs)
      );
      const service = sessionWith(
        { id: 1, transport: 'http', url: 'sealed-ref' },
        resolveHttp,
        knownDelivery
      );

      const listener = jest.fn();
      service.onDeliveryUpdate(listener);

      const session = await service.create(
        'user',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: false }
      );

      expect(resolveHttp).toHaveBeenCalledWith('sealed-ref');
      expect(session?.delivery).toMatchObject(chapterSkip);
      await new Promise(resolve => setImmediate(resolve));
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          playbackId: session?.playbackId,
          update: {
            type: 'skip-times',
            times: {
              introStartSeconds: 5,
              introEndSeconds: 35,
              creditsStartSeconds: 3500,
              creditsEndSeconds: 3600,
            },
          },
        })
      );
    });

    it('never resolves skip for a torrent source', async () => {
      const resolveHttp = jest.fn().mockResolvedValue(skipLink);
      const knownDelivery = jest.fn(async (_target: unknown, prefs: never) =>
        deliveryFromProbe(probe, prefs)
      );
      const service = sessionWith(
        { id: 1, transport: 'torrent', url: 'file-ref' },
        resolveHttp,
        knownDelivery
      );

      const session = await service.create(
        'user',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: false }
      );

      expect(resolveHttp).not.toHaveBeenCalled();
      expect(session?.delivery).toMatchObject(chapterSkip);
    });

    it('falls back to chapter skip when resolving the link fails', async () => {
      const resolveHttp = jest.fn().mockRejectedValue(new Error('not_found'));
      const knownDelivery = jest.fn(async (_target: unknown, prefs: never) =>
        deliveryFromProbe(probe, prefs)
      );
      const service = sessionWith(
        { id: 1, transport: 'http', url: 'sealed-ref' },
        resolveHttp,
        knownDelivery
      );

      const session = await service.create(
        'user',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: false }
      );

      expect(session?.delivery).toMatchObject(chapterSkip);
    });

    it('threads the resolved skip into the pending delivery, resolving once per source', async () => {
      const resolveHttp = jest.fn().mockResolvedValue(skipLink);
      const knownDelivery = jest.fn().mockResolvedValue(null);
      const inspect = jest.fn(async (_target: unknown, prefs: never) =>
        deliveryFromProbe(probe, prefs)
      );
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
        preparation: {
          prepare: async () => ({
            source: { id: 1, transport: 'http', url: 'sealed-ref' },
            target: movie({ id: 1, transport: 'http', url: 'sealed-ref' }),
            state: 'cold',
          }),
        } as never,
        config: { getOrThrow: () => 60000 } as never,
        audioPlaybackService: { knownDelivery, inspect } as never,
        sourcesClient: { resolveHttp } as never,
      });
      const listener = jest.fn();
      service.onDeliveryUpdate(listener);

      const session = await service.create(
        'user',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: false },
        { sessionId: 'session' }
      );
      await new Promise(resolve => setImmediate(resolve));

      expect(session?.deliveryPending).toBe(true);
      expect(resolveHttp).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          playbackId: session?.playbackId,
          update: expect.objectContaining({
            type: 'delivery',
            delivery: expect.objectContaining({
              introStartSeconds: 5,
              introEndSeconds: 35,
              creditsStartSeconds: 3500,
              creditsEndSeconds: 3600,
            }),
          }),
        })
      );
    });

    it('does not stall session creation when resolving skip times hangs', async () => {
      jest.useFakeTimers();
      try {
        const resolveHttp = jest.fn(() => new Promise<never>(() => undefined));
        const knownDelivery = jest.fn(async (_target: unknown, prefs: never) =>
          deliveryFromProbe(probe, prefs)
        );
        const service = sessionWith(
          { id: 1, transport: 'http', url: 'sealed-ref' },
          resolveHttp,
          knownDelivery
        );
        const pending = service.create(
          'user',
          { kind: 'movie', mediaId: 1 },
          { quality: 'auto', allowHevc: false }
        );
        let settled = false;
        void pending.then(
          () => (settled = true),
          () => (settled = true)
        );
        // No time passes: the lookup is not waited for at all.
        for (let turn = 0; turn < 5; turn++) await jest.advanceTimersByTimeAsync(0);
        expect(settled).toBe(true);
        const session = await pending;
        expect(resolveHttp).toHaveBeenCalledTimes(1);
        expect(session?.delivery).toMatchObject(chapterSkip);
      } finally {
        jest.useRealTimers();
      }
    });

    it('resolves skip again for the fallback source after an HEVC switch, without leaking the first source skip', async () => {
      const hevc = { id: 1, transport: 'http', url: 'sealed-a', videoCodec: VideoCodec.X265 };
      const h264 = { id: 2, transport: 'http', url: 'sealed-b', videoCodec: VideoCodec.X264 };
      const skipFor = (intro: [number, number], credits: [number, number]) => ({
        url: 'https://example.invalid/movie.mkv',
        headers: {},
        skip: {
          intro: { start: intro[0], end: intro[1] },
          credits: { start: credits[0], end: credits[1] },
        },
      });
      const resolveHttp = jest.fn(async (ref: string) =>
        ref === 'sealed-a' ? skipFor([5, 35], [3500, 9999]) : skipFor([100, 130], [3400, 3550])
      );
      const preparation = {
        prepare: jest
          .fn()
          .mockResolvedValueOnce({ source: hevc, target: movie(hevc), state: 'cold' })
          .mockResolvedValueOnce({ source: h264, target: movie(h264), state: 'cold' }),
      };
      const knownDelivery = jest.fn(async (target: { source: { id: number } }, prefs: never) => {
        if (target.source.id === 1)
          throw new AudioConversionRequiredError(
            'Audio conversion requires an H.264 video source.'
          );
        return deliveryFromProbe(probe, prefs);
      });
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
        preparation: preparation as never,
        config: { getOrThrow: () => 60000 } as never,
        audioPlaybackService: { knownDelivery } as never,
        sourcesClient: { resolveHttp } as never,
      });

      const listener = jest.fn();
      service.onDeliveryUpdate(listener);

      const session = await service.create(
        'user',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: true }
      );

      expect(resolveHttp).toHaveBeenCalledWith('sealed-a');
      expect(resolveHttp).toHaveBeenCalledWith('sealed-b');
      expect(session?.source.id).toBe(2);
      await new Promise(resolve => setImmediate(resolve));
      expect(listener.mock.calls.map(([event]) => event.update)).toEqual([
        {
          type: 'skip-times',
          times: {
            introStartSeconds: 100,
            introEndSeconds: 130,
            creditsStartSeconds: 3400,
            creditsEndSeconds: 3550,
          },
        },
      ]);
    });
  });

  it('moves live sessions off a source that stalls, and only those sessions', async () => {
    let stalled: ((sourceId: number) => void) | undefined;
    let sourceId = 1;
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: {
        prepare: async () => ({
          source: { id: sourceId },
          target: movie({ id: sourceId }),
          state: 'ready',
        }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue({ mode: 'direct' }),
      } as never,
      sourceHealth: {
        onFailed: listener => ((stalled = listener), () => undefined),
        hasFailed: () => false,
        markFailed: jest.fn(),
      },
    });
    const listener = jest.fn();
    service.onDeliveryUpdate(listener);
    const preferences = { quality: 'auto' as const, allowHevc: false };
    const onFailed = await service.create('user', { kind: 'movie', mediaId: 1 }, preferences, {
      sessionId: 'session',
    });
    sourceId = 2;
    await service.create('user', { kind: 'movie', mediaId: 2 }, preferences);

    stalled?.(1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({
      userId: 'user',
      sessionId: 'session',
      playbackId: onFailed?.playbackId,
      update: {
        type: 'recreate',
        reason: 'The source stopped delivering data.',
        sourceFailed: true,
      },
    });
    // The session was handed off; a later stall report does not recreate it again.
    stalled?.(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  describe('source health monitor', () => {
    const setupMonitor = (journeys?: SourceJourneyRecorder) => {
      jest.useFakeTimers();
      jest.setSystemTime(100_000);
      const health = {
        streaming: true,
        local: false,
        hasMetadata: true,
        peers: 2,
        downloadSpeed: 0,
        blockedSince: null as number | null,
        lastDeliveryAt: null as number | null,
        fileLength: 3_600 * 500 * 1024,
        readFraction: null as number | null,
        networkProtected: true,
      };
      const backup = { id: 2 };
      const preparation = {
        prepare: jest.fn(
          async (
            _playable: unknown,
            options: {
              resolveOnly?: boolean;
              acceptSource?: (source: { transport?: string }) => boolean;
            }
          ) =>
            options.resolveOnly
              ? { source: backup, target: movie(backup), state: 'cold' }
              : { source: { id: 1 }, target: movie({ id: 1 }), state: 'ready' }
        ),
      };
      const downloads = {
        getPlaybackHealth: jest.fn(async () => ({ ...health })),
        warmSource: jest.fn().mockResolvedValue({}),
        releaseClaims: jest.fn().mockResolvedValue(undefined),
        getWarmupTargetBytes: () => 1024,
      };
      const sourceHealth = {
        onFailed: jest.fn(() => () => undefined),
        hasFailed: jest.fn(() => false),
        markFailed: jest.fn(),
      };
      const playedSources = { recordPlayed: jest.fn().mockResolvedValue(undefined) };
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
        preparation: preparation as never,
        config: { getOrThrow: () => 3_600_000 } as never,
        audioPlaybackService: {
          knownDelivery: jest.fn().mockResolvedValue({ mode: 'direct', durationSeconds: 3_600 }),
        } as never,
        sourceHealth,
        journeys,
        downloads,
        playedSources,
      });
      const start = () =>
        service.create(
          'user',
          { kind: 'movie', mediaId: 1 },
          { quality: 'auto', allowHevc: false }
        );
      const tick = async (ms: number) => {
        jest.setSystemTime(Date.now() + ms);
        await service.checkHealth();
        await jest.advanceTimersByTimeAsync(0);
      };
      /** Stream healthily: bytes delivered past startup, no read waiting on a piece. */
      const deliver = () => {
        health.lastDeliveryAt = Date.now() + 1_000;
        health.downloadSpeed = 2 * 1024 * 1024;
        health.blockedSince = null;
      };
      /** Stream healthily for `seconds`, delivering bytes every second. */
      const play = async (seconds: number) => {
        for (let second = 0; second < seconds; second++) {
          deliver();
          await tick(1_000);
        }
      };
      return {
        service,
        health,
        preparation,
        downloads,
        sourceHealth,
        playedSources,
        start,
        tick,
        deliver,
        play,
      };
    };

    afterEach(() => jest.useRealTimers());

    it('requests transfer data once per shared file and only exposes it to opted-in sessions', async () => {
      const { service, downloads, health, start } = setupMonitor();
      await start();
      await service.checkHealth();
      expect(downloads.getPlaybackHealth.mock.calls).toEqual([[1, 'movie.mkv', false]]);
      await service.create(
        'other',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: false },
        { showSourceStats: true }
      );
      const transfer = { downloadSpeed: 120, uploadSpeed: 42, peers: 3, seeders: 1, leechers: 2 };
      Object.assign(health, { transfer });
      await service.checkHealth();
      expect(downloads.getPlaybackHealth.mock.calls).toHaveLength(2);
      expect(downloads.getPlaybackHealth).toHaveBeenLastCalledWith(1, 'movie.mkv', true);
      expect(service.livePlaybacks().map(row => row.transfer)).toEqual([undefined, transfer]);
    });

    it('measures first media bytes and continuous delivery per grant, including local playback', async () => {
      const save = jest.fn(async (_rows: SourceJourney[]) => {});
      const recorder = new SourceJourneyRecorder({ save, latestPreparations: async () => [] });
      const { service, health, start, tick, deliver } = setupMonitor(recorder);
      const first = (await start())!;
      const second = (await start())!;
      const send = service.noteStreamRequested(first.streamingKey)!;
      service.noteStreamRequested(second.streamingKey);
      deliver();
      await tick(1000);
      health.local = true;
      send();
      for (let i = 0; i < 9; i++) {
        await tick(20000);
        send();
      }
      await recorder.flush();
      const rows = save.mock.calls.flatMap(([rows]) => rows);
      const row = (id: string) =>
        rows.filter(item => item.id === recorder.forPlayback(id)?.id).at(-1);
      expect(row(first.playbackId)?.firstByteAt?.getTime()).toBe(101000);
      expect(row(first.playbackId)?.status).toBe('proven');
      expect(row(second.playbackId)?.firstByteAt).toBeNull();
      expect(row(second.playbackId)?.status).toBe('playing');
      await recorder.close();
    });

    it('continues sampling other sessions after a health lookup fails', async () => {
      const { service, downloads, preparation, start } = setupMonitor();
      await start();
      const second = { id: 3 };
      preparation.prepare.mockResolvedValueOnce({
        source: second,
        target: movie(second),
        state: 'ready',
      });
      await start();
      downloads.getPlaybackHealth.mockRejectedValueOnce(new Error('Media-load unavailable'));

      await service.checkHealth();

      expect(downloads.getPlaybackHealth.mock.calls).toEqual([
        [1, 'movie.mkv', false],
        [3, 'movie.mkv', false],
      ]);
    });

    it('looks up a file shared by two viewers once per cycle and judges each viewer', async () => {
      const { service, preparation, downloads, start, tick } = setupMonitor();
      const first = await start();
      const second = await service.create(
        'other-user',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: false }
      );
      downloads.getPlaybackHealth.mockClear();

      await tick(2_000);

      expect(downloads.getPlaybackHealth.mock.calls).toEqual([[1, 'movie.mkv', false]]);
      // Both starving viewers get their own backup.
      for (const session of [first, second])
        expect(downloads.warmSource).toHaveBeenCalledWith(
          movie({ id: 2 }),
          1024,
          `hedge:${session?.playbackId}`,
          0
        );
      expect(preparation.prepare).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ resolveOnly: true })
      );
    });

    it('does not judge a session that failed over while its health was looked up', async () => {
      const { service, health, preparation, downloads, sourceHealth, start } = setupMonitor();
      await start();
      let answer: (value: typeof health) => void = () => undefined;
      downloads.getPlaybackHealth.mockImplementationOnce(
        () => new Promise<typeof health>(resolve => (answer = resolve))
      );
      jest.setSystemTime(Date.now() + 2_000);

      const checking = service.checkHealth();
      const failOver = (sourceHealth.onFailed.mock.calls[0] as unknown[])[0] as (
        id: number
      ) => void;
      failOver(1);
      answer({ ...health });
      await checking;
      await jest.advanceTimersByTimeAsync(0);

      expect(service.livePlaybacks()).toEqual([]);
      expect(downloads.warmSource).not.toHaveBeenCalled();
      expect(preparation.prepare).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ resolveOnly: true })
      );
    });

    it('does not judge a session that expired while its health was looked up', async () => {
      const { service, health, preparation, downloads, start } = setupMonitor();
      await start();
      let answer: (value: typeof health) => void = () => undefined;
      downloads.getPlaybackHealth.mockImplementationOnce(
        () => new Promise<typeof health>(resolve => (answer = resolve))
      );
      jest.setSystemTime(Date.now() + 2_000);

      const checking = service.checkHealth();
      jest.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
      answer({ ...health });
      await checking;
      await jest.advanceTimersByTimeAsync(0);

      expect(downloads.warmSource).not.toHaveBeenCalled();
      expect(preparation.prepare).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ resolveOnly: true })
      );
    });

    it('keeps sampling after an interval check rejects', async () => {
      const { service, downloads, start } = setupMonitor();
      await start();
      jest
        .spyOn(service, 'checkHealth')
        .mockRejectedValueOnce(new Error('Unexpected check failure'));

      await jest.advanceTimersByTimeAsync(2_000);

      expect(downloads.getPlaybackHealth).toHaveBeenCalledTimes(1);
    });

    it('warms a backup while a starting source is weak, avoiding the primary', async () => {
      const { preparation, downloads, sourceHealth, start, tick } = setupMonitor();
      const session = await start();
      await tick(2_000);

      expect(preparation.prepare).toHaveBeenLastCalledWith(
        { kind: 'movie', mediaId: 1 },
        expect.objectContaining({ through: 'warm', resolveOnly: true, avoidSourceIds: [1] })
      );
      expect(downloads.warmSource).toHaveBeenCalledWith(
        movie({ id: 2 }),
        1024,
        `hedge:${session?.playbackId}`,
        0
      );
      expect(sourceHealth.markFailed).not.toHaveBeenCalled();
    });

    describe('a direct link for a source that does not start', () => {
      const setupDirect = () => {
        const monitor = setupMonitor();
        const found = Promise.withResolvers<unknown>();
        const usual = monitor.preparation.prepare.getMockImplementation()!;
        monitor.preparation.prepare.mockImplementation(((
          playable: never,
          options: { directOnly?: boolean }
        ) => (options.directOnly ? found.promise : usual(playable, options as never))) as never);
        const updates = jest.fn();
        monitor.service.onDeliveryUpdate(event => updates(event.playbackId, event.update));
        const direct = { source: { id: 9 }, target: movie({ id: 9 }), state: 'cold' };
        return { ...monitor, updates, find: () => found.resolve(direct) };
      };

      it('moves the viewer to it while they still wait, without calling the source failed', async () => {
        const { start, tick, find, updates, sourceHealth, preparation, downloads } = setupDirect();
        const session = await start();
        const ownerKey = `direct:${session?.playbackId}`;
        await tick(2_000);
        expect(preparation.prepare).toHaveBeenCalledWith(
          { kind: 'movie', mediaId: 1 },
          expect.objectContaining({ directOnly: true, avoidSourceIds: [1], ownerKey })
        );
        find();
        await tick(0);
        expect(updates.mock.calls).toEqual([
          [session?.playbackId, expect.objectContaining({ type: 'recreate', sourceFailed: true })],
        ]);
        expect(sourceHealth.markFailed).not.toHaveBeenCalled();
        // The session that follows opens on what it downloaded
        expect(downloads.releaseClaims).not.toHaveBeenCalledWith(9, ownerKey, 'warmup');
      });

      it('has the session that follows try the link it found first', async () => {
        const { service, start, tick, find, preparation } = setupDirect();
        await start();
        await tick(2_000);
        find();
        await tick(0);
        const again = (avoidSourceIds: number[]) =>
          service.create(
            'user',
            { kind: 'movie', mediaId: 1 },
            { quality: 'auto', allowHevc: false },
            { avoidSourceIds }
          );
        await again([1]);
        expect(preparation.prepare).toHaveBeenLastCalledWith(
          { kind: 'movie', mediaId: 1 },
          expect.objectContaining({ preferSourceIds: [9] })
        );
        // Not once it failed too
        await again([1, 9]);
        expect(preparation.prepare).toHaveBeenLastCalledWith(
          { kind: 'movie', mediaId: 1 },
          expect.not.objectContaining({ preferSourceIds: expect.anything() })
        );
      });

      it('moves them even when the torrent has just sped up without delivering', async () => {
        const { start, tick, find, updates, health } = setupDirect();
        await start();
        await tick(2_000);
        Object.assign(health, { peers: 20, downloadSpeed: 50_000_000 });
        await tick(2_000);
        find();
        await tick(0);
        expect(updates).toHaveBeenCalledTimes(1);
      });

      it('leaves a source that started meanwhile alone', async () => {
        const { start, tick, find, updates, deliver } = setupDirect();
        await start();
        await tick(2_000);
        deliver();
        await tick(2_000);
        find();
        await tick(0);
        expect(updates).not.toHaveBeenCalled();
      });

      it('leaves it alone from its first byte, before the next health check', async () => {
        const { service, start, tick, find, updates, downloads } = setupDirect();
        const session = await start();
        await tick(2_000);
        service.noteStreamRequested(session!.streamingKey)!();
        find();
        await tick(0);
        expect(updates).not.toHaveBeenCalled();
        // Only the claim made for it goes, not the title's that other starts share
        expect(downloads.releaseClaims.mock.calls.filter(([id]) => id === 9)).toEqual([
          [9, `direct:${session!.playbackId}`, 'warmup'],
        ]);
      });

      it('waits out a connection that is down', async () => {
        const { start, tick, find, updates, health } = setupDirect();
        await start();
        await tick(2_000);
        Object.assign(health, { networkProtected: false });
        await tick(2_000);
        find();
        await tick(0);
        expect(updates).not.toHaveBeenCalled();
      });
    });

    it('does not judge a deferred session nobody streams yet', async () => {
      const { service, health, preparation, downloads, sourceHealth, tick } = setupMonitor();
      health.streaming = false;
      health.hasMetadata = false;
      await service.create(
        'user',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: false },
        { deferDownload: true }
      );
      await tick(2_000);
      await tick(30_000);

      expect(downloads.warmSource).not.toHaveBeenCalled();
      expect(preparation.prepare).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ resolveOnly: true })
      );
      expect(sourceHealth.markFailed).not.toHaveBeenCalled();
    });

    it('judges a deferred session from the moment its stream is asked for', async () => {
      const { service, health, downloads, tick } = setupMonitor();
      health.streaming = false;
      health.hasMetadata = false;
      const session = await service.create(
        'user',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: false },
        { deferDownload: true }
      );
      await tick(2_000);
      expect(downloads.warmSource).not.toHaveBeenCalled();

      // Its stream waits for the file list: the viewer is waiting on it now.
      service.noteStreamRequested(session!.streamingKey);
      await tick(2_000);

      expect(downloads.warmSource).toHaveBeenCalled();
    });

    it('judges a deferred session once its stream opens', async () => {
      const { service, health, downloads, tick } = setupMonitor();
      health.hasMetadata = false;
      await service.create(
        'user',
        { kind: 'movie', mediaId: 1 },
        { quality: 'auto', allowHevc: false },
        { deferDownload: true }
      );
      await tick(2_000);

      expect(downloads.warmSource).toHaveBeenCalled();
    });

    it('warms the backup where the viewer is reading', async () => {
      const { health, downloads, start, tick } = setupMonitor();
      health.readFraction = 0.4;
      const session = await start();
      await tick(2_000);

      expect(downloads.warmSource).toHaveBeenCalledWith(
        movie({ id: 2 }),
        1024,
        `hedge:${session?.playbackId}`,
        0.4
      );
    });

    it('reports a source that stays flat after the grace period', async () => {
      const { sourceHealth, start, tick } = setupMonitor();
      await start();
      for (let second = 0; second < 9; second++) await tick(1_000);
      expect(sourceHealth.markFailed).not.toHaveBeenCalled();
      for (let second = 0; second < 3; second++) await tick(1_000);
      expect(sourceHealth.markFailed).toHaveBeenCalledWith(1);
    });

    it('moves the viewers of a source that failed before, which is not announced again', async () => {
      const { service, sourceHealth, start, tick } = setupMonitor();
      // The source failed earlier; the viewer chose it again
      sourceHealth.hasFailed.mockReturnValue(true);
      const listener = jest.fn();
      service.onDeliveryUpdate(listener);
      const session = await start();
      for (let second = 0; second < 12; second++) await tick(1_000);

      expect(sourceHealth.markFailed).toHaveBeenCalledWith(1);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          playbackId: session?.playbackId,
          update: expect.objectContaining({ type: 'recreate', sourceFailed: true }),
        })
      );
      expect(service.livePlaybacks()).toEqual([]);
    });

    it('does not count the time the source took to start against its swarm', async () => {
      const { health, sourceHealth, start, tick } = setupMonitor();
      // The stream opens 40s after the session: the server was still preparing the source.
      health.streaming = false;
      await start();
      for (let second = 0; second < 40; second++) await tick(1_000);
      health.streaming = true;
      await tick(1_000);
      expect(sourceHealth.markFailed).not.toHaveBeenCalled();
      // Starving from the moment it opened is still judged, after the grace period.
      for (let second = 0; second < 12; second++) await tick(1_000);
      expect(sourceHealth.markFailed).toHaveBeenCalledWith(1);
    });

    it('does not report a source while the engine is fenced off the network', async () => {
      const { health, sourceHealth, start, tick } = setupMonitor();
      await start();
      health.networkProtected = false;
      for (let second = 0; second < 60; second++) await tick(1_000);
      expect(sourceHealth.markFailed).not.toHaveBeenCalled();
      // Back online: starving is judged again, from the moment the connection returned.
      health.networkProtected = true;
      for (let second = 0; second < 9; second++) await tick(1_000);
      expect(sourceHealth.markFailed).not.toHaveBeenCalled();
      for (let second = 0; second < 3; second++) await tick(1_000);
      expect(sourceHealth.markFailed).toHaveBeenCalledWith(1);
    });

    it('does not count a stall during a network outage against a playing source', async () => {
      const { health, sourceHealth, start, tick, play } = setupMonitor();
      await start();
      await play(30);
      // The read blocks when the engine loses its connection, and stays blocked through it.
      health.blockedSince = Date.now();
      health.lastDeliveryAt = Date.now();
      health.downloadSpeed = 0;
      health.networkProtected = false;
      for (let second = 0; second < 60; second++) await tick(1_000);
      health.networkProtected = true;
      await tick(1_000);
      expect(sourceHealth.markFailed).not.toHaveBeenCalled();
      for (let second = 0; second < 30; second++) await tick(1_000);
      expect(sourceHealth.markFailed).toHaveBeenCalledWith(1);
    });

    describe('before the stored video runs out', () => {
      const RATE = 500 * 1024;
      /** A torrent playing well with `buffered` seconds stored, whose viewer reports each second. */
      const setupSupply = async ({
        backup = {},
        search,
        promote,
        recovers = true,
      }: {
        backup?: object;
        search?: jest.Mock;
        promote?: jest.Mock;
        recovers?: boolean;
      } = {}) => {
        jest.useFakeTimers();
        jest.setSystemTime(100_000);
        const state = {
          position: 600,
          buffered: 300,
          speed: 2 * RATE,
          toEnd: false,
          fetching: true,
        };
        const covered = { seconds: 100 };
        const downloads = {
          getPlaybackHealth: jest.fn(async () => ({
            streaming: true,
            local: false,
            hasMetadata: true,
            peers: 2,
            downloadSpeed: state.speed,
            fastestPeerSpeed: state.speed,
            blockedSince: null,
            lastDeliveryAt: Date.now() + 1_000,
            fileLength: 3_600 * RATE,
            readFraction: state.position / 3_600,
            networkProtected: true,
            readers: [
              {
                fraction: state.position / 3_600,
                bufferedBytes: state.buffered * RATE,
                toEnd: state.toEnd,
                fetching: state.fetching,
              },
            ],
          })),
          warmSource: jest.fn(async (..._args: unknown[]) => ({ firstPiece: 0, lastPiece: 9 })),
          getRangeProgress: jest.fn(async () => ({ isComplete: false })),
          getTimeCoverage: jest.fn(
            async (_id: number, _path: string, { seconds }: { seconds: number }) => ({
              verifiedThroughSeconds: seconds + covered.seconds,
              covered: covered.seconds >= 45,
              durationSeconds: 3_600,
              ranges: [],
            })
          ),
          releaseClaims: jest.fn(async (..._args: unknown[]) => undefined),
          getWarmupTargetBytes: () => 1024,
        };
        const second = { id: 2, transport: 'http', ...backup };
        const service = new PlaybackSessionService({
          db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
          preparation: {
            prepare: async (_playable: unknown, options: { resolveOnly?: boolean }) =>
              options.resolveOnly
                ? { source: second, target: movie(second), state: 'cold' }
                : {
                    source: { id: 1 },
                    target: movie({ id: 1, size: 3_600 * RATE, transport: 'torrent' }),
                    state: 'ready',
                  },
          } as never,
          config: { getOrThrow: () => 3_600_000 } as never,
          audioPlaybackService: {
            knownDelivery: jest.fn().mockResolvedValue({
              mode: 'direct',
              durationSeconds: 3_600,
              defaultAudioTrackIndex: 0,
              audioTracks: [{ index: 0, language: 'it' }],
            }),
            knownProbe: async () => null,
          } as never,
          downloads: (recovers
            ? downloads
            : { ...downloads, getRangeProgress: undefined }) as never,
          ...(search ? { betterVideo: { search } as never } : {}),
          ...(promote ? { warmup: { promote } as never } : {}),
        });
        const updates = jest.fn();
        service.onDeliveryUpdate(event => updates(event.update));
        const session = await service.create(
          'user',
          { kind: 'movie', mediaId: 1 },
          { quality: 'auto', allowHevc: false },
          { dualSourceOffer: true }
        );
        const report = (streamingKey = session!.streamingKey, state_ = 'playing') =>
          service.noteProgress('user', {
            playable: { kind: 'movie', mediaId: 1 },
            positionSeconds: state.position,
            durationSeconds: 3_600,
            state: state_ as never,
            streamingKey,
          });
        /** Watch for `seconds`: the store loses what plays and gains what downloads. */
        const watch = async (seconds: number) => {
          for (let second_ = 0; second_ < seconds; second_++) {
            state.position++;
            state.buffered = Math.max(
              0,
              state.buffered + (state.fetching ? state.speed / RATE : 0) - 1
            );
            jest.setSystemTime(Date.now() + 1_000);
            report();
            await service.checkHealth();
            await jest.advanceTimersByTimeAsync(0);
          }
        };
        return { service, state, covered, downloads, updates, watch, session, report };
      };

      it('moves the viewer to a direct link while there is video left', async () => {
        const { state, downloads, updates, watch } = await setupSupply();
        await watch(30);
        expect(downloads.warmSource).not.toHaveBeenCalled();
        // The one good peer leaves: 15 KB/s of the 500 needed, five minutes stored
        state.speed = 15 * 1024;
        state.buffered = 300;
        await watch(60);
        // The backup is ready long before it is needed, and nobody is moved yet
        expect(downloads.warmSource).toHaveBeenCalledWith(
          movie({ id: 2, transport: 'http' }),
          1024,
          expect.stringMatching(/^hedge:/),
          expect.any(Number)
        );
        expect(updates).not.toHaveBeenCalled();
        await watch(220);
        expect(updates).toHaveBeenCalledTimes(1);
        expect(updates).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'recreate', sourceFailed: true })
        );
        expect(state.buffered).toBeGreaterThan(20);
      });

      it('stays while a torrent backup has no opening yet', async () => {
        const { state, downloads, updates, watch } = await setupSupply({
          backup: { transport: 'torrent' },
        });
        await watch(30);
        state.speed = 0;
        state.buffered = 100;
        await watch(80);
        expect(updates).not.toHaveBeenCalled();
        downloads.getRangeProgress.mockResolvedValue({ isComplete: true });
        await watch(2);
        expect(updates).toHaveBeenCalledWith(expect.objectContaining({ type: 'recreate' }));
      });

      it('does not move a viewer who seeked while their backup was checked', async () => {
        const { state, downloads, updates, watch, report } = await setupSupply({
          backup: { transport: 'torrent' },
        });
        await watch(30);
        state.speed = 0;
        state.buffered = 100;
        await watch(70);
        const checked = Promise.withResolvers<{ isComplete: boolean }>();
        downloads.getRangeProgress.mockReturnValueOnce(checked.promise);
        await watch(1);
        state.position += 900;
        report();
        checked.resolve({ isComplete: true });
        await jest.advanceTimersByTimeAsync(0);
        expect(updates).not.toHaveBeenCalled();
      });

      it("checks a backup's opening where the viewer is, not where it was fetched", async () => {
        const { state, downloads, updates, watch } = await setupSupply({
          backup: { transport: 'torrent' },
        });
        await watch(30);
        state.speed = 0;
        state.buffered = 100;
        // Up to the last seconds, long after the viewer should have moved to it
        await watch(97);
        const fetched = () => downloads.warmSource.mock.calls.at(-1)![3] as number;
        expect(Math.abs(fetched() * 3_600 - state.position)).toBeLessThanOrEqual(32);
        expect(updates).not.toHaveBeenCalled();
      });

      it.each([
        ['everything asked for is stored', { speed: 0, fetching: false }],
        ['the rest of the file is stored', { speed: 0, toEnd: true, buffered: 100 }],
        ['the source keeps up with a small store', { speed: 500 * 1024, buffered: 20 }],
      ])('does nothing when %s', async (_when, change) => {
        const { state, downloads, updates, watch } = await setupSupply();
        await watch(20);
        Object.assign(state, change);
        await watch(60);
        expect(downloads.warmSource).not.toHaveBeenCalled();
        expect(updates).not.toHaveBeenCalled();
      });

      it('leaves a start or a seek with little stored to the stall check', async () => {
        const { state, downloads, updates, watch } = await setupSupply();
        state.buffered = 30;
        state.speed = 400 * 1024;
        await watch(60);
        expect(downloads.warmSource).not.toHaveBeenCalled();
        expect(updates).not.toHaveBeenCalled();
      });

      it('keeps the source downloading ahead of the viewer, and lets it go when it stays slow', async () => {
        const { service, state, downloads, updates, watch, report } = await setupSupply();
        await watch(30);
        state.speed = 0;
        state.buffered = 60;
        await watch(40);
        expect(updates).toHaveBeenCalledTimes(1);
        const [, , owner, fraction] = downloads.warmSource.mock.calls.find(([, , key]) =>
          String(key).startsWith('better-video:recovery:')
        )!;
        expect(fraction).toBeCloseTo((state.position + 240) / 3_600, 1);
        // Only then may what it was played with go, or its torrent would close in between
        expect(downloads.releaseClaims).toHaveBeenCalledWith(1, 'user:user:m:1', 'watched');
        const next = await service.create(
          'user',
          { kind: 'movie', mediaId: 1 },
          { quality: 'auto', allowHevc: false }
        );
        (
          service as unknown as { liveSessions: Map<string, { sourceId: number }> }
        ).liveSessions.get(next!.playbackId)!.sourceId = 2;
        for (let i = 0; i < 70; i++) {
          jest.setSystemTime(Date.now() + 5_000);
          report(next!.streamingKey);
          await service.checkHealth();
          await jest.advanceTimersByTimeAsync(0);
        }
        expect(downloads.releaseClaims).toHaveBeenCalledWith(1, owner, 'warmup');
      });

      it.each([
        ['plays it again', false],
        ['is being admitted to it again', true],
      ])('keeps the claim on a source whose viewer %s meanwhile', async (_when, inFlight) => {
        const promote = jest.fn(async () => true);
        const { service, state, downloads, updates, watch } = await setupSupply({ promote });
        const claimed = Promise.withResolvers<{ firstPiece: number; lastPiece: number }>();
        downloads.warmSource.mockImplementation(async (...args) =>
          String(args[2]).startsWith('better-video:recovery:')
            ? claimed.promise
            : { firstPiece: 0, lastPiece: 9 }
        );
        await watch(30);
        state.speed = 0;
        state.buffered = 60;
        await watch(40);
        expect(updates).toHaveBeenCalledTimes(1);
        const promoted = Promise.withResolvers<boolean>();
        if (inFlight) promote.mockReturnValueOnce(promoted.promise);
        promote.mockClear();
        const next = service.create(
          'user',
          { kind: 'movie', mediaId: 1 },
          { quality: 'auto', allowHevc: false }
        );
        if (!inFlight) await next;
        await jest.advanceTimersByTimeAsync(0);
        expect(promote).toHaveBeenCalledTimes(1);
        claimed.resolve({ firstPiece: 0, lastPiece: 9 });
        await jest.advanceTimersByTimeAsync(0);
        expect(downloads.releaseClaims).not.toHaveBeenCalledWith(1, 'user:user:m:1', 'watched');
        promoted.resolve(true);
        await next;
      });

      it.each([
        ['before', true],
        ['after', false],
      ])(
        'lets go of a source whose viewer fails to start on it again, %s its recovery is claimed',
        async (_when, failsFirst) => {
          const promote = jest.fn(async () => true);
          const { service, state, downloads, watch } = await setupSupply({ promote });
          const claimed = Promise.withResolvers<{ firstPiece: number; lastPiece: number }>();
          downloads.warmSource.mockImplementation(async (...args) =>
            String(args[2]).startsWith('better-video:recovery:')
              ? claimed.promise
              : { firstPiece: 0, lastPiece: 9 }
          );
          await watch(30);
          state.speed = 0;
          state.buffered = 60;
          await watch(40);
          const promoted = Promise.withResolvers<boolean>();
          promote.mockReturnValueOnce(promoted.promise);
          const next = service
            .create('user', { kind: 'movie', mediaId: 1 }, { quality: 'auto', allowHevc: false })
            .catch((error: Error) => error.message);
          await jest.advanceTimersByTimeAsync(0);
          const steps = [
            async () => {
              promoted.reject(new Error('media-load is gone'));
              expect(await next).toBe('media-load is gone');
            },
            async () => claimed.resolve({ firstPiece: 0, lastPiece: 9 }),
          ];
          const watched = () =>
            downloads.releaseClaims.mock.calls.filter(([, , kind]) => kind === 'watched');
          const [first, second] = failsFirst ? steps : steps.reverse();
          await first!();
          await jest.advanceTimersByTimeAsync(0);
          expect(watched()).toEqual([]);
          await second!();
          await jest.advanceTimersByTimeAsync(0);
          expect(watched()).toEqual([[1, 'user:user:m:1', 'watched']]);
        }
      );

      it.each([
        ['starts', true],
        ['fails to start', false],
      ])(
        'without a recovery, waits for a session of theirs that %s on the source',
        async (_how, starts) => {
          const promote = jest.fn(async () => true);
          const { service, state, downloads, updates, watch } = await setupSupply({
            promote,
            recovers: false,
          });
          await watch(30);
          state.speed = 0;
          state.buffered = 60;
          const promoted = Promise.withResolvers<boolean>();
          promote.mockReturnValueOnce(promoted.promise);
          const other = service
            .create('user', { kind: 'movie', mediaId: 1 }, { quality: 'auto', allowHevc: false })
            .catch(() => null);
          await watch(40);
          expect(updates).toHaveBeenCalledTimes(1);
          const watched = () =>
            downloads.releaseClaims.mock.calls.filter(([, , kind]) => kind === 'watched');
          expect(watched()).toEqual([]);
          if (starts) promoted.resolve(true);
          else promoted.reject(new Error('media-load is gone'));
          expect(!!(await other)).toBe(starts);
          await jest.advanceTimersByTimeAsync(0);
          expect(watched()).toEqual(starts ? [] : [[1, 'user:user:m:1', 'watched']]);
        }
      );

      it('has a standby take over before anything lesser', async () => {
        const standby = movie({ id: 7, size: 3_600 * RATE });
        const search = jest.fn(async (request: { standby?: boolean }) =>
          request.standby
            ? { target: standby, native: true, window: { startSeconds: 0, endSeconds: 900 } }
            : null
        );
        const { state, downloads, updates, watch } = await setupSupply({ search });
        await watch(90);
        expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ standby: true }));
        expect(downloads.warmSource).toHaveBeenCalledWith(
          standby,
          expect.any(Number),
          expect.stringMatching(/^better-video:standby:/),
          expect.any(Number)
        );
        state.speed = 0;
        state.buffered = 130;
        await watch(30);
        expect(updates.mock.calls).toEqual([
          [
            {
              type: 'better-video',
              offer: expect.objectContaining({
                sourceId: 7,
                standby: true,
                ownAudio: true,
                window: { startSeconds: expect.any(Number), endSeconds: expect.any(Number) },
              }),
            },
          ],
        ]);
        const { window } = updates.mock.calls[0]![0].offer;
        expect(window.endSeconds - window.startSeconds).toBeCloseTo(100);
        expect(Math.abs(window.startSeconds - state.position)).toBeLessThan(40);
      });

      it('checks a standby again where the viewer went while it was checked', async () => {
        const standby = movie({ id: 7, size: 3_600 * RATE });
        const search = jest.fn(async (request: { standby?: boolean }) =>
          request.standby
            ? { target: standby, native: true, window: { startSeconds: 0, endSeconds: 900 } }
            : null
        );
        const { state, downloads, updates, watch, report } = await setupSupply({ search });
        await watch(90);
        state.speed = 0;
        state.buffered = 130;
        const coverage = downloads.getTimeCoverage.getMockImplementation()!;
        const held = Promise.withResolvers<void>();
        downloads.getTimeCoverage.mockImplementation(async (...args) => {
          const answer = await coverage(...args);
          await held.promise;
          return answer;
        });
        await watch(30);
        expect(updates).not.toHaveBeenCalled();
        state.position += 600;
        report();
        downloads.warmSource.mockClear();
        held.resolve();
        await jest.advanceTimersByTimeAsync(0);
        expect(updates).not.toHaveBeenCalled();
        const [target, , , fraction] = downloads.warmSource.mock.calls[0]!;
        expect(target).toEqual(standby);
        expect(fraction).toBeCloseTo(state.position / 3_600, 2);
      });

      it('goes for the backup when the standby has nothing stored', async () => {
        const search = jest.fn(async (request: { standby?: boolean }) =>
          request.standby
            ? {
                target: movie({ id: 7 }),
                native: true,
                window: { startSeconds: 0, endSeconds: 900 },
              }
            : null
        );
        const { state, covered, updates, watch } = await setupSupply({ search });
        await watch(90);
        covered.seconds = 5;
        state.speed = 0;
        state.buffered = 100;
        await watch(80);
        expect(updates.mock.calls).toEqual([[expect.objectContaining({ type: 'recreate' })]]);
      });
    });

    it('stops keeping a failed source for its viewers', async () => {
      const { downloads, sourceHealth, start } = setupMonitor();
      await start();
      const [[failOver]] = sourceHealth.onFailed.mock.calls as unknown as [
        [(sourceId: number) => void],
      ];
      failOver(1);
      expect(downloads.releaseClaims).toHaveBeenCalledWith(1, 'user:user:m:1', 'watched');
      // Another source's failure leaves this viewer's claims alone.
      failOver(3);
      expect(downloads.releaseClaims).toHaveBeenCalledTimes(1);
    });

    it('releases the backup once the primary has delivered for a while', async () => {
      const { health, downloads, start, tick } = setupMonitor();
      const session = await start();
      await tick(1_000);
      expect(downloads.warmSource).toHaveBeenCalled();

      health.lastDeliveryAt = Date.now() + 1_000;
      health.downloadSpeed = 2 * 1024 * 1024;
      for (let second = 0; second < 9; second++) await tick(1_000);
      expect(downloads.releaseClaims).not.toHaveBeenCalled();
      await tick(2_000);
      expect(downloads.releaseClaims).toHaveBeenCalledWith(
        2,
        `hedge:${session?.playbackId}`,
        'warmup'
      );
    });

    it('records a source as played once it streams for minutes without starving', async () => {
      const { playedSources, start, play } = setupMonitor();
      await start();
      // Measured from the first healthy sample: three minutes later is the 181st.
      await play(180);
      expect(playedSources.recordPlayed).not.toHaveBeenCalled();
      await play(1);
      expect(playedSources.recordPlayed).toHaveBeenCalledWith(1, Date.now());
      // Once per session.
      await play(300);
      expect(playedSources.recordPlayed).toHaveBeenCalledTimes(1);
    });

    it('starts the count over when the stream starves', async () => {
      const { health, playedSources, start, tick, play } = setupMonitor();
      await start();
      await play(150);
      health.blockedSince = Date.now();
      await tick(1_000);
      await play(150);
      expect(playedSources.recordPlayed).not.toHaveBeenCalled();
      await play(31);
      expect(playedSources.recordPlayed).toHaveBeenCalledTimes(1);
    });

    it('counts elapsed time, not deliveries, so bursty reads prove a play in three minutes', async () => {
      const { playedSources, start, tick, deliver } = setupMonitor();
      await start();
      // The player reads a burst every 5 seconds and the health loop samples every 5 seconds. The
      // stretch starts at the first sample (5s); a burst read at 186s completes three minutes.
      for (let burst = 0; burst < 37; burst++) {
        deliver();
        await tick(5_000);
      }
      expect(playedSources.recordPlayed).not.toHaveBeenCalled();
      deliver();
      await tick(5_000);
      expect(playedSources.recordPlayed).toHaveBeenCalledTimes(1);
    });

    it('never records a stream whose reader stopped pulling bytes', async () => {
      const { playedSources, start, tick, deliver } = setupMonitor();
      await start();
      // Delivered once, then the reader applies backpressure: no blocked read, no new bytes.
      deliver();
      for (let second = 0; second < 400; second++) await tick(1_000);
      expect(playedSources.recordPlayed).not.toHaveBeenCalled();
    });

    it('starts the count over when delivery stops or the stream closes', async () => {
      const { health, playedSources, start, tick, play } = setupMonitor();
      await start();
      await play(150);
      // Reader stalls: stalled samples add nothing, and past the delivery window the count resets.
      for (let second = 0; second < 31; second++) await tick(1_000);
      await play(150);
      // Stream closes for a moment.
      health.streaming = false;
      await tick(1_000);
      health.streaming = true;
      await play(180);
      expect(playedSources.recordPlayed).not.toHaveBeenCalled();
      await play(1);
      expect(playedSources.recordPlayed).toHaveBeenCalledTimes(1);
    });

    it('never records a stream that has not delivered past startup, or a local file', async () => {
      const { health, playedSources, start, tick } = setupMonitor();
      health.downloadSpeed = 2 * 1024 * 1024;
      health.peers = 50;
      health.local = true;
      await start();
      for (let second = 0; second < 200; second++) await tick(1_000);
      health.local = false;
      health.lastDeliveryAt = 0;
      for (let second = 0; second < 200; second++) await tick(1_000);
      expect(playedSources.recordPlayed).not.toHaveBeenCalled();
    });

    it('keeps playing when the played record cannot be written', async () => {
      const { playedSources, sourceHealth, start, play } = setupMonitor();
      playedSources.recordPlayed.mockRejectedValue(new Error('database is locked'));
      await start();
      await play(200);
      expect(playedSources.recordPlayed).toHaveBeenCalledTimes(1);
      expect(sourceHealth.markFailed).not.toHaveBeenCalled();
    });

    it('ignores sessions whose stream never opened once the file list is known', async () => {
      const { health, preparation, sourceHealth, start, tick } = setupMonitor();
      health.streaming = false;
      await start();
      for (let second = 0; second < 30; second++) await tick(1_000);
      expect(preparation.prepare).toHaveBeenCalledTimes(1);
      expect(sourceHealth.markFailed).not.toHaveBeenCalled();
    });
  });

  it('asks the client to recreate an optimistic session the browser cannot play', async () => {
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: {
        prepare: async () => ({ source: { id: 1 }, target: movie({ id: 1 }), state: 'cold' }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue(null),
        inspect: jest.fn().mockRejectedValue(new AudioConversionRequiredError('needs H.264')),
      } as never,
    });
    const listener = jest.fn();
    service.onDeliveryUpdate(listener);
    const session = await service.create(
      'user',
      { kind: 'movie', mediaId: 1 },
      { quality: 'auto', allowHevc: false }
    );
    await new Promise(resolve => setImmediate(resolve));
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        playbackId: session?.playbackId,
        update: { type: 'recreate', reason: 'needs H.264' },
      })
    );
  });

  it('falls back to H.264 when HEVC audio cannot be converted, granting only the usable copy', async () => {
    const hevc = { id: 1, videoCodec: VideoCodec.X265 };
    const h264 = { id: 2, videoCodec: VideoCodec.X264 };
    const grants = { create: jest.fn() };
    const preparation = {
      prepare: jest
        .fn()
        .mockResolvedValueOnce({ source: hevc, target: movie(hevc), state: 'ready' })
        .mockResolvedValueOnce({ source: h264, target: movie(h264), state: 'ready' }),
    };
    const audio = {
      knownDelivery: jest
        .fn()
        .mockRejectedValueOnce(
          new AudioConversionRequiredError('Audio conversion requires an H.264 video source.')
        )
        .mockResolvedValueOnce({ mode: 'direct' }),
    };
    const warmup = { promote: jest.fn() };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => grants } as never,
      preparation: preparation as never,
      config: { getOrThrow: () => 60000 } as never,
      warmup: warmup as never,
      audioPlaybackService: audio as never,
    });
    const result = await service.create(
      'user',
      { kind: 'movie', mediaId: 42 },
      {
        quality: 'auto',
        allowHevc: true,
      }
    );
    expect(result?.source.id).toBe(2);
    expect(preparation.prepare.mock.calls[1][1].preferences.allowHevc).toBe(false);
    expect(audio.knownDelivery).toHaveBeenNthCalledWith(2, movie(h264), expect.anything());
    expect(warmup.promote).toHaveBeenLastCalledWith(movie(h264), 'user:user:m:42');
    expect(grants.create).toHaveBeenCalledTimes(1);
    expect(grants.create).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 2 }));
  });

  describe('a picked source that cannot play here, even converted', () => {
    // Source 1 is AV1 with audio that needs converting, and stored: every start picks it.
    const setup = (
      others: Array<{ id: number; videoCodec: VideoCodec; dead?: boolean; unplayable?: boolean }>,
      busy = false
    ) => {
      const sources = [
        { id: 1, videoCodec: VideoCodec.AV1 },
        ...others.map(other => ({ broadcasters: 9, ...other })),
      ] as Array<{ id: number; dead?: boolean }>;
      const prepare = jest.fn(
        async (
          _playable: unknown,
          options: {
            sourceId?: number;
            avoidSourceIds?: number[];
            acceptSource?: (source: never) => boolean;
          }
        ) => {
          const source =
            sources.find(({ id }) => id === options.sourceId) ??
            sources.find(
              item =>
                !options.avoidSourceIds?.includes(item.id) &&
                (options.acceptSource?.(item as never) ?? true)
            ) ??
            null;
          return { source, target: source && !source.dead ? movie(source) : null, state: 'cold' };
        }
      );
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
        preparation: { prepare } as never,
        config: { getOrThrow: () => 60000 } as never,
        audioPlaybackService: {
          canConvertHevc: () => true,
          knownProbe: async () => null,
          knownDelivery: async (target: { source: { id: number } }) => {
            const { id } = target.source;
            if (id === 1 || others.some(other => other.id === id && other.unplayable))
              throw new AudioConversionRequiredError(
                'Audio conversion requires an H.264 video source.',
                busy
              );
            return null;
          },
          inspect: () => new Promise(() => undefined),
        } as never,
      });
      return (avoidSourceIds?: number[]) =>
        service.create(
          'user',
          { kind: 'movie', mediaId: 42 },
          { quality: 'auto', allowHevc: false },
          { avoidSourceIds }
        );
    };
    const dead = (id: number) => ({ id, videoCodec: VideoCodec.X264, dead: true });

    it('gets past dead links and names that need converting to one that plays', async () => {
      const create = setup([
        { id: 2, videoCodec: VideoCodec.X265 },
        ...[3, 4, 5, 6].map(dead),
        { id: 7, videoCodec: VideoCodec.X264 },
      ]);
      expect((await create())?.source.id).toBe(7);
    });

    it('plays one the server converts when nothing plays as it is', async () => {
      const create = setup([{ id: 2, videoCodec: VideoCodec.X265 }]);
      expect((await create())?.source.id).toBe(2);
    });

    it('says so when it is the only source', async () => {
      await expect(setup([])()).rejects.toMatchObject({
        status: 422,
        sources: { ids: [1], all: true },
      });
    });

    it('does not say so when it stopped looking at its limit', async () => {
      const av1 = (id: number) => ({ id, videoCodec: VideoCodec.AV1, unplayable: true });
      const create = setup([2, 3, 4, 5, 6].map(av1));
      await expect(create()).rejects.toMatchObject({
        status: 422,
        sources: { ids: [1, 2, 3, 4], all: false },
      });
      await expect(create([1, 2, 3, 4])).rejects.toMatchObject({
        sources: { ids: [5, 6], all: true },
      });
    });

    it('does not say so when the server is only too busy to convert it', async () => {
      await expect(setup([], true)()).rejects.toMatchObject({
        status: 422,
        sources: { ids: [], all: false },
      });
    });
  });

  it.each([
    ['already probed', true],
    ['probed while it plays', false],
  ])(
    'moves past a file needing conversion for a client that plays none: %s',
    async (_name, probed) => {
      const probe = (codec: string): ProbeResult => ({
        format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '100' },
        streams: [
          { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p' },
          { codec_type: 'audio', codec_name: codec },
        ],
      });
      const probes = new Map([
        [1, probe('ac3')],
        [2, probe('aac')],
      ]);
      const known = new Set(probed ? [1, 2] : []);
      const sources = [1, 2].map(id => ({ id, videoCodec: VideoCodec.X264, broadcasters: 9 }));
      type Target = { source: { id: number } };
      const delivery = ({ source }: Target, preferences: object) =>
        deliveryFromProbe(probes.get(source.id)!, preferences, false);
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
        preparation: {
          prepare: async (
            _playable: unknown,
            options: { sourceId?: number; avoidSourceIds?: number[] }
          ) => {
            const source =
              sources.find(({ id }) => id === options.sourceId) ??
              sources.find(({ id }) => !options.avoidSourceIds?.includes(id)) ??
              null;
            return { source, target: source && movie(source), state: 'cold' };
          },
        } as never,
        config: { getOrThrow: () => 60000 } as never,
        audioPlaybackService: {
          canConvertHevc: () => false,
          knownProbe: async () => null,
          knownDelivery: async (target: Target, preferences: object) =>
            known.has(target.source.id) ? delivery(target, preferences) : null,
          inspect: async (target: Target, preferences: object) => {
            known.add(target.source.id);
            return delivery(target, preferences);
          },
        } as never,
      });
      const listener = jest.fn();
      service.onDeliveryUpdate(listener);
      const create = () =>
        service.create(
          'user',
          { kind: 'movie', mediaId: 42 },
          {
            quality: 'auto',
            allowHevc: false,
            supportedAudioCodecs: ['aac'],
            supportedMseVideoCodecs: [],
          }
        );

      let session = await create();
      if (!probed) {
        expect(session?.source.id).toBe(1);
        await new Promise(resolve => setImmediate(resolve));
        expect(listener).toHaveBeenCalledWith(
          expect.objectContaining({ update: expect.objectContaining({ type: 'recreate' }) })
        );
        // The client asks again, ruling nothing out itself
        session = await create();
      }
      expect(session?.source.id).toBe(2);
    }
  );

  describe('a chosen source that cannot play here', () => {
    // Source 1 is the viewer's pick for Italian: AV1 with audio that needs converting, which
    // nothing can do. Source 2 is English only, source 3 has Italian.
    const sources = {
      1: { id: 1, videoCodec: VideoCodec.AV1, broadcasters: 50, audioLangProbed: ['en', 'it'] },
      2: { id: 2, videoCodec: VideoCodec.X264, broadcasters: 40, audioLangProbed: ['en'] },
      3: { id: 3, videoCodec: VideoCodec.X264, broadcasters: 5, audioLangProbed: ['it'] },
    } as Record<number, Record<string, unknown> & { id: number }>;
    const setup = (ids: number[]) => {
      const grants = { create: jest.fn() };
      const preparation = {
        prepare: jest.fn(
          async (
            _playable: unknown,
            options: {
              sourceId?: number;
              avoidSourceIds?: number[];
              acceptSource?: (source: never) => boolean;
            }
          ) => {
            const id =
              options.sourceId ??
              ids.find(
                candidate =>
                  !options.avoidSourceIds?.includes(candidate) &&
                  (options.acceptSource?.(sources[candidate] as never) ?? true)
              );
            const source = id === undefined ? null : sources[id];
            return { source, target: source ? movie(source) : null, state: 'ready' };
          }
        ),
      };
      const audio = {
        knownDelivery: jest.fn(async (target: { source: { id: number } }) => {
          if (target.source.id === 1)
            throw new AudioConversionRequiredError(
              'Audio conversion requires an H.264 video source.'
            );
          return { mode: 'direct', durationSeconds: 60 };
        }),
        knownProbe: jest.fn(async () => null),
      };
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => grants } as never,
        preparation: preparation as never,
        config: { getOrThrow: () => 60000 } as never,
        warmup: { promote: jest.fn() } as never,
        audioPlaybackService: audio as never,
        downloads: { releaseClaims: jest.fn(async () => undefined) } as never,
      });
      const create = () =>
        service.create(
          'user',
          { kind: 'movie', mediaId: 42 },
          { quality: 'auto', allowHevc: true, audioLanguage: 'it', audioLanguages: ['it', 'en'] },
          { sourceId: 1 }
        );
      return { create, grants };
    };

    it('plays another source with its language instead', async () => {
      const { create, grants } = setup([1, 2, 3]);
      const session = await create();
      expect(session?.source.id).toBe(3);
      expect(grants.create).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 3 }));
    });

    it('refuses it when no other source has the language', async () => {
      const { create } = setup([1, 2]);
      await expect(create()).rejects.toMatchObject({ status: 422 });
    });
  });

  it.each([true, false])(
    'allows HEVC selection for configured conversion or MSE decoding (convert=%s)',
    async convert => {
      const grants = { create: jest.fn() };
      const preparation = {
        prepare: jest.fn().mockResolvedValue({
          source: { id: 1, videoCodec: VideoCodec.X265 },
          target: movie({ id: 1, videoCodec: VideoCodec.X265 }),
          state: 'cold',
        }),
      };
      const audio = {
        canConvertHevc: () => convert,
        knownDelivery: jest.fn().mockResolvedValue({ mode: 'audio-transcode' }),
      };
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => grants } as never,
        preparation: preparation as never,
        config: { getOrThrow: () => 60000 } as never,
        audioPlaybackService: audio as never,
      });
      await service.create(
        'user',
        { kind: 'movie', mediaId: 1 },
        {
          quality: 'auto',
          allowHevc: false,
          supportedMseVideoCodecs: convert ? ['h264'] : ['hevc'],
        }
      );
      expect(preparation.prepare.mock.calls[0][1].preferences.allowHevc).toBe(true);
      expect(audio.knownDelivery.mock.calls[0][1].allowHevc).toBe(false);
    }
  );

  describe('a TV that plays remuxes', () => {
    const probe = {
      format: { duration: '600' },
      streams: [
        { codec_type: 'video', codec_name: 'hevc' },
        { codec_type: 'audio', codec_name: 'truehd', channels: 6, tags: { language: 'eng' } },
      ],
    };
    const plan = {
      videoCodec: 'hevc',
      durationSeconds: 600,
      // The TrueHD track, converted to AC-3.
      audio: [{ audioIndex: 0, copy: false, channels: 6, language: 'eng', isDefault: true }],
      subtitles: [],
    };
    const status = (state: string, readySeconds = 0) => ({
      state,
      readySeconds,
      durationSeconds: 600,
    });
    const setupTest = (remuxState: {
      existing?: object | null;
      requested?: object | null;
      /** The viewer's saved position, out of 600 s. */
      positionSeconds?: number;
      /** The TV cannot decode the file's video either: it is converted too. */
      transcodeVideo?: boolean;
      /** What media-load answers when asked for the remux directly. */
      current?: object | null;
      /** Holds the saved-position lookups until released. */
      slowProgress?: boolean;
      /** Source 2 plays as it is, when source 1 is avoided. */
      alternative?: boolean;
      /** Another admission of the viewer's is verifying source 1 for watch-once. */
      ownerInFlight?: boolean;
      /** The file has a TV version this TV plays (built or being built). */
      usable?: boolean;
      /** Source 2's file cannot be resolved; source 3 plays as it is. */
      unresolvedAlternative?: boolean;
      /** The audio the client decodes; any when absent. */
      supportedAudioCodecs?: string[];
      /** Source 1's file is not probed yet: its delivery is found in the background. */
      unprobed?: boolean;
    }) => {
      let changed: ((status: object) => void) | undefined;
      let resync: (() => void) | undefined;
      const lookups: Array<() => void> = [];
      const remux = {
        existing: jest.fn(async () =>
          remuxState.existing ? { status: remuxState.existing, plan, probe } : null
        ),
        request: jest.fn(async () =>
          remuxState.requested === null
            ? null
            : { status: remuxState.requested ?? status('queued'), plan, probe }
        ),
        onChange: jest.fn((listener: typeof changed, onResync?: () => void) => {
          changed = listener;
          resync = onResync;
          return () => undefined;
        }),
        usable: jest.fn(async () => remuxState.usable ?? false),
        status: jest.fn(async (sourceId: number) =>
          remuxState.current ? { sourceId, filePath: 'movie.mkv', ...remuxState.current } : null
        ),
      };
      const downloads = { releaseClaims: jest.fn(async () => undefined) };
      const preparation = {
        prepare: jest.fn(
          async (
            _playable: unknown,
            options: {
              avoidSourceIds?: number[];
              resolveOnly?: boolean;
            }
          ) => {
            const avoided = options.avoidSourceIds ?? [];
            if (!avoided.includes(1))
              return { source: { id: 1 }, target: movie({ id: 1 }), state: 'ready' };
            if (remuxState.unresolvedAlternative) {
              if (!avoided.includes(2))
                return { source: { id: 2, broadcasters: 5 }, target: null, state: 'ready' };
              if (!avoided.includes(3))
                return {
                  source: { id: 3, broadcasters: 5 },
                  target: movie({ id: 3 }),
                  state: 'ready',
                };
            }
            if (remuxState.alternative && !avoided.includes(2))
              return {
                source: { id: 2, broadcasters: 5 },
                target: movie({ id: 2 }),
                state: 'ready',
              };
            return { source: null, target: null, state: 'cold' };
          }
        ),
      };
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
        preparation: preparation as never,
        config: { getOrThrow: () => 60000 } as never,
        warmup: { promote: jest.fn() } as never,
        audioPlaybackService: {
          knownDelivery: jest.fn(async (target: { source: { id: number } }) =>
            remuxState.unprobed && target.source.id === 1
              ? null
              : {
                  mode: target.source.id === 1 ? 'audio-transcode' : 'direct',
                  durationSeconds: 600,
                  transcodeVideo: remuxState.transcodeVideo ?? false,
                }
          ),
          inspect: jest.fn(async () => ({
            mode: 'audio-transcode',
            durationSeconds: 600,
            transcodeVideo: remuxState.transcodeVideo ?? false,
          })),
        } as never,
        remux: remux as never,
        downloads: downloads as never,
        watchOnce: {
          ownerInFlight: jest.fn(
            (sourceId: number) => sourceId === 1 && (remuxState.ownerInFlight ?? false)
          ),
        } as never,
        progress: {
          findByKey: jest.fn(async () => {
            if (remuxState.slowProgress) await new Promise<void>(resolve => lookups.push(resolve));
            return remuxState.positionSeconds
              ? {
                  state: 'in_progress',
                  positionSeconds: remuxState.positionSeconds,
                  durationSeconds: 600,
                }
              : null;
          }),
        } as never,
      });
      const listener = jest.fn();
      service.onDeliveryUpdate(listener);
      const create = () =>
        service.create(
          'user',
          { kind: 'movie', mediaId: 7 },
          {
            quality: 'auto',
            allowHevc: true,
            avoidAudioConversion: true,
            playsRemux: true,
            ...(remuxState.supportedAudioCodecs
              ? { supportedAudioCodecs: remuxState.supportedAudioCodecs }
              : {}),
          },
          { sessionId: 'session' }
        );
      /** media-load reports a remux of `sourceId`'s movie.mkv. */
      const report = (sourceId: number, state: string, readySeconds = 0) =>
        changed?.({ sourceId, filePath: 'movie.mkv', ...status(state, readySeconds) });
      const releaseLookups = () => lookups.splice(0).forEach(release => release());
      return {
        create,
        remux,
        downloads,
        preparation,
        listener,
        report,
        resync: () => resync?.(),
        releaseLookups,
      };
    };

    it('plays a finished remux natively instead of converting or switching sources', async () => {
      const { create, remux, preparation } = setupTest({ existing: status('complete', 600) });
      const session = await create();
      expect(session?.delivery?.mode).toBe('remux');
      expect(session?.streamUrl).toMatch(/\/remux\/index\.m3u8$/);
      expect(remux.request).not.toHaveBeenCalled();
      // No other source was looked for.
      expect(preparation.prepare).toHaveBeenCalledTimes(1);
    });

    it('plays a remux being built once it is ahead of the viewer', async () => {
      const { create, remux } = setupTest({ requested: status('running', 120) });
      const session = await create();
      expect(remux.request).toHaveBeenCalledWith(movie({ id: 1 }), 'watching');
      expect(session?.delivery?.mode).toBe('remux');
    });

    const recreated = (playbackId?: string) =>
      expect.objectContaining({
        playbackId,
        update: { type: 'recreate', reason: 'A TV version of this file is ready.' },
      });
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));

    it('converts while the remux is built, and recreates the session once it is ready', async () => {
      const { create, listener, report } = setupTest({});
      const session = await create();
      expect(session?.streamUrl).toMatch(/\/audio$/);
      report(2, 'complete', 600);
      await settle();
      expect(listener).not.toHaveBeenCalled();
      report(1, 'complete', 600);
      await settle();
      expect(listener).toHaveBeenCalledWith(recreated(session?.playbackId));
      report(1, 'complete', 600);
      await settle();
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('recreates a session probed in the background once its remux is ready', async () => {
      // The remux finished before the probe ended: its event reached no waiting session.
      const { create, listener } = setupTest({ unprobed: true, current: status('complete', 600) });
      const session = await create();
      expect(session?.deliveryPending).toBe(true);
      await settle();
      await settle();
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ update: expect.objectContaining({ type: 'delivery' }) })
      );
      expect(listener).toHaveBeenLastCalledWith(recreated(session?.playbackId));
    });

    it('recreates the session once the remux being built is a minute past the viewer', async () => {
      const { create, listener, report } = setupTest({ positionSeconds: 300 });
      const session = await create();
      expect(session?.delivery?.mode).toBe('audio-transcode');
      report(1, 'running', 330);
      await settle();
      expect(listener).not.toHaveBeenCalled();
      report(1, 'running', 360);
      await settle();
      expect(listener).toHaveBeenCalledWith(recreated(session?.playbackId));
      report(1, 'complete', 600);
      await settle();
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('keeps converting the video for a TV that cannot decode it, remux or not', async () => {
      const { create, remux } = setupTest({
        existing: status('complete', 600),
        transcodeVideo: true,
      });
      const session = await create();
      expect(session?.delivery?.mode).toBe('audio-transcode');
      expect(remux.existing).not.toHaveBeenCalled();
      expect(remux.request).not.toHaveBeenCalled();
    });

    it('checks the remux a session waits for after missing its events', async () => {
      const { create, listener, resync } = setupTest({ current: status('complete', 600) });
      const session = await create();
      expect(session?.delivery?.mode).toBe('audio-transcode');
      resync();
      await settle();
      await settle();
      expect(listener).toHaveBeenCalledWith(recreated(session?.playbackId));
    });

    it('checks a completion heard while the previous progress was being checked', async () => {
      const { create, listener, report, releaseLookups } = setupTest({
        positionSeconds: 300,
        slowProgress: true,
      });
      const pending = create();
      await settle();
      releaseLookups();
      const session = await pending;
      report(1, 'running', 330);
      await settle();
      report(1, 'complete', 600);
      releaseLookups();
      await settle();
      await settle();
      expect(listener).toHaveBeenCalledWith(recreated(session?.playbackId));
    });

    it('moves to a release that plays as it is when the file has no TV version', async () => {
      const { create, downloads } = setupTest({ alternative: true });
      const session = await create();
      expect(session?.source.id).toBe(2);
      expect(session?.delivery?.mode).toBe('direct');
      // The release that needed conversion is no longer kept for this viewer.
      expect(downloads.releaseClaims).toHaveBeenCalledWith(1, expect.any(String), 'watched');
      expect(downloads.releaseClaims).not.toHaveBeenCalledWith(2, expect.anything(), 'watched');
    });

    it('keeps the release it leaves while another admission of the viewer is verifying it', async () => {
      const { create, downloads } = setupTest({ alternative: true, ownerInFlight: true });
      const session = await create();
      expect(session?.source.id).toBe(2);
      // That admission's claim is the same one: it goes once that admission settles.
      expect(downloads.releaseClaims).not.toHaveBeenCalledWith(1, expect.anything(), 'watched');
    });

    it('waits for the old watched claim to release before warming a replacement in a one-source cache', async () => {
      const { create, downloads, preparation } = setupTest({ alternative: true });
      let oldSourcePinned = true;
      downloads.releaseClaims.mockImplementationOnce(async () => {
        await settle();
        oldSourcePinned = false;
      });
      const prepare = preparation.prepare.getMockImplementation()!;
      preparation.prepare.mockImplementation(async (playable, options) => {
        const result = await prepare(playable, options);
        if (result.source?.id === 2 && !options.resolveOnly && oldSourcePinned)
          return { ...result, state: 'cold' };
        return result;
      });

      const session = await create();
      expect(session?.source.id).toBe(2);
      expect(session?.preparation.state).toBe('warm');
    });

    it('keeps a release whose TV version is being built, converting until it is ahead', async () => {
      const { create, remux, report, listener } = setupTest({
        alternative: true,
        usable: true,
        requested: status('running', 30),
        positionSeconds: 300,
      });
      const session = await create();
      expect(session?.source.id).toBe(1);
      expect(session?.delivery?.mode).toBe('audio-transcode');
      expect(remux.request).toHaveBeenCalledWith(movie({ id: 1 }), 'watching');
      report(1, 'running', 360);
      await settle();
      await settle();
      expect(listener).toHaveBeenCalledWith(recreated(session?.playbackId));
    });

    it('keeps converting for a client that cannot decode the remux audio', async () => {
      const { create, report, listener } = setupTest({
        existing: status('complete', 600),
        requested: status('complete', 600),
        supportedAudioCodecs: ['aac'],
      });
      const session = await create();
      expect(session?.delivery?.mode).toBe('audio-transcode');
      report(1, 'complete', 600);
      await settle();
      expect(listener).not.toHaveBeenCalled();
    });

    it('checks the remux again once the session is registered', async () => {
      // Queued when asked for, finished by the time the session exists: no event follows.
      const { create, listener } = setupTest({
        requested: status('queued'),
        current: status('complete', 600),
      });
      const session = await create();
      expect(session?.delivery?.mode).toBe('audio-transcode');
      await settle();
      await settle();
      expect(listener).toHaveBeenCalledWith(recreated(session?.playbackId));
    });

    it('looks past a release whose file cannot be resolved', async () => {
      const { create } = setupTest({ unresolvedAlternative: true });
      const session = await create();
      expect(session?.source.id).toBe(3);
      expect(session?.delivery?.mode).toBe('direct');
    });

    it('converts as before when no remux can be built', async () => {
      const { create, listener, report } = setupTest({ requested: null });
      const session = await create();
      expect(session?.delivery?.mode).toBe('audio-transcode');
      report(1, 'complete', 600);
      await settle();
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('video that needs converting', () => {
    type Delivery = 'refused' | { mode: string; transcodeVideo?: boolean } | null;
    /** Sources 1..n ranked in order; preparation picks the first one not avoided. */
    const setupTest = (
      deliveries: Record<number, Delivery>,
      sources: Record<number, Record<string, unknown>> = {},
      mode: 'always' | 'auto' = 'auto'
    ) => {
      const ids = Object.keys(deliveries).map(Number);
      const preparation = {
        prepare: jest.fn(async (_playable: unknown, options: { avoidSourceIds?: number[] }) => {
          const id = ids.find(candidate => !options.avoidSourceIds?.includes(candidate));
          return id === undefined
            ? { source: null, target: null, state: 'cold' }
            : {
                source: { id, broadcasters: 5, ...sources[id] },
                target: movie({ id }),
                state: 'ready',
              };
        }),
      };
      const audio = {
        canConvertHevc: () => true,
        videoConversionMode: () => mode,
        knownDelivery: jest.fn(async (target: { source: { id: number } }) => {
          const delivery = deliveries[target.source.id];
          if (delivery === 'refused')
            throw new AudioConversionRequiredError('The server has no CPU to spare');
          return delivery ? { durationSeconds: 60, ...delivery } : null;
        }),
        inspect: jest.fn(),
      };
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
        preparation: preparation as never,
        config: { getOrThrow: () => 60000 } as never,
        warmup: { promote: jest.fn() } as never,
        audioPlaybackService: audio as never,
        downloads: { releaseClaims: jest.fn(async () => undefined) } as never,
      });
      const create = (sourceId?: number) =>
        service.create(
          'user',
          { kind: 'movie', mediaId: 7 },
          { quality: 'auto', allowHevc: false },
          { sessionId: 'session', ...(sourceId ? { sourceId } : {}) }
        );
      return { create };
    };
    const converted = { mode: 'audio-transcode', transcodeVideo: true };

    it('plays another source instead, one that needs converting only its audio included', async () => {
      const { create } = setupTest({ 1: converted, 2: { mode: 'audio-transcode' } });
      expect((await create())?.source.id).toBe(2);
    });

    it('converts when no other source can stand in: dead, lower quality or named 10-bit', async () => {
      const { create } = setupTest(
        { 1: converted, 2: null, 3: null, 4: null },
        {
          1: { quality: 'FHD' },
          2: { broadcasters: 0 },
          3: { quality: 'SD' },
          4: { videoCodec: 'X264_10BIT' },
        }
      );
      const session = await create();
      expect(session?.source.id).toBe(1);
      expect(session?.delivery?.transcodeVideo).toBe(true);
    });

    it('converts the source the viewer chose, and always when conversion is set to always', async () => {
      expect((await setupTest({ 1: converted, 2: { mode: 'direct' } }).create(1))?.source.id).toBe(
        1
      );
      const always = setupTest({ 1: converted, 2: { mode: 'direct' } }, {}, 'always');
      expect((await always.create())?.source.id).toBe(1);
    });

    it('plays another source when the CPU has no room to convert', async () => {
      const { create } = setupTest({ 1: 'refused', 2: { mode: 'direct' } });
      const session = await create();
      expect(session?.source.id).toBe(2);
      expect(session?.delivery?.mode).toBe('direct');
    });

    it('fails clearly when the CPU has no room and nothing else plays', async () => {
      const { create } = setupTest({ 1: 'refused', 2: 'refused' });
      await expect(create()).rejects.toThrow('no CPU to spare');
      await expect(setupTest({ 1: 'refused', 2: { mode: 'direct' } }).create(1)).rejects.toThrow(
        'no CPU to spare'
      );
    });
  });

  it('gives a session playing unprobed its delivery once a background retry probes the file', async () => {
    let probed: ((target: unknown) => void) | undefined;
    const audio = {
      onProbed: (listener: (target: unknown) => void) => (probed = listener),
      knownDelivery: jest.fn(async () => null),
      inspect: jest
        .fn()
        .mockRejectedValueOnce(new AudioPlaybackError('timed out', 422))
        .mockResolvedValueOnce({ mode: 'direct', durationSeconds: 60 }),
    };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: {
        prepare: jest.fn(async () => ({
          source: { id: 1 },
          target: movie({ id: 1 }),
          state: 'ready',
        })),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      warmup: { promote: jest.fn() } as never,
      audioPlaybackService: audio as never,
    });
    const listener = jest.fn();
    service.onDeliveryUpdate(listener);
    await service.create(
      'user',
      { kind: 'movie', mediaId: 7 },
      { quality: 'auto', allowHevc: true }
    );
    await new Promise(resolve => setImmediate(resolve));
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ update: { type: 'unprobed' } })
    );
    probed?.(movie({ id: 1 }));
    await new Promise(resolve => setImmediate(resolve));
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ update: expect.objectContaining({ type: 'delivery' }) })
    );
    // Only once: the session has its delivery now.
    probed?.(movie({ id: 1 }));
    await new Promise(resolve => setImmediate(resolve));
    expect(audio.inspect).toHaveBeenCalledTimes(2);
  });

  describe('a TV that avoids converted audio', () => {
    /** Sources 1..n ranked in order; preparation picks the first one not avoided. */
    const setupTest = (deliveries: Record<number, { mode: string } | null>) => {
      const grants = { create: jest.fn() };
      const ids = Object.keys(deliveries).map(Number);
      const preparation = {
        prepare: jest.fn(async (_playable: unknown, options: { avoidSourceIds?: number[] }) => {
          const id = ids.find(candidate => !options.avoidSourceIds?.includes(candidate));
          return id === undefined
            ? { source: null, target: null, state: 'cold' }
            : {
                // The first is named 1080p; the rest give no quality.
                source: { id, broadcasters: 5, ...(id === 1 ? { quality: Quality.FHD } : {}) },
                target: movie({ id }),
                state: 'ready',
              };
        }),
      };
      const downloads = { releaseClaims: jest.fn(async () => undefined) };
      const audio = {
        knownDelivery: jest.fn(async (target: { source: { id: number } }) =>
          deliveries[target.source.id]
            ? { durationSeconds: 60, ...deliveries[target.source.id] }
            : null
        ),
        inspect: jest.fn(async (target: { source: { id: number } }) => ({
          durationSeconds: 60,
          ...(deliveries[target.source.id] ?? { mode: 'audio-transcode' }),
        })),
      };
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => grants } as never,
        preparation: preparation as never,
        config: { getOrThrow: () => 60000 } as never,
        warmup: { promote: jest.fn() } as never,
        audioPlaybackService: audio as never,
        downloads: downloads as never,
      });
      const create = (preferences: { quality?: string } = {}, avoidSourceIds?: number[]) =>
        service.create(
          'user',
          { kind: 'movie', mediaId: 7 },
          {
            quality: 'auto',
            allowHevc: true,
            avoidAudioConversion: true,
            ...(preferences as object),
          },
          { sessionId: 'session', ...(avoidSourceIds ? { avoidSourceIds } : {}) }
        );
      return { service, create, grants, audio, deliveries, downloads, preparation };
    };

    it('plays the next source that needs no conversion', async () => {
      const { create, grants } = setupTest({
        1: { mode: 'audio-transcode' },
        2: { mode: 'direct' },
      });
      const session = await create();
      expect(session?.source.id).toBe(2);
      expect(session?.delivery?.mode).toBe('direct');
      expect(grants.create).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 2 }));
    });

    it('starts converted when the search takes over two seconds, and moves once it finds one behind', async () => {
      jest.useFakeTimers();
      try {
        const { service, create, preparation } = setupTest({
          1: { mode: 'audio-transcode' },
          2: { mode: 'direct' },
        });
        const listener = jest.fn();
        service.onDeliveryUpdate(listener);
        const lookup = preparation.prepare.getMockImplementation()!;
        let lookups = 0;
        // The first pick answers; the stand-in lookup before playback never does.
        preparation.prepare.mockImplementation((playable, options) =>
          ++lookups === 2 ? new Promise<never>(() => undefined) : lookup(playable, options)
        );

        let session: Awaited<ReturnType<typeof create>> | undefined;
        void create().then(created => (session = created));
        await jest.advanceTimersByTimeAsync(1_900);
        expect(session).toBeUndefined();
        await jest.advanceTimersByTimeAsync(200);
        for (let turn = 0; turn < 10; turn++) await jest.advanceTimersByTimeAsync(0);

        expect(session?.source.id).toBe(1);
        expect(session?.delivery?.mode).toBe('audio-transcode');
        expect(listener.mock.calls.map(([event]) => [event.playbackId, event.update.type])).toEqual(
          [[session?.playbackId, 'recreate']]
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('searches behind playback once per title, so an unfinished search cannot loop', async () => {
      const { service, create, preparation } = setupTest({
        1: { mode: 'audio-transcode' },
        2: { mode: 'direct' },
      });
      const listener = jest.fn();
      service.onDeliveryUpdate(listener);
      const lookup = preparation.prepare.getMockImplementation()!;
      const settle = () => new Promise(resolve => setTimeout(resolve, 5));
      // The search before playback fails each time; the one behind it works.
      const startUnfinished = async (...how: Parameters<typeof create>) => {
        let lookups = 0;
        preparation.prepare.mockImplementation(async (playable, options) => {
          if (++lookups === 2) throw new Error('lookup failed');
          return lookup(playable, options);
        });
        const session = await create(...how);
        await settle();
        return session;
      };

      expect((await startUnfinished())?.source.id).toBe(1);
      preparation.prepare.mockClear();
      preparation.prepare.mockImplementation(lookup);
      // The session the viewer is moved to plays what was found, without searching for it again
      expect((await create())?.source.id).toBe(2);
      expect(preparation.prepare).toHaveBeenCalledTimes(2);
      // Another client may not play it
      expect((await startUnfinished({ quality: '4K' }))?.source.id).toBe(1);
      // Nor does it come back once it failed the viewer
      expect((await startUnfinished({}, [2]))?.source.id).toBe(1);
      expect(
        listener.mock.calls.filter(([event]) => event.update.type === 'recreate')
      ).toHaveLength(1);
    });

    it('plays a prefetched source as settled ahead, without searching again', async () => {
      const { service, create, preparation } = setupTest({
        1: { mode: 'audio-transcode' },
        2: { mode: 'direct' },
      });
      // As the stream the prefetch followed stored them, in another order.
      service.notePrefetched('user', 'm:7', 1, undefined, {
        decodesHevc: true,
        avoidAudioConversion: true,
        allowHevc: true,
        quality: 'auto',
      });
      const session = await create();
      expect(session?.source.id).toBe(1);
      expect(session?.delivery?.mode).toBe('audio-transcode');
      expect(preparation.prepare).toHaveBeenCalledTimes(1);
    });

    it('looks again for a prefetched source settled for a client that plays something else', async () => {
      const { service, create, grants } = setupTest({
        1: { mode: 'audio-transcode' },
        2: { mode: 'direct' },
      });
      // Settled for a client that converts no audio: this one avoids converting it.
      service.notePrefetched('user', 'm:7', 1, undefined, {
        quality: 'auto',
        allowHevc: true,
        decodesHevc: true,
      });
      expect((await create())?.source.id).toBe(2);
      // The download is still where the session looks first.
      expect(grants.create).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 2 }));
    });

    it('still looks for a stand-in for a prefetched source it was not settled for', async () => {
      const { service, create } = setupTest({
        1: { mode: 'audio-transcode' },
        2: { mode: 'direct' },
      });
      service.notePrefetched('user', 'm:7', 1);
      expect((await create())?.source.id).toBe(2);
    });

    it('finds the stand-in ahead for a file prepared ahead, and none for one that plays as it is', async () => {
      const { service } = setupTest({
        1: { mode: 'audio-transcode' },
        2: { mode: 'direct' },
      });
      const preferences = { quality: 'auto' as const, allowHevc: true, avoidAudioConversion: true };
      const playable = { kind: 'movie' as const, mediaId: 7 };
      await expect(
        service.conversionFreeAhead(playable, movie({ id: 1 }) as never, preferences)
      ).resolves.toEqual(expect.objectContaining({ sourceId: 2 }));
      await expect(
        service.conversionFreeAhead(playable, movie({ id: 2 }) as never, preferences)
      ).resolves.toBeNull();
    });

    it('tells a stand-in search ahead that could not finish from one that found none', async () => {
      const { service, preparation } = setupTest({ 1: { mode: 'audio-transcode' } });
      const preferences = { quality: 'auto' as const, allowHevc: true, avoidAudioConversion: true };
      const playable = { kind: 'movie' as const, mediaId: 7 };
      // Every other source looked at: none plays as it is.
      await expect(
        service.conversionFreeAhead(playable, movie({ id: 1 }) as never, preferences)
      ).resolves.toBeNull();
      preparation.prepare.mockRejectedValueOnce(new Error('lookup failed'));
      await expect(
        service.conversionFreeAhead(playable, movie({ id: 1 }) as never, preferences)
      ).resolves.toEqual({ incomplete: true });
    });

    it('looks again for a prefetched source settled for languages in another order', async () => {
      const { service, preparation } = setupTest({
        1: { mode: 'audio-transcode' },
        2: { mode: 'direct' },
      });
      const preferences = {
        quality: 'auto' as const,
        allowHevc: true,
        decodesHevc: true,
        avoidAudioConversion: true,
      };
      service.notePrefetched('user', 'm:7', 1, undefined, {
        ...preferences,
        audioLanguages: ['en', 'it'],
      });
      const session = await service.create(
        'user',
        { kind: 'movie', mediaId: 7 },
        { ...preferences, audioLanguages: ['it', 'en'] },
        { sessionId: 'session' }
      );
      // The first language ranks the sources: settled for English first, it is checked again.
      expect(session?.source.id).toBe(2);
      expect(preparation.prepare.mock.calls.length).toBeGreaterThan(1);
    });

    it('skips other sources known to need conversion, and tries an unprobed one directly', async () => {
      const { create } = setupTest({
        1: { mode: 'audio-transcode' },
        2: { mode: 'audio-transcode' },
        3: null,
      });
      const session = await create();
      expect(session?.source.id).toBe(3);
      expect(session?.deliveryPending).toBe(true);
    });

    it('probes an unprobed stand-in first, and converts rather than play it two steps lower', async () => {
      const { create, audio } = setupTest({ 1: { mode: 'audio-transcode' }, 2: null });
      // Both are named 1080p: the converted file is 1440×1080, the other a DVD upscale.
      const sizes: Record<number, { width: number; height: number }> = {
        1: { width: 1440, height: 1080 },
        2: { width: 760, height: 576 },
      };
      const probeOf = (target: { source: { id: number } }) => ({
        streams: [{ codec_type: 'video', ...sizes[target.source.id] }],
      });
      const probeFile = jest.fn(async (target: { source: { id: number } }) => probeOf(target));
      Object.assign(audio, {
        knownProbe: jest.fn(async (target: { source: { id: number } }) =>
          target.source.id === 1 ? probeOf(target) : null
        ),
        probeFile,
      });
      const session = await create();
      expect(probeFile).toHaveBeenCalledWith(
        expect.objectContaining({ source: expect.objectContaining({ id: 2 }) }),
        expect.any(AbortSignal)
      );
      expect(session?.source.id).toBe(1);
      expect(session?.streamUrl).toContain('/audio');

      // A 720p stand-in is one step lower: it plays instead.
      sizes[2] = { width: 1280, height: 720 };
      expect((await create())?.source.id).toBe(2);
    });

    it('leaves out, before resolving them, sources whose name is two quality steps lower', async () => {
      const { create, preparation } = setupTest({
        1: { mode: 'audio-transcode' },
        2: { mode: 'direct' },
      });
      await create();
      const calls = preparation.prepare.mock.calls as unknown as [
        unknown,
        { resolveOnly?: boolean; acceptSource: (source: unknown) => boolean; signal: AbortSignal },
      ][];
      const lookup = calls.find(([, options]) => options.resolveOnly)![1];
      expect(lookup.acceptSource({ quality: Quality.SD, languages: null })).toBe(false);
      expect(lookup.acceptSource({ quality: Quality.HD, languages: null })).toBe(true);
      expect(lookup.signal).toBeInstanceOf(AbortSignal);
    });

    it('converts when every other source needs conversion too', async () => {
      const { create } = setupTest({
        1: { mode: 'audio-transcode' },
        2: { mode: 'audio-transcode' },
      });
      const session = await create();
      expect(session?.source.id).toBe(1);
      expect(session?.streamUrl).toContain('/audio');
    });

    it('asks to recreate a session whose probe finds converted audio while another source may play', async () => {
      const { service, create } = setupTest({ 1: null, 2: null });
      const listener = jest.fn();
      service.onDeliveryUpdate(listener);
      await create();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          update: { type: 'recreate', reason: 'The source needs audio conversion.' },
        })
      );
    });

    it('lets the replacement reclaim the source a recreated session was told to leave', async () => {
      const { service, create, deliveries, downloads } = setupTest({ 1: null, 2: null });
      const listener = jest.fn();
      service.onDeliveryUpdate(listener);
      await create();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ update: expect.objectContaining({ type: 'recreate' }) })
      );
      // The probe is stored now: the replacement finds source 1 needs conversion.
      deliveries[1] = { mode: 'audio-transcode' };
      const replacement = await create();
      expect(replacement?.source.id).toBe(2);
      expect(downloads.releaseClaims).toHaveBeenCalledWith(1, expect.any(String), 'watched');
    });
  });

  it('preserves a known conversion failure without issuing a grant', async () => {
    const grants = { create: jest.fn() };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => grants } as never,
      preparation: {
        prepare: async () => ({ source: { id: 1 }, target: movie({ id: 1 }), state: 'cold' }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        knownDelivery: jest
          .fn()
          .mockRejectedValue(new AudioConversionRequiredError('unsupported video')),
      } as never,
    });
    await expect(
      service.create('user', { kind: 'movie', mediaId: 1 }, { quality: 'auto', allowHevc: false })
    ).rejects.toThrow('unsupported video');
    expect(grants.create).not.toHaveBeenCalled();
  });

  it('discovers a next episode without starting its download', async () => {
    const source = {
      id: 31,
      quality: null,
      size: 1_000,
      videoCodec: null,
      broadcasters: null,
      watchers: null,
    };
    const grants = { create: jest.fn() };
    const preparation = {
      prepare: jest.fn().mockResolvedValue({
        source,
        target: { source, filePath: 'Show.S01E02.mkv', matchKind: 'single' },
        state: 'metadata',
      }),
    };
    const warmup = { promote: jest.fn() };
    const audio = { inspect: jest.fn() };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => grants } as never,
      preparation: preparation as never,
      config: { getOrThrow: () => 60_000 } as never,
      warmup: warmup as never,
      audioPlaybackService: audio as never,
    });
    const playable = {
      kind: 'episode' as const,
      showMediaId: 42,
      seasonNumber: 1,
      episodeNumber: 2,
    };

    const result = await service.create(
      'user',
      playable,
      { quality: 'auto', allowHevc: false },
      { deferDownload: true }
    );

    expect(preparation.prepare).toHaveBeenCalledWith(
      playable,
      expect.objectContaining({ through: 'sources' })
    );
    expect(warmup.promote).not.toHaveBeenCalled();
    expect(audio.inspect).not.toHaveBeenCalled();
    expect(grants.create).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: source.id, playableKey: 'e:42:1:2' })
    );
    expect(result).toMatchObject({ source: { id: source.id }, episodeMatchKind: 'single' });
  });

  it('creates a grant for a valid magnet-only source after preparation', async () => {
    const source = {
      id: 208,
      file: undefined,
      quality: null,
      size: 1_000,
      videoCodec: null,
      broadcasters: 1,
      watchers: 2,
    };
    const grants = { create: jest.fn(), findActiveByHash: jest.fn() };
    const preparation = {
      prepare: jest.fn().mockResolvedValue({
        playable: { kind: 'movie', mediaId: 42 },
        source,
        target: movie(source),
        state: 'warming',
      }),
    };
    const warmup = { promote: jest.fn().mockResolvedValue(true) };
    const storageService = { getStorageState: jest.fn().mockResolvedValue(null) };
    const database = {
      getPlaybackGrantRepository: jest.fn().mockReturnValue(grants),
    } as unknown as Database;
    const config = { getOrThrow: jest.fn().mockReturnValue(60_000) };
    const service = new PlaybackSessionService({
      db: database,
      preparation: preparation as never,
      config: config as never,
      warmup: warmup as never,
      storage: storageService as never,
    });

    const session = await service.create(
      'user-1',
      { kind: 'movie', mediaId: 42 },
      { quality: 'auto', allowHevc: true }
    );

    expect(session).toMatchObject({ source: { id: 208 }, preparation: { state: 'warming' } });
    expect(warmup.promote).toHaveBeenCalledWith(movie(source), 'user:user-1:m:42');
    expect(grants.create).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: 208, playableKey: 'm:42' })
    );
  });

  it('grants a movie whose file is not resolved yet without inspecting it', async () => {
    const grants = { create: jest.fn() };
    const audio = { inspect: jest.fn() };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => grants } as never,
      preparation: {
        prepare: async () => ({ source: { id: 3, broadcasters: 5 }, target: null, state: 'cold' }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: audio as never,
    });

    const session = await service.create(
      'user',
      { kind: 'movie', mediaId: 1 },
      { quality: 'auto', allowHevc: false }
    );

    expect(audio.inspect).not.toHaveBeenCalled();
    expect(session?.delivery).toBeUndefined();
    expect(grants.create).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 3 }));
  });

  describe('watch-once gate', () => {
    const playable = { kind: 'movie' as const, mediaId: 1 };
    const preferences = { quality: 'auto' as const, allowHevc: false };
    const setup = (watchOnce: boolean, prepare: jest.Mock, avScanActive = false) => {
      const grants = { create: jest.fn() };
      const users = {
        findById: jest.fn().mockResolvedValue({ watchOnce }),
        findPlaybackAccess: jest.fn().mockResolvedValue({ status: 'active', watchOnce }),
      };
      const verify = jest.fn(async (_target: { source: { id: number } }) => undefined);
      const claim = jest.fn(async () => undefined);
      const checkSize = jest.fn(async (_target: { source: { id: number } }) => undefined);
      const release = jest.fn(async (_sourceId: number) => ({ status: 'removed' }));
      const releaseClaim = jest.fn(async () => undefined);
      const claimSettled = jest.fn();
      const hasSiblingVideoFiles = jest.fn(async (_sourceId: number) => false);
      const audio = { knownDelivery: jest.fn().mockResolvedValue({ mode: 'direct' }) };
      const service = new PlaybackSessionService({
        db: { getPlaybackGrantRepository: () => grants } as never,
        preparation: { prepare } as never,
        config: { getOrThrow: () => 60_000 } as never,
        audioPlaybackService: audio as never,
        users: users as never,
        watchOnce: {
          claim,
          checkSize,
          verify,
          release,
          releaseClaim,
          claimSettled,
          hasSiblingVideoFiles,
          avScanActive,
        } as never,
      });
      return {
        service,
        grants,
        users,
        claim,
        checkSize,
        verify,
        release,
        releaseClaim,
        claimSettled,
        hasSiblingVideoFiles,
        audio,
      };
    };

    it('waits for verification and grants the target match kind', async () => {
      const target = { source: { id: 1 }, filePath: 'Show.mkv', matchKind: 'combined' as const };
      const prepare = jest.fn(async () => ({ source: { id: 1 }, target, state: 'ready' }));
      const { service, grants, users, claim, verify, release } = setup(true, prepare);
      verify.mockImplementation(async () => {
        expect(claim).toHaveBeenCalledWith(target, 'user:user:m:1');
        expect(users.findPlaybackAccess).toHaveBeenCalledWith('user');
        expect(grants.create).not.toHaveBeenCalled();
      });

      const session = await service.create('user', playable, preferences);

      expect(session).not.toBeNull();
      expect(claim).toHaveBeenCalledTimes(1);
      expect(verify).toHaveBeenCalledWith(target);
      expect(grants.create).toHaveBeenCalledWith(
        expect.objectContaining({ watchOnce: true, matchKind: 'combined' })
      );
      expect(release).not.toHaveBeenCalled();
    });

    it('ends the claim window once the verified source has a grant', async () => {
      const target = { source: { id: 1 }, filePath: 'Show.mkv', matchKind: 'combined' as const };
      const prepare = jest.fn(async () => ({ source: { id: 1 }, target, state: 'ready' }));
      const { service, claimSettled } = setup(true, prepare);

      await service.create('user', playable, preferences);

      expect(claimSettled).toHaveBeenCalledWith(target, 'user:user:m:1');
    });

    it('ends the claim window for a rejected source so the sweep can reclaim it later', async () => {
      const rejected = movie({ id: 1 });
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: { id: 1 }, target: rejected, state: 'ready' })
        .mockResolvedValueOnce({ source: { id: 2 }, target: movie({ id: 2 }), state: 'ready' });
      const { service, verify, claimSettled } = setup(true, prepare);
      verify.mockImplementation(async (target: { source: { id: number } }) => {
        if (target.source.id === 1) throw new WatchOnceRejectedError('not a video');
      });

      await service.create('user', playable, preferences);

      expect(claimSettled).toHaveBeenCalledWith(rejected, 'user:user:m:1');
    });

    it('keeps a rejected season pack, dropping only this claim', async () => {
      const rejected = movie({ id: 1 });
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: { id: 1 }, target: rejected, state: 'ready' })
        .mockResolvedValueOnce({ source: { id: 2 }, target: movie({ id: 2 }), state: 'ready' });
      const { service, verify, release, releaseClaim, hasSiblingVideoFiles } = setup(true, prepare);
      hasSiblingVideoFiles.mockResolvedValueOnce(true);
      verify.mockImplementation(async (target: { source: { id: number } }) => {
        if (target.source.id === 1) throw new WatchOnceRejectedError('not a video');
      });

      const session = await service.create('user', playable, preferences);

      expect(hasSiblingVideoFiles).toHaveBeenCalledWith(1);
      expect(release).not.toHaveBeenCalled();
      expect(releaseClaim).toHaveBeenCalledWith(rejected, 'user:user:m:1', expect.any(Function));
      expect(session?.source.id).toBe(2);
    });

    it('drops the claim of an admitted source whose grant could not be created', async () => {
      const target = movie({ id: 1 });
      const prepare = jest.fn(async () => ({ source: { id: 1 }, target, state: 'ready' }));
      const { service, grants, releaseClaim, claimSettled } = setup(true, prepare);
      grants.create.mockRejectedValueOnce(new Error('database is locked'));

      await expect(service.create('user', playable, preferences)).rejects.toThrow(
        'database is locked'
      );
      expect(releaseClaim).toHaveBeenCalledWith(target, 'user:user:m:1', expect.any(Function));
      expect(claimSettled).not.toHaveBeenCalled();
    });

    it('skips an oversized source without deleting storage another profile keeps', async () => {
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: { id: 1 }, target: movie({ id: 1 }), state: 'ready' })
        .mockResolvedValueOnce({ source: { id: 2 }, target: movie({ id: 2 }), state: 'ready' });
      const { service, grants, checkSize, verify, release, releaseClaim } = setup(true, prepare);
      checkSize.mockImplementation(async (target: { source: { id: number } }) => {
        if (target.source.id === 1) throw new WatchOnceSizeRejectedError('too large');
      });

      const session = await service.create('user', playable, preferences);

      expect(release).not.toHaveBeenCalled();
      // Rejected before claiming: no claim of its own to drop, and another admission's stays.
      expect(releaseClaim).not.toHaveBeenCalled();
      expect(verify).toHaveBeenCalledTimes(1);
      expect(verify).toHaveBeenCalledWith(movie({ id: 2 }));
      expect(session?.source.id).toBe(2);
      expect(grants.create).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: 2, watchOnce: true })
      );
    });

    it('drops the claim when the post-claim re-check rejects an oversized file', async () => {
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: { id: 1 }, target: movie({ id: 1 }), state: 'ready' })
        .mockResolvedValueOnce({ source: { id: 2 }, target: movie({ id: 2 }), state: 'ready' });
      const { service, verify, claim, release, releaseClaim } = setup(true, prepare);
      verify.mockImplementation(async (target: { source: { id: number } }) => {
        if (target.source.id === 1) throw new WatchOnceSizeRejectedError('too large');
      });

      const session = await service.create('user', playable, preferences);

      expect(claim).toHaveBeenCalledWith(movie({ id: 1 }), 'user:user:m:1');
      expect(releaseClaim).toHaveBeenCalledWith(
        movie({ id: 1 }),
        'user:user:m:1',
        expect.any(Function)
      );
      expect(release).not.toHaveBeenCalled();
      expect(session?.source.id).toBe(2);
    });

    it('releases a rejected source, avoids it, and plays the next good source', async () => {
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: { id: 1 }, target: movie({ id: 1 }), state: 'ready' })
        .mockResolvedValueOnce({ source: { id: 2 }, target: movie({ id: 2 }), state: 'ready' });
      const { service, grants, verify, release, releaseClaim } = setup(true, prepare);
      verify.mockImplementation(async (target: { source: { id: number } }) => {
        if (target.source.id === 1) throw new WatchOnceRejectedError('not a video');
      });

      const session = await service.create('user', playable, preferences);

      expect(release).toHaveBeenCalledWith(1);
      expect(releaseClaim).not.toHaveBeenCalled();
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(prepare).toHaveBeenNthCalledWith(
        2,
        playable,
        expect.objectContaining({ avoidSourceIds: [1] })
      );
      expect(session?.source.id).toBe(2);
      expect(verify).toHaveBeenCalledTimes(2);
      expect(grants.create).toHaveBeenCalledTimes(1);
      expect(grants.create).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: 2, watchOnce: true, matchKind: 'movie' })
      );
    });

    it('deletes a malware source but keeps its claim released through storage removal', async () => {
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: { id: 1 }, target: movie({ id: 1 }), state: 'ready' })
        .mockResolvedValueOnce({ source: { id: 2 }, target: movie({ id: 2 }), state: 'ready' });
      const { service, verify, release, releaseClaim } = setup(true, prepare);
      verify.mockImplementation(async (target: { source: { id: number } }) => {
        if (target.source.id === 1) throw new WatchOnceRejectedError('Malware found in movie.mkv');
      });

      await service.create('user', playable, preferences);

      expect(release).toHaveBeenCalledWith(1);
      expect(releaseClaim).not.toHaveBeenCalled();
    });

    it.each(['cleanup_failed', 'active_playback'] as const)(
      'drops the claim of a rejected source its removal kept (%s)',
      async status => {
        const prepare = jest
          .fn()
          .mockResolvedValueOnce({ source: { id: 1 }, target: movie({ id: 1 }), state: 'ready' })
          .mockResolvedValueOnce({ source: { id: 2 }, target: movie({ id: 2 }), state: 'ready' });
        const { service, verify, release, releaseClaim } = setup(true, prepare);
        release.mockResolvedValueOnce({ status });
        verify.mockImplementation(async (target: { source: { id: number } }) => {
          if (target.source.id === 1) throw new WatchOnceRejectedError('not a video');
        });

        await service.create('user', playable, preferences);

        expect(release).toHaveBeenCalledWith(1);
        expect(releaseClaim).toHaveBeenCalledWith(
          movie({ id: 1 }),
          'user:user:m:1',
          expect.any(Function)
        );
      }
    );

    it('reports not_found when every prepared source is rejected', async () => {
      const prepare = jest.fn(
        async (_playable: unknown, options: { avoidSourceIds?: number[] }) => {
          const id = [1, 2, 3].find(candidate => !options.avoidSourceIds?.includes(candidate));
          return id === undefined
            ? { source: null, target: null, state: 'cold' }
            : { source: { id }, target: movie({ id }), state: 'ready' };
        }
      );
      const { service, grants, verify, release } = setup(true, prepare);
      verify.mockImplementation(async () => {
        throw new WatchOnceRejectedError('no video stream');
      });

      await expect(service.create('user', playable, preferences)).rejects.toEqual(
        new PlaybackUnavailableError('not_found')
      );

      expect(prepare).toHaveBeenCalledTimes(3);
      expect(release.mock.calls.map(([sourceId]) => sourceId)).toEqual([1, 2, 3]);
      expect(grants.create).not.toHaveBeenCalled();
    });

    it('avoids a source and re-prepares when the scanner is unavailable, without releasing it', async () => {
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: { id: 1 }, target: movie({ id: 1 }), state: 'ready' })
        .mockResolvedValueOnce({ source: { id: 2 }, target: movie({ id: 2 }), state: 'ready' });
      const { service, grants, verify, release, releaseClaim } = setup(true, prepare);
      verify.mockImplementation(async (target: { source: { id: number } }) => {
        if (target.source.id === 1) throw new ClamAvUnavailableError('ClamAV scan timed out');
      });

      const session = await service.create('user', playable, preferences);

      expect(releaseClaim).toHaveBeenCalledWith(
        movie({ id: 1 }),
        'user:user:m:1',
        expect.any(Function)
      );
      expect(releaseClaim).toHaveBeenCalledTimes(1);
      expect(session?.source.id).toBe(2);
      expect(prepare).toHaveBeenNthCalledWith(
        2,
        playable,
        expect.objectContaining({ avoidSourceIds: [1] })
      );
      expect(verify.mock.calls.map(([target]) => target.source.id)).toEqual([1, 2]);
      expect(release).not.toHaveBeenCalled();
      expect(grants.create).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: 2, watchOnce: true })
      );
    });

    it('skips a timed-out source without deleting it, then plays the next good source', async () => {
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: { id: 1 }, target: movie({ id: 1 }), state: 'ready' })
        .mockResolvedValueOnce({ source: { id: 2 }, target: movie({ id: 2 }), state: 'ready' });
      const { service, grants, verify, release, releaseClaim } = setup(true, prepare);
      verify.mockImplementation(async (target: { source: { id: number } }) => {
        if (target.source.id === 1) throw new WatchOnceTimeoutError('File download timed out.');
      });
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const session = await service.create('user', playable, preferences);

      expect(release).not.toHaveBeenCalled();
      expect(releaseClaim).toHaveBeenCalledWith(
        movie({ id: 1 }),
        'user:user:m:1',
        expect.any(Function)
      );
      expect(session?.source.id).toBe(2);
      expect(prepare).toHaveBeenNthCalledWith(
        2,
        playable,
        expect.objectContaining({ avoidSourceIds: [1] })
      );
      expect(grants.create).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: 2, watchOnce: true })
      );
      warn.mockRestore();
    });

    it('releases the claim before rethrowing an unexpected verification failure', async () => {
      const prepare = jest.fn(async () => ({
        source: { id: 1 },
        target: movie({ id: 1 }),
        state: 'ready',
      }));
      const { service, verify, release, releaseClaim } = setup(true, prepare);
      const failure = new Error('media-load unreachable');
      verify.mockRejectedValue(failure);

      await expect(service.create('user', playable, preferences)).rejects.toBe(failure);

      expect(releaseClaim).toHaveBeenCalledWith(
        movie({ id: 1 }),
        'user:user:m:1',
        expect.any(Function)
      );
      expect(release).not.toHaveBeenCalled();
    });

    it('filters oversized sources before spending attempts when the AV scan is active', async () => {
      const prepare = jest.fn(async (_playable: unknown, _options: Record<string, unknown>) => ({
        source: { id: 1 },
        target: movie({ id: 1 }),
        state: 'ready',
      }));
      const { service } = setup(true, prepare, true);

      await service.create('user', playable, preferences);

      const options = prepare.mock.calls[0][1] as unknown as {
        acceptSource?: (source: { size: number }) => boolean;
      };
      expect(options.acceptSource).toBeDefined();
      expect(options.acceptSource!({ size: 1_000 })).toBe(true);
      expect(options.acceptSource!({ size: 2_000_000_001 })).toBe(false);
    });

    it('does not filter by size when the AV scan is off', async () => {
      const prepare = jest.fn(async (_playable: unknown, _options: Record<string, unknown>) => ({
        source: { id: 1 },
        target: movie({ id: 1 }),
        state: 'ready',
      }));
      const { service } = setup(true, prepare, false);

      await service.create('user', playable, preferences);

      const options = prepare.mock.calls[0][1] as unknown as {
        acceptSource?: (source: { size: number }) => boolean;
      };
      expect(options.acceptSource).toBeUndefined();
    });

    it('reports not_found after the scanner stays unavailable, keeping every file', async () => {
      const prepare = jest.fn(
        async (_playable: unknown, options: { avoidSourceIds?: number[] }) => {
          const id = [1, 2, 3].find(candidate => !options.avoidSourceIds?.includes(candidate));
          return id === undefined
            ? { source: null, target: null, state: 'cold' }
            : { source: { id }, target: movie({ id }), state: 'ready' };
        }
      );
      const { service, grants, verify, release, releaseClaim } = setup(true, prepare);
      verify.mockRejectedValue(new ClamAvUnavailableError('ClamAV connection refused'));
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

      await expect(service.create('user', playable, preferences)).rejects.toEqual(
        new PlaybackUnavailableError('not_found')
      );

      expect(prepare).toHaveBeenCalledTimes(3);
      expect(verify.mock.calls.map(([target]) => target.source.id)).toEqual([1, 2, 3]);
      expect(release).not.toHaveBeenCalled();
      expect(releaseClaim).toHaveBeenCalledTimes(3);
      expect(grants.create).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        'PlaybackSessionService',
        expect.stringContaining('ClamAV connection refused')
      );
      warn.mockRestore();
    });

    it('skips the gate entirely when the user has watch-once off', async () => {
      const prepare = jest.fn(async () => ({
        source: { id: 1 },
        target: movie({ id: 1 }),
        state: 'ready',
      }));
      const { service, grants, verify, release } = setup(false, prepare);

      await service.create('user', playable, preferences);

      expect(verify).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(grants.create).toHaveBeenCalledWith(
        expect.objectContaining({ watchOnce: false, matchKind: 'movie' })
      );
    });

    it('reads only the watch-once flag to decide whether to gate', async () => {
      const prepare = jest.fn(async () => ({
        source: { id: 1 },
        target: movie({ id: 1 }),
        state: 'ready',
      }));
      const { service, users } = setup(false, prepare);

      await service.create('user', playable, preferences);

      expect(users.findPlaybackAccess).toHaveBeenCalledWith('user');
      expect(users.findById).not.toHaveBeenCalled();
    });

    it('fails closed for a watch-once session whose file is not resolved', async () => {
      const prepare = jest.fn(async () => ({ source: { id: 7 }, target: null, state: 'cold' }));
      const { service, grants, verify, release } = setup(true, prepare);

      await expect(service.create('user', playable, preferences)).rejects.toEqual(
        new PlaybackUnavailableError('not_found')
      );

      expect(verify).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      expect(grants.create).not.toHaveBeenCalled();
    });

    it('never gates or releases sources for a deferDownload prefetch', async () => {
      const prepare = jest.fn(async () => ({
        source: { id: 4 },
        target: movie({ id: 4 }),
        state: 'cold',
      }));
      const { service, grants, users, verify, release } = setup(true, prepare);

      const session = await service.create('user', playable, preferences, { deferDownload: true });

      expect(session?.source.id).toBe(4);
      expect(users.findPlaybackAccess).not.toHaveBeenCalled();
      expect(verify).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      expect(grants.create).toHaveBeenCalledWith(expect.objectContaining({ watchOnce: false }));
    });

    it('re-verifies the HEVC fallback target before granting it', async () => {
      const hevc = { id: 1, videoCodec: VideoCodec.X265 };
      const h264 = { id: 2, videoCodec: VideoCodec.X264 };
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: hevc, target: movie(hevc), state: 'ready' })
        .mockResolvedValueOnce({ source: h264, target: movie(h264), state: 'ready' });
      const { service, grants, verify, release, audio } = setup(true, prepare);
      audio.knownDelivery
        .mockRejectedValueOnce(new AudioConversionRequiredError('needs H.264'))
        .mockResolvedValueOnce({ mode: 'direct' });

      const session = await service.create('user', playable, { ...preferences, allowHevc: true });

      expect(session?.source.id).toBe(2);
      expect(verify.mock.calls.map(([target]) => target.source.id)).toEqual([1, 2]);
      expect(release).not.toHaveBeenCalled();
      expect(grants.create).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: 2, watchOnce: true })
      );
    });

    it('retires the replaced target claim when the HEVC fallback switches sources', async () => {
      const hevc = { id: 1, videoCodec: VideoCodec.X265 };
      const h264 = { id: 2, videoCodec: VideoCodec.X264 };
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: hevc, target: movie(hevc), state: 'ready' })
        .mockResolvedValueOnce({ source: h264, target: movie(h264), state: 'ready' });
      const { service, releaseClaim, audio } = setup(true, prepare);
      audio.knownDelivery
        .mockRejectedValueOnce(new AudioConversionRequiredError('needs H.264'))
        .mockResolvedValueOnce({ mode: 'direct' });

      const session = await service.create('user', playable, { ...preferences, allowHevc: true });

      expect(session?.source.id).toBe(2);
      // The abandoned HEVC claim never becomes a grant; releasing it keeps the source from
      // staying pinned forever.
      expect(releaseClaim).toHaveBeenCalledWith(movie(hevc), 'user:user:m:1', expect.any(Function));
      expect(releaseClaim).toHaveBeenCalledTimes(1);
    });

    it('settles each admission of the same file once, so it ends up not in flight', async () => {
      const hevc = { id: 1, videoCodec: VideoCodec.X265 };
      // The fallback lands on the same file: it is claimed, and counted, a second time.
      const prepare = jest
        .fn()
        .mockResolvedValue({ source: hevc, target: movie(hevc), state: 'ready' });
      const { service, claim, claimSettled, releaseClaim, audio } = setup(true, prepare);
      audio.knownDelivery
        .mockRejectedValueOnce(new AudioConversionRequiredError('needs H.264'))
        .mockResolvedValueOnce({ mode: 'direct' });

      await service.create('user', playable, { ...preferences, allowHevc: true });

      expect(claim).toHaveBeenCalledTimes(2);
      expect(claimSettled).toHaveBeenCalledTimes(2);
      expect(releaseClaim).not.toHaveBeenCalled();
    });

    it('releases a rejected HEVC fallback and verifies the retry', async () => {
      const hevc = { id: 1, videoCodec: VideoCodec.X265 };
      const rejected = { id: 2, videoCodec: VideoCodec.X264 };
      const good = { id: 3, videoCodec: VideoCodec.X264 };
      const prepare = jest
        .fn()
        .mockResolvedValueOnce({ source: hevc, target: movie(hevc), state: 'ready' })
        .mockResolvedValueOnce({ source: rejected, target: movie(rejected), state: 'ready' })
        .mockResolvedValueOnce({ source: good, target: movie(good), state: 'ready' });
      const { service, grants, verify, release, audio } = setup(true, prepare);
      verify.mockImplementation(async (target: { source: { id: number } }) => {
        if (target.source.id === 2) throw new WatchOnceRejectedError('not a video');
      });
      audio.knownDelivery
        .mockRejectedValueOnce(new AudioConversionRequiredError('needs H.264'))
        .mockResolvedValueOnce({ mode: 'direct' });

      const session = await service.create('user', playable, { ...preferences, allowHevc: true });

      expect(release).toHaveBeenCalledWith(2);
      expect(verify.mock.calls.map(([target]) => target.source.id)).toEqual([1, 2, 3]);
      expect(prepare).toHaveBeenNthCalledWith(
        3,
        playable,
        expect.objectContaining({
          avoidSourceIds: [2],
          preferences: expect.objectContaining({ allowHevc: false }),
        })
      );
      expect(session?.source.id).toBe(3);
      expect(grants.create).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: 3, watchOnce: true })
      );
    });

    const conversionFree = (prepare: jest.Mock) => {
      const fixtures = setup(true, prepare);
      fixtures.audio.knownDelivery.mockImplementation(
        async (target: { source: { id: number } }) => ({
          mode: target.source.id === 1 ? 'audio-transcode' : 'direct',
          durationSeconds: 60,
        })
      );
      const create = () =>
        fixtures.service.create(
          'user',
          playable,
          { ...preferences, allowHevc: true, avoidAudioConversion: true },
          { sessionId: 'session' }
        );
      return { ...fixtures, create };
    };

    it('re-verifies the conversion-free replacement before granting it', async () => {
      const prepare = jest.fn(
        async (_playable: unknown, options: { avoidSourceIds?: number[] }) => {
          const avoided = options.avoidSourceIds ?? [];
          if (!avoided.includes(1))
            return {
              source: { id: 1, broadcasters: 1 },
              target: movie({ id: 1 }),
              state: 'ready',
            };
          return {
            source: { id: 2, broadcasters: 1 },
            target: movie({ id: 2 }),
            state: 'ready',
          };
        }
      );
      const { create, grants, verify, release } = conversionFree(prepare);

      const session = await create();

      expect(session?.source.id).toBe(2);
      expect(verify.mock.calls.map(([target]) => target.source.id)).toEqual([1, 2]);
      expect(release).not.toHaveBeenCalled();
      expect(grants.create).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: 2, watchOnce: true })
      );
    });

    it('releases a rejected conversion-free replacement and verifies the retry', async () => {
      const prepare = jest.fn(
        async (_playable: unknown, options: { avoidSourceIds?: number[] }) => {
          const avoided = options.avoidSourceIds ?? [];
          if (avoided.includes(2))
            return {
              source: { id: 3, broadcasters: 1 },
              target: movie({ id: 3 }),
              state: 'ready',
            };
          if (avoided.includes(1))
            return {
              source: { id: 2, broadcasters: 1 },
              target: movie({ id: 2 }),
              state: 'ready',
            };
          return {
            source: { id: 1, broadcasters: 1 },
            target: movie({ id: 1 }),
            state: 'ready',
          };
        }
      );
      const { create, grants, verify, release } = conversionFree(prepare);
      verify.mockImplementation(async (target: { source: { id: number } }) => {
        if (target.source.id === 2) throw new WatchOnceRejectedError('not a video');
      });

      const session = await create();

      expect(release).toHaveBeenCalledWith(2);
      expect(verify.mock.calls.map(([target]) => target.source.id)).toEqual([1, 2, 3]);
      expect(session?.source.id).toBe(3);
      expect(grants.create).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: 3, watchOnce: true })
      );
    });
  });
});

describe('PlaybackSessionService audio language hunt', () => {
  const japanese = {
    mode: 'direct',
    durationSeconds: 1400,
    audioTracks: [{ index: 1, language: 'jpn', title: null }],
  };
  const setup = (
    delivery: object,
    found: { id: number } | null = { id: 7 },
    {
      sourceLanguages,
      fileLanguages,
    }: {
      sourceLanguages?: string[];
      fileLanguages?: string[];
    } = {}
  ) => {
    const audioHunt = { hunt: jest.fn().mockResolvedValue(found) };
    const source = { id: 1, ...(sourceLanguages ? { audioLangProbed: sourceLanguages } : {}) };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => ({ create: jest.fn() }) } as never,
      preparation: {
        prepare: async () => ({ source, target: movie(source), state: 'cold' }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      users: {
        findPlaybackAccess: jest.fn().mockResolvedValue({ status: 'active', watchOnce: false }),
      } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue(delivery),
        knownProbe: jest.fn().mockResolvedValue(
          fileLanguages
            ? {
                streams: fileLanguages.map(language => ({
                  codec_type: 'audio',
                  tags: { language },
                })),
              }
            : null
        ),
      } as never,
      audioHunt,
    });
    const listener = jest.fn();
    service.onDeliveryUpdate(listener);
    return { service, audioHunt, listener };
  };
  const episode = { kind: 'episode' as const, showMediaId: 5, seasonNumber: 1, episodeNumber: 3 };
  const english = { quality: 'auto' as const, allowHevc: false, audioLanguage: 'en' };

  it('offers a source with the viewer audio when the playing file lacks it', async () => {
    const { service, audioHunt, listener } = setup(japanese);
    const session = await service.create('user', episode, english);
    await new Promise(resolve => setImmediate(resolve));
    expect(audioHunt.hunt).toHaveBeenCalledWith(
      expect.objectContaining({
        // Shared only with hunts that may pick the same sources.
        key: 'e:5:1:3:en:avc',
        playable: episode,
        exclude: [1],
        preferences: expect.objectContaining({ audioLanguage: 'en' }),
      })
    );
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        playbackId: session?.playbackId,
        update: { type: 'audio-found', sourceId: 7, language: 'en' },
      })
    );
  });

  it('does not hunt for a file with the language, an untagged one, or a source the viewer chose', async () => {
    for (const tracks of [
      [
        { index: 1, language: 'jpn' },
        { index: 2, language: 'eng' },
      ],
      [{ index: 1, language: null }],
    ]) {
      const { service, audioHunt } = setup({ ...japanese, audioTracks: tracks });
      await service.create('user', episode, english);
      expect(audioHunt.hunt).not.toHaveBeenCalled();
    }
    const { service, audioHunt } = setup(japanese);
    await service.create('user', episode, english, { sourceId: 1 });
    expect(audioHunt.hunt).not.toHaveBeenCalled();
  });

  it('hunts ahead for an episode prepared before it plays', async () => {
    const { service, audioHunt, listener } = setup(japanese);
    await service.create('user', episode, english, { deferDownload: true });
    await new Promise(resolve => setImmediate(resolve));
    expect(audioHunt.hunt).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'e:5:1:3:en:avc',
        playable: episode,
        budget: expect.objectContaining({ concurrency: 3 }),
      })
    );
    expect(audioHunt.hunt.mock.calls[0]![0]).not.toHaveProperty('exclude');
    // Nothing plays yet: what is found is ranked first by the episode's next session.
    expect(listener).not.toHaveBeenCalled();
  });

  it("decides ahead by the episode file's probe, not the season pack's languages", async () => {
    // Another episode of the pack has English; this one's file is Japanese only
    const lacking = setup(
      japanese,
      { id: 7 },
      {
        sourceLanguages: ['ja', 'en'],
        fileLanguages: ['jpn'],
      }
    );
    await lacking.service.create('user', episode, english, { deferDownload: true });
    await new Promise(resolve => setImmediate(resolve));
    expect(lacking.audioHunt.hunt).toHaveBeenCalled();

    const having = setup(
      japanese,
      { id: 7 },
      {
        sourceLanguages: ['ja', 'en'],
        fileLanguages: ['jpn', 'eng'],
      }
    );
    await having.service.create('user', episode, english, { deferDownload: true });
    await new Promise(resolve => setImmediate(resolve));
    expect(having.audioHunt.hunt).not.toHaveBeenCalled();
  });

  it('does not scope the hunt by transport: preparation only sees sources the server allows', async () => {
    const { service, audioHunt } = setup(japanese);
    await service.create('user', episode, english);
    await new Promise(resolve => setImmediate(resolve));
    const request = audioHunt.hunt.mock.calls[0]![0];
    expect(request.key).toBe('e:5:1:3:en:avc');
    expect(request).not.toHaveProperty('acceptSource');
  });
});

describe('PlaybackSessionService next-episode prefetch', () => {
  const episode = {
    kind: 'episode' as const,
    showMediaId: 321518,
    seasonNumber: 1,
    episodeNumber: 7,
  };
  const target = <T extends { id: number }>(source: T) => ({
    source,
    filePath: 'Show.S01E07.mkv',
    matchKind: 'single' as const,
  });
  const setupTest = (candidates: number[]) => {
    const grants = { create: jest.fn(), expire: jest.fn(), findActiveByHash: jest.fn() };
    const preparation = {
      prepare: jest.fn(
        async (
          _playable: unknown,
          options: { avoidSourceIds?: readonly number[]; preferSourceIds?: readonly number[] }
        ) => {
          const left = candidates.filter(id => !options.avoidSourceIds?.includes(id));
          const id = left.find(item => options.preferSourceIds?.includes(item)) ?? left[0];
          return id === undefined
            ? { source: null, target: null, state: 'cold' }
            : { source: { id }, target: target({ id }), state: 'cold' };
        }
      ),
    };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => grants } as never,
      preparation: preparation as never,
      config: { getOrThrow: () => 60000 } as never,
    });
    return { service, preparation, grants };
  };
  const preferences = { quality: 'auto' as const, allowHevc: false, audioLanguage: 'en' };

  it('describes the stream a key plays, and the source a prepared next episode was given', async () => {
    const { service } = setupTest([2200579]);
    const prepared = await service.create('viewer', episode, preferences, {
      deferDownload: true,
      sessionId: 'tv',
    });
    const playing = await service.create('viewer', episode, preferences, { sessionId: 'tv' });

    expect(service.liveStream(playing!.streamingKey)).toEqual({
      playbackId: playing!.playbackId,
      userId: 'viewer',
      sessionId: 'tv',
      playable: episode,
      preferences: expect.objectContaining({ audioLanguage: 'en', allowHevc: false }),
      sourceId: 2200579,
      filePath: expect.any(String),
    });
    // A prepared session is no stream being watched.
    expect(service.liveStream(prepared!.streamingKey)).toBeNull();
    expect(service.liveStream('unknown')).toBeNull();
    expect(service.preparedSourceFor('viewer', episode)).toBe(2200579);
    expect(service.preparedSourceFor('someone else', episode)).toBeUndefined();
  });

  it("ends a user's streams, and nobody else's", async () => {
    const { service, grants } = setupTest([2200579]);
    const playing = await service.create('viewer', episode, preferences, { sessionId: 'tv' });
    const other = await service.create('other', episode, preferences, { sessionId: 'tv' });
    const signal = service.accessSignal('viewer');
    const otherSignal = service.accessSignal('other');

    // Read while valid, but access ends before the read answers: the second read decides
    grants.findActiveByHash.mockImplementationOnce(async () => {
      service.endUser('viewer');
      return { userId: 'viewer' };
    });
    grants.findActiveByHash.mockResolvedValueOnce(null);
    expect(await service.verify(playing!.streamingKey)).toBeNull();

    expect(signal.aborted).toBe(true);
    expect(service.liveStream(playing!.streamingKey)).toBeNull();
    expect(otherSignal.aborted).toBe(false);
    expect(service.liveStream(other!.streamingKey)).not.toBeNull();
    // Let in again, the user's next streams play
    expect(service.accessSignal('viewer').aborted).toBe(false);
  });

  it('gives with a valid grant what ends it', async () => {
    const { service, grants } = setupTest([2200579]);
    grants.findActiveByHash.mockResolvedValueOnce({ userId: 'viewer' });
    const grant = await service.verify('key');
    expect(grant!.access.aborted).toBe(false);
    service.endUser('viewer');
    expect(grant!.access.aborted).toBe(true);
  });

  it('starts no session for a user whose access ends meanwhile', async () => {
    const { service, grants } = setupTest([2200579]);
    grants.create.mockImplementationOnce(async () => service.endUser('viewer'));
    await expect(
      service.create('viewer', episode, preferences, { sessionId: 'tv' })
    ).rejects.toThrow(AuthError);
    const { keyHash } = grants.create.mock.calls[0]![0];
    expect(grants.expire).toHaveBeenCalledWith(keyHash);
    // Let in again, they can play
    expect(await service.create('viewer', episode, preferences, { sessionId: 'tv' })).toBeTruthy();
  });

  it('releases the source of a refused session even when its key fails to expire', async () => {
    const source = { id: 42 };
    const downloads = { releaseClaims: jest.fn(async () => undefined) };
    const promote = jest.fn().mockResolvedValue(true);
    const service: PlaybackSessionService = new PlaybackSessionService({
      db: {
        getPlaybackGrantRepository: () => ({
          create: jest.fn(async () => service.endUser('viewer')),
          expire: jest.fn().mockRejectedValue(new Error('database is locked')),
        }),
      } as never,
      preparation: {
        prepare: jest.fn().mockResolvedValue({ source, target: target(source), state: 'ready' }),
      } as never,
      config: { getOrThrow: () => 60000 } as never,
      warmup: { promote } as never,
      downloads: downloads as never,
    });
    await expect(service.create('viewer', episode, preferences)).rejects.toThrow(
      'database is locked'
    );
    const owner = promote.mock.calls[0]![1];
    expect(downloads.releaseClaims).toHaveBeenCalledWith(42, owner, 'watched');
  });

  it('learns the file of a stream created before its file was known', async () => {
    const { service, preparation } = setupTest([2200579]);
    // A season pack whose file list was still being fetched
    preparation.prepare.mockResolvedValueOnce({
      source: { id: 2200579 },
      target: null,
      state: 'cold',
    } as never);
    const playing = await service.create('viewer', episode, preferences, { sessionId: 'tv' });
    expect(service.liveStream(playing!.streamingKey)?.filePath).toBeUndefined();

    service.noteStreamFile(playing!.streamingKey, 'Pack/E02.mkv');
    service.noteStreamFile(playing!.streamingKey, 'Pack/E03.mkv');

    // The first file resolved stays: a session plays one file.
    expect(service.liveStream(playing!.streamingKey)?.filePath).toBe('Pack/E02.mkv');
  });

  it('keeps prebuffer reads speculative until normal admission of the same file and session', async () => {
    const source = { id: 42 };
    const prepared = { source, target: target(source), state: 'ready', localStart: 'complete' };
    const prepare = jest.fn().mockResolvedValue(prepared);
    const promote = jest.fn().mockResolvedValue(true);
    const grants = { create: jest.fn() };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => grants } as never,
      preparation: { prepare } as never,
      warmup: { promote } as never,
      config: { getOrThrow: () => 60000 } as never,
      audioPlaybackService: {
        inspect: jest.fn().mockResolvedValue({ mode: 'direct', durationSeconds: 120 }),
        knownDelivery: jest.fn().mockResolvedValue({ mode: 'direct', durationSeconds: 120 }),
      } as never,
    });
    const prefs = { ...preferences, nativeAudioTracks: true };
    prepare.mockResolvedValueOnce({ ...prepared, localStart: undefined });
    expect(await service.prebuffer('viewer', 'tv', episode, prefs)).toBeNull();
    prepare.mockImplementationOnce(async () => {
      service.endUser('viewer');
      return prepared;
    });
    expect(await service.prebuffer('viewer', 'tv', episode, prefs)).toBeNull();
    const older = await service.prebuffer('viewer', 'tv', episode, prefs);
    const buffer = await service.prebuffer('viewer', 'tv', episode, prefs);
    expect(buffer).toBeTruthy();
    await service.prebuffer('viewer', 'tv', episode, prefs);
    expect(service.prebufferTarget(older!.key)).toBeUndefined();
    expect(service.prebufferTarget(buffer!.key)?.filePath).toBe(prepared.target.filePath);
    expect(grants.create).not.toHaveBeenCalled();
    expect(promote).not.toHaveBeenCalled();
    const options = { prebufferKey: buffer!.key, sessionId: 'tv' };
    expect(
      (await service.create('viewer', episode, prefs, { ...options, sessionId: 'another' }))
        ?.streamingKey
    ).not.toBe(buffer!.key);
    expect(
      (await service.create('viewer', episode, { ...prefs, audioLanguage: 'it' }, options))
        ?.streamingKey
    ).not.toBe(buffer!.key);
    prepare.mockResolvedValueOnce({
      ...prepared,
      target: { ...prepared.target, filePath: 'other.mkv' },
    });
    expect((await service.create('viewer', episode, prefs, options))?.streamingKey).not.toBe(
      buffer!.key
    );
    const stages: string[] = [];
    const active = await service.create('viewer', episode, prefs, {
      ...options,
      onStage: name => stages.push(name),
    });
    expect(stages).toEqual([
      'profile',
      'prepare',
      'admit',
      'promote',
      'delivery',
      'grant',
      'storage',
    ]);
    expect(active?.streamUrl).toBe(buffer!.streamUrl);
    expect(service.prebufferTarget(buffer!.key)).toBeUndefined();
    expect(service.liveStream(buffer!.key)?.playbackId).toBe(active!.playbackId);
    expect((await service.create('viewer', episode, prefs, options))?.streamingKey).not.toBe(
      buffer!.key
    );
  });

  it('promotes a verified episode and issues a fresh grant even while inspection is pending', async () => {
    const source = { id: 42 };
    const prepared = { source, target: target(source), state: 'ready', localStart: 'opening' };
    const promote = jest.fn().mockResolvedValue(true);
    const grants = { create: jest.fn() };
    const service = new PlaybackSessionService({
      db: { getPlaybackGrantRepository: () => grants } as never,
      preparation: { prepare: jest.fn().mockResolvedValue(prepared) } as never,
      config: { getOrThrow: () => 60000 } as never,
      warmup: { promote } as never,
      audioPlaybackService: {
        knownDelivery: jest.fn().mockResolvedValue(null),
        inspect: jest.fn().mockReturnValue(new Promise(() => {})),
      } as never,
    });
    const result = await service.create('viewer', episode, preferences);
    expect(result?.preparation.localStart).toBe('opening');
    expect(result?.deliveryPending).toBe(true);
    expect(promote).toHaveBeenCalledWith(prepared.target, expect.any(String));
    expect(grants.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'viewer', sourceId: 42 })
    );
  });

  it('uses the language search result for both speculative and admitted playback', async () => {
    const { service, preparation } = setupTest([1, 2]);
    const prefs = { ...preferences, nativeAudioTracks: true };
    service.notePrefetched('viewer', 'e:321518:1:7', 2, 'en', prefs);
    await service.prebuffer('viewer', 'tv', episode, prefs);
    expect(preparation.prepare).toHaveBeenLastCalledWith(
      episode,
      expect.objectContaining({ through: 'local', languagePrefetchSourceId: 2 })
    );
    await service.create('viewer', episode, prefs);
    expect(preparation.prepare).toHaveBeenLastCalledWith(
      episode,
      expect.objectContaining({ through: 'warm', languagePrefetchSourceId: 2 })
    );
  });

  it('opens the episode on the source its prefetch downloads', async () => {
    const { service, preparation } = setupTest([1, 2]);
    service.notePrefetched('viewer', 'e:321518:1:7', 2, 'en');

    await service.create('viewer', episode, preferences);
    expect(preparation.prepare).toHaveBeenLastCalledWith(
      episode,
      expect.objectContaining({ through: 'warm', preferSourceIds: [2] })
    );

    await service.create('viewer', episode, { ...preferences, audioLanguage: 'it' });
    expect(preparation.prepare.mock.lastCall?.[1]).not.toHaveProperty('preferSourceIds');

    // Not for another viewer, nor once the viewer's player has failed that source.
    await service.create('other', episode, preferences);
    expect(preparation.prepare.mock.lastCall?.[1]).not.toHaveProperty('preferSourceIds');
    await service.create('viewer', episode, preferences, { avoidSourceIds: [2] });
    expect(preparation.prepare.mock.lastCall?.[1]).not.toHaveProperty('preferSourceIds');
  });
});
