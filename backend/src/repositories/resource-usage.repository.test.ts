import 'reflect-metadata';

import { DataSource, type EntityManager } from 'typeorm';

import type { Database } from '@database/database';
import { ENTITIES } from '@database/entities';
import type { ResourceUsageBucket } from '@entities/resource-usage.entity';

import { ResourceUsageRepository } from './resource-usage.repository';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.UTC(2026, 11, 24, 12);
const MB = 1024 ** 2;

const setupTest = async () => {
  const dataSource = await new DataSource({
    type: 'sqlite',
    database: ':memory:',
    entities: ENTITIES,
    synchronize: true,
  }).initialize();
  const db = {
    getRepository: (entity: never) => dataSource.getRepository(entity),
    transaction: <T>(operation: (manager: EntityManager) => Promise<T>) =>
      dataSource.transaction(operation),
  } as unknown as Database;
  return { dataSource, repository: new ResourceUsageRepository(db) };
};

const sample = (at: number, rss: number, over: Partial<ResourceUsageBucket> = {}) => ({
  at,
  service: 'server' as const,
  runtime: 'Bun 1.4.0',
  samples: 1,
  rssSum: rss,
  rssMax: rss,
  cpuMs: 6_000,
  cpuElapsedMs: MINUTE,
  ...over,
});

describe('ResourceUsageRepository', () => {
  it('adds samples to their bucket and averages buckets into longer ones', async () => {
    const { dataSource, repository } = await setupTest();
    // Over 32 bits, as a busy server's memory is
    await repository.add([sample(NOON, 4_000 * MB)]);
    await repository.add([sample(NOON, 6_000 * MB, { cpuMs: 18_000 })]);
    await repository.add([sample(NOON + 5 * MINUTE, 5_000 * MB, { cpuMs: 0, cpuElapsedMs: 0 })]);
    await repository.add([sample(NOON + HOUR, 1_000 * MB, { cpuMs: 0, cpuElapsedMs: 0 })]);

    expect(await repository.byService(NOON, HOUR)).toEqual([
      { at: NOON, service: 'server', ramBytes: 5_000 * MB, cpuPercent: 20 },
      { at: NOON + HOUR, service: 'server', ramBytes: 1_000 * MB, cpuPercent: null },
    ]);
    await dataSource.destroy();
  });

  it('compares runtime versions, the oldest first, even within one bucket', async () => {
    const { dataSource, repository } = await setupTest();
    await repository.add([sample(NOON - HOUR, 600 * MB), sample(NOON, 400 * MB)]);
    await repository.add([sample(NOON, 200 * MB, { runtime: 'Bun 1.5.0' })]);

    expect(await repository.byRuntime(NOON - HOUR)).toEqual([
      {
        service: 'server',
        runtime: 'Bun 1.4.0',
        ramBytes: 500 * MB,
        cpuPercent: 10,
        peakRamBytes: 600 * MB,
        minutes: 2,
      },
      {
        service: 'server',
        runtime: 'Bun 1.5.0',
        ramBytes: 200 * MB,
        cpuPercent: 10,
        peakRamBytes: 200 * MB,
        minutes: 1,
      },
    ]);
    await dataSource.destroy();
  });

  it('writes nothing when it is no longer wanted at its turn', async () => {
    const { dataSource, repository } = await setupTest();
    await repository.add([sample(NOON, MB)], () => false);
    await repository.saveStorage(
      { at: NOON, downloadsBytes: 1, databasesBytes: 1, backupsBytes: 0 },
      () => false
    );
    expect(await repository.byService(0, HOUR)).toEqual([]);
    expect(await repository.storageSince(0)).toEqual([]);
    await dataSource.destroy();
  });

  it('keeps one storage measurement per bucket and deletes old history', async () => {
    const { dataSource, repository } = await setupTest();
    const sizes = { downloadsBytes: 90_000 * MB, databasesBytes: 5, backupsBytes: 0 };
    await repository.saveStorage({ at: NOON - HOUR, ...sizes });
    await repository.saveStorage({ at: NOON, ...sizes });
    await repository.saveStorage({ at: NOON, ...sizes, downloadsBytes: null });
    await repository.add([sample(NOON - HOUR, MB), sample(NOON, MB)]);

    expect(await repository.deleteBefore(NOON)).toBe(2);
    expect(await repository.storageSince(0)).toEqual([
      expect.objectContaining({ at: NOON, ...sizes, downloadsBytes: null }),
    ]);
    expect(await repository.byService(0, HOUR)).toHaveLength(1);
    await dataSource.destroy();
  });
});
