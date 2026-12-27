import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createClient, isContractError, localTransport, management } from '@miauwatch/contract';
import { lists } from '@miauwatch/service-contracts';
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';

import { createListService } from '../src/service';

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
});
