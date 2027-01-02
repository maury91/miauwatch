import { Database as Sqlite } from 'bun:sqlite';
import type { QueryRunner } from 'typeorm';

import { RemoveSavedTitles1798876800000 } from './RemoveSavedTitles1798876800000';

const setupTest = () => {
  const db = new Sqlite(':memory:');
  db.run(
    `CREATE TABLE "profile_library" ("id" varchar PRIMARY KEY NOT NULL, "origin" varchar(16) NOT NULL, "state" varchar(24) NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "notice" varchar(8), "savedAt" datetime)`
  );
  db.run(`CREATE TABLE "notification" ("type" varchar(40) NOT NULL)`);
  const runner = {
    query: async (sql: string) => db.query(sql).all(),
  } as unknown as QueryRunner;
  return { db, runner, migration: new RemoveSavedTitles1798876800000() };
};

describe('RemoveSavedTitles', () => {
  it('leaves what was saved to be claimed for the watchlist, and the rest as it was', async () => {
    const { db, runner, migration } = setupTest();
    for (const [origin, state] of [
      ['manual', 'ready'],
      ['manual', 'downloading'],
      ['manual', 'awaiting_storage'],
      ['watchlist', 'ready'],
      ['watchlist', 'declined'],
    ])
      db.run(`INSERT INTO profile_library (id, origin, state) VALUES (?, ?, ?)`, [
        `${origin} ${state}`,
        origin!,
        state!,
      ]);
    for (const type of ['library_ready', 'library_waiting', 'library_too_large', 'library_removed'])
      db.run(`INSERT INTO notification VALUES (?)`, [type]);

    await migration.up(runner);
    expect(db.query(`SELECT id, state FROM profile_library ORDER BY rowid`).values()).toEqual([
      ['manual ready', 'reserved'],
      ['manual downloading', 'reserved'],
      ['manual awaiting_storage', 'awaiting_storage'],
      ['watchlist ready', 'ready'],
      ['watchlist declined', 'declined'],
    ]);
    expect(db.query(`SELECT type FROM notification`).values()).toEqual([['library_removed']]);
    const columns = () =>
      db
        .query(`PRAGMA table_info(profile_library)`)
        .all()
        .map(column => (column as { name: string }).name);
    expect(columns()).toEqual(['id', 'state', 'createdAt']);

    await migration.down(runner);
    expect(columns()).toEqual(['id', 'state', 'createdAt', 'origin', 'notice', 'savedAt']);
  });
});
