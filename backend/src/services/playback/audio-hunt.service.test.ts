import { describe, expect, it, jest } from 'bun:test';

import type { ContentSource } from '@entities/content-source.entity';

import { AudioHuntService, audioVerdict } from './audio-hunt.service';

const episode = {
  kind: 'episode' as const,
  showMediaId: 1,
  seasonNumber: 1,
  episodeNumber: 2,
};

type Candidate = Pick<ContentSource, 'audioLangEstimate' | 'audioLangProbed' | 'id'>;

/** Sources the preparation offers in order; each file's probed audio by source id. */
function huntWith(
  candidates: Candidate[],
  tracks: Record<number, Error | string[]>,
  canReachPeers?: () => Promise<boolean>
) {
  const prepare = jest.fn(
    async (
      _: unknown,
      options: { avoidSourceIds?: number[]; acceptSource?: (s: never) => boolean }
    ) => {
      const source = candidates.find(
        item =>
          !options.avoidSourceIds?.includes(item.id) &&
          (options.acceptSource?.(item as never) ?? true)
      );
      return {
        source: source ?? null,
        target: source ? { source, filePath: 'e02.mkv', matchKind: 'single' } : null,
      };
    }
  );
  const probeFile = jest.fn(async (target: { source: { id: number } }) => {
    const languages = tracks[target.source.id];
    if (languages instanceof Error) throw languages;
    return {
      streams: (languages ?? []).map(language => ({ codec_type: 'audio', tags: { language } })),
    };
  });
  const mediaLoad = {
    predownload: jest.fn().mockResolvedValue(true),
    releaseClaims: jest.fn().mockResolvedValue(undefined),
  };
  const service = new AudioHuntService({
    preparation: { prepare } as never,
    audio: { probeFile } as never,
    mediaLoad: mediaLoad as never,
    canReachPeers,
  });
  return { service, prepare, probeFile, mediaLoad };
}

const request = (overrides: Partial<Parameters<AudioHuntService['hunt']>[0]> = {}) => ({
  key: 'e:1:1:2:en',
  playable: episode,
  preferences: { quality: 'auto' as const, allowHevc: false, audioLanguage: 'en' },
  budget: { concurrency: 1, maxSources: 10, timeoutMs: 60_000 },
  ...overrides,
});

describe('audioVerdict', () => {
  it('tells files with the language from files without it and untagged ones', () => {
    expect(audioVerdict(['ja', 'en'], 'en-US')).toBe('has');
    expect(audioVerdict(['ja'], 'en')).toBe('lacks');
    expect(audioVerdict(['und'], 'en')).toBe('unknown');
    expect(audioVerdict(null, 'en')).toBe('unknown');
    expect(audioVerdict(['en'], 'eng')).toBe('has');
  });
});

describe('AudioHuntService', () => {
  it('inspects sources in order until one has the language', async () => {
    const { service, probeFile, mediaLoad } = huntWith(
      [
        { id: 1, audioLangEstimate: ['ja', 'en'] },
        { id: 2, audioLangEstimate: ['ja', 'en'] },
        { id: 3, audioLangEstimate: ['ja'] },
      ],
      { 1: ['ja'], 2: ['jpn', 'eng'], 3: ['ja', 'en'] }
    );
    const found = await service.hunt(request());
    expect(found?.id).toBe(2);
    expect(probeFile.mock.calls.map(([target]) => target.source.id)).toEqual([1, 2]);
    // Each source is claimed for its head while inspected, then released.
    expect(mediaLoad.predownload).toHaveBeenCalledWith(
      expect.objectContaining({ source: expect.objectContaining({ id: 1 }) }),
      expect.objectContaining({ kind: 'warmup', ownerKey: 'audio-hunt:e:1:1:2:en', rangeStart: 0 })
    );
    expect(mediaLoad.releaseClaims).toHaveBeenCalledWith(1, 'audio-hunt:e:1:1:2:en', 'warmup');
    expect(mediaLoad.releaseClaims).toHaveBeenCalledWith(2, 'audio-hunt:e:1:1:2:en', 'warmup');
  });

  it('skips excluded sources and those known to lack the language, and takes a known one as is', async () => {
    const { service, probeFile } = huntWith(
      [
        { id: 1, audioLangProbed: ['ja'] },
        { id: 2, audioLangEstimate: ['en'] },
        { id: 3, audioLangProbed: ['ja'] },
        { id: 4, audioLangProbed: ['ja', 'en'] },
      ],
      { 2: ['ja'] }
    );
    const found = await service.hunt(request({ exclude: [1] }));
    expect(found?.id).toBe(4);
    expect(probeFile.mock.calls.map(([target]) => target.source.id)).toEqual([2]);
  });

  it('moves on from sources that cannot be reached, and stops at its budget', async () => {
    const { service, probeFile } = huntWith([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }], {
      1: new Error('no peers'),
      2: ['ja'],
      3: ['ja'],
      4: ['en'],
    });
    const found = await service.hunt(
      request({ budget: { concurrency: 2, maxSources: 3, timeoutMs: 60_000 } })
    );
    expect(found).toBeNull();
    expect(probeFile).toHaveBeenCalledTimes(3);
  });

  it('shares one hunt between requests for the same playable and language', async () => {
    const { service, prepare } = huntWith([{ id: 1, audioLangProbed: ['en'] }], {});
    const [first, second] = await Promise.all([service.hunt(request()), service.hunt(request())]);
    expect(first?.id).toBe(1);
    expect(second?.id).toBe(1);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('keeps a shared hunt going while one of its viewers still wants it', async () => {
    const { service, probeFile } = huntWith([{ id: 1 }, { id: 2 }], { 1: ['ja'], 2: ['en'] });
    let firstWatching = true;
    const first = service.hunt(request({ wanted: () => firstWatching }));
    const second = service.hunt(request({ wanted: () => true }));
    firstWatching = false;
    expect((await first)?.id).toBe(2);
    expect((await second)?.id).toBe(2);
    expect(probeFile).toHaveBeenCalledTimes(2);
  });

  it('stays within its budget while workers wait for the peers', async () => {
    const { service, probeFile } = huntWith(
      [{ id: 1 }, { id: 2 }, { id: 3 }],
      { 1: ['ja'], 2: ['ja'], 3: ['ja'] },
      () => new Promise(resolve => setTimeout(() => resolve(true), 5))
    );
    await service.hunt(request({ budget: { concurrency: 3, maxSources: 1, timeoutMs: 60_000 } }));
    expect(probeFile).toHaveBeenCalledTimes(1);
  });

  it('answers once a source is confirmed, aborting the probes still running', async () => {
    const { service, probeFile, mediaLoad } = huntWith([{ id: 1 }, { id: 2 }], { 2: ['en'] });
    let slowAborted = false;
    probeFile.mockImplementationOnce(
      (_target: unknown, signal?: AbortSignal) =>
        new Promise((_, reject) =>
          signal?.addEventListener('abort', () => {
            slowAborted = true;
            reject(new Error('aborted'));
          })
        ) as never
    );
    const found = await service.hunt(
      request({ budget: { concurrency: 2, maxSources: 10, timeoutMs: 60_000 } })
    );
    expect(found?.id).toBe(2);
    expect(slowAborted).toBe(true);
    await Bun.sleep(0);
    expect(mediaLoad.releaseClaims).toHaveBeenCalledWith(1, 'audio-hunt:e:1:1:2:en', 'warmup');
  });

  it('stops when the viewer is gone', async () => {
    const { service, probeFile } = huntWith([{ id: 1 }], { 1: ['en'] });
    expect(await service.hunt(request({ wanted: () => false }))).toBeNull();
    expect(probeFile).not.toHaveBeenCalled();
  });
});
