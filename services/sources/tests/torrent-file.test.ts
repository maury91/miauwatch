import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createClient, localTransport, management } from '@miauwatch/contract';
import { sources } from '@miauwatch/service-contracts';
import { Database } from 'bun:sqlite';
import { afterEach, expect, it } from 'bun:test';

import { createSourcesService } from '../src/service';
import { torrentInfoHash } from '../src/util/bencode';
import { createSeal } from '../src/util/seal';
import { fixtureFetch, fixtureResolver } from './http-fixture';
import { tvApi, useProviders } from './providers';
const dirs: string[] = [];
const stops: Array<() => Promise<void>> = [];
const file = Buffer.from('d4:infod4:name4:testee');
const hash = torrentInfoHash(file)!;
const encoded = file.toString('base64');
const ITORRENTS = 'itorrents.net',
  MAGNET = 'magnet2torrent.com',
  YTS = 'yts.bz';
const miss = () =>
  new Response(null, {
    status: 302,
    headers: { location: 'https://elsewhere.invalid/', 'torrent-missing': '1' },
  });
const queued = () => Response.json({ gid: 'abc' });
const later = (ms: number, response: () => Response) =>
  new Promise<Response>(resolve => setTimeout(() => resolve(response()), ms));

const setup = async (
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
  dir = mkdtempSync(join(tmpdir(), 'sources-file-'))
) => {
  const restarted = dirs.includes(dir);
  if (!restarted) dirs.push(dir);
  const calls: string[] = [];
  const clock = { skip: 0 };
  const created = createSourcesService({
    dataDir: dir,
    resolveHost: fixtureResolver,
    keyFile: join(dir, '.key'),
    encryptionKey: 'test',
    now: () => Date.now() + clock.skip,
    fetch: fixtureFetch((url, init) => {
      calls.push(url.host);
      return handler(url, init);
    }),
  });
  stops.push(created.stop);
  const transport = localTransport(created.service);
  // The provider a file reference names must exist and be enabled.
  if (!restarted) {
    const db = new Database(join(dir, 'sources.sqlite'));
    useProviders(db, [{ id: 'files', yaml: tvApi('files', 'provider.invalid'), priority: 10 }]);
    db.close();
  }
  await createClient(management, transport).applyConfig({
    values: { SOURCES_DISABLE_VPN_CHECK: 'true' },
  });
  return {
    dir,
    calls,
    clock,
    stop: created.stop,
    client: createClient(sources, transport),
    codec: createSeal(join(dir, '.key'), 'test'),
  };
};
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('asks the provider that listed the source first and shares identical work', async () => {
  const { client, codec, calls } = await setup(() => new Response(file));
  const fileRef = codec.seal(
    JSON.stringify({ provider: 'test-files', url: 'https://provider.invalid/source' })
  );
  const found = { outcome: 'found', file: encoded, retryInMs: null } as const;
  expect(
    await Promise.all([client.sourceFile({ hash, fileRef }), client.sourceFile({ hash, fileRef })])
  ).toEqual([found, found]);
  expect(calls).toEqual(['provider.invalid']);
});

it('ignores legacy raw URLs and asks the sites instead', async () => {
  const { client, calls } = await setup(() => new Response(file));
  expect(await client.torrentFile({ hash, fileRef: 'https://legacy.invalid/file' })).toBe(encoded);
  expect(calls).toEqual([ITORRENTS]);
});

it('asks the next site when one has no file, and tells when none has it', async () => {
  const some = await setup(url => (url.host === ITORRENTS ? miss() : new Response(file)));
  expect((await some.client.sourceFile({ hash })).outcome).toBe('found');
  expect(some.calls).toEqual([ITORRENTS, MAGNET]);

  const none = await setup(url => (url.host === ITORRENTS ? miss() : queued()));
  expect(await none.client.sourceFile({ hash })).toEqual({
    outcome: 'pending',
    file: null,
    retryInMs: 300_000,
  });
  // The job site may only be asked a few times a minute, and never holds a viewer up
  for (let i = 0; i < 5; i++) await none.client.sourceFile({ hash });
  expect(await none.client.sourceFile({ hash })).toEqual({
    outcome: 'pending',
    file: null,
    retryInMs: 1_800_000,
  });
  expect(none.calls.filter(host => host === MAGNET)).toHaveLength(6);
});

it('asks the YTS site for its own releases only', async () => {
  const { client, calls } = await setup(url =>
    url.host === YTS ? new Response(file) : url.host === ITORRENTS ? miss() : queued()
  );
  expect((await client.sourceFile({ hash, name: 'Film.1968.1080p.WEB' })).outcome).toBe('pending');
  expect(calls).not.toContain(YTS);
  const own = await client.sourceFile({ hash, name: 'Film (1968) [1080p] [YTS.MX]' });
  expect(own.outcome).toBe('found');
  expect(calls).toContain(YTS);
});

it('does not answer for a YTS release with a lookup that left its site out', async () => {
  const { client } = await setup(url =>
    url.host === YTS ? new Response(file) : later(20, url.host === ITORRENTS ? miss : queued)
  );
  const [other, own] = await Promise.all([
    client.sourceFile({ hash }),
    client.sourceFile({ hash, name: 'Film (1968) [1080p] [YTS.MX]' }),
  ]);
  expect([other.outcome, own.outcome]).toEqual(['pending', 'found']);
});

it('counts an answer shared by lookups that may ask different sites once', async () => {
  const { client, calls, codec, stop, dir } = await setup(url =>
    url.host === ITORRENTS
      ? later(20, () => new Response('slow down', { status: 429 }))
      : url.host === YTS
        ? new Response(null, { status: 404 })
        : queued()
  );
  await Promise.all([
    client.sourceFile({ hash }),
    client.sourceFile({ hash, name: 'Film (1968) [1080p] [YTS.MX]' }),
    client.sourceFile({ hash, purpose: 'background' }),
  ]);
  expect(calls.filter(host => host === ITORRENTS)).toHaveLength(1);
  stops.splice(0);
  await stop();
  const db = new Database(join(dir, 'sources.sqlite'));
  const row = db
    .query<{ payload: string }, []>("SELECT payload FROM query_cache WHERE query_key='file-sites'")
    .get()!;
  db.close();
  // Half of its 40 requests a minute, once
  expect(JSON.parse(codec.open(row.payload)).itorrents).toMatchObject({
    perMinute: 20,
    limitedTimes: 1,
  });
});

it('never accepts the file of another source', async () => {
  const { client } = await setup(() => new Response('d4:infod4:name5:otheree'));
  expect(await client.sourceFile({ hash })).toEqual({
    outcome: 'missing',
    file: null,
    retryInMs: null,
  });
});

it('asks another site as well when one is slow for a viewer, and takes the first file', async () => {
  const { client, calls } = await setup(url =>
    url.host === ITORRENTS ? later(5_000, () => new Response(file)) : new Response(file)
  );
  const started = Date.now();
  expect((await client.sourceFile({ hash })).outcome).toBe('found');
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(calls).toEqual([ITORRENTS, MAGNET]);
});

it('waits for the one site in the background', async () => {
  const { client, calls } = await setup(() => later(1_000, () => new Response(file)));
  expect((await client.sourceFile({ hash, purpose: 'background' })).outcome).toBe('found');
  expect(calls).toEqual([ITORRENTS]);
});

it('leaves a site that limits it alone for as long as it asks, also after a restart', async () => {
  const limited = (url: URL) =>
    url.host === ITORRENTS
      ? new Response('slow down', { status: 429, headers: { 'retry-after': '600' } })
      : new Response(file);
  const first = await setup(limited);
  await first.client.sourceFile({ hash });
  await first.client.sourceFile({ hash });
  expect(first.calls).toEqual([ITORRENTS, MAGNET, MAGNET]);
  stops.splice(0);
  await first.stop();

  const second = await setup(() => new Response(file), first.dir);
  await second.client.sourceFile({ hash });
  expect(second.calls).toEqual([MAGNET]);
  second.clock.skip = 601_000;
  await second.client.sourceFile({ hash });
  expect(second.calls).toEqual([MAGNET, ITORRENTS]);
});

it('says when to ask again if every site refuses or fails', async () => {
  const { client, calls } = await setup(url =>
    url.host === ITORRENTS
      ? new Response('Forbidden', { status: 403 })
      : new Response('oops', { status: 502 })
  );
  const down = await client.sourceFile({ hash });
  expect(down.outcome).toBe('unavailable');
  expect(down.retryInMs).toBeGreaterThan(25_000);
  expect(down.retryInMs).toBeLessThanOrEqual(30_000);
  await client.sourceFile({ hash });
  expect(calls).toHaveLength(2);
});

it('tries a site out after a pause with one of the lookups that start together', async () => {
  let status = 503;
  /** How often the site had been asked at each of its answers. */
  const askedByAnswer: number[] = [];
  const { client, calls, clock } = await setup(url =>
    url.host === ITORRENTS
      ? later(20, () => {
          askedByAnswer.push(calls.filter(host => host === ITORRENTS).length);
          return new Response('oops', { status });
        })
      : queued()
  );
  await client.sourceFile({ hash });
  clock.skip += 31_000;
  status = 404;
  const hashes = ['1', '2', '3', '4'].map(digit => digit.repeat(40));
  await Promise.all(hashes.map(each => client.sourceFile({ hash: each })));
  // The others wait for how the second request goes
  expect(askedByAnswer.slice(0, 2)).toEqual([1, 2]);
});

it('asks again later for a file only its provider can have when that one failed', async () => {
  let status = 503;
  const { client, codec } = await setup(() => new Response(file, { status }));
  const fileRef = codec.seal(
    JSON.stringify({ provider: 'test-files', url: 'https://provider.invalid/source' })
  );
  // The sites know no v2 hashes
  const request = { hash: 'a'.repeat(64), fileRef };
  expect(await client.sourceFile(request)).toEqual({
    outcome: 'pending',
    file: null,
    retryInMs: 1_800_000,
  });
  status = 404;
  expect((await client.sourceFile(request)).outcome).toBe('missing');
  status = 200;
  expect((await client.sourceFile(request)).outcome).toBe('found');
});

it('rejects invalid hashes without asking anyone', async () => {
  const { client, calls } = await setup(() => new Response(file));
  await expect(client.sourceFile({ hash: 'invalid' })).rejects.toMatchObject({
    code: 'bad_request',
  });
  expect(calls).toEqual([]);
});
