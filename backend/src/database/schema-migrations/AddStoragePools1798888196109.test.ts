import { Database as Sqlite } from 'bun:sqlite';
import type { QueryRunner } from 'typeorm';

import { AddStoragePools1798888196109 } from './AddStoragePools1798888196109';

describe('AddStoragePools', () => {
  it('puts who had a limit with the testers, and the others with the friends', async () => {
    const db = new Sqlite(':memory:');
    for (const table of ['users', 'profile_invitation'])
      db.run(
        `CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL, "storageQuotaBytes" integer, "canDownload" boolean NOT NULL DEFAULT (1))`
      );
    db.run(
      `CREATE TABLE "storage_request" ("id" varchar PRIMARY KEY NOT NULL, "requestedBytes" integer NOT NULL)`
    );
    db.run(
      `INSERT INTO users (id, storageQuotaBytes) VALUES ('own', 10), ('none', NULL), ('nil', 0)`
    );
    db.run(
      `INSERT INTO profile_invitation (id, storageQuotaBytes) VALUES ('open', NULL), ('nil', 0)`
    );
    db.run(`INSERT INTO storage_request VALUES ('asked', 5)`);
    const runner = {
      query: async (sql: string, parameters: never[] = []) => db.query(sql).all(...parameters),
    } as unknown as QueryRunner;
    const migration = new AddStoragePools1798888196109();

    await migration.up(runner);
    expect(
      db
        .query(
          `SELECT name, maxBytes, guaranteedBytes, isDefault FROM storage_pool ORDER BY position`
        )
        .values()
    ).toEqual([
      ['Friends', null, 0, 0],
      ['Testers', 75 * 1024 ** 3, 30 * 1024 ** 3, 1],
    ]);
    expect(
      db
        .query(
          `SELECT u.id, p.name, u.canDownload FROM users u JOIN storage_pool p ON p.id = u.storagePoolId ORDER BY u.id`
        )
        .values()
    ).toEqual([
      ['nil', 'Testers', 0],
      ['none', 'Friends', 1],
      ['own', 'Testers', 1],
    ]);
    expect(
      db.query(`SELECT id, storagePoolId, canDownload FROM profile_invitation ORDER BY id`).values()
    ).toEqual([
      ['nil', null, 0],
      ['open', null, 1],
    ]);

    await migration.down(runner);
    expect(db.query(`SELECT id, storageQuotaBytes FROM users ORDER BY id`).values()).toEqual([
      ['nil', null],
      ['none', null],
      ['own', null],
    ]);
    expect(db.query(`SELECT requestedBytes FROM storage_request`).values()).toEqual([[0]]);
  });
});
