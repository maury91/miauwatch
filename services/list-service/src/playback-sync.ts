import type { PlaybackEntry, PlaybackProgress, TraktPlay } from '@miauwatch/service-contracts';
import type { Database } from 'bun:sqlite';

import type { AssociationRow, ExchangeKind } from './association-store';
import { type TraktClient, TraktProviderError, type WatchedPlay } from './trakt-client';
import { type TraktConnections, TraktRefusedError } from './trakt-connections';

type StoredPlay = Omit<TraktPlay, 'seq'>;
type QueuedProgress = PlaybackProgress & { subjectId: string };
type Snapshot = {
  progress: PlaybackEntry[];
  /** Time of the latest play seen. `progress` can't tell: it has one entry for each title. */
  historyThrough?: string;
  /** History ids of the plays at that time: the next import, from then on, returns them again. */
  latestPlays?: string[];
};
type Pending = {
  id: string;
  subject_id: string;
  connection_id: string;
  payload: string;
  revision: string;
  queued_at: number;
};

const READ_INTERVAL_MS = 60_000;
const FIRST_RETRY_MS = 60_000;
const LONGEST_RETRY_MS = 60 * 60_000;
/** An update nobody could send for this long is dropped. */
const OUTBOX_RETENTION_MS = 90 * 24 * 60 * 60_000;
/**
 * Answers about one event, such as a title Trakt doesn't know: sending it again changes nothing.
 * Others, such as 403, are about the account or the server's Trakt app, and may be put right.
 */
const EVENT_REFUSALS = new Set([400, 404, 409, 422]);

export interface PlaybackSyncOptions {
  database: Database;
  client: () => TraktClient;
  connections: Pick<TraktConnections, 'failed' | 'find' | 'request' | 'succeeded'>;
  seal: (value: string) => string;
  open: (value: string) => string;
  /**
   * Aborts when nothing may be exchanged for the user any more, or they turn that kind off; null
   * while nothing may be. Their pending exports wait.
   */
  access: (subjectId: string, kind: ExchangeKind) => AbortSignal | null;
}

/** Durable, encrypted outbox. Provider traffic never blocks a local progress save. */
export class PlaybackSync {
  private running = false;
  private readonly lastWrites = new Map<string, { key: string; state: string; at: number }>();
  private readonly lastReads = new Map<string, number>();
  /** By connection and kind of exchange, which wait independently. */
  private readonly failures = new Map<string, { count: number; until: number }>();
  private readonly database: Database;

  constructor(private readonly options: PlaybackSyncOptions) {
    const { database } = options;
    this.database = database;
    database.run(`CREATE TABLE IF NOT EXISTS playback_outbox (
      id TEXT PRIMARY KEY, subject_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      payload TEXT NOT NULL, revision TEXT NOT NULL, queued_at INTEGER NOT NULL
    )`);
    database.run(`CREATE TABLE IF NOT EXISTS playback_snapshots (
      subject_id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, payload TEXT NOT NULL
    )`);
    // Plays the backend hasn't recorded yet
    database.run(`CREATE TABLE IF NOT EXISTS trakt_plays (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, subject_id TEXT NOT NULL,
      connection_id TEXT NOT NULL, payload TEXT NOT NULL
    )`);
    database.run('CREATE INDEX IF NOT EXISTS trakt_plays_subject ON trakt_plays (subject_id, seq)');
  }

  /**
   * Read the current connection’s cached playback, excluding playables with pending local exports.
   * Return an empty list without a connection or snapshot, or when the user doesn't import. Database,
   * decryption, JSON, and schema errors propagate; this method does not contact Trakt.
   */
  read(subjectId: string): PlaybackEntry[] {
    const association = this.options.connections.find(subjectId);
    if (!association?.sync_history) return [];
    const snapshot = this.snapshot(association);
    const pending = this.database
      .query('SELECT payload FROM playback_outbox WHERE subject_id = ?1 AND connection_id = ?2')
      .all(subjectId, association.connection_id) as Array<{ payload: string }>;
    const pendingKeys = new Set(
      pending.map(item =>
        JSON.stringify((JSON.parse(this.options.open(item.payload)) as QueuedProgress).playable)
      )
    );
    // A delayed provider timestamp must never hide a newer local update awaiting export.
    return (snapshot?.progress ?? []).filter(
      entry => !pendingKeys.has(JSON.stringify(entry.playable))
    );
  }

  /**
   * Queue encrypted progress for the current connection without contacting Trakt.
   * Replace pending positions for the same playable, but keep completions as separate events.
   * Return false when disconnected or the user doesn't send, otherwise true after queuing; database
   * and encryption errors propagate.
   */
  write(subjectId: string, update: PlaybackProgress): boolean {
    const association = this.options.connections.find(subjectId);
    if (!association?.scrobble) return false;
    const connectionId = association.connection_id;
    const key = JSON.stringify(update.playable);
    // Frequent position reports replace pending positions. Completions remain separate events.
    const id =
      update.state === 'completed' ? crypto.randomUUID() : `${subjectId}:${connectionId}:${key}`;
    this.database
      .query(
        `INSERT INTO playback_outbox VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, revision = excluded.revision, queued_at = excluded.queued_at`
      )
      .run(
        id,
        subjectId,
        connectionId,
        this.options.seal(JSON.stringify({ subjectId, ...update })),
        crypto.randomUUID(),
        Date.now()
      );
    return true;
  }

  /** The connection's oldest plays the backend hasn't acknowledged, of those after `after`. */
  plays(subjectId: string, limit: number, after = 0): TraktPlay[] {
    const connectionId = this.options.connections.find(subjectId)?.connection_id;
    if (!connectionId) return [];
    const rows = this.database
      .query(
        `SELECT seq, payload FROM trakt_plays
         WHERE subject_id = ?1 AND connection_id = ?2 AND seq > ?3 ORDER BY seq LIMIT ?4`
      )
      .all(subjectId, connectionId, after, limit) as Array<{ seq: number; payload: string }>;
    return rows.map(({ seq, payload }) => ({ seq, ...this.openPlay(payload) }));
  }

  acknowledgePlays(subjectId: string, seqs: number[]): void {
    this.database
      .query(
        `DELETE FROM trakt_plays
         WHERE subject_id = ?1 AND seq IN (SELECT value FROM json_each(?2))`
      )
      .run(subjectId, JSON.stringify(seqs));
  }

  /**
   * Drop the plays found in the user's history, which they no longer import; the whole history is
   * read again once they do. Those sent from here stay: they name what was watched here.
   */
  forgetHistory(subjectId: string): void {
    this.database.transaction(() => {
      const rows = this.database
        .query('SELECT seq, payload FROM trakt_plays WHERE subject_id = ?1')
        .all(subjectId) as Array<{ seq: number; payload: string }>;
      this.acknowledgePlays(
        subjectId,
        rows.filter(({ payload }) => !this.openPlay(payload).sent).map(({ seq }) => seq)
      );
      this.database
        .query('UPDATE associations SET history_imported = 0 WHERE subject_id = ?1')
        .run(subjectId);
    })();
    // Due as soon as it is imported again
    const connectionId = this.options.connections.find(subjectId)?.connection_id;
    if (connectionId) this.lastReads.delete(connectionId);
  }

  /** Whether the next `tick` reads the user's history, or one is reading it. */
  isImporting(subjectId: string): boolean {
    const association = this.options.connections.find(subjectId);
    return (
      !!association?.sync_history &&
      !!this.options.access(subjectId, 'import') &&
      this.isDue(association, 'import') &&
      this.isReadDue(association.connection_id)
    );
  }

  private isReadDue(connectionId: string): boolean {
    return (this.lastReads.get(connectionId) ?? 0) + READ_INTERVAL_MS <= Date.now();
  }

  /** Make a user's exchange due now, whatever it was waiting for; the next `tick` does it. */
  hurry(subjectId: string): void {
    const association = this.options.connections.find(subjectId);
    if (!association) return;
    this.forgetFailures(association.connection_id);
    this.lastReads.delete(association.connection_id);
    this.lastWrites.delete(association.connection_id);
  }

  /** Whether an update of the user waits to be sent. */
  hasPending(subjectId: string): boolean {
    return !!this.database
      .query('SELECT 1 FROM playback_outbox WHERE subject_id = ?1 LIMIT 1')
      .get(subjectId);
  }

  /**
   * Export queued progress and refresh connected accounts’ encrypted playback snapshots.
   * Overlapping calls return immediately. Consecutive playing exports for the same playable wait
   * a minute; successful exports invalidate the one-minute snapshot read cache. Account failures
   * retain pending data and delay retries, for longer each time; an account Trakt refuses isn't
   * tried until the user connects again. Discard work for replaced connections, updates Trakt
   * rejects and those older than 90 days. Failures outside per-account handling, including reading
   * or decoding the outbox, propagate; the running guard is released even on failure.
   */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      this.database
        .query('DELETE FROM playback_outbox WHERE queued_at < ?1')
        .run(Date.now() - OUTBOX_RETENTION_MS);
      const pending = this.database
        .query('SELECT * FROM playback_outbox ORDER BY queued_at')
        .all() as Pending[];
      for (const row of pending) await this.export(row);
      const accounts = this.database.query('SELECT subject_id FROM associations').all() as Array<{
        subject_id: string;
      }>;
      for (const account of accounts) await this.import(account.subject_id);
      for (const table of ['playback_snapshots', 'trakt_plays'])
        this.database.run(
          `DELETE FROM ${table} WHERE NOT EXISTS (SELECT 1 FROM associations WHERE associations.subject_id = ${table}.subject_id AND associations.connection_id = ${table}.connection_id)`
        );
    } finally {
      this.running = false;
    }
  }

  private async export(row: Pending): Promise<void> {
    const { connections, client, open } = this.options;
    const association = connections.find(row.subject_id);
    if (association?.connection_id !== row.connection_id) {
      this.database.query('DELETE FROM playback_outbox WHERE id = ?1').run(row.id);
      return;
    }
    const access = this.options.access(row.subject_id, 'export');
    if (!access || !this.isDue(association, 'export')) return;
    const connectionId = row.connection_id;
    const update = JSON.parse(open(row.payload)) as QueuedProgress;
    const key = JSON.stringify(update.playable);
    const last = this.lastWrites.get(connectionId);
    if (
      update.state === 'playing' &&
      last?.key === key &&
      last.state === 'playing' &&
      last.at + 60_000 > Date.now()
    )
      return;
    try {
      const historyId = await connections.request(
        { subjectId: row.subject_id, connectionId },
        access,
        token => {
          // Turned off while the updates before it were sent
          if (!connections.find(row.subject_id)?.scrobble) return Promise.resolve(null);
          return client().scrobble(update, token, access);
        }
      );
      this.database.transaction(() => {
        this.remove(row);
        // Its id tells the backend which play of the history this one becomes
        if (historyId)
          this.addPlays(association, [
            {
              id: historyId,
              playable: update.playable,
              watchedAt: new Date(row.queued_at).toISOString(),
              sent: true,
            },
          ]);
      })();
      this.lastWrites.set(connectionId, { key, state: update.state, at: Date.now() });
      this.lastReads.delete(connectionId);
      this.succeeded(connectionId, 'export');
    } catch (error) {
      // Suspended meanwhile, which is no failure: the update waits for the user's return. If
      // sending was turned off, it is gone already
      if (access.aborted) return;
      const status = error instanceof TraktProviderError ? error.status : undefined;
      if (status !== undefined && EVENT_REFUSALS.has(status)) {
        this.remove(row);
        console.warn(`Trakt rejected a playback update (${status}); it was dropped`);
        return;
      }
      this.failed(connectionId, 'export', error);
      console.warn(
        'Trakt playback export failed; queued update retained for retry',
        describe(error)
      );
    }
  }

  private async import(subjectId: string): Promise<void> {
    const { connections, client } = this.options;
    const association = connections.find(subjectId);
    const access = this.options.access(subjectId, 'import');
    if (!association?.sync_history || !access || !this.isDue(association, 'import')) return;
    const connectionId = association.connection_id;
    if (!this.isReadDue(connectionId)) return;
    const request = <T>(send: (token: string) => Promise<T>): Promise<T> =>
      connections.request({ subjectId, connectionId }, access, send);
    try {
      const paused = await request(token => client().playback(token, access));
      const snapshot = this.snapshot(association);
      const previous = (snapshot?.progress ?? []).filter(entry => entry.state === 'completed');
      // The backend is given the whole history once; after that, what was added
      const since = association.history_imported ? snapshot?.historyThrough : undefined;
      const completed = await request(token => client().watchedHistory(token, since, access));
      const nextEpisodes = await request(token => client().nextEpisodes(token, access));
      // Suspended, or importing turned off, while Trakt answered: what it sent is not kept
      access.throwIfAborted();
      const entries = new Map<string, PlaybackEntry>();
      for (const entry of [
        ...nextEpisodes,
        ...previous,
        ...completed.map(({ historyId: _historyId, ...play }) => play),
        ...paused,
      ]) {
        const identity = JSON.stringify(entry.playable);
        const old = entries.get(identity);
        if (!old || Date.parse(entry.updatedAt) > Date.parse(old.updatedAt))
          entries.set(identity, entry);
      }
      const known = new Set(association.history_imported ? snapshot?.latestPlays : undefined);
      const current = connections.find(subjectId);
      if (current?.connection_id !== connectionId || !current.sync_history) return;
      this.database.transaction(() => {
        this.database
          .query(
            `INSERT INTO playback_snapshots VALUES (?1, ?2, ?3)
            ON CONFLICT(subject_id) DO UPDATE SET connection_id = excluded.connection_id, payload = excluded.payload`
          )
          .run(
            subjectId,
            connectionId,
            this.options.seal(
              JSON.stringify({
                progress: [...entries.values()],
                historyThrough: latestOf(completed) ?? snapshot?.historyThrough,
                latestPlays: latestPlays(completed) ?? snapshot?.latestPlays,
              } satisfies Snapshot)
            )
          );
        this.addPlays(
          association,
          completed.flatMap(({ historyId, playable, updatedAt }) =>
            historyId && !known.has(historyId)
              ? [{ id: historyId, playable, watchedAt: updatedAt, sent: false }]
              : []
          )
        );
        this.database
          .query('UPDATE associations SET history_imported = 1 WHERE connection_id = ?1')
          .run(connectionId);
      })();
      this.lastReads.set(connectionId, Date.now());
      this.succeeded(connectionId, 'import');
    } catch (error) {
      if (access.aborted) return;
      this.failed(connectionId, 'import', error);
      console.warn(
        'Trakt playback import failed; previous account snapshot retained',
        describe(error)
      );
    }
  }

  private snapshot(association: AssociationRow): Snapshot | null {
    const row = this.database
      .query('SELECT payload FROM playback_snapshots WHERE subject_id = ?1 AND connection_id = ?2')
      .get(association.subject_id, association.connection_id) as { payload: string } | null;
    return row ? (JSON.parse(this.options.open(row.payload)) as Snapshot) : null;
  }

  private openPlay(payload: string): StoredPlay {
    return JSON.parse(this.options.open(payload)) as StoredPlay;
  }

  private addPlays(association: AssociationRow, plays: StoredPlay[]): void {
    const insert = this.database.query(
      'INSERT INTO trakt_plays (subject_id, connection_id, payload) VALUES (?1, ?2, ?3)'
    );
    for (const play of plays)
      insert.run(
        association.subject_id,
        association.connection_id,
        this.options.seal(JSON.stringify(play))
      );
  }

  /** An update replaced while it was sent stays. */
  private remove(row: Pending): void {
    this.database
      .query('DELETE FROM playback_outbox WHERE id = ?1 AND revision = ?2')
      .run(row.id, row.revision);
  }

  private isDue({ refused_at, connection_id }: AssociationRow, kind: ExchangeKind): boolean {
    return (
      refused_at === null &&
      (this.failures.get(failureKey(connection_id, kind))?.until ?? 0) <= Date.now()
    );
  }

  private forgetFailures(connectionId: string): void {
    for (const kind of ['export', 'import'] as const)
      this.failures.delete(failureKey(connectionId, kind));
  }

  private succeeded(connectionId: string, kind: ExchangeKind): void {
    this.failures.delete(failureKey(connectionId, kind));
    this.options.connections.succeeded(connectionId, kind);
  }

  private failed(connectionId: string, kind: ExchangeKind, error: unknown): void {
    // Not tried again before the user connects, and then at once
    if (error instanceof TraktRefusedError) return this.forgetFailures(connectionId);
    const key = failureKey(connectionId, kind);
    const count = (this.failures.get(key)?.count ?? 0) + 1;
    const delay = Math.min(FIRST_RETRY_MS * 2 ** (count - 1), LONGEST_RETRY_MS);
    // Up to a fifth less, so accounts that failed together don't return together
    this.failures.set(key, {
      count,
      until: Date.now() + delay * (1 - Math.random() / 5),
    });
    this.options.connections.failed(connectionId, kind);
  }
}

const failureKey = (connectionId: string, kind: ExchangeKind): string => `${connectionId}:${kind}`;

const describe = (error: unknown): string =>
  error instanceof Error ? error.message.split(':')[0] : 'Unknown error';

const latestOf = (entries: PlaybackEntry[]): string | undefined =>
  entries.reduce<string | undefined>(
    (latest, { updatedAt }) =>
      !latest || Date.parse(updatedAt) > Date.parse(latest) ? updatedAt : latest,
    undefined
  );

const latestPlays = (plays: WatchedPlay[]): string[] | undefined => {
  const latest = latestOf(plays);
  if (!latest) return undefined;
  return plays.flatMap(play =>
    play.historyId && Date.parse(play.updatedAt) === Date.parse(latest) ? [play.historyId] : []
  );
};
