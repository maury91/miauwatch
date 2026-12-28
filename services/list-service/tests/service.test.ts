import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createClient, isContractError, localTransport, management } from '@miauwatch/contract';
import { lists } from '@miauwatch/service-contracts';
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';

import { createListService } from '../src/service';
import { coolDownTrakt } from '../src/trakt-rate-limit';

const dirs: string[] = [];
const stops: Array<() => Promise<void>> = [];

const setup = (dataDir = mkdtempSync(join(tmpdir(), 'list-service-'))) => {
  if (!dirs.includes(dataDir)) dirs.push(dataDir);
  const { service, stop } = createListService({
    dataDir,
    keyFile: join(dataDir, '.key'),
    encryptionKey: 'test-key',
  });
  stops.push(stop);
  const transport = localTransport(service);
  return {
    dataDir,
    service,
    client: createClient(lists, transport),
    admin: createClient(management, transport),
  };
};

const values = {
  TRAKT_API_URL: 'https://trakt.invalid',
  TRAKT_AUTH_URL: 'https://auth.trakt.invalid',
  TRAKT_CLIENT_ID: 'client-id',
  TRAKT_REDIRECT_URI: 'https://miauwatch.example/callback',
};

const makeReady = async (admin: ReturnType<typeof setup>['admin']) => {
  const realFetch = globalThis.fetch;
  // The prober pings Trakt; answer locally so no real network call is made.
  globalThis.fetch = (async () => Response.json([])) as unknown as typeof fetch;
  try {
    return await admin.applyConfig({ values });
  } finally {
    globalThis.fetch = realFetch;
  }
};

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('list service', () => {
  it('serves /health and reports standby until configured', async () => {
    const { service } = setup();
    const response = await service.fetch(new Request('http://x/health'));
    expect(await response.json()).toEqual({ status: 'ok', state: 'standby' });
  });

  it('rejects data-plane calls with not_configured before config is applied', async () => {
    const { client, admin } = setup();
    const error = await client.definitions({}).catch((e: unknown) => e);
    expect(isContractError(error, 'not_configured')).toBe(true);
    const status = await admin.status();
    expect(status.state).toBe('standby');
    expect(status.missingConfiguration?.length).toBeGreaterThan(0);
  });

  it('lists public definitions without a subject once configured', async () => {
    const { client, admin, service } = setup();
    const result = await makeReady(admin);
    expect(result.success).toBe(true);
    const definitions = await client.definitions({});
    expect(definitions.map(definition => definition.id)).toContain('trakt-trending');
    expect(definitions.every(definition => definition.scope === 'public')).toBe(true);
    expect((await service.fetch(new Request('http://x/health')).then(r => r.json())).state).toBe(
      'ready'
    );
  });

  it('rejects invalid popular pagination with bad_request', async () => {
    const { client, admin } = setup();
    await makeReady(admin);
    for (const input of [
      { page: 0, limit: 10 },
      { page: 1.5, limit: 10 },
      { page: 1, limit: 0 },
      { page: 1, limit: 21 },
    ]) {
      const error = await client.popularDefinitions(input).catch((e: unknown) => e);
      expect(isContractError(error, 'bad_request')).toBe(true);
    }
  });

  it('rejects progress beyond the duration and invalid list pages', async () => {
    const { client, admin } = setup();
    await makeReady(admin);
    const progressError = await client
      .syncPlayback({
        subjectId: 'user',
        progress: {
          playable: { kind: 'movie', mediaId: 1 },
          positionSeconds: 11,
          durationSeconds: 10,
          state: 'playing',
        },
      })
      .catch((e: unknown) => e);
    expect(isContractError(progressError, 'bad_request')).toBe(true);
    const pageError = await client
      .page({ listId: 'trakt-trending', page: 0 })
      .catch((e: unknown) => e);
    expect(isContractError(pageError, 'bad_request')).toBe(true);
  });

  it('maps Trakt device-token outcomes to connection states', async () => {
    const { client, admin } = setup();
    await makeReady(admin);
    const realFetch = globalThis.fetch;
    let tokenStatus = 400;
    globalThis.fetch = (async (url: string | URL) =>
      String(url).endsWith('/oauth/device/code')
        ? Response.json({
            device_code: 'device',
            user_code: 'USER',
            verification_url: 'https://trakt.tv/activate',
            expires_in: 600,
            interval: 5,
          })
        : new Response('{}', { status: tokenStatus })) as unknown as typeof fetch;
    try {
      const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
      const check = () => client.checkTraktConnection({ subjectId: 'user', authorizationId });
      expect(await check()).toEqual({ state: 'pending' });
      tokenStatus = 418;
      expect(await check()).toEqual({ state: 'denied' });
      // A terminal outcome ends the authorization.
      tokenStatus = 400;
      expect(await check()).toEqual({ state: 'expired' });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('returns false from syncWatchlist without an association', async () => {
    const { client, admin } = setup();
    await makeReady(admin);
    expect(
      await client.syncWatchlist({
        subjectId: 'nobody',
        mediaType: 'movie',
        mediaId: 1,
        operation: 'add',
      })
    ).toBe(false);
    expect(await client.traktAssociation({ subjectId: 'nobody' })).toEqual({
      connected: false,
      provider: 'trakt',
      accountId: null,
      username: null,
    });
    expect(await client.playback({ subjectId: 'nobody' })).toEqual([]);
  });

  it('accepts suspensions before it is configured, and replaces the whole set', async () => {
    const { client, dataDir } = setup();
    await client.setSuspendedSubjects({ subjectIds: ['a', 'b', 'a'] });
    await client.setSuspendedSubjects({ subjectIds: ['b', 'c'] });

    // Kept across a restart
    await stops.splice(0)[0]!();
    const database = new Database(join(dataDir, 'list-service.sqlite'), { readonly: true });
    const rows = database.query('SELECT subject_id FROM suspended_subjects ORDER BY 1').values();
    database.close();
    expect(rows).toEqual([['b'], ['c']]);
  });

  it('erases everything a user has, in every table, before it is configured', async () => {
    const { client, dataDir } = setup();
    const database = new Database(join(dataDir, 'list-service.sqlite'));
    const tables = (
      database.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]
    ).flatMap(({ name }) => {
      const columns = database.query(`PRAGMA table_info(${name})`).all() as {
        name: string;
        type: string;
      }[];
      // A table added later with a user in it is covered too
      return columns.some(column => column.name === 'subject_id') ? [{ name, columns }] : [];
    });
    expect(tables.length).toBeGreaterThanOrEqual(6);
    for (const { name, columns } of tables)
      for (const [index, subject] of ['gone', 'kept'].entries())
        database
          .query(
            `INSERT INTO ${name} (${columns.map(column => column.name).join(', ')})
             VALUES (${columns.map(() => '?').join(', ')})`
          )
          .run(
            ...columns.map(column =>
              column.name === 'subject_id'
                ? subject
                : column.type === 'INTEGER'
                  ? index
                  : `${subject}-x`
            )
          );

    await client.purgeSubject({ subjectId: 'gone' });
    await client.purgeSubject({ subjectId: 'gone' });

    for (const { name } of tables)
      expect(database.query(`SELECT subject_id FROM ${name}`).values()).toEqual([['kept']]);
    database.close();
  });

  const deviceCode = {
    device_code: 'device',
    user_code: 'USER',
    verification_url: 'https://trakt.tv/activate',
    expires_in: 600,
    interval: 5,
  };
  /** Trakt answering from `answer` by path and request body; the paths asked for are recorded. */
  const withTrakt = async (
    answer: (path: string, body: string) => Promise<unknown> | unknown,
    run: (paths: string[]) => Promise<void>
  ) => {
    const realFetch = globalThis.fetch;
    const paths: string[] = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      paths.push(path);
      return Response.json((await answer(path, String(init?.body ?? ''))) ?? {});
    }) as unknown as typeof fetch;
    try {
      await run(paths);
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  const traktAnswers = (path: string) =>
    ({
      '/oauth/device/code': deviceCode,
      '/oauth/device/token': { access_token: 'a', refresh_token: 'r', expires_in: 86_400 },
      '/users/me': { username: 'User', ids: { slug: 'user' } },
    })[path];

  it('does not connect a user erased while Trakt answered', async () => {
    const { client, admin, dataDir } = setup();
    await makeReady(admin);
    await withTrakt(
      async path => {
        if (path === '/users/me') await client.purgeSubject({ subjectId: 'user' });
        return traktAnswers(path);
      },
      async paths => {
        const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
        expect(await client.checkTraktConnection({ subjectId: 'user', authorizationId })).toEqual({
          state: 'expired',
        });
        expect(paths).toContain('/oauth/revoke');
      }
    );
    const database = new Database(join(dataDir, 'list-service.sqlite'), { readonly: true });
    for (const table of ['associations', 'authorizations'])
      expect(database.query(`SELECT * FROM ${table}`).all()).toEqual([]);
    database.close();
  });

  it('stores no authorization for a user erased while Trakt answered', async () => {
    const { client, admin, dataDir } = setup();
    await makeReady(admin);
    await withTrakt(
      async path => {
        await client.purgeSubject({ subjectId: 'user' });
        return traktAnswers(path);
      },
      async () => {
        await expect(client.beginTraktConnection({ subjectId: 'user' })).rejects.toThrow();
      }
    );
    const database = new Database(join(dataDir, 'list-service.sqlite'), { readonly: true });
    expect(database.query('SELECT * FROM authorizations').all()).toEqual([]);
    database.close();
  });

  it('starts no connection for a suspended user, and leaves one under way for later', async () => {
    const { client, admin } = setup();
    await makeReady(admin);
    await withTrakt(traktAnswers, async paths => {
      const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
      await client.setSuspendedSubjects({ subjectIds: ['user'] });
      paths.length = 0;
      await expect(client.beginTraktConnection({ subjectId: 'user' })).rejects.toThrow();
      const check = () => client.checkTraktConnection({ subjectId: 'user', authorizationId });
      expect(await check()).toEqual({ state: 'pending' });
      expect(paths).toEqual([]);

      await client.setSuspendedSubjects({ subjectIds: [] });
      expect(await check()).toMatchObject({ state: 'connected' });
    });
  });

  it.each(['/oauth/device/token', '/users/me'])(
    'gives back the access Trakt granted a user suspended during %s',
    async during => {
      const { client, admin, dataDir } = setup();
      await makeReady(admin);
      await withTrakt(
        async path => {
          if (path === during) await client.setSuspendedSubjects({ subjectIds: ['user'] });
          return traktAnswers(path);
        },
        async paths => {
          const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
          expect(await client.checkTraktConnection({ subjectId: 'user', authorizationId })).toEqual(
            { state: 'expired' }
          );
          expect(paths).toContain('/oauth/revoke');
        }
      );
      const database = new Database(join(dataDir, 'list-service.sqlite'), { readonly: true });
      for (const table of ['associations', 'authorizations'])
        expect(database.query(`SELECT * FROM ${table}`).all()).toEqual([]);
      database.close();
    }
  );

  it('refreshes no token of a suspended user, but keeps one already asked for', async () => {
    const { client, admin, dataDir } = setup();
    await makeReady(admin);
    const add = () =>
      client.syncWatchlist({
        subjectId: 'user',
        mediaType: 'movie',
        mediaId: 1,
        operation: 'add',
      });
    const database = new Database(join(dataDir, 'list-service.sqlite'));
    const stored = () =>
      database.query('SELECT refresh_token, expires_at FROM associations').get() as {
        refresh_token: string;
        expires_at: number;
      };
    let suspendDuringRefresh = false;
    const refreshedWith: string[] = [];
    await withTrakt(
      async (path, body) => {
        if (path !== '/oauth/token') return traktAnswers(path);
        refreshedWith.push(JSON.parse(body).refresh_token);
        if (suspendDuringRefresh) await client.setSuspendedSubjects({ subjectIds: ['user'] });
        return { access_token: 'a2', refresh_token: 'r2', expires_in: 86_400 };
      },
      async paths => {
        const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
        await client.checkTraktConnection({ subjectId: 'user', authorizationId });
        await client.updateTraktSettings({
          subjectId: 'user',
          settings: { syncWatchlist: true },
        });
        database.run('UPDATE associations SET expires_at = 0');
        const before = stored();

        // Suspended while the refresh waits for its turn: it is never sent
        const waiting = add();
        await new Promise(resolve => setTimeout(resolve, 5));
        await client.setSuspendedSubjects({ subjectIds: ['user'] });
        expect(await waiting).toBe(false);
        expect(paths).not.toContain('/oauth/token');
        expect(stored()).toEqual(before);

        // Once sent, the old refresh token is spent: the new one must be kept
        await client.setSuspendedSubjects({ subjectIds: [] });
        suspendDuringRefresh = true;
        expect(await add()).toBe(false);
        expect(stored().expires_at).toBeGreaterThan(Date.now());
        expect(paths).not.toContain('/sync/watchlist');

        // Let in again, the next refresh spends the one that was kept
        await client.setSuspendedSubjects({ subjectIds: [] });
        suspendDuringRefresh = false;
        database.run('UPDATE associations SET expires_at = 0');
        expect(await add()).toBe(true);
        expect(refreshedWith).toEqual(['r', 'r2']);
      }
    );
    database.close();
  }, 15_000);

  it('keeps a watchlist change still waiting for Trakt when the user is suspended, for their return', async () => {
    const { client, admin } = setup();
    await makeReady(admin);
    await withTrakt(traktAnswers, async paths => {
      const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
      await client.checkTraktConnection({ subjectId: 'user', authorizationId });
      await client.updateTraktSettings({ subjectId: 'user', settings: { syncWatchlist: true } });
      // The lane spaces requests out, so this one waits behind the last
      const change = client.syncWatchlist({
        subjectId: 'user',
        mediaType: 'movie',
        mediaId: 1,
        operation: 'add',
      });
      await new Promise(resolve => setTimeout(resolve, 5));
      await client.setSuspendedSubjects({ subjectIds: ['user'] });
      expect(await change).toBe(false);
      expect(paths).not.toContain('/sync/watchlist');
      expect(await client.traktAssociation({ subjectId: 'user' })).toMatchObject({
        connected: true,
      });
      await client.setSuspendedSubjects({ subjectIds: [] });
      await client.traktWatchlist({ subjectId: 'user' }).catch(() => undefined);
      expect(paths).toContain('/sync/watchlist');
    });
  });

  it('reads no personal list for a user suspended before or while Trakt answers', async () => {
    const { client, admin, dataDir } = setup();
    await makeReady(admin);
    const read = () =>
      client.page({ subjectId: 'user', listId: 'trakt-watchlist-movies', page: 1 });
    await withTrakt(
      async path => {
        const known = traktAnswers(path);
        if (known) return known;
        await client.setSuspendedSubjects({ subjectIds: ['user'] });
        return [];
      },
      async paths => {
        const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
        await client.checkTraktConnection({ subjectId: 'user', authorizationId });
        paths.length = 0;
        await expect(read()).rejects.toThrow();
        expect(paths).toHaveLength(1);
        await expect(read()).rejects.toThrow();
        expect(paths).toHaveLength(1);
      }
    );
    const database = new Database(join(dataDir, 'list-service.sqlite'), { readonly: true });
    expect(database.query("SELECT * FROM list_pages WHERE subject_id = 'user'").all()).toEqual([]);
    database.close();
  });

  it('keeps the tokens of an erased user until Trakt was asked to revoke them', async () => {
    const { client, admin, dataDir } = setup();
    await makeReady(admin);
    const database = new Database(join(dataDir, 'list-service.sqlite'), { readonly: true });
    const rows = (table: string) =>
      database.query(`SELECT * FROM ${table} WHERE subject_id = 'user'`).all().length;
    let whileRevoking: number[] = [];
    await withTrakt(
      path => {
        if (path === '/oauth/revoke')
          whileRevoking = [rows('associations'), rows('suspended_subjects')];
        return traktAnswers(path);
      },
      async () => {
        const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
        await client.checkTraktConnection({ subjectId: 'user', authorizationId });
        await client.purgeSubject({ subjectId: 'user' });
      }
    );
    expect(whileRevoking).toEqual([1, 1]);
    expect([rows('associations'), rows('suspended_subjects')]).toEqual([0, 0]);
    database.close();
  });

  it('drops a request waiting out a Trakt cooldown when the user is suspended', async () => {
    const { client, admin } = setup();
    await makeReady(admin);
    await withTrakt(traktAnswers, async paths => {
      const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
      await client.checkTraktConnection({ subjectId: 'user', authorizationId });
      coolDownTrakt(3_000);
      const change = client.syncWatchlist({
        subjectId: 'user',
        mediaType: 'movie',
        mediaId: 1,
        operation: 'add',
      });
      await new Promise(resolve => setTimeout(resolve, 5));
      const suspendedAt = Date.now();
      await client.setSuspendedSubjects({ subjectIds: ['user'] });
      expect(await change).toBe(false);
      expect(Date.now() - suspendedAt).toBeLessThan(1_000);
      expect(paths).not.toContain('/sync/watchlist');
    });
  }, 15_000);

  it('forgets expired authorizations when it starts', async () => {
    const { dataDir } = setup();
    const database = new Database(join(dataDir, 'list-service.sqlite'));
    const add = database.query(
      "INSERT INTO authorizations VALUES (?1, 'user', 'x', 'x', 'x', 5, ?2)"
    );
    add.run('expired', Date.now() - 1);
    add.run('waiting', Date.now() + 60_000);
    await stops.splice(0)[0]!();
    setup(dataDir);
    expect(database.query('SELECT id FROM authorizations').values()).toEqual([['waiting']]);
    database.close();
  });

  describe('an account another user has', () => {
    /** `first` has the account Trakt answers with; stored directly, as sign-ins take seconds. */
    const seedFirst = (dataDir: string) => {
      const database = new Database(join(dataDir, 'list-service.sqlite'));
      database
        .query(
          `INSERT INTO associations (subject_id, account_id, username, access_token,
             refresh_token, expires_at, connection_id, refused_at)
           VALUES ('first', 'user', 'User', 'x', 'x', ?1, 'c', NULL)`
        )
        .run(Date.now() + 86_400_000);
      database.close();
    };
    const connect = async (client: ReturnType<typeof setup>['client'], subjectId: string) => {
      const { authorizationId } = await client.beginTraktConnection({ subjectId });
      return {
        authorizationId,
        result: await client.checkTraktConnection({ subjectId, authorizationId, settings: true }),
      };
    };

    it('moves only once the user says so, and tells the other one', async () => {
      const { client, admin, dataDir } = setup();
      await makeReady(admin);
      seedFirst(dataDir);
      await withTrakt(traktAnswers, async paths => {
        const { authorizationId, result } = await connect(client, 'second');
        expect(result).toEqual({ state: 'in_use', username: 'User' });
        expect((await client.traktAssociation({ subjectId: 'first' })).connected).toBe(true);
        expect((await client.traktAssociation({ subjectId: 'second' })).connected).toBe(false);
        // Asked again, the question stands and Trakt isn't bothered
        paths.length = 0;
        expect(
          await client.checkTraktConnection({
            subjectId: 'second',
            authorizationId,
            settings: true,
          })
        ).toEqual(result);
        expect(paths).toEqual([]);

        // Only the user who signed in can answer
        const move = (subjectId: string) =>
          client.moveTraktConnection({ subjectId, authorizationId, accept: true });
        expect(await move('first')).toEqual({ state: 'expired' });
        expect(await move('second')).toMatchObject({ state: 'connected' });
        expect(await client.traktAssociation({ subjectId: 'first' })).toEqual({
          connected: false,
          provider: 'trakt',
          accountId: null,
          username: 'User',
          state: 'moved',
        });
        expect(await client.traktConnections()).toEqual([
          {
            subjectId: 'second',
            lostAt: null,
            syncWatchlist: false,
            hasPlays: false,
            importing: true,
          },
          {
            subjectId: 'first',
            lostAt: expect.any(String),
            syncWatchlist: false,
            hasPlays: false,
            importing: false,
          },
        ]);
        // Disconnecting is how the other one puts the matter aside
        await client.disconnectTrakt({ subjectId: 'first' });
        expect(await client.traktAssociation({ subjectId: 'first' })).not.toHaveProperty('state');
      });
    }, 20_000);

    it('moves at once, exchanging everything, for a backend that cannot ask', async () => {
      const { client, admin, dataDir } = setup();
      await makeReady(admin);
      seedFirst(dataDir);
      await withTrakt(traktAnswers, async () => {
        const { authorizationId } = await client.beginTraktConnection({ subjectId: 'second' });
        expect(
          await client.checkTraktConnection({ subjectId: 'second', authorizationId })
        ).toMatchObject({
          state: 'connected',
          association: { settings: { scrobble: true, syncHistory: true, syncWatchlist: true } },
        });
        expect((await client.traktAssociation({ subjectId: 'first' })).connected).toBe(false);
      });
    }, 20_000);

    it('stays where it is when the user declines or never answers', async () => {
      const { client, admin, dataDir } = setup();
      await makeReady(admin);
      seedFirst(dataDir);
      await withTrakt(traktAnswers, async paths => {
        const { authorizationId } = await connect(client, 'second');
        expect(
          await client.moveTraktConnection({
            subjectId: 'second',
            authorizationId,
            accept: false,
          })
        ).toEqual({ state: 'denied' });
        expect(paths.at(-1)).toBe('/oauth/revoke');

        const late = await connect(client, 'second');
        const database = new Database(join(dataDir, 'list-service.sqlite'));
        const stored = database.query('SELECT access_token FROM pending_moves').get() as {
          access_token: string;
        };
        expect(stored.access_token).not.toBe('a');
        database.run('UPDATE pending_moves SET expires_at = 1');
        database.close();
        expect(
          await client.moveTraktConnection({
            subjectId: 'second',
            authorizationId: late.authorizationId,
            accept: true,
          })
        ).toEqual({ state: 'expired' });
        expect((await client.traktAssociation({ subjectId: 'first' })).connected).toBe(true);
      });
    }, 20_000);
  });

  it('gives back every access Trakt gave an erased user, also one waiting for their answer', async () => {
    const { client, admin, dataDir } = setup();
    await makeReady(admin);
    const revoked: string[] = [];
    let signIns = 0;
    await withTrakt(
      (path, body) => {
        if (path === '/oauth/revoke') revoked.push(JSON.parse(body).token);
        return path === '/oauth/device/token'
          ? { access_token: `token-${signIns++}`, refresh_token: 'r', expires_in: 86_400 }
          : traktAnswers(path);
      },
      async () => {
        const signIn = async (subjectId: string) => {
          const { authorizationId } = await client.beginTraktConnection({ subjectId });
          return client.checkTraktConnection({ subjectId, authorizationId, settings: true });
        };
        expect(await signIn('user')).toMatchObject({ state: 'connected' });
        const database = new Database(join(dataDir, 'list-service.sqlite'));
        // The account they sign in to next is another user's
        database.run("UPDATE associations SET account_id = 'mine'");
        database.run(
          `INSERT INTO associations (subject_id, account_id, access_token, refresh_token, expires_at)
           VALUES ('other', 'user', 'x', 'x', 1)`
        );
        expect(await signIn('user')).toMatchObject({ state: 'in_use' });
        await client.purgeSubject({ subjectId: 'user' });
        expect(revoked.sort()).toEqual(['token-0', 'token-1']);
        expect(database.query('SELECT subject_id FROM pending_moves').all()).toEqual([]);
        database.close();
      }
    );
  }, 20_000);

  it('changes settings and synchronizes on request, once a minute', async () => {
    const { client, admin } = setup();
    await makeReady(admin);
    expect(await client.syncTrakt({ subjectId: 'user' })).toBe('not_connected');
    await withTrakt(traktAnswers, async () => {
      const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
      const result = await client.checkTraktConnection({
        subjectId: 'user',
        authorizationId,
        settings: true,
      });
      expect(result).toMatchObject({
        association: {
          state: 'ok',
          settings: { scrobble: true, syncHistory: true, syncWatchlist: false },
        },
      });
      const changed = await client.updateTraktSettings({
        subjectId: 'user',
        settings: { scrobble: false, syncHistory: false, syncWatchlist: true },
      });
      expect(changed.settings).toEqual({
        scrobble: false,
        syncHistory: false,
        syncWatchlist: true,
      });
      const settings = (syncWatchlist: boolean) =>
        client.updateTraktSettings({
          subjectId: 'user',
          settings: { scrobble: !syncWatchlist, syncWatchlist },
        });
      await settings(false);
      expect(await client.syncTrakt({ subjectId: 'user' })).toBe('nothing_to_sync');
      await settings(true);
      expect(await client.syncTrakt({ subjectId: 'user' })).toBe('started');
      expect(await client.syncTrakt({ subjectId: 'user' })).toBe('too_soon');
      await client.setSuspendedSubjects({ subjectIds: ['user'] });
      expect(await client.syncTrakt({ subjectId: 'user' })).toBe('not_connected');
      expect(await client.traktConnections()).toEqual([]);
    });
  });

  it('sends nothing that waits for its turn once its setting is turned off', async () => {
    const { client, admin } = setup();
    await makeReady(admin);
    await withTrakt(
      path =>
        path === '/sync/watchlist'
          ? new Promise(resolve => setTimeout(() => resolve({}), 300))
          : traktAnswers(path),
      async paths => {
        const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
        await client.checkTraktConnection({ subjectId: 'user', authorizationId });
        const set = (syncWatchlist: boolean) =>
          client.updateTraktSettings({
            subjectId: 'user',
            settings: { scrobble: false, syncHistory: false, syncWatchlist },
          });
        await set(true);
        // Takes the only place for a while
        const busy = client.popularDefinitions({ page: 1, limit: 1 }).catch(() => undefined);
        const sent = client.syncWatchlist({
          subjectId: 'user',
          mediaType: 'movie',
          mediaId: 1,
          operation: 'add',
        });
        await new Promise(resolve => setTimeout(resolve, 50));
        await set(false);
        expect(await sent).toBe(false);
        await busy;
        expect(paths).not.toContain('/sync/watchlist');
      }
    );
  }, 20_000);

  it('shows a connection as failing only after an hour, and as lost once refused', async () => {
    const { client, admin, dataDir } = setup();
    await makeReady(admin);
    await withTrakt(traktAnswers, async () => {
      const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
      await client.checkTraktConnection({ subjectId: 'user', authorizationId });
    });
    const database = new Database(join(dataDir, 'list-service.sqlite'));
    const state = async (column: string, minutesAgo: number) => {
      database
        .query(`UPDATE associations SET ${column} = ?1`)
        .run(Date.now() - minutesAgo * 60_000);
      return (await client.traktAssociation({ subjectId: 'user' })).state;
    };
    expect(await state('export_failing_since', 50)).toBe('ok');
    // One kind is enough, whatever the others do
    expect(await state('import_failing_since', 61)).toBe('error');
    expect(await state('refused_at', 0)).toBe('needs_reconnect');
    expect(await client.traktConnections()).toMatchObject([{ lostAt: expect.any(String) }]);
    database.close();
  });
});
