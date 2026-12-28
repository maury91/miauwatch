import type { PlaybackProgress } from '@miauwatch/service-contracts';
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';

import { createAssociationTables, findAssociation, updateSettings } from '../src/association-store';
import { PlaybackSync } from '../src/playback-sync';
import { type TraktClient, TraktProviderError, type WatchedPlay } from '../src/trakt-client';
import { TraktConnections } from '../src/trakt-connections';

const update: PlaybackProgress = {
  playable: { kind: 'movie', mediaId: 123 },
  positionSeconds: 20,
  durationSeconds: 100,
  state: 'playing',
};
const setupTest = () => {
  const database = new Database(':memory:');
  createAssociationTables(database);
  const connect = (id: string) =>
    database
      .query(
        `INSERT INTO associations (subject_id, account_id, access_token, refresh_token, expires_at, connection_id)
         VALUES ('user', 'account', 'sealed:token', 'sealed:refresh', ?1, ?2)`
      )
      .run(Date.now() + 90 * 24 * 60 * 60_000, id);
  connect('first');
  const writes: PlaybackProgress[] = [];
  let reads = 0;
  const client = {
    watchedHistory: async () => [],
    nextEpisodes: async () => [],
    playback: async () => {
      reads++;
      return [{ ...update, state: 'paused', updatedAt: '2026-10-04T10:00:00Z' }];
    },
    scrobble: async (value: PlaybackProgress) => {
      writes.push(value);
      return null;
    },
    refreshToken: async () => ({
      access_token: 'renewed',
      refresh_token: 'refresh-2',
      expires_in: 7 * 24 * 60 * 60,
    }),
  } as unknown as TraktClient;
  let access: AbortController | null = new AbortController();
  const activeAccess = () => access?.signal ?? null;
  const seal = (value: string) => `sealed:${value}`;
  const open = (value: string) => value.slice(7);
  const create = () =>
    new PlaybackSync({
      database,
      client: () => client,
      connections: new TraktConnections(database, () => client, seal, open, activeAccess),
      seal,
      open,
      access: activeAccess,
    });
  return {
    database,
    sync: create(),
    create,
    client,
    writes,
    suspend: () => {
      access?.abort();
      access = null;
    },
    resume: () => (access = new AbortController()),
    reads: () => reads,
    setConnection: (id: string | null) => {
      database.run('DELETE FROM associations');
      if (id) connect(id);
    },
    association: () => findAssociation(database, 'user')!,
    queued: () =>
      (database.query('SELECT COUNT(*) AS count FROM playback_outbox').get() as { count: number })
        .count,
  };
};

const play = (id: string, updatedAt: string, mediaId = 123): WatchedPlay => ({
  playable: { kind: 'movie', mediaId },
  positionSeconds: 1,
  durationSeconds: 1,
  state: 'completed',
  updatedAt,
  historyId: id,
});

describe('background playback sync', () => {
  it('acknowledges immediately, coalesces frequent updates, and sends pause and completion', async () => {
    const { sync, writes } = setupTest();
    expect(sync.write('user', update)).toBe(true);
    sync.write('user', { ...update, positionSeconds: 25 });
    expect(writes).toEqual([]);
    await sync.tick();
    expect(writes.map(value => value.positionSeconds)).toEqual([25]);
    sync.write('user', update);
    await sync.tick();
    expect(writes.length).toBe(1);
    sync.write('user', { ...update, state: 'paused' });
    await sync.tick();
    sync.write('user', { ...update, state: 'completed' });
    await sync.tick();
    expect(writes.map(value => value.state)).toEqual(['playing', 'paused', 'completed']);
  });

  it('persists encrypted pending updates and resumes them after worker restart', async () => {
    const { sync, database, create, writes } = setupTest();
    sync.write('user', { ...update, state: 'paused' });
    const row = database.query('SELECT payload FROM playback_outbox').get() as { payload: string };
    expect(row.payload.startsWith('sealed:')).toBe(true);
    await create().tick();
    expect(writes.length).toBe(1);
    expect(database.query('SELECT COUNT(*) AS count FROM playback_outbox').get()).toEqual({
      count: 0,
    });
  });

  it('retains failed updates for retry after restart', async () => {
    const { sync, database, create, client, writes } = setupTest();
    client.scrobble = async () => {
      throw new Error('unavailable');
    };
    sync.write('user', update);
    await sync.tick();
    expect(database.query('SELECT COUNT(*) AS count FROM playback_outbox').get()).toEqual({
      count: 1,
    });
    client.scrobble = async value => {
      writes.push(value);
      return null;
    };
    await create().tick();
    expect(writes.length).toBe(1);
  });

  it('serves background snapshots without provider calls and discards disconnected account work', async () => {
    const { sync, reads, writes, setConnection } = setupTest();
    expect(sync.read('user')).toEqual([]);
    await sync.tick();
    expect(sync.read('user').length).toBe(1);
    await sync.tick();
    expect(reads()).toBe(1);
    sync.write('user', update);
    expect(sync.read('user')).toEqual([]);
    setConnection(null);
    expect(sync.read('user')).toEqual([]);
    await sync.tick();
    expect(writes).toEqual([]);
    setConnection('second');
    expect(sync.read('user')).toEqual([]);
  });

  it('does not lose an update received while the provider is processing an older position', async () => {
    const { sync, client, database } = setupTest();
    client.scrobble = async () => {
      sync.write('user', { ...update, state: 'paused', positionSeconds: 50 });
      return null;
    };
    sync.write('user', update);
    await sync.tick();
    expect(database.query('SELECT COUNT(*) AS count FROM playback_outbox').get()).toEqual({
      count: 1,
    });
    expect(sync.read('user')).toEqual([]);
  });

  it('rejects a snapshot fetched under a replaced connection', async () => {
    const { sync, client, setConnection } = setupTest();
    client.playback = async () => {
      setConnection('second');
      return [];
    };
    await sync.tick();
    expect(sync.read('user')).toEqual([]);
  });

  it('lets a newer Trakt completion replace paused playback', async () => {
    const { sync, client } = setupTest();
    client.watchedHistory = async () => [play('1', '2026-10-04T11:00:00Z')];
    await sync.tick();
    expect(sync.read('user')[0].state).toBe('completed');
  });

  it('exchanges nothing for a suspended user and sends what waited once resumed', async () => {
    const { sync, suspend, resume, writes, reads } = setupTest();
    sync.write('user', { ...update, state: 'completed' });
    suspend();
    await sync.tick();
    expect(writes).toEqual([]);
    expect(reads()).toBe(0);
    resume();
    await sync.tick();
    expect(writes.length).toBe(1);
  });

  it.each(['playback', 'watchedHistory', 'nextEpisodes'] as const)(
    'stops an import at %s when the user is suspended, and imports again once resumed',
    async stage => {
      const { sync, client, suspend, resume, reads } = setupTest();
      const calls: string[] = [];
      const stages = ['playback', 'watchedHistory', 'nextEpisodes'] as const;
      const originals = stages.map(name => client[name]);
      for (const name of stages)
        client[name] = (async () => {
          calls.push(name);
          if (name === stage) suspend();
          return [];
        }) as never;
      await sync.tick();
      expect(calls).toEqual(stages.slice(0, stages.indexOf(stage) + 1));

      stages.forEach((name, index) => (client[name] = originals[index] as never));
      resume();
      await sync.tick();
      expect(reads()).toBe(1);
      expect(sync.read('user').length).toBe(1);
    }
  );

  it('keeps an export that was under way when the user was suspended, and sends it at once on return', async () => {
    const { sync, client, suspend, resume, writes } = setupTest();
    const { scrobble } = client;
    client.scrobble = async (_update, _token, signal) => {
      suspend();
      signal!.throwIfAborted();
      return null;
    };
    sync.write('user', { ...update, state: 'completed' });
    await sync.tick();
    client.scrobble = scrobble;
    resume();
    await sync.tick();
    expect(writes.length).toBe(1);
  });
});

describe('playback sync settings and failures', () => {
  afterEach(() => setSystemTime());

  it('sends nothing and forgets what waited once sending is off, and imports nothing once that is off', async () => {
    const { sync, database, writes, reads, queued } = setupTest();
    sync.write('user', update);
    updateSettings(database, 'user', { scrobble: false });
    expect(queued()).toBe(0);
    expect(sync.write('user', update)).toBe(false);
    await sync.tick();
    expect(writes).toEqual([]);
    expect(sync.read('user').length).toBe(1);
    updateSettings(database, 'user', { syncHistory: false });
    expect(sync.read('user')).toEqual([]);
    sync.hurry('user');
    await sync.tick();
    expect(reads()).toBe(1);
  });

  it('waits longer after each failure, up to an hour, and starts over after a success', async () => {
    const { sync, client, association } = setupTest();
    const attempts: number[] = [];
    const { playback } = client;
    client.playback = async () => {
      attempts.push(Date.now());
      throw new TraktProviderError('Trakt API 503: ', 503);
    };
    const start = Date.now();
    let now = start;
    while (attempts.length < 9) {
      setSystemTime(new Date(now));
      await sync.tick();
      now += 5_000;
    }
    const minutes = attempts.slice(1).map((at, index) => (at - attempts[index]) / 60_000);
    [1, 2, 4, 8, 16, 32, 60, 60].forEach((expected, index) => {
      expect(minutes[index]).toBeGreaterThanOrEqual(expected * 0.8);
      expect(minutes[index]).toBeLessThanOrEqual(expected + 0.1);
    });
    expect(association().import_failing_since).toBe(start);
    client.playback = playback;
    sync.hurry('user');
    await sync.tick();
    expect(association().import_failing_since).toBeNull();
    expect(association().last_success_at).toBe(Date.now());
  });

  it.each([400, 404, 422])(
    'drops an update Trakt answers %d to, and sends the next',
    async status => {
      const { sync, client, writes, queued } = setupTest();
      const { scrobble } = client;
      client.scrobble = async (...args) => {
        if (args[0].positionSeconds === 1) throw new TraktProviderError('no', status);
        return scrobble(...args);
      };
      sync.write('user', { ...update, positionSeconds: 1, state: 'completed' });
      sync.write('user', { ...update, positionSeconds: 2, state: 'completed' });
      await sync.tick();
      expect(writes.map(value => value.positionSeconds)).toEqual([2]);
      expect(queued()).toBe(0);
    }
  );

  it("keeps updates when the server's Trakt app is refused", async () => {
    const { sync, client, queued } = setupTest();
    client.scrobble = async () => {
      throw new TraktProviderError('Trakt API 403: ', 403);
    };
    sync.write('user', update);
    await sync.tick();
    expect(queued()).toBe(1);
  });

  it('refreshes a token Trakt refuses once, then sends', async () => {
    const { sync, client, association, writes } = setupTest();
    const { scrobble } = client;
    client.scrobble = async (value, token) => {
      if (token === 'token') throw new TraktProviderError('Trakt API 401: ', 401);
      return scrobble(value, token);
    };
    sync.write('user', update);
    await sync.tick();
    expect(writes.length).toBe(1);
    expect(association()).toMatchObject({ access_token: 'sealed:renewed', refused_at: null });
  });

  it('stops asking Trakt once it refuses the refresh, and keeps what waits', async () => {
    const { sync, client, association, queued, reads } = setupTest();
    let refreshes = 0;
    client.scrobble = async () => {
      throw new TraktProviderError('Trakt API 401: ', 401);
    };
    client.refreshToken = async () => {
      refreshes++;
      throw new TraktProviderError('Trakt API 400: ', 400, 'invalid_grant');
    };
    sync.write('user', update);
    await sync.tick();
    await sync.tick();
    expect(association().refused_at).not.toBeNull();
    expect({ refreshes, reads: reads(), queued: queued() }).toEqual({
      refreshes: 1,
      reads: 0,
      queued: 1,
    });
  });

  it('does not blame the user for a wrong client id', async () => {
    const { sync, client, association } = setupTest();
    client.playback = async () => {
      throw new TraktProviderError('Trakt API 401: ', 401);
    };
    client.refreshToken = async () => {
      throw new TraktProviderError('Trakt API 401: ', 401, 'invalid_client');
    };
    await sync.tick();
    expect(association().refused_at).toBeNull();
    expect(association().import_failing_since).not.toBeNull();
  });

  it.each([
    [403, undefined],
    [400, 'invalid_request'],
    [500, undefined],
  ])('keeps the connection when a refresh fails with %p %p', async (status, code) => {
    const { sync, client, association } = setupTest();
    client.playback = async () => {
      throw new TraktProviderError('Trakt API 401: ', 401);
    };
    client.refreshToken = async () => {
      throw new TraktProviderError('Trakt API: ', status, code);
    };
    await sync.tick();
    expect(association().refused_at).toBeNull();
  });

  it('keeps an update that was never sent, as the token could not be refreshed', async () => {
    const { sync, client, database, writes, queued } = setupTest();
    database.run('UPDATE associations SET expires_at = 1');
    client.refreshToken = async () => {
      throw new TraktProviderError('Trakt API 400: ', 400, 'invalid_request');
    };
    sync.write('user', { ...update, state: 'completed' });
    await sync.tick();
    expect({ writes, queued: queued() }).toEqual({ writes: [], queued: 1 });
  });

  it('gives the connection up when Trakt refuses the refresh without a reason', async () => {
    const { sync, client, association } = setupTest();
    client.playback = client.refreshToken = async () => {
      throw new TraktProviderError('Trakt API 401: ', 401);
    };
    await sync.tick();
    expect(association().refused_at).not.toBeNull();
  });

  it('keeps an import failing while sending works, and sending while the import waits', async () => {
    const { sync, client, database, association, writes } = setupTest();
    client.playback = async () => {
      throw new TraktProviderError('Trakt API 503: ', 503);
    };
    await sync.tick();
    const since = association().import_failing_since;
    expect(since).not.toBeNull();
    sync.write('user', { ...update, state: 'completed' });
    await sync.tick();
    expect(writes.length).toBe(1);
    expect(association()).toMatchObject({
      import_failing_since: since,
      export_failing_since: null,
      last_success_at: expect.any(Number),
    });
    updateSettings(database, 'user', { syncHistory: false });
    expect(association().import_failing_since).toBeNull();
  });

  it('drops updates nobody could send for 90 days', async () => {
    const { sync, suspend, queued } = setupTest();
    suspend();
    sync.write('user', update);
    setSystemTime(new Date(Date.now() + 91 * 24 * 60 * 60_000));
    await sync.tick();
    expect(queued()).toBe(0);
  });
});

describe('plays for the backend', () => {
  afterEach(() => setSystemTime());

  it('hands over the whole history once, then only new plays, until acknowledged', async () => {
    const { sync, client, database } = setupTest();
    const asked: Array<string | undefined> = [];
    let history = [play('1', '2026-10-01T10:00:00Z'), play('2', '2026-10-02T10:00:00Z')];
    client.watchedHistory = async (_token, since) => {
      asked.push(since);
      return history.filter(({ updatedAt }) => !since || updatedAt >= since);
    };
    await sync.tick();
    const plays = sync.plays('user', 10);
    expect(plays.map(({ id }) => id)).toEqual(['1', '2']);
    expect(plays[0]).toEqual({
      seq: 1,
      id: '1',
      playable: { kind: 'movie', mediaId: 123 },
      watchedAt: '2026-10-01T10:00:00Z',
      sent: false,
    });
    expect(sync.plays('user', 1).map(({ id }) => id)).toEqual(['1']);
    const stored = database.query('SELECT payload FROM trakt_plays').get() as { payload: string };
    expect(stored.payload.startsWith('sealed:')).toBe(true);
    sync.acknowledgePlays(
      'user',
      plays.map(({ seq }) => seq)
    );

    history = [...history, play('3', '2026-10-02T10:00:00Z', 9), play('4', '2026-10-03T10:00:00Z')];
    sync.hurry('user');
    await sync.tick();
    expect(asked).toEqual([undefined, '2026-10-02T10:00:00Z']);
    expect(sync.plays('user', 10).map(({ id }) => id)).toEqual(['3', '4']);
    // Nothing of it goes into the entries served as progress
    expect(JSON.stringify(sync.read('user'))).not.toContain('historyId');
  });

  it('hands over later plays past one that is kept, and only those of this connection', async () => {
    const { sync, client, setConnection } = setupTest();
    client.watchedHistory = async () =>
      ['1', '2', '3'].map(id => play(id, `2026-10-0${id}T10:00:00Z`));
    await sync.tick();
    const [first, second] = sync.plays('user', 2);
    sync.acknowledgePlays('user', [second.seq]);
    expect(sync.plays('user', 10, first.seq).map(({ id }) => id)).toEqual(['3']);
    expect(sync.plays('user', 10).map(({ id }) => id)).toEqual(['1', '3']);
    setConnection('second');
    expect(sync.plays('user', 10)).toEqual([]);
  });

  it('drops the history that waits once it is not imported, keeps what was sent, and reads it all again later', async () => {
    const { sync, client, database } = setupTest();
    client.scrobble = async () => '9';
    client.watchedHistory = async () => [play('1', '2026-10-01T10:00:00Z')];
    sync.write('user', { ...update, state: 'completed' });
    expect(sync.isImporting('user')).toBe(true);
    await sync.tick();
    expect(sync.isImporting('user')).toBe(false);
    expect(sync.plays('user', 10).map(({ id }) => id)).toEqual(['9', '1']);
    updateSettings(database, 'user', { syncHistory: false });
    sync.forgetHistory('user');
    expect(sync.plays('user', 10).map(({ id }) => id)).toEqual(['9']);
    updateSettings(database, 'user', { syncHistory: true });
    expect(sync.isImporting('user')).toBe(true);
    await sync.tick();
    expect(sync.plays('user', 10).map(({ id }) => id)).toEqual(['9', '1']);
  });

  it('says that it imports also for later reads, from when one is due until it ends', async () => {
    const { sync, client } = setupTest();
    await sync.tick();
    expect(sync.isImporting('user')).toBe(false);
    setSystemTime(new Date(Date.now() + 61_000));
    expect(sync.isImporting('user')).toBe(true);
    let during: boolean | undefined;
    client.watchedHistory = async () => {
      during = sync.isImporting('user');
      return [];
    };
    await sync.tick();
    expect(during).toBe(true);
    expect(sync.isImporting('user')).toBe(false);
  });

  it('reads the whole history again for a connection that imported before plays were kept', async () => {
    const { sync, client, database } = setupTest();
    client.watchedHistory = async () => [play('1', '2026-10-01T10:00:00Z')];
    await sync.tick();
    database.run('UPDATE associations SET history_imported = 0');
    database.run('DELETE FROM trakt_plays');
    let since: string | undefined = 'unset';
    client.watchedHistory = async (_token, from) => {
      since = from;
      return [play('1', '2026-10-01T10:00:00Z')];
    };
    sync.hurry('user');
    await sync.tick();
    expect(since).toBeUndefined();
    expect(sync.plays('user', 10).length).toBe(1);
  });

  it('names the play a completion became, with the time it was reported here', async () => {
    const { sync, client } = setupTest();
    const reported = new Date('2026-10-05T20:00:00.000Z');
    setSystemTime(reported);
    sync.write('user', { ...update, state: 'completed' });
    // Sent hours later
    setSystemTime(new Date('2026-10-05T23:00:00.000Z'));
    client.scrobble = async () => '77';
    await sync.tick();
    expect(sync.plays('user', 10)).toEqual([
      {
        seq: 1,
        id: '77',
        playable: update.playable,
        watchedAt: reported.toISOString(),
        sent: true,
      },
    ]);
  });
});
