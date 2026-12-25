import { raceSizeOf } from '@miauwatch/service-contracts';

import { ErrorWithStatus } from '@errors/error-with-status.error';

import { raceSources } from './source-race';

const MB = 1024 ** 2;

interface Swarm {
  id: number;
  length: number;
  /** Bytes per second. */
  speed: number;
  /** Its bytes finish no piece of the opening. */
  scattered?: boolean;
}

/** A media-load whose sources download steadily from the moment they are warmed. */
const driverOf = (swarms: Swarm[]) => {
  const since = new Map<number, number>();
  const claims = new Set<string>();
  const of = (id: number) => swarms.find(swarm => swarm.id === id)!;
  const opening = new Map<number, number>();
  const received = (id: number) => ((Date.now() - since.get(id)!) / 1000) * of(id).speed;
  const driver = {
    warmSource: jest.fn(
      async (target: { source: { id: number }; filePath: string }, bytes: number, key: string) => {
        const { id } = target.source;
        if (raceSizeOf(key)) opening.set(id, bytes);
        claims.add(`${id}|${raceSizeOf(key) ? 'race' : key}`);
        if (!since.has(id)) since.set(id, Date.now());
        return { sourceId: id, filePath: '', targetBytes: 64 * MB, firstPiece: 0, lastPiece: 1 };
      }
    ),
    getPlaybackHealth: jest.fn(async (id: number) => ({
      fileLength: of(id).length,
      downloadedBytes: received(id),
    })),
    getRangeProgress: jest.fn(async (id: number) => ({
      verifiedBytes: 0,
      isComplete: !of(id).scattered && received(id) >= opening.get(id)!,
    })),
    releaseClaims: jest.fn(async (id: number, key: string) => {
      claims.delete(`${id}|${raceSizeOf(key) ? 'race' : key}`);
    }),
  };
  return { driver, claims };
};

const race = (swarms: Swarm[], size = 5, rest: Record<string, unknown> = {}) => {
  const { driver, claims } = driverOf(swarms);
  const queue = swarms.map(({ id, length }) => ({ id, size: length }));
  const result = raceSources({
    size,
    driver: driver as never,
    next: async () => queue.shift() as never,
    targetOf: async source => ({ source, filePath: `${source.id}.mkv`, matchKind: 'movie' }),
    runtimeSeconds: 6000,
    targetBytes: 64 * MB,
    ownerKey: 'm:1',
    ...rest,
  });
  return { result, driver, claims };
};

describe('raceSources', () => {
  it('picks the source that fills its own file fastest, not the one with the most bytes', async () => {
    const { result, claims } = race([
      { id: 1, length: 60_000 * MB, speed: 90 * MB },
      { id: 2, length: 6_000 * MB, speed: 30 * MB },
      { id: 3, length: 6_000 * MB, speed: 5 * MB },
    ]);
    const { target, standings } = await result;
    expect(target?.source.id).toBe(2);
    expect(standings.map(item => item.sourceId)).toEqual([2, 1, 3]);
    // The losers are let go; the winner downloads on for the start, without the race's limit
    expect([...claims]).toEqual(['2|m:1']);
  });

  it('times a source from when its bytes were first counted', async () => {
    const swarms = [{ id: 1, length: 6_000 * MB, speed: 30 * MB }];
    const { driver } = driverOf(swarms);
    const warm = driver.warmSource.getMockImplementation()!;
    let warmed = 0;
    // Asking for its whole opening takes a while, in which it downloads on
    driver.warmSource.mockImplementation(async (...args) => {
      if (++warmed === 2) await new Promise(resolve => setTimeout(resolve, 1_500));
      return warm(...args);
    });
    const { standings } = await race(swarms, 1, { driver }).result;
    // 30 MB/s of a file of 1 MB per second of film
    expect(standings[0]!.speed).toBeGreaterThan(24);
    expect(standings[0]!.speed).toBeLessThan(33);
  });

  it('waits for a stored opening, not for bytes scattered over the file', async () => {
    const { result } = race([
      { id: 1, length: 6_000 * MB, speed: 90 * MB, scattered: true },
      { id: 2, length: 6_000 * MB, speed: 10 * MB },
    ]);
    expect((await result).target?.source.id).toBe(2);
  });

  it('gives the place of a source that cannot be opened to the next one', async () => {
    const { result, claims } = race(
      [
        { id: 1, length: 6_000 * MB, speed: 50 * MB },
        { id: 2, length: 6_000 * MB, speed: 50 * MB },
      ],
      1,
      {
        targetOf: async (source: { id: number }) => {
          if (source.id === 1) throw new Error('dead link');
          return { source, filePath: 'a.mkv', matchKind: 'movie' };
        },
      }
    );
    expect(await result).toMatchObject({ target: { source: { id: 2 } }, dropped: [1] });
    expect([...claims]).toEqual(['2|m:1']);
  });

  it('asks for a new link only once the other sources ran out', async () => {
    const opened: string[] = [];
    const queue: unknown[] = [1, 2].map(id => ({ id, size: 6_000 * MB }));
    const { result } = race(
      [
        { id: 1, length: 6_000 * MB, speed: 50 * MB },
        { id: 2, length: 6_000 * MB, speed: 50 * MB },
      ],
      1,
      {
        next: async () => queue.shift(),
        later: (source: unknown) => queue.push(source),
        targetOf: async (source: { id: number }, link: { renewLink?: boolean }) => {
          opened.push(`${source.id}:${link.renewLink}`);
          if (source.id === 2) throw new Error('unreachable');
          if (!link.renewLink) throw new ErrorWithStatus('refused', 'source_link_expired');
          return { source, filePath: 'a.mkv', matchKind: 'movie' };
        },
      }
    );
    // Source 1 is not counted as dropped: it came back with a new link and won
    expect(await result).toMatchObject({ target: { source: { id: 1 } }, dropped: [2] });
    expect(opened).toEqual(['1:false', '2:false', '1:true']);
  });

  it('gives up on a source whose new link is refused too', async () => {
    const queue: unknown[] = [{ id: 1, size: 6_000 * MB }];
    const { result } = race([{ id: 1, length: 6_000 * MB, speed: MB }], 1, {
      next: async () => queue.shift(),
      later: (source: unknown) => queue.push(source),
      targetOf: async () => {
        throw new ErrorWithStatus('refused', 'source_link_expired');
      },
    });
    expect(await result).toEqual({ standings: [], dropped: [1] });
  });

  it('gives the place of a download that ended to the next one at once', async () => {
    const { result, driver } = race(
      [
        { id: 1, length: 6_000 * MB, speed: 0 },
        { id: 2, length: 6_000 * MB, speed: 50 * MB },
      ],
      1
    );
    const health = driver.getPlaybackHealth.getMockImplementation()!;
    let asked = 0;
    driver.getPlaybackHealth.mockImplementation(async id =>
      id === 1 && ++asked > 1 ? ({ fileLength: 6_000 * MB } as never) : health(id)
    );
    const startedAt = Date.now();
    expect(await result).toMatchObject({ target: { source: { id: 2 } }, dropped: [1] });
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });

  it.each([
    ['http', 6_000],
    ['torrent', 12_000],
  ])(
    'drops a silent %s source for the next one after %d ms',
    async (transport, patience) => {
      const queue: unknown[] = [1, 2].map(id => ({ id, size: 6_000 * MB, transport }));
      const { result } = race(
        [
          { id: 1, length: 6_000 * MB, speed: 0 },
          { id: 2, length: 6_000 * MB, speed: 50 * MB },
        ],
        1,
        { next: async () => queue.shift() }
      );
      const startedAt = Date.now();
      expect(await result).toMatchObject({ target: { source: { id: 2 } }, dropped: [1] });
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(patience);
      expect(Date.now() - startedAt).toBeLessThan(patience + 3_000);
    },
    20_000
  );

  it('never lets a file too small for the title win', async () => {
    const { result } = race([
      { id: 1, length: 6_000, speed: MB },
      { id: 2, length: 6_000 * MB, speed: 20 * MB },
    ]);
    expect((await result).target?.source.id).toBe(2);
  });

  it('ends without a winner when no source can be opened', async () => {
    const { result } = race([{ id: 1, length: MB, speed: 0 }], 5, { targetOf: async () => null });
    expect(await result).toEqual({ standings: [], dropped: [1] });
  });

  it('keeps the claim of the link another race of the start plays', async () => {
    const swarms = [{ id: 1, length: 6_000 * MB, speed: 30 * MB }];
    const { driver, claims } = driverOf(swarms);
    const warm = driver.warmSource.getMockImplementation()!;
    // Slow enough for both to claim the link before either plays it
    driver.warmSource.mockImplementation(async (...args) => {
      if (args[2] === 'm:1') await new Promise(resolve => setTimeout(resolve, 600));
      return warm(...args);
    });
    const held = new Map<number, number>();
    let playing: number | undefined;
    const firstLink = {
      playing: () => playing !== undefined,
      hold: ({ id }: { id: number }) => void held.set(id, (held.get(id) ?? 0) + 1),
      letGo: ({ id }: { id: number }) => {
        held.set(id, held.get(id)! - 1);
        return held.get(id) === 0;
      },
      play: ({ source }: { source: { id: number } }) => {
        if (playing !== undefined) return false;
        playing = source.id;
        return true;
      },
      accepts: () => true,
      worthwhile: () => false,
      ownerKey: 'better-video:1',
    };
    const one = () => {
      const queue: unknown[] = [{ id: 1, size: 6_000 * MB, transport: 'http' }];
      return race(swarms, 1, { driver, firstLink, next: async () => queue.shift() }).result;
    };
    await Promise.all([one(), one()]);
    expect(playing).toBe(1);
    expect(
      driver.warmSource.mock.calls.filter(([, , key]) => key === 'm:1').length
    ).toBeGreaterThan(1);
    expect([...claims]).toEqual(['1|m:1']);
  });

  it('lets every source go when the start is cancelled', async () => {
    const cancel = new AbortController();
    const { result, claims } = race([{ id: 1, length: 6_000 * MB, speed: MB }], 5, {
      signal: cancel.signal,
    });
    setTimeout(() => cancel.abort(), 300);
    await expect(result).rejects.toThrow();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(claims.size).toBe(0);
  });
});
