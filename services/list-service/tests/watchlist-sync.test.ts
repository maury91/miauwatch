import type { WatchlistRef } from '@miauwatch/service-contracts';
import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';

import { createAssociationTables, findAssociation, updateSettings } from '../src/association-store';
import { type TraktClient, TraktProviderError } from '../src/trakt-client';
import { TraktConnections } from '../src/trakt-connections';
import { WatchlistSync } from '../src/watchlist-sync';

const movie = (mediaId: number): WatchlistRef => ({ mediaType: 'movie', mediaId });

/** A title Trakt doesn't have. */
const UNKNOWN = 404;

const setup = () => {
  const database = new Database(':memory:');
  createAssociationTables(database);
  database.run('CREATE TABLE playback_outbox (subject_id TEXT)');
  database
    .query(
      `INSERT INTO associations (subject_id, account_id, access_token, refresh_token, expires_at, connection_id)
       VALUES ('user', 'account', '#token', '#refresh', ?1, 'first')`
    )
    .run(Date.now() + 86_400_000);
  let remote: WatchlistRef[] = [movie(1), movie(2)];
  let duringRead: (() => Promise<unknown>) | undefined;
  const client = {
    watchlist: async () => {
      const read = [...remote];
      await duringRead?.();
      return read;
    },
    addToWatchlist: async ({ tmdbId }: { tmdbId: number }) => {
      if (tmdbId === UNKNOWN) return false;
      remote = [...remote, movie(tmdbId)];
      return true;
    },
    removeFromWatchlist: async ({ tmdbId }: { tmdbId: number }) =>
      (remote = remote.filter(({ mediaId }) => mediaId !== tmdbId)),
  } as unknown as TraktClient;
  let suspended = false;
  const signal = new AbortController().signal;
  const access = () => (suspended ? null : signal);
  const seal = (value: string) => `#${value}`;
  const open = (value: string) => value.slice(1);
  const connections = new TraktConnections(database, () => client, seal, open, access);
  return {
    database,
    sync: new WatchlistSync({ database, client: () => client, connections, seal, open, access }),
    setRemote: (items: WatchlistRef[]) => (remote = items),
    whileReading: (run: typeof duringRead) => (duringRead = run),
    remote: () => remote,
    client,
    suspend: () => (suspended = true),
    resume: () => (suspended = false),
    refuse: (at: number | null) =>
      database.query('UPDATE associations SET refused_at = ?1').run(at),
    association: () => findAssociation(database, 'user')!,
    waiting: () => database.query('SELECT payload FROM watchlist_outbox ORDER BY seq').all().length,
  };
};

describe('watchlist sync', () => {
  it('tells what was there before only once it was acknowledged', async () => {
    const { sync, setRemote } = setup();
    const first = (await sync.read('user'))!;
    expect(first).toMatchObject({ items: [movie(1), movie(2)], previous: null });
    // Not taken over: nothing counts as having been there
    const second = (await sync.read('user'))!;
    expect(second.previous).toBeNull();
    sync.acknowledge('user', first.revision);
    expect((await sync.read('user'))!.previous).toBeNull();
    sync.acknowledge('user', (await sync.read('user'))!.revision);
    setRemote([movie(2)]);
    expect(await sync.read('user')).toMatchObject({
      items: [movie(2)],
      previous: [movie(1), movie(2)],
    });
  });

  it('lets a revision be taken over only while it stands, and what it removes be added again', async () => {
    const { sync, database, setRemote } = setup();
    sync.acknowledge('user', (await sync.read('user'))!.revision);
    setRemote([movie(2)]);
    const { revision } = (await sync.read('user'))!;
    expect(sync.claim('user', 'another', [movie(1)])).toBe(false);
    expect(sync.claim('user', revision, [movie(1)])).toBe(true);
    // The backend stopped before it acknowledged, and the title is back: it is new
    setRemote([movie(1), movie(2)]);
    const again = (await sync.read('user'))!;
    expect(again.previous).toEqual([movie(2)]);
    updateSettings(database, 'user', { syncWatchlist: false });
    expect(sync.claim('user', again.revision, [])).toBe(false);
  });

  it('has removals that were not finished done again, until acknowledged', async () => {
    const { sync, setRemote } = setup();
    sync.acknowledge('user', (await sync.read('user'))!.revision);
    setRemote([]);
    const read = async () => (await sync.read('user'))!;
    // The backend stopped before it removed them, or after the first
    for (let attempt = 0; attempt < 2; attempt++) {
      const { previous, revision } = await read();
      expect(previous).toEqual([movie(1), movie(2)]);
      expect(sync.claim('user', revision, previous!)).toBe(true);
    }
    // Added here again and sent: no longer one to remove
    await sync.send('user', movie(1), 'add');
    setRemote([]);
    const last = await read();
    expect(last.previous).toEqual([movie(2), movie(1)]);
    sync.claim('user', last.revision, last.previous!);
    sync.acknowledge('user', last.revision);
    expect((await read()).previous).toEqual([]);
  });

  it('counts what was sent as known, so adding a title again is no removal', async () => {
    const { sync } = setup();
    sync.acknowledge('user', (await sync.read('user'))!.revision);
    expect(await sync.send('user', movie(1), 'remove')).toBe(true);
    expect((await sync.read('user'))!.previous).toEqual([movie(2)]);
    await sync.send('user', movie(3), 'add');
    expect(await sync.read('user')).toMatchObject({
      items: [movie(2), movie(3)],
      previous: [movie(2), movie(3)],
    });
  });

  it('discards a read that a change overtook, before or after it ended', async () => {
    const { sync, whileReading } = setup();
    whileReading(() => sync.send('user', movie(1), 'remove'));
    expect(await sync.read('user')).toBeNull();
    whileReading(undefined);
    const { revision } = (await sync.read('user'))!;
    await sync.send('user', movie(2), 'remove');
    sync.acknowledge('user', revision);
    expect((await sync.read('user'))!.previous).toBeNull();
  });

  it('exchanges nothing while it is off or the user is suspended, and starts over once on', async () => {
    const { sync, database, suspend } = setup();
    sync.acknowledge('user', (await sync.read('user'))!.revision);
    updateSettings(database, 'user', { syncWatchlist: false });
    expect(await sync.read('user')).toBeNull();
    expect(await sync.send('user', movie(9), 'add')).toBe(false);
    updateSettings(database, 'user', { syncWatchlist: true });
    expect((await sync.read('user'))!.previous).toBeNull();
    suspend();
    expect(await sync.read('user')).toBeNull();
    expect(await sync.send('user', movie(9), 'add')).toBe(false);
  });

  it("doesn't count a title Trakt doesn't know as one it had", async () => {
    const { sync, waiting } = setup();
    sync.acknowledge('user', (await sync.read('user'))!.revision);
    expect(await sync.send('user', movie(UNKNOWN), 'add')).toBe(true);
    expect((await sync.read('user'))!.previous).toEqual([movie(1), movie(2)]);
    expect(waiting()).toBe(0);
  });

  it.each(['refused', 'suspended'] as const)(
    'keeps the last change of each title made while %s, and sends it before the next read',
    async reason => {
      const { sync, refuse, suspend, resume, remote, waiting } = setup();
      if (reason === 'refused') refuse(1);
      else suspend();
      expect(await sync.send('user', movie(7), 'add')).toBe(false);
      await sync.send('user', movie(1), 'remove');
      await sync.send('user', movie(8), 'remove');
      await sync.send('user', movie(8), 'add');
      expect({ waiting: waiting(), remote: remote() }).toEqual({
        waiting: 3,
        remote: [movie(1), movie(2)],
      });
      if (reason === 'refused') refuse(null);
      else resume();
      expect((await sync.read('user'))!.items).toEqual([movie(2), movie(7), movie(8)]);
      expect(waiting()).toBe(0);
    }
  );

  it('keeps nothing while the lists are apart, and forgets what waited once they are', async () => {
    const { sync, refuse, database, waiting } = setup();
    refuse(1);
    await sync.send('user', movie(7), 'add');
    updateSettings(database, 'user', { syncWatchlist: false });
    expect(waiting()).toBe(0);
    await sync.send('user', movie(7), 'add');
    expect(waiting()).toBe(0);
  });

  it('keeps a change Trakt could not take, and tells the failure until it can', async () => {
    const { sync, client, association, waiting } = setup();
    const { addToWatchlist } = client;
    client.addToWatchlist = async () => {
      throw new TraktProviderError('Trakt API 503: ', 503);
    };
    await expect(sync.send('user', movie(7), 'add')).rejects.toThrow('503');
    expect(waiting()).toBe(1);
    expect(association().watchlist_failing_since).not.toBeNull();
    client.addToWatchlist = addToWatchlist;
    expect((await sync.read('user'))!.items).toContainEqual(movie(7));
    expect(association().watchlist_failing_since).toBeNull();
  });

  it('keeps a change when Trakt turns out to refuse the account, without rejecting', async () => {
    const { sync, client, association, waiting } = setup();
    const refused = async () => {
      throw new TraktProviderError('Trakt API 401: ', 401);
    };
    client.addToWatchlist = refused;
    client.refreshToken = refused;
    expect(await sync.send('user', movie(7), 'add')).toBe(false);
    expect(association().refused_at).not.toBeNull();
    expect(waiting()).toBe(1);
  });

  it('keeps a change that was never sent, as the token could not be refreshed', async () => {
    const { sync, client, database, waiting } = setup();
    database.run('UPDATE associations SET expires_at = 1');
    client.refreshToken = async () => {
      throw new TraktProviderError('Trakt API 400: ', 400, 'invalid_request');
    };
    await expect(sync.send('user', movie(7), 'add')).rejects.toThrow('400');
    expect(waiting()).toBe(1);
  });

  it('sends nothing once turned off while the token was renewed', async () => {
    const { sync, client, database, remote } = setup();
    database.run('UPDATE associations SET expires_at = 1');
    client.refreshToken = async () => {
      updateSettings(database, 'user', { syncWatchlist: false });
      return { access_token: 'new', refresh_token: 'new', expires_in: 86_400 } as never;
    };
    expect(await sync.send('user', movie(7), 'add')).toBe(false);
    expect(remote()).toEqual([movie(1), movie(2)]);
  });

  it("doesn't tell a failure of what was turned off meanwhile", async () => {
    const { sync, client, database, association } = setup();
    client.addToWatchlist = async () => {
      updateSettings(database, 'user', { syncWatchlist: false });
      throw new TraktProviderError('Trakt API 503: ', 503);
    };
    await expect(sync.send('user', movie(7), 'add')).rejects.toThrow('503');
    expect(association().watchlist_failing_since).toBeNull();
  });

  it('drops a change Trakt rejects, and sends the next', async () => {
    const { sync, client, remote, waiting } = setup();
    client.removeFromWatchlist = async () => {
      throw new TraktProviderError('Trakt API 422: ', 422);
    };
    expect(await sync.send('user', movie(1), 'remove')).toBe(true);
    expect(await sync.send('user', movie(7), 'add')).toBe(true);
    expect(remote()).toEqual([movie(1), movie(2), movie(7)]);
    expect(waiting()).toBe(0);
  });
});
