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
      for (const subject of ['gone', 'kept'])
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
                  ? 1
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

  it('drops a watchlist change still waiting for Trakt when the user is suspended', async () => {
    const { client, admin } = setup();
    await makeReady(admin);
    await withTrakt(traktAnswers, async paths => {
      const { authorizationId } = await client.beginTraktConnection({ subjectId: 'user' });
      await client.checkTraktConnection({ subjectId: 'user', authorizationId });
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
});
