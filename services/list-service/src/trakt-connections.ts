import type { Database } from 'bun:sqlite';

import {
  type AssociationRow,
  type ExchangeKind,
  FAILING_COLUMNS,
  findAssociation,
  KIND_SETTINGS,
} from './association-store';
import { type TraktClient, TraktProviderError } from './trakt-client';

/** Trakt refuses the user's tokens: only connecting again helps, so it isn't asked any more. */
export class TraktRefusedError extends Error {
  constructor() {
    super('The Trakt account needs to be connected again');
  }
}

/**
 * The token couldn't be refreshed now. Not a `TraktProviderError`, whose status would be taken for
 * Trakt's answer to what was to be sent, which it never got.
 */
export class TraktRefreshError extends Error {}

const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

const status = (error: unknown): number | undefined =>
  error instanceof TraktProviderError ? error.status : undefined;

/**
 * Whether Trakt refused the refresh token itself. Anything else, such as `invalid_client` or a 403,
 * is about the server's Trakt app or its address: the user's tokens may still be good.
 */
const refusesRefresh = (error: unknown): boolean =>
  error instanceof TraktProviderError &&
  (error.code === 'invalid_grant' || (error.status === 401 && error.code === undefined));

/** Tokens and health of the users' Trakt connections. */
export class TraktConnections {
  // Refresh tokens are single-use: share one refresh across list reads and the worker.
  private readonly flights = new Map<string, Promise<string>>();

  constructor(
    private readonly database: Database,
    private readonly client: () => TraktClient,
    private readonly seal: (value: string) => string,
    private readonly open: (value: string) => string,
    /** Aborts when nothing may be exchanged for the user any more; null while that is so. */
    private readonly access: (subjectId: string) => AbortSignal | null
  ) {}

  find(subjectId: string): AssociationRow | null {
    return findAssociation(this.database, subjectId);
  }

  /**
   * The connection's token, refreshed if it expires within five minutes or is the one Trakt just
   * `refused`. Rejects if the user's connection changed, or if they are suspended before the refresh
   * is sent (once sent, the new credentials are kept).
   */
  async accessToken(subjectId: string, connectionId: string, refused?: string): Promise<string> {
    const key = `${subjectId}:${connectionId}`;
    for (;;) {
      const existing = this.flights.get(key);
      if (!existing) break;
      const token = await existing;
      if (token !== refused) return token;
    }
    const flight = this.refresh(subjectId, connectionId, refused).finally(() =>
      this.flights.delete(key)
    );
    this.flights.set(key, flight);
    return flight;
  }

  /**
   * Send a request with the connection's token, and once more with a new one if Trakt refuses it.
   * Refused again, the connection is given up.
   */
  async request<T>(
    { subjectId, connectionId }: { subjectId: string; connectionId: string },
    access: AbortSignal,
    send: (token: string) => Promise<T>
  ): Promise<T> {
    const token = await this.accessToken(subjectId, connectionId);
    this.assertCurrent(subjectId, connectionId);
    access.throwIfAborted();
    try {
      return await send(token);
    } catch (error) {
      if (status(error) !== 401) throw error;
    }
    access.throwIfAborted();
    const renewed = await this.accessToken(subjectId, connectionId, token);
    this.assertCurrent(subjectId, connectionId);
    access.throwIfAborted();
    try {
      return await send(renewed);
    } catch (error) {
      if (status(error) !== 401) throw error;
      // Not if the user connected again meanwhile, which continues the same connection
      const record = this.find(subjectId);
      if (record && this.open(record.access_token) === renewed) this.refuse(connectionId);
      throw new TraktRefusedError();
    }
  }

  succeeded(connectionId: string, kind: ExchangeKind): void {
    this.database
      .query(
        `UPDATE associations SET last_success_at = ?1, ${FAILING_COLUMNS[kind]} = NULL
         WHERE connection_id = ?2`
      )
      .run(Date.now(), connectionId);
  }

  /** Unless the user turned that kind off meanwhile: what isn't exchanged can't be failing. */
  failed(connectionId: string, kind: ExchangeKind): void {
    const column = FAILING_COLUMNS[kind];
    this.database
      .query(
        `UPDATE associations SET ${column} = COALESCE(${column}, ?1)
         WHERE connection_id = ?2 AND ${KIND_SETTINGS[kind]} = 1`
      )
      .run(Date.now(), connectionId);
  }

  private refuse(connectionId: string): void {
    this.database
      .query(
        'UPDATE associations SET refused_at = COALESCE(refused_at, ?1) WHERE connection_id = ?2'
      )
      .run(Date.now(), connectionId);
  }

  private assertCurrent(subjectId: string, connectionId: string): AssociationRow {
    const record = this.find(subjectId);
    if (record?.connection_id !== connectionId) throw new Error('Trakt account connection changed');
    return record;
  }

  private async refresh(
    subjectId: string,
    connectionId: string,
    refused?: string
  ): Promise<string> {
    const record = this.assertCurrent(subjectId, connectionId);
    if (record.refused_at !== null) throw new TraktRefusedError();
    const current = this.open(record.access_token);
    if (current !== refused && record.expires_at > Date.now() + EXPIRY_MARGIN_MS) return current;
    const access = this.access(subjectId);
    if (!access) throw new Error('The user is suspended');
    let tokens: Awaited<ReturnType<TraktClient['refreshToken']>>;
    try {
      tokens = await this.client().refreshToken(this.open(record.refresh_token), access);
    } catch (error) {
      if (!refusesRefresh(error))
        throw error instanceof TraktProviderError
          ? new TraktRefreshError(error.message, { cause: error })
          : error;
      // Not if the user connected again meanwhile, which continues the same connection
      if (this.find(subjectId)?.refresh_token === record.refresh_token) this.refuse(connectionId);
      throw new TraktRefusedError();
    }
    const update = this.database
      .query(
        `UPDATE associations SET access_token = ?1, refresh_token = ?2, expires_at = ?3
         WHERE subject_id = ?4 AND connection_id = ?5 AND refresh_token = ?6`
      )
      .run(
        this.seal(tokens.access_token),
        this.seal(tokens.refresh_token),
        Date.now() + tokens.expires_in * 1000,
        subjectId,
        connectionId,
        record.refresh_token
      );
    if (!update.changes) throw new Error('Trakt account connection changed');
    return tokens.access_token;
  }
}
