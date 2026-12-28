import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';

import {
  createAssociationTables,
  disconnectAssociation,
  findAssociation,
  replaceAssociation,
  updateSettings,
} from '../src/association-store';

const setup = () => {
  const database = new Database(':memory:');
  createAssociationTables(database);
  database.run('CREATE TABLE playback_outbox (subject_id TEXT NOT NULL)');
  database.run(`CREATE TABLE list_pages (
    subject_id TEXT NOT NULL, list_id TEXT NOT NULL, page INTEGER NOT NULL,
    payload TEXT NOT NULL, fetched_at INTEGER NOT NULL,
    PRIMARY KEY (subject_id, list_id, page)
  )`);
  const seed = database.transaction(() => {
    for (const subjectId of ['subject-a', 'subject-b', 'subject-c', '']) {
      database
        .query('INSERT INTO list_pages VALUES (?1, ?2, 1, ?3, ?4)')
        .run(subjectId, 'trakt-watchlist-movies', subjectId, Date.now());
    }
    database
      .query(
        'INSERT INTO associations (subject_id, account_id, username, access_token, refresh_token, expires_at, connection_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)'
      )
      .run('subject-a', 'account-x', 'A', 'a', 'a', Date.now() + 1_000_000, 'old-a');
    database
      .query(
        'INSERT INTO associations (subject_id, account_id, username, access_token, refresh_token, expires_at, connection_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)'
      )
      .run('subject-b', 'account-b', 'B', 'b', 'b', Date.now() + 1_000_000, 'old-b');
  });
  seed();
  return database;
};

describe('Trakt association cache ownership', () => {
  it('clears pages for the replaced subject and an account-displaced subject only', () => {
    const database = setup();
    replaceAssociation(database, {
      subjectId: 'subject-b',
      accountId: 'account-x',
      username: 'B2',
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresAt: Date.now() + 1_000_000,
    });

    expect(database.query('SELECT subject_id FROM list_pages ORDER BY subject_id').all()).toEqual([
      { subject_id: '' },
      { subject_id: 'subject-c' },
    ]);
    expect(
      database.query('SELECT subject_id, account_id, connection_id FROM associations').all()
    ).toEqual([
      { subject_id: 'subject-b', account_id: 'account-x', connection_id: expect.any(String) },
    ]);
    expect(findAssociation(database, 'subject-b')?.connection_id).not.toBe('old-b');
    // Whoever had the account is told
    expect(database.query('SELECT subject_id, username FROM moved_associations').all()).toEqual([
      { subject_id: 'subject-a', username: 'A' },
    ]);
    database.close();
  });

  it('deletes a disconnected subject association and pages atomically', () => {
    const database = setup();
    disconnectAssociation(database, 'subject-a');
    expect(
      database.query('SELECT * FROM associations WHERE subject_id = ?1').all('subject-a')
    ).toEqual([]);
    expect(database.query('SELECT subject_id FROM list_pages ORDER BY subject_id').all()).toEqual([
      { subject_id: '' },
      { subject_id: 'subject-b' },
      { subject_id: 'subject-c' },
    ]);
    database.close();
  });

  const credentials = { accessToken: 'n', refreshToken: 'n', expiresAt: 1, username: 'B' };

  it('continues the connection when the same account connects again', () => {
    const database = setup();
    updateSettings(database, 'subject-b', { scrobble: false });
    database.run(
      'UPDATE associations SET refused_at = 5, export_failing_since = 5, history_imported = 1'
    );
    database.run(
      "INSERT INTO watchlist_snapshots (subject_id, connection_id) VALUES ('subject-b', 'old-b')"
    );
    database.run("INSERT INTO watchlist_outbox (subject_id, payload) VALUES ('subject-b', 'x')");
    replaceAssociation(database, {
      ...credentials,
      subjectId: 'subject-b',
      accountId: 'account-b',
    });
    expect(findAssociation(database, 'subject-b')).toMatchObject({
      access_token: 'n',
      connection_id: 'old-b',
      scrobble: 0,
      sync_history: 1,
      sync_watchlist: 1,
      refused_at: null,
      export_failing_since: null,
      history_imported: 1,
    });
    expect(database.query('SELECT subject_id FROM watchlist_snapshots').all().length).toBe(1);
    expect(database.query('SELECT subject_id FROM watchlist_outbox').all().length).toBe(1);
    database.close();
  });

  it("keeps the choice not to send for another account, but doesn't mix in its watchlist", () => {
    const database = setup();
    updateSettings(database, 'subject-b', { scrobble: false });
    database.run("INSERT INTO watchlist_outbox (subject_id, payload) VALUES ('subject-b', 'x')");
    replaceAssociation(database, { ...credentials, subjectId: 'subject-b', accountId: 'other' });
    expect(database.query('SELECT subject_id FROM watchlist_outbox').all()).toEqual([]);
    replaceAssociation(database, { ...credentials, subjectId: 'subject-new', accountId: 'new' });
    expect(findAssociation(database, 'subject-b')).toMatchObject({
      scrobble: 0,
      sync_history: 1,
      sync_watchlist: 0,
    });
    expect(findAssociation(database, 'subject-new')).toMatchObject({
      scrobble: 1,
      sync_history: 1,
      sync_watchlist: 0,
    });
    database.close();
  });

  it('keeps exchanging everything for connections from before the settings', () => {
    const database = new Database(':memory:');
    database.run(`CREATE TABLE associations (
      subject_id TEXT PRIMARY KEY, account_id TEXT NOT NULL UNIQUE, username TEXT,
      access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, expires_at INTEGER NOT NULL
    )`);
    database.run("INSERT INTO associations VALUES ('old', 'account', 'Old', 'a', 'r', 1)");
    createAssociationTables(database);
    createAssociationTables(database);
    expect(findAssociation(database, 'old')).toMatchObject({
      connection_id: expect.stringMatching(/./),
      scrobble: 1,
      sync_history: 1,
      sync_watchlist: 1,
      history_imported: 0,
    });
    database.close();
  });
});
