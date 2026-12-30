import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';

import { defineService, type Service } from '@miauwatch/contract';
import { ServiceSecretCodec } from '@miauwatch/service-configuration';
import {
  type ConnectionResult,
  lists,
  type ListServiceDefinition,
  type ListServiceDefinitionsPage,
  type ListStatusDetails,
  MAX_POPULAR_PAGE_SIZE,
  type ProviderAssociation,
  type ProviderAuthorization,
  type TraktSettings,
} from '@miauwatch/service-contracts';
import { Database } from 'bun:sqlite';

import { ListConfigService } from './config/config.service';
import { aniListListDefinitions, AniListLists } from './anilist';
import {
  accountInUse,
  type AssociationRow,
  createAssociationTables,
  disconnectAssociation,
  type ExchangeKind,
  FAILING_COLUMNS,
  replaceAssociation,
  SETTING_COLUMNS,
  updateSettings,
} from './association-store';
import { listPage } from './list-page-cache';
import { PlaybackSync } from './playback-sync';
import { TraktClient } from './trakt-client';
import { TraktConnections } from './trakt-connections';
import { WatchlistSync } from './watchlist-sync';

const POPULAR_LIST_TTL_MS = 15 * 60 * 1000;
/** A connection failing for this long is shown as such; shorter outages pass unnoticed. */
const ERROR_AFTER_MS = 60 * 60 * 1000;
/** How long the user has to say whether an account in use moves to them. */
const MOVE_DECISION_MS = 10 * 60 * 1000;
const SYNC_AGAIN_AFTER_MS = 60 * 1000;
const MAX_PLAYS = 1_000;

export interface ListServiceOptions {
  dataDir: string;
  keyFile: string;
  /** Overrides the key file as the source of the at-rest encryption key. */
  encryptionKey?: string;
  /** AniList and anime id sources (tests and the entrypoint pass their URLs). */
  aniList?: AniListLists;
}

/**
 * Home's Trakt rows. Trending now mixes movies and shows; the weekly charts rank what was watched
 * most in the last seven days. Related titles (`trakt-related-…`) are served without a definition.
 */
const publicDefinitions = [
  ['trakt-trending', 'Trending now', 'Movies and shows trending on Trakt'],
  [
    'trakt-movies-watched-weekly',
    'Most watched movies this week',
    'The movies watched most on Trakt in the last seven days',
  ],
  [
    'trakt-shows-watched-weekly',
    'Most watched shows this week',
    'The shows watched most on Trakt in the last seven days',
  ],
  ['trakt-movies-boxoffice', 'Box office', "The US weekend box office's top films"],
  ['trakt-movies-popular', 'Popular movies', 'Popular movies from Trakt'],
  ['trakt-shows-trending', 'Trending shows', 'Shows trending on Trakt'],
  ['trakt-shows-popular', 'Popular shows', 'Popular shows from Trakt'],
] as const;

const personalDefinitions = [
  [
    'trakt-recommendations',
    'Top picks for you',
    'Movies and shows Trakt recommends from what you watched and rated',
  ],
  ['trakt-watchlist-movies', 'Movie Watchlist', 'Your Trakt movie watchlist'],
  ['trakt-watchlist-shows', 'Show Watchlist', 'Your Trakt show watchlist'],
  ['trakt-favorites', 'Your favorites', 'Your favorite movies and shows on Trakt'],
] as const;

// Trakt serves a list by its numeric id alone; owner slugs can be null for private accounts.
/**
 * Trakt device-token responses that are outcomes, not failures: 400 and 429 mean keep polling
 * (429 also slows down), the rest end the authorization.
 */
const DEVICE_TOKEN_STATES: Record<number, 'denied' | 'expired' | 'invalid' | 'pending'> = {
  400: 'pending',
  429: 'pending',
  404: 'invalid',
  409: 'invalid',
  410: 'expired',
  418: 'denied',
};

const RETIRED_LISTS = [
  'trakt-movies-trending',
  'trakt-history-movies',
  'trakt-history-shows',
  'trakt-favorites-movies',
  'trakt-favorites-shows',
];

const communitySlug = (listId: number) => `trakt-community-${listId}`;

const isoDate = (time: number | null): string | null =>
  time === null ? null : new Date(time).toISOString();

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

/** Every table that holds a user's data, by `subject_id`. */
const SUBJECT_TABLES = [
  'associations',
  'authorizations',
  'list_pages',
  'moved_associations',
  'pending_moves',
  'playback_outbox',
  'playback_snapshots',
  'suspended_subjects',
  'trakt_plays',
  'watchlist_outbox',
  'watchlist_snapshots',
] as const;

/**
 * Build the list service: Trakt-backed lists, account connections and playback sync, implementing
 * the `lists` contract. `stop` (also run when the service is stopped by its server) halts the
 * playback timer and closes the database.
 */
export const createListService = (
  options: ListServiceOptions
): { service: Service; stop: () => Promise<void> } => {
  const { dataDir, keyFile } = options;
  mkdirSync(dataDir, { recursive: true });
  const encryptionKey = createHash('sha256')
    .update(options.encryptionKey ?? new ServiceSecretCodec({ filePath: keyFile }).key)
    .digest();

  const seal = (value: string): string => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
  };
  const open = (value: string): string => {
    const [iv, tag, ciphertext] = value.split('.').map(part => Buffer.from(part, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  };

  const database = new Database(`${dataDir}/list-service.sqlite`);
  createAssociationTables(database);
  database.run(`
    CREATE TABLE IF NOT EXISTS authorizations (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL,
      device_code TEXT NOT NULL,
      user_code TEXT NOT NULL,
      verification_url TEXT NOT NULL,
      interval_seconds INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )
  `);
  // Abandoned ones, also of users erased by a version that had no `purgeSubject`
  database.query('DELETE FROM authorizations WHERE expires_at <= ?1').run(Date.now());
  database.run(`
    CREATE TABLE IF NOT EXISTS list_pages (
      subject_id TEXT NOT NULL,
      list_id TEXT NOT NULL,
      page INTEGER NOT NULL,
      payload TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      PRIMARY KEY (subject_id, list_id, page)
    )
  `);

  // Cached pages of lists home no longer has (now Trending now and one favorites row); they would
  // never be read again.
  database.run(
    `DELETE FROM list_pages WHERE list_id IN (${RETIRED_LISTS.map(() => '?').join(', ')})`,
    RETIRED_LISTS
  );

  const config = new ListConfigService();

  const client = () =>
    new TraktClient(
      config.resolve('TRAKT_CLIENT_ID'),
      config.resolve('TRAKT_API_URL'),
      config.resolve('TRAKT_AUTH_URL'),
      config.resolve('TRAKT_REDIRECT_URI')
    );

  let lastProbeMessage = 'Trakt configuration applied';

  config.registerProber({
    test: async values => {
      try {
        await new TraktClient(
          values.TRAKT_CLIENT_ID,
          values.TRAKT_API_URL,
          values.TRAKT_AUTH_URL,
          values.TRAKT_REDIRECT_URI
        ).test();
        lastProbeMessage = 'Trakt API is reachable and the client ID is accepted';
        return { success: true, message: lastProbeMessage };
      } catch (error) {
        lastProbeMessage =
          error instanceof Error ? error.message : 'Trakt configuration test failed';
        return { success: false, message: lastProbeMessage };
      }
    },
    activate: async () => ({ success: true, message: lastProbeMessage }),
  });

  // Persisted, so a restart doesn't resume a blocked user's sync before the backend reconnects
  database.run('CREATE TABLE IF NOT EXISTS suspended_subjects (subject_id TEXT PRIMARY KEY)');
  const suspended = (subjectId: string): boolean =>
    !!database.query('SELECT 1 FROM suspended_subjects WHERE subject_id = ?1').get(subjectId);

  const accesses = new Map<string, AbortController>();
  /** Aborts once the user is suspended or erased, to stop what is under way for them. */
  const accessSignal = (subjectId: string): AbortSignal => {
    let access = accesses.get(subjectId);
    if (!access) accesses.set(subjectId, (access = new AbortController()));
    return access.signal;
  };
  const endAccess = (subjectId: string): void => {
    accesses.get(subjectId)?.abort();
    accesses.delete(subjectId);
  };
  const activeAccess = (subjectId: string): AbortSignal | null =>
    suspended(subjectId) ? null : accessSignal(subjectId);

  const connections = new TraktConnections(database, client, seal, open, activeAccess);
  const association = (subjectId: string) => connections.find(subjectId);
  /** By user and kind of exchange; aborted when its setting is turned off. */
  const settingAccesses = new Map<string, AbortController>();
  const exchangeAccess = (subjectId: string, kind: ExchangeKind): AbortSignal | null => {
    const access = activeAccess(subjectId);
    if (!access) return null;
    const key = `${subjectId}:${kind}`;
    let setting = settingAccesses.get(key);
    if (!setting) settingAccesses.set(key, (setting = new AbortController()));
    return AbortSignal.any([access, setting.signal]);
  };
  const endExchange = (subjectId: string, kind: ExchangeKind): void => {
    const key = `${subjectId}:${kind}`;
    settingAccesses.get(key)?.abort();
    settingAccesses.delete(key);
  };
  const syncOptions = { database, client, connections, seal, open, access: exchangeAccess };
  const playbackSync = new PlaybackSync(syncOptions);
  const watchlistSync = new WatchlistSync(syncOptions);

  /** Ask Trakt to end an access nobody will use; it may refuse or be unavailable. */
  const revoke = async (token: string): Promise<void> => {
    await client()
      .revoke(token)
      .catch(() => undefined);
  };

  const describeAssociation = (subjectId: string): ProviderAssociation => {
    const record = association(subjectId);
    if (!record) {
      const moved = database
        .query('SELECT username FROM moved_associations WHERE subject_id = ?1')
        .get(subjectId) as { username: string | null } | null;
      return {
        connected: false,
        provider: 'trakt',
        accountId: null,
        username: moved?.username ?? null,
        ...(moved && { state: 'moved' }),
      };
    }
    // One kind failing is told, even while the others work
    const failing = Object.values(FAILING_COLUMNS).some(column => {
      const since = record[column];
      return since !== null && since + ERROR_AFTER_MS <= Date.now();
    });
    return {
      connected: true,
      provider: 'trakt',
      accountId: record.account_id,
      username: record.username,
      state: record.refused_at !== null ? 'needs_reconnect' : failing ? 'error' : 'ok',
      lastSuccessAt: isoDate(record.last_success_at),
      settings: {
        scrobble: !!record.scrobble,
        syncHistory: !!record.sync_history,
        syncWatchlist: !!record.sync_watchlist,
      },
    };
  };

  type PendingMove = {
    id: string;
    account_id: string;
    username: string;
    access_token: string;
    refresh_token: string;
    token_expires_at: number;
    expires_at: number;
  };
  const pendingMove = (id: string, subjectId: string): PendingMove | null =>
    database
      .query('SELECT * FROM pending_moves WHERE id = ?1 AND subject_id = ?2 AND expires_at > ?3')
      .get(id, subjectId, Date.now()) as PendingMove | null;
  /** Drop the sign-ins nobody decided about, and the access they gave. */
  const dropExpiredMoves = (): void => {
    const expired = database
      .query('DELETE FROM pending_moves WHERE expires_at <= ?1 RETURNING access_token')
      .all(Date.now()) as Array<{ access_token: string }>;
    for (const move of expired) void revoke(open(move.access_token));
  };
  /** When each user last asked to synchronize at once. */
  const askedToSync = new Map<string, number>();
  const synchronize = (): void => {
    if (config.ready)
      void playbackSync.tick().catch(() => console.warn('Trakt background playback sync failed'));
  };

  const count = (table: 'associations' | 'list_pages'): number =>
    Number(
      (
        database.query(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
          count?: number;
        } | null
      )?.count ?? 0
    );

  const publicDefinition = ([
    id,
    name,
    description,
  ]: (typeof publicDefinitions)[number]): ListServiceDefinition => ({
    id,
    slug: id,
    name,
    description,
    provider: 'trakt',
    scope: 'public',
    requiresConnection: false,
  });

  const aniList = options.aniList ?? new AniListLists(dataDir);
  const definitions = (subjectId?: string): ListServiceDefinition[] => {
    const result = publicDefinitions.map(publicDefinition);
    for (const [id, { name, description }] of aniListListDefinitions())
      result.push({
        id,
        slug: id,
        name,
        description,
        provider: 'anilist',
        scope: 'public',
        requiresConnection: false,
      });
    if (subjectId && association(subjectId)) {
      for (const [id, name, description] of personalDefinitions) {
        result.push({
          id,
          slug: id,
          name,
          description,
          provider: 'trakt',
          scope: 'personal',
          requiresConnection: true,
        });
      }
    }
    return result;
  };

  const service: Service = defineService({
    // Shared secret every connection must present (SERVICE_TOKEN, unset: no check)
    token: process.env.SERVICE_TOKEN || undefined,
    info: {
      id: 'list-service',
      name: 'List Service',
      description: 'Trakt-backed lists',
      version: '0.1.0',
    },
    configuration: config,
    status: () => {
      const details: ListStatusDetails = {
        provider: 'trakt',
        connectedAccounts: count('associations'),
        cachedLists: count('list_pages'),
      };
      return config.ready
        ? { state: 'ready', details: { ...details } }
        : {
            state: 'standby',
            missingConfiguration: config.missingVars(),
            details: { ...details },
          };
    },
    onError: (method, error) => console.error(`List Service ${method} failed:`, error),
    onStop: () => {
      clearInterval(playbackTimer);
      database.close();
    },
  }).implement(lists, {
    definitions: ({ subjectId }) => definitions(subjectId || undefined),

    popularDefinitions: async ({ page, limit }, ctx) => {
      if (!isPositiveSafeInteger(page)) return ctx.fail('bad_request', 'invalid pagination');
      if (!isPositiveSafeInteger(limit) || limit > MAX_POPULAR_PAGE_SIZE)
        return ctx.fail('bad_request', 'limit must be between 1 and 20');
      const cacheListId = `__popular_lists__:${limit}`;
      const cached = database
        .query(
          'SELECT payload, fetched_at FROM list_pages WHERE subject_id = ?1 AND list_id = ?2 AND page = ?3'
        )
        .get('', cacheListId, page) as { payload: string; fetched_at: number } | null;
      if (cached && cached.fetched_at + POPULAR_LIST_TTL_MS > Date.now())
        return JSON.parse(open(cached.payload)) as ListServiceDefinitionsPage;
      try {
        const popular = await client().popularLists(page, limit);
        // Popular lists include copies of one list under another account ("1001 Movies You Must
        // See Before You Die" twice): keep the first of each name.
        const names = new Set<string>();
        const unique = popular.items.filter(entry => {
          const name = (entry.list.name || '').trim().toLowerCase();
          if (name && names.has(name)) return false;
          names.add(name);
          return true;
        });
        const result: ListServiceDefinitionsPage = {
          results: unique.map((entry, index) => ({
            id: communitySlug(entry.list.ids.trakt),
            slug: communitySlug(entry.list.ids.trakt),
            name: entry.list.name || 'Untitled Trakt list',
            description: entry.list.description,
            provider: 'trakt',
            scope: 'public',
            requiresConnection: false,
            rank: (page - 1) * limit + index,
          })),
          page,
          pageSize: limit,
          totalPages: popular.totalPages,
          totalItems: popular.totalItems,
        };
        database
          .query(
            `INSERT INTO list_pages (subject_id, list_id, page, payload, fetched_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(subject_id, list_id, page) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`
          )
          .run('', cacheListId, page, seal(JSON.stringify(result)), Date.now());
        service.notifyStatus();
        return result;
      } catch (error) {
        if (cached) {
          console.warn(`Serving stale popular list page ${page}:`, error);
          return JSON.parse(open(cached.payload)) as ListServiceDefinitionsPage;
        }
        throw error;
      }
    },

    page: async ({ listId, page, subjectId, background }, ctx) => {
      if (!isPositiveSafeInteger(page))
        return ctx.fail('bad_request', 'page must be a positive safe integer');
      try {
        const result = await listPage({
          database,
          listId,
          subjectId: subjectId || undefined,
          page,
          association,
          accessToken: (user, connection) => connections.accessToken(user, connection),
          activeAccess,
          fetchPage: (path, token, pageOptions) => client().page(path, token, pageOptions),
          aniList,
          seal,
          open,
          signal: ctx.signal,
          background,
        });
        service.notifyStatus();
        return result;
      } catch (error) {
        if (error instanceof Error && error.message === 'List not found')
          return ctx.fail('not_found', error.message);
        throw error;
      }
    },

    beginTraktConnection: async ({ subjectId }): Promise<ProviderAuthorization> => {
      const access = activeAccess(subjectId);
      if (!access) throw new Error('The user is suspended');
      const code = await client().deviceCode(access);
      // Nothing is stored for a user suspended or erased meanwhile
      access.throwIfAborted();
      const id = crypto.randomUUID();
      const expiresAt = Date.now() + code.expires_in * 1000;
      database
        .query('INSERT INTO authorizations VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
        .run(
          id,
          subjectId,
          seal(code.device_code),
          code.user_code,
          code.verification_url,
          code.interval,
          expiresAt
        );
      return {
        authorizationId: id,
        verificationUrl: code.verification_url,
        userCode: code.user_code,
        expiresAt: new Date(expiresAt).toISOString(),
        interval: code.interval,
      };
    },

    checkTraktConnection: async ({
      subjectId,
      authorizationId,
      settings = false,
    }): Promise<ConnectionResult> => {
      // The device code is spent by then: asking again only repeats the question
      const move = pendingMove(authorizationId, subjectId);
      if (move) return { state: 'in_use', username: move.username };
      const pending = database
        .query('SELECT * FROM authorizations WHERE id = ?1 AND subject_id = ?2')
        .get(authorizationId, subjectId) as { device_code: string; expires_at: number } | null;
      if (!pending || pending.expires_at <= Date.now()) return { state: 'expired' };
      const access = activeAccess(subjectId);
      if (!access) return { state: 'pending' };
      let token: Awaited<ReturnType<TraktClient['deviceToken']>> | undefined;
      /** The user was suspended or erased while Trakt answered: nothing of the connection stays. */
      const abandon = async (): Promise<ConnectionResult> => {
        database.query('DELETE FROM authorizations WHERE id = ?1').run(authorizationId);
        if (token) await revoke(token.access_token);
        return { state: 'expired' };
      };
      try {
        const granted = (token = await client().deviceToken(open(pending.device_code), access));
        const profile = await client().profile(granted.access_token, access);
        const connected = database.transaction(() => {
          const { changes } = database
            .query('DELETE FROM authorizations WHERE id = ?1 AND subject_id = ?2')
            .run(authorizationId, subjectId);
          if (!changes || access.aborted) return 'abandoned';
          const credentials = {
            subjectId,
            accountId: profile.ids.slug,
            username: profile.username,
            accessToken: seal(granted.access_token),
            refreshToken: seal(granted.refresh_token),
            expiresAt: Date.now() + granted.expires_in * 1000,
          };
          // A caller from before the settings can neither ask the user nor show them
          if (!settings || !accountInUse(database, credentials.accountId, subjectId)) {
            replaceAssociation(database, { ...credentials, syncWatchlist: !settings });
            return 'connected';
          }
          database
            .query('INSERT INTO pending_moves VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
            .run(
              authorizationId,
              subjectId,
              credentials.accountId,
              credentials.username,
              credentials.accessToken,
              credentials.refreshToken,
              credentials.expiresAt,
              Date.now() + MOVE_DECISION_MS
            );
          return 'in_use';
        })();
        if (connected === 'abandoned') return await abandon();
        if (connected === 'in_use') return { state: 'in_use', username: profile.username };
        service.notifyStatus();
        return { state: 'connected', association: describeAssociation(subjectId) };
      } catch (error) {
        if (access.aborted) return abandon();
        const state = DEVICE_TOKEN_STATES[(error as { status?: number }).status ?? 0];
        if (!state) throw error;
        if (state !== 'pending')
          database.query('DELETE FROM authorizations WHERE id = ?1').run(authorizationId);
        return { state };
      }
    },

    moveTraktConnection: async ({
      subjectId,
      authorizationId,
      accept,
    }): Promise<ConnectionResult> => {
      const move = pendingMove(authorizationId, subjectId);
      if (!move) return { state: 'expired' };
      const drop = () =>
        database.query('DELETE FROM pending_moves WHERE id = ?1').run(authorizationId).changes > 0;
      if (!accept) {
        if (drop()) await revoke(open(move.access_token));
        return { state: 'denied' };
      }
      if (!activeAccess(subjectId)) return { state: 'expired' };
      database.transaction(() => {
        drop();
        replaceAssociation(database, {
          subjectId,
          accountId: move.account_id,
          username: move.username,
          accessToken: move.access_token,
          refreshToken: move.refresh_token,
          expiresAt: move.token_expires_at,
        });
      })();
      service.notifyStatus();
      return { state: 'connected', association: describeAssociation(subjectId) };
    },

    traktAssociation: ({ subjectId }) => describeAssociation(subjectId),

    updateTraktSettings: ({ subjectId, settings }) => {
      database.transaction(() => {
        updateSettings(database, subjectId, settings);
        if (settings.syncHistory === false) playbackSync.forgetHistory(subjectId);
      })();
      // Also what already waits for its turn to be sent
      for (const [name, { kind }] of Object.entries(SETTING_COLUMNS))
        if (settings[name as keyof TraktSettings] === false) endExchange(subjectId, kind);
      return describeAssociation(subjectId);
    },

    syncTrakt: ({ subjectId }) => {
      const record = association(subjectId);
      if (!record || record.refused_at !== null || !activeAccess(subjectId)) return 'not_connected';
      if (!record.sync_history && !record.sync_watchlist && !playbackSync.hasPending(subjectId))
        return 'nothing_to_sync';
      const now = Date.now();
      for (const [user, at] of askedToSync)
        if (at + SYNC_AGAIN_AFTER_MS <= now) askedToSync.delete(user);
      if (askedToSync.has(subjectId)) return 'too_soon';
      askedToSync.set(subjectId, now);
      playbackSync.hurry(subjectId);
      // A run under way may be past this user; the timer's next one isn't
      synchronize();
      return 'started';
    },

    traktConnections: () => {
      const connected = database
        .query(
          `SELECT subject_id, refused_at, sync_watchlist,
                  EXISTS (
                    SELECT 1 FROM trakt_plays p
                    WHERE p.subject_id = a.subject_id AND p.connection_id = a.connection_id
                  ) AS plays
           FROM associations a
           WHERE subject_id NOT IN (SELECT subject_id FROM suspended_subjects)`
        )
        .all() as Array<
        Pick<AssociationRow, 'refused_at' | 'subject_id' | 'sync_watchlist'> & { plays: number }
      >;
      const moved = database
        .query(
          `SELECT subject_id, moved_at FROM moved_associations
           WHERE subject_id NOT IN (SELECT subject_id FROM suspended_subjects)`
        )
        .all() as Array<{ subject_id: string; moved_at: number }>;
      return [
        ...connected.map(row => ({
          subjectId: row.subject_id,
          lostAt: isoDate(row.refused_at),
          syncWatchlist: !!row.sync_watchlist && row.refused_at === null,
          hasPlays: !!row.plays,
          importing: config.ready && playbackSync.isImporting(row.subject_id),
        })),
        ...moved.map(row => ({
          subjectId: row.subject_id,
          lostAt: isoDate(row.moved_at),
          syncWatchlist: false,
          hasPlays: false,
          importing: false,
        })),
      ];
    },

    traktPlays: ({ subjectId, after, limit }, ctx) => {
      if (!isPositiveSafeInteger(limit) || limit > MAX_PLAYS)
        return ctx.fail('bad_request', `limit must be between 1 and ${MAX_PLAYS}`);
      return playbackSync.plays(subjectId, limit, after);
    },

    acknowledgeTraktPlays: ({ subjectId, seqs }) => playbackSync.acknowledgePlays(subjectId, seqs),

    traktWatchlist: ({ subjectId }) => watchlistSync.read(subjectId),

    claimTraktWatchlist: ({ subjectId, revision, removing }) =>
      watchlistSync.claim(subjectId, revision, removing),

    acknowledgeTraktWatchlist: ({ subjectId, revision }) =>
      watchlistSync.acknowledge(subjectId, revision),

    disconnectTrakt: async ({ subjectId }) => {
      const record = association(subjectId);
      if (record) await revoke(open(record.access_token));
      disconnectAssociation(database, subjectId);
      service.notifyStatus();
    },

    setSuspendedSubjects: ({ subjectIds }) => {
      database.transaction(() => {
        database.run('DELETE FROM suspended_subjects');
        const insert = database.query('INSERT OR IGNORE INTO suspended_subjects VALUES (?1)');
        for (const subjectId of subjectIds) insert.run(subjectId);
      })();
      subjectIds.forEach(endAccess);
    },

    purgeSubject: async ({ subjectId }) => {
      // Nothing more is exchanged for them while Trakt is asked to revoke the access
      database.query('INSERT OR IGNORE INTO suspended_subjects VALUES (?1)').run(subjectId);
      endAccess(subjectId);
      // Before the tokens go, so a purge cut short here asks again when it is repeated
      const tokens = database
        .query(
          `SELECT access_token FROM associations WHERE subject_id = ?1
           UNION SELECT access_token FROM pending_moves WHERE subject_id = ?1`
        )
        .all(subjectId) as Array<{ access_token: string }>;
      // Trakt refused, is away or was never configured: our copy of the tokens goes either way
      await Promise.allSettled(
        tokens.map(async ({ access_token }) => client().revoke(open(access_token)))
      );
      database.transaction(() => {
        for (const table of SUBJECT_TABLES)
          database.query(`DELETE FROM ${table} WHERE subject_id = ?1`).run(subjectId);
      })();
      service.notifyStatus();
    },

    syncPlayback: ({ subjectId, progress }, ctx) => {
      if (progress.positionSeconds > progress.durationSeconds)
        return ctx.fail('bad_request', 'positionSeconds must not exceed durationSeconds');
      return playbackSync.write(subjectId, progress);
    },

    playback: ({ subjectId }) => playbackSync.read(subjectId),

    syncWatchlist: ({ subjectId, mediaType, mediaId, operation }) =>
      watchlistSync.send(subjectId, { mediaType, mediaId }, operation),
  });

  const playbackTimer = setInterval(() => {
    if (config.ready) dropExpiredMoves();
    synchronize();
  }, 5_000);

  return { service, stop: () => service.stop() };
};
