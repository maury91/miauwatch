import type { WatchlistRef } from '@miauwatch/service-contracts';
import type { Database } from 'bun:sqlite';

import type { ExchangeKind } from './association-store';
import { type TraktClient, TraktProviderError } from './trakt-client';
import { type TraktConnections, TraktRefusedError } from './trakt-connections';

export interface WatchlistSyncOptions {
  database: Database;
  client: () => TraktClient;
  connections: Pick<TraktConnections, 'failed' | 'find' | 'request' | 'succeeded'>;
  seal: (value: string) => string;
  open: (value: string) => string;
  /**
   * Aborts when nothing may be exchanged for the user any more, or they turn this kind off; null
   * while nothing may be.
   */
  access: (subjectId: string, kind: ExchangeKind) => AbortSignal | null;
}

/** A title the backend last took over; `removing` once it set out to remove it, until it is done. */
type KnownRef = WatchlistRef & { removing?: true };
type Operation = 'add' | 'remove';
type Change = WatchlistRef & { operation: Operation };
type Pending = { seq: number; change: Change };

/** Answers about one title, or a full watchlist (420): sending it again changes nothing. */
const CHANGE_REFUSALS = new Set([400, 404, 409, 420, 422]);

const same = (a: WatchlistRef, b: WatchlistRef): boolean =>
  a.mediaType === b.mediaType && a.mediaId === b.mediaId;

/**
 * The users' Trakt watchlists. The one last taken over by the backend is kept, so that a title
 * missing from the next can be told from one that never was there.
 */
export class WatchlistSync {
  /** Counts what is sent for each user: a read during which it changed may miss it. */
  private readonly changes = new Map<string, number>();
  /** Each user's changes are sent one at a time, in the order they were made. */
  private readonly flushes = new Map<string, Promise<unknown>>();

  constructor(private readonly options: WatchlistSyncOptions) {}

  /**
   * Send a change, after those still waiting. It is kept until Trakt takes it: false when it waits
   * for the user to connect again or to be unblocked, or when they aren't connected or keep the
   * lists apart, and nothing is kept. Rejects when Trakt can't be reached.
   */
  async send(subjectId: string, ref: WatchlistRef, operation: Operation): Promise<boolean> {
    if (!this.options.connections.find(subjectId)?.sync_watchlist) return false;
    this.queue(subjectId, { mediaType: ref.mediaType, mediaId: ref.mediaId, operation });
    return this.flush(subjectId);
  }

  /** Send what waits; false when it can't be sent now. */
  private async flush(subjectId: string): Promise<boolean> {
    const before = this.flushes.get(subjectId) ?? Promise.resolve();
    const flush = before.catch(() => undefined).then(() => this.sendPending(subjectId));
    this.flushes.set(subjectId, flush);
    try {
      return await flush;
    } finally {
      if (this.flushes.get(subjectId) === flush) this.flushes.delete(subjectId);
    }
  }

  private async sendPending(subjectId: string): Promise<boolean> {
    const { client, connections } = this.options;
    for (;;) {
      const association = connections.find(subjectId);
      const access = this.options.access(subjectId, 'watchlist');
      if (!association?.sync_watchlist || association.refused_at !== null || !access) return false;
      const [next] = this.pending(subjectId);
      if (!next) return true;
      const { seq, change } = next;
      const connectionId = association.connection_id;
      const media = { mediaType: change.mediaType, tmdbId: change.mediaId };
      this.changed(subjectId);
      try {
        const known = await connections.request(
          { subjectId, connectionId },
          access,
          async token => {
            // Turned off, or decided otherwise, while the token was renewed
            if (!this.waits(seq)) return null;
            if (change.operation === 'add') return client().addToWatchlist(media, token, access);
            await client().removeFromWatchlist(media, token, access);
            return true;
          }
        );
        if (known === null) continue;
        // A title Trakt doesn't know isn't on its list: remembered, it would count as removed there
        if (known) this.record(subjectId, change);
        this.remove(seq);
        connections.succeeded(connectionId, 'watchlist');
      } catch (error) {
        // Suspended before it was sent: it waits for the user's return. Turned off: it is gone
        if (access.aborted) return false;
        // It waits for the user to connect again
        if (error instanceof TraktRefusedError) return false;
        const status = error instanceof TraktProviderError ? error.status : undefined;
        if (status === undefined || !CHANGE_REFUSALS.has(status)) {
          this.failed(connectionId, error);
          throw error;
        }
        this.remove(seq);
        console.warn(`Trakt rejected a watchlist change (${status}); it was dropped`);
      } finally {
        this.changed(subjectId);
      }
    }
  }

  /**
   * Read the whole watchlist from Trakt, once it has the changes that waited. Null when there is
   * none to synchronize, or something was sent meanwhile.
   */
  async read(
    subjectId: string
  ): Promise<{ items: WatchlistRef[]; previous: WatchlistRef[] | null; revision: string } | null> {
    const { client, connections, database, open, seal } = this.options;
    if (!(await this.flush(subjectId))) return null;
    const association = connections.find(subjectId);
    const access = this.options.access(subjectId, 'watchlist');
    if (!association?.sync_watchlist || association.refused_at !== null || !access) return null;
    const connectionId = association.connection_id;
    const before = this.changes.get(subjectId);
    const items = await connections
      .request({ subjectId, connectionId }, access, token => client().watchlist(token, access))
      .catch(error => {
        if (access.aborted) return null;
        this.failed(connectionId, error);
        throw error;
      });
    if (!items || access.aborted) return null;
    const current = connections.find(subjectId);
    if (
      current?.connection_id !== connectionId ||
      !current.sync_watchlist ||
      this.changes.get(subjectId) !== before
    )
      return null;
    const revision = crypto.randomUUID();
    database
      .query(
        `INSERT INTO watchlist_snapshots (subject_id, connection_id, pending, revision)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(subject_id) DO UPDATE SET pending = excluded.pending, revision = excluded.revision`
      )
      .run(subjectId, connectionId, seal(JSON.stringify(items)), revision);
    connections.succeeded(connectionId, 'watchlist');
    const { payload } = database
      .query('SELECT payload FROM watchlist_snapshots WHERE subject_id = ?1')
      .get(subjectId) as { payload: string | null };
    return {
      items,
      // One still to be removed counts as before, unless Trakt has it again: then it is new
      previous: payload
        ? (JSON.parse(open(payload)) as KnownRef[])
            .filter(known => !known.removing || !items.some(item => same(item, known)))
            .map(({ mediaType, mediaId }) => ({ mediaType, mediaId }))
        : null,
      revision,
    };
  }

  /**
   * Whether the backend may take over what was read as `revision`. The titles it is about to remove
   * are marked: if it stops halfway they are to be removed still, but once one is added at Trakt
   * again, its absence here isn't taken for the user's choice.
   */
  claim(subjectId: string, revision: string, removing: WatchlistRef[]): boolean {
    const { database, open, seal } = this.options;
    if (!this.options.access(subjectId, 'watchlist')) return false;
    const row = database
      .query('SELECT payload FROM watchlist_snapshots WHERE subject_id = ?1 AND revision = ?2')
      .get(subjectId, revision) as { payload: string | null } | null;
    if (!row) return false;
    if (row.payload && removing.length) {
      const known = (JSON.parse(open(row.payload)) as KnownRef[]).map(item =>
        removing.some(ref => same(item, ref)) ? { ...item, removing: true } : item
      );
      database
        .query('UPDATE watchlist_snapshots SET payload = ?1 WHERE subject_id = ?2')
        .run(seal(JSON.stringify(known)), subjectId);
    }
    return true;
  }

  acknowledge(subjectId: string, revision: string): void {
    this.options.database
      .query(
        `UPDATE watchlist_snapshots SET payload = pending, pending = NULL, revision = NULL
         WHERE subject_id = ?1 AND revision = ?2`
      )
      .run(subjectId, revision);
  }

  private changed(subjectId: string): void {
    this.changes.set(subjectId, (this.changes.get(subjectId) ?? 0) + 1);
  }

  private failed(connectionId: string, error: unknown): void {
    if (!(error instanceof TraktRefusedError))
      this.options.connections.failed(connectionId, 'watchlist');
  }

  /** The changes waiting, oldest first. */
  private pending(subjectId: string): Pending[] {
    const rows = this.options.database
      .query('SELECT seq, payload FROM watchlist_outbox WHERE subject_id = ?1 ORDER BY seq')
      .all(subjectId) as Array<{ seq: number; payload: string }>;
    return rows.map(({ seq, payload }) => ({
      seq,
      change: JSON.parse(this.options.open(payload)) as Change,
    }));
  }

  private waits(seq: number): boolean {
    return !!this.options.database.query('SELECT 1 FROM watchlist_outbox WHERE seq = ?1').get(seq);
  }

  /** Keep a change until it is sent, in place of an earlier one of the same title. */
  private queue(subjectId: string, change: Change): void {
    const { database, seal } = this.options;
    database.transaction(() => {
      for (const { seq, change: earlier } of this.pending(subjectId))
        if (same(earlier, change)) this.remove(seq);
      database
        .query('INSERT INTO watchlist_outbox (subject_id, payload) VALUES (?1, ?2)')
        .run(subjectId, seal(JSON.stringify(change)));
    })();
  }

  private remove(seq: number): void {
    this.options.database.query('DELETE FROM watchlist_outbox WHERE seq = ?1').run(seq);
  }

  /** Bring what is remembered up to date with a change that was sent. */
  private record(subjectId: string, { operation, ...ref }: Change): void {
    const { database, open, seal } = this.options;
    const row = database
      .query('SELECT payload FROM watchlist_snapshots WHERE subject_id = ?1')
      .get(subjectId) as { payload: string | null } | null;
    if (!row) return;
    const items = row.payload
      ? (JSON.parse(open(row.payload)) as KnownRef[]).filter(item => !same(item, ref))
      : null;
    if (operation === 'add') items?.push(ref);
    database
      .query(
        `UPDATE watchlist_snapshots SET payload = ?1, pending = NULL, revision = NULL
         WHERE subject_id = ?2`
      )
      .run(items ? seal(JSON.stringify(items)) : null, subjectId);
  }
}
