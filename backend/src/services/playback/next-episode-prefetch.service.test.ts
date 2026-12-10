jest.mock('@logger');

import type { PlaybackGrant } from '@entities/playback-grant.entity';

import {
  NEXT_EPISODE_HUNT,
  type NextEpisodePrefetchDependencies,
  type NextEpisodePrefetchEvent,
  NextEpisodePrefetchService,
} from './next-episode-prefetch.service';

const episode = {
  kind: 'episode' as const,
  showMediaId: 321518,
  seasonNumber: 1,
  episodeNumber: 7,
};
const playableKey = 'e:321518:1:7';
const target = (id: number) => ({
  source: { id },
  filePath: `Show.S01E07.${id}.mkv`,
  matchKind: 'single' as const,
});
const grant = (sourceId: number) =>
  ({ sourceId, userId: 'viewer', playableKind: 'episode', playableKey }) as PlaybackGrant;
const ownerKey = `next:viewer:${playableKey}`;

/** Lets the prefetch's awaited steps run. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

const setupTest = ({
  audioLanguage,
  playable = [] as number[],
  ranking = [] as number[],
  probes = {} as Record<number, string[]>,
  huntFinds = null as number | null,
}: {
  audioLanguage?: string;
  /** Sources whose file plays (the grant's own included). */
  playable?: number[];
  /** The sources preparation offers, best first. */
  ranking?: number[];
  /** Stored probes' audio languages, by source. */
  probes?: Record<number, string[]>;
  huntFinds?: number | null;
} = {}) => {
  const sessions = {
    preparedSession: jest.fn(() => ({
      userId: 'viewer',
      sessionId: 'tv',
      playable: episode,
      preferences: {
        quality: 'auto' as const,
        allowHevc: false,
        ...(audioLanguage ? { audioLanguage } : {}),
      },
    })),
    notePrefetched: jest.fn(),
  };
  const preparation = {
    prepare: jest.fn(
      async (
        _playable: unknown,
        options: { avoidSourceIds?: readonly number[]; sourceId?: number }
      ) => {
        const id =
          options.sourceId ?? ranking.find(item => !options.avoidSourceIds?.includes(item));
        if (id === undefined) return { source: null, target: null, state: 'cold', exhausted: true };
        return {
          source: { id },
          target: playable.includes(id) ? target(id) : null,
          state: 'cold',
        };
      }
    ),
  };
  const downloads = {
    predownload: jest.fn().mockResolvedValue(true),
    releaseClaims: jest.fn().mockResolvedValue(undefined),
  };
  const audioHunt = { hunt: jest.fn(async () => (huntFinds === null ? null : { id: huntFinds })) };
  const audio = {
    knownProbe: jest.fn(async (file: { source: { id: number } }) =>
      probes[file.source.id]
        ? {
            streams: probes[file.source.id].map(language => ({
              codec_type: 'audio',
              tags: { language },
            })),
          }
        : null
    ),
  };
  const remux = { requestWhenDownloaded: jest.fn() };
  const resolveGrant = jest.fn(async (given: PlaybackGrant) =>
    playable.includes(given.sourceId) ? target(given.sourceId) : null
  );
  const service = new NextEpisodePrefetchService({
    sessions,
    resolveGrant,
    preparation,
    downloads,
    audioHunt,
    audio,
    remux,
    ttlMs: 60_000,
  } as unknown as NextEpisodePrefetchDependencies);
  const events: NextEpisodePrefetchEvent[] = [];
  service.onChange(event => events.push(event));
  return { service, sessions, preparation, downloads, audioHunt, remux, resolveGrant, events };
};

describe('NextEpisodePrefetchService', () => {
  it('downloads the prepared source when it plays, and tells the player', async () => {
    const { service, downloads, sessions, events } = setupTest({ playable: [10] });

    service.start(grant(10), 'key');
    await settle();

    expect(downloads.predownload).toHaveBeenCalledWith(target(10), { kind: 'prefetch', ownerKey });
    expect(sessions.notePrefetched).toHaveBeenCalledWith('viewer', playableKey, 10);
    expect(events).toEqual([
      { userId: 'viewer', sessionId: 'tv', playable: episode, state: 'ready', sourceId: 10 },
    ]);
  });

  it('joins the prefetch under way when asked again for the episode', async () => {
    const { service, downloads, resolveGrant, remux, events } = setupTest({ playable: [10] });

    service.start(grant(10), 'key');
    service.start(grant(10), 'key');
    await settle();
    service.start(grant(10), 'another-key', { remux: true });
    await settle();

    expect(resolveGrant).toHaveBeenCalledTimes(1);
    expect(downloads.predownload).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(1);
    // A TV asking for the remux later still gets it for the file being downloaded.
    expect(remux.requestWhenDownloaded).toHaveBeenCalledWith(target(10));
  });

  it('joins the prefetch under way once its prepared session is gone', async () => {
    const { service, sessions, resolveGrant, audioHunt } = setupTest({
      audioLanguage: 'en',
      playable: [10],
      probes: { 10: ['en'] },
    });
    service.start(grant(10), 'key');
    await settle();

    // A source judged fake fails the prepared session over: it is no longer known.
    sessions.preparedSession.mockReturnValue(null as never);
    service.start(grant(10), 'key');
    await settle();

    expect(resolveGrant).toHaveBeenCalledTimes(1);
    expect(audioHunt.hunt).not.toHaveBeenCalled();
  });

  it('looks past every source that cannot play until one does', async () => {
    const { service, preparation, downloads, events } = setupTest({
      playable: [14],
      ranking: [11, 12, 13, 14],
    });

    service.start(grant(10), 'key');
    await settle();

    expect(preparation.prepare).toHaveBeenLastCalledWith(
      episode,
      expect.objectContaining({ resolveOnly: true, avoidSourceIds: [10, 11, 12, 13] })
    );
    expect(downloads.predownload).toHaveBeenCalledWith(target(14), { kind: 'prefetch', ownerKey });
    expect(events[0]).toMatchObject({ state: 'ready', sourceId: 14 });
  });

  it('tells the player once no source of the episode plays', async () => {
    const { service, downloads, events } = setupTest({ ranking: [11, 12] });

    service.start(grant(10), 'key');
    await settle();

    expect(downloads.predownload).not.toHaveBeenCalled();
    expect(events).toEqual([
      { userId: 'viewer', sessionId: 'tv', playable: episode, state: 'exhausted' },
    ]);
  });

  it('keeps a source confirmed to have the viewer’s language without searching', async () => {
    const { service, audioHunt, events } = setupTest({
      audioLanguage: 'en',
      playable: [10],
      probes: { 10: ['ja', 'en'] },
    });

    service.start(grant(10), 'key');
    await settle();

    expect(audioHunt.hunt).not.toHaveBeenCalled();
    expect(events[0]).toMatchObject({ sourceId: 10, audioLanguage: 'en', hasAudioLanguage: true });
  });

  it('searches every source for the viewer’s language and moves the download to it', async () => {
    const { service, audioHunt, downloads, sessions, events } = setupTest({
      audioLanguage: 'en',
      playable: [10, 20],
      probes: { 10: ['ja'] },
      huntFinds: 20,
    });

    service.start(grant(10), 'key');
    await settle();

    expect(audioHunt.hunt).toHaveBeenCalledWith(
      expect.objectContaining({
        playable: episode,
        preferences: expect.objectContaining({ audioLanguage: 'en' }),
        budget: NEXT_EPISODE_HUNT,
      })
    );
    expect(NEXT_EPISODE_HUNT.maxSources).toBe(Number.POSITIVE_INFINITY);
    // The prepared source downloads while the search runs, then gives way.
    expect(downloads.predownload).toHaveBeenNthCalledWith(1, target(10), expect.anything());
    expect(downloads.releaseClaims).toHaveBeenCalledWith(10, ownerKey, 'prefetch');
    expect(downloads.predownload).toHaveBeenNthCalledWith(2, target(20), expect.anything());
    expect(sessions.notePrefetched).toHaveBeenLastCalledWith('viewer', playableKey, 20);
    expect(events).toEqual([
      expect.objectContaining({ state: 'ready', sourceId: 20, hasAudioLanguage: true }),
    ]);
  });

  it('keeps the playable source when no source has the language', async () => {
    const { service, downloads, events } = setupTest({
      audioLanguage: 'en',
      playable: [10],
      probes: { 10: ['ja'] },
    });

    service.start(grant(10), 'key');
    await settle();

    expect(downloads.releaseClaims).not.toHaveBeenCalled();
    expect(events).toEqual([
      expect.objectContaining({ state: 'ready', sourceId: 10, hasAudioLanguage: false }),
    ]);
  });

  it('starts over in another language, handing the download over', async () => {
    const { service, sessions, downloads, events } = setupTest({
      playable: [10, 20],
      probes: { 20: ['en'] },
      ranking: [20],
      huntFinds: 20,
    });
    service.start(grant(10), 'key');
    await settle();

    sessions.preparedSession.mockReturnValue({
      userId: 'viewer',
      sessionId: 'tv',
      playable: episode,
      preferences: { quality: 'auto', allowHevc: false, audioLanguage: 'en' },
    });
    service.start(grant(20), 'english-key');
    await settle();

    expect(downloads.releaseClaims).toHaveBeenCalledWith(10, ownerKey, 'prefetch');
    expect(events.map(event => event.sourceId)).toEqual([10, 20]);
  });
});
