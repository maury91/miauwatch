import type { TraktSettings } from '@miauwatch/service-contracts';
import type { Database } from 'bun:sqlite';

export interface AssociationRow {
  subject_id: string;
  account_id: string;
  username: string | null;
  access_token: string;
  refresh_token: string;
  expires_at: number;
  connection_id: string;
  scrobble: number;
  sync_history: number;
  sync_watchlist: number;
  /** When Trakt refused the tokens; null while it accepts them. */
  refused_at: number | null;
  /** Since when each kind of exchange fails; null once one of that kind succeeds. */
  export_failing_since: number | null;
  import_failing_since: number | null;
  watchlist_failing_since: number | null;
  /** The last success of any kind. */
  last_success_at: number | null;
  /** Whether the whole history was handed to the backend; later imports only add to it. */
  history_imported: number;
}

/** What is exchanged with Trakt; one can fail while the others work. */
export type ExchangeKind = 'export' | 'import' | 'watchlist';

export const FAILING_COLUMNS = {
  export: 'export_failing_since',
  import: 'import_failing_since',
  watchlist: 'watchlist_failing_since',
} as const satisfies Record<ExchangeKind, keyof AssociationRow>;

/** The setting each kind of exchange goes by. */
export const KIND_SETTINGS = {
  export: 'scrobble',
  import: 'sync_history',
  watchlist: 'sync_watchlist',
} as const satisfies Record<ExchangeKind, keyof AssociationRow>;

export const SETTING_COLUMNS: Record<keyof TraktSettings, { column: string; kind: ExchangeKind }> =
  {
    scrobble: { column: 'scrobble', kind: 'export' },
    syncHistory: { column: 'sync_history', kind: 'import' },
    syncWatchlist: { column: 'sync_watchlist', kind: 'watchlist' },
  };

/**
 * Create the connection tables, or bring an older database's up to date. A connection from before
 * the settings keeps exchanging everything, as it did.
 */
export const createAssociationTables = (database: Database): void => {
  database.run(`
    CREATE TABLE IF NOT EXISTS associations (
      subject_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL UNIQUE,
      username TEXT,
      access_token TEXT NOT NULL,
      refresh_token TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      connection_id TEXT NOT NULL DEFAULT ''
    )
  `);
  const columns = new Set(
    (database.query('PRAGMA table_info(associations)').all() as Array<{ name: string }>).map(
      column => column.name
    )
  );
  for (const [name, type] of [
    ['connection_id', "TEXT NOT NULL DEFAULT ''"],
    ['scrobble', 'INTEGER NOT NULL DEFAULT 1'],
    ['sync_history', 'INTEGER NOT NULL DEFAULT 1'],
    ['sync_watchlist', 'INTEGER NOT NULL DEFAULT 1'],
    ['refused_at', 'INTEGER'],
    ['export_failing_since', 'INTEGER'],
    ['import_failing_since', 'INTEGER'],
    ['watchlist_failing_since', 'INTEGER'],
    ['last_success_at', 'INTEGER'],
    ['history_imported', 'INTEGER NOT NULL DEFAULT 0'],
  ])
    if (!columns.has(name)) database.run(`ALTER TABLE associations ADD COLUMN ${name} ${type}`);
  for (const record of database
    .query("SELECT subject_id FROM associations WHERE connection_id = ''")
    .all() as Array<{ subject_id: string }>)
    database
      .query('UPDATE associations SET connection_id = ?1 WHERE subject_id = ?2')
      .run(crypto.randomUUID(), record.subject_id);

  // Users whose account another user took over
  database.run(`CREATE TABLE IF NOT EXISTS moved_associations (
    subject_id TEXT PRIMARY KEY, username TEXT, moved_at INTEGER NOT NULL
  )`);
  // Sign-ins to an account another user has, until the user decides
  database.run(`CREATE TABLE IF NOT EXISTS pending_moves (
    id TEXT PRIMARY KEY, subject_id TEXT NOT NULL, account_id TEXT NOT NULL,
    username TEXT NOT NULL, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL,
    token_expires_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  )`);
  // `pending` was read under `revision` and replaces `payload` once acknowledged
  database.run(`CREATE TABLE IF NOT EXISTS watchlist_snapshots (
    subject_id TEXT PRIMARY KEY, connection_id TEXT NOT NULL,
    payload TEXT, pending TEXT, revision TEXT
  )`);
  // Changes Trakt hasn't taken yet, the last one of each title
  database.run(`CREATE TABLE IF NOT EXISTS watchlist_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, subject_id TEXT NOT NULL, payload TEXT NOT NULL
  )`);
};

export const findAssociation = (database: Database, subjectId: string): AssociationRow | null =>
  database
    .query('SELECT * FROM associations WHERE subject_id = ?1')
    .get(subjectId) as AssociationRow | null;

/** Whether a user other than this one has the account. */
export const accountInUse = (database: Database, accountId: string, subjectId: string): boolean =>
  !!database
    .query('SELECT 1 FROM associations WHERE account_id = ?1 AND subject_id != ?2')
    .get(accountId, subjectId);

/**
 * Connect a user to an account, taking it over from any other user, who is remembered as having
 * lost it. Connecting the same account again continues the connection, with its settings and what
 * waits to be sent. For another account, what the user chose to send and import still applies, but
 * its watchlist isn't mixed in unasked.
 */
export const replaceAssociation = (
  database: Database,
  association: {
    subjectId: string;
    accountId: string;
    username: string;
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    /** Whether a new connection exchanges the watchlist from the start. */
    syncWatchlist?: boolean;
  }
): void => {
  database.transaction(() => {
    const { subjectId, accountId } = association;
    const own = findAssociation(database, subjectId);
    const same = own?.account_id === accountId ? own : null;
    const others = database
      .query('SELECT * FROM associations WHERE account_id = ?1 AND subject_id != ?2')
      .all(accountId, subjectId) as AssociationRow[];
    for (const other of others) {
      disconnectAssociation(database, other.subject_id);
      database
        .query('INSERT INTO moved_associations VALUES (?1, ?2, ?3)')
        .run(other.subject_id, other.username, Date.now());
    }
    database.query('DELETE FROM moved_associations WHERE subject_id = ?1').run(subjectId);
    database.query('DELETE FROM list_pages WHERE subject_id = ?1').run(subjectId);
    if (!same) forgetWatchlist(database, subjectId);
    database.query('DELETE FROM associations WHERE subject_id = ?1').run(subjectId);
    database
      .query(
        `INSERT INTO associations (subject_id, account_id, username, access_token, refresh_token,
           expires_at, connection_id, scrobble, sync_history, sync_watchlist, history_imported,
           last_success_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`
      )
      .run(
        subjectId,
        accountId,
        association.username,
        association.accessToken,
        association.refreshToken,
        association.expiresAt,
        same?.connection_id ?? crypto.randomUUID(),
        own?.scrobble ?? 1,
        own?.sync_history ?? 1,
        same?.sync_watchlist ?? (association.syncWatchlist ? 1 : 0),
        same?.history_imported ?? 0,
        same?.last_success_at ?? null
      );
  })();
};

export const disconnectAssociation = (database: Database, subjectId: string): void => {
  database.transaction(() => {
    for (const table of ['associations', 'list_pages', 'moved_associations'])
      database.query(`DELETE FROM ${table} WHERE subject_id = ?1`).run(subjectId);
    forgetWatchlist(database, subjectId);
  })();
};

/** Drop what is remembered of the user's Trakt watchlist, and the changes waiting for it. */
const forgetWatchlist = (database: Database, subjectId: string): void => {
  for (const table of ['watchlist_outbox', 'watchlist_snapshots'])
    database.query(`DELETE FROM ${table} WHERE subject_id = ?1`).run(subjectId);
};

/** Change the settings given; what was waiting to be sent goes once sending is turned off. */
export const updateSettings = (
  database: Database,
  subjectId: string,
  settings: Partial<TraktSettings>
): void => {
  database.transaction(() => {
    for (const key of Object.keys(SETTING_COLUMNS) as (keyof TraktSettings)[]) {
      const value = settings[key];
      if (value === undefined) continue;
      const { column, kind } = SETTING_COLUMNS[key];
      database
        .query(`UPDATE associations SET ${column} = ?1 WHERE subject_id = ?2`)
        .run(value ? 1 : 0, subjectId);
      // What isn't exchanged can't be failing
      if (!value)
        database
          .query(`UPDATE associations SET ${FAILING_COLUMNS[kind]} = NULL WHERE subject_id = ?1`)
          .run(subjectId);
    }
    if (settings.scrobble === false)
      database.query('DELETE FROM playback_outbox WHERE subject_id = ?1').run(subjectId);
    // Changes made while it is off aren't tracked: turned on again, nothing counts as removed
    if (settings.syncWatchlist === false) forgetWatchlist(database, subjectId);
  })();
};
