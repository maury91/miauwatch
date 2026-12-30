import type { PlaybackEntry, PlaybackProgress, WatchlistRef } from '@miauwatch/service-contracts';
import { z } from 'zod';

import {
  coolDownTrakt,
  retryAfterMs,
  withPublicTraktRequestSlot,
  withTraktRequestSlot,
} from './trakt-rate-limit';

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

const deviceCodeSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_url: z.string().url(),
  expires_in: z.number().int().positive(),
  interval: z.number().int().positive(),
});
const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});
const profileSchema = z.object({
  username: z.string().min(1),
  ids: z.object({ slug: z.string().min(1) }),
});
const popularListSchema = z.object({
  list: z.object({
    name: z.string(),
    description: z
      .string()
      .nullish()
      .transform(value => value ?? ''),
    item_count: z.number().int().nonnegative(),
    ids: z.object({ trakt: z.number().int().positive() }),
  }),
});

export class TraktProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** The error code an OAuth endpoint names in its answer. */
    readonly code?: string
  ) {
    super(message);
  }
}

const errorCode = (body: string): string | undefined => {
  try {
    const { error } = JSON.parse(body) as { error?: unknown };
    return typeof error === 'string' ? error : undefined;
  } catch {
    return undefined;
  }
};

/** A completed play from the watched history. */
export interface WatchedPlay extends PlaybackEntry {
  /** Trakt's history id; null when it sent none. */
  historyId: string | null;
}

const historyId = z.number().int().positive().nullish();

export class TraktClient {
  constructor(
    private readonly clientId: string,
    private readonly apiUrl: string,
    private readonly authUrl: string,
    private readonly redirectUri: string,
    private readonly requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
  ) {}

  /**
   * Queue a Trakt request in its lane (public reads have their own), which also waits out the
   * cooldown, and return parsed JSON and headers, or propagate request errors. `queueSignal` drops a
   * request that wasn't sent yet but lets a sent one finish, for answers that can't be asked for twice.
   * A `background` public read lets the others go first.
   */
  private requestWithHeaders(
    path: string,
    init: RequestInit = {},
    accessToken?: string,
    queueSignal = init.signal ?? undefined,
    background = false
  ): Promise<{ data: unknown; headers: Headers }> {
    const request = () => this.performRequest(path, init, accessToken);
    const method = init.method ?? 'GET';
    return method === 'GET' && !accessToken
      ? withPublicTraktRequestSlot(request, { signal: queueSignal, background })
      : withTraktRequestSlot(method, request, queueSignal);
  }

  /**
   * Request JSON with Trakt headers and an optional bearer token.
   * The configured timeout and the supplied signal both end it. HTTP 429 extends the shared cooldown
   * without retrying this request. Throw TraktProviderError for HTTP errors, invalid JSON (502),
   * and timeout (504); the supplied signal's reason and other transport failures propagate.
   */
  private async performRequest(
    path: string,
    init: RequestInit = {},
    accessToken?: string
  ): Promise<{ data: unknown; headers: Headers }> {
    const timeout = () => AbortSignal.timeout(this.requestTimeoutMs);
    try {
      // Trakt serves OAuth (device codes, token exchange and refresh, revocation) on its own host.
      const baseUrl = path.startsWith('/oauth/') ? this.authUrl : this.apiUrl;
      const response = await fetch(`${baseUrl}${path}`, {
        ...init,
        signal: init.signal ? AbortSignal.any([init.signal, timeout()]) : timeout(),
        headers: {
          'trakt-api-version': '2',
          'trakt-api-key': this.clientId,
          'content-type': 'application/json',
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
          ...(init.headers ?? {}),
        },
      });
      if (!response.ok) {
        const body = await response.text();
        if (response.status === 429) {
          coolDownTrakt(retryAfterMs(response.headers.get('retry-after')));
        }
        throw new TraktProviderError(
          `Trakt API ${response.status}: ${body}`,
          response.status,
          errorCode(body)
        );
      }
      try {
        return { data: await response.json(), headers: response.headers };
      } catch (error) {
        if (
          error instanceof Error &&
          (error.name === 'AbortError' || error.name === 'TimeoutError')
        )
          throw error;
        throw new TraktProviderError('Trakt API returned invalid JSON', 502);
      }
    } catch (error) {
      if (error instanceof TraktProviderError || init.signal?.aborted) throw error;
      if (
        error instanceof Error &&
        (error.name === 'AbortError' || error.name === 'TimeoutError')
      ) {
        throw new TraktProviderError('Trakt API request timed out', 504);
      }
      throw error;
    }
  }

  private async request<T>(
    path: string,
    schema: z.ZodType<T>,
    init: RequestInit = {},
    accessToken?: string,
    queueSignal?: AbortSignal
  ): Promise<T> {
    const { data } = await this.requestWithHeaders(path, init, accessToken, queueSignal);
    try {
      return schema.parse(data);
    } catch {
      throw new TraktProviderError('Trakt API returned an invalid response', 502);
    }
  }

  test(): Promise<unknown[]> {
    return this.request('/movies/popular?limit=1', z.array(z.unknown()));
  }

  deviceCode(signal?: AbortSignal): Promise<z.infer<typeof deviceCodeSchema>> {
    return this.request('/oauth/device/code', deviceCodeSchema, {
      method: 'POST',
      signal,
      body: JSON.stringify({ client_id: this.clientId }),
    });
  }

  /** Trakt gives the token once: `queueSignal` only drops the request before it is sent. */
  deviceToken(code: string, queueSignal?: AbortSignal): Promise<z.infer<typeof tokenSchema>> {
    return this.request(
      '/oauth/device/token',
      tokenSchema,
      { method: 'POST', body: JSON.stringify({ code, client_id: this.clientId }) },
      undefined,
      queueSignal
    );
  }

  /** Refresh tokens are single-use: `queueSignal` only drops the request before it is sent. */
  refreshToken(
    refreshToken: string,
    queueSignal?: AbortSignal
  ): Promise<z.infer<typeof tokenSchema>> {
    return this.request(
      '/oauth/token',
      tokenSchema,
      {
        method: 'POST',
        body: JSON.stringify({
          refresh_token: refreshToken,
          client_id: this.clientId,
          redirect_uri: this.redirectUri,
          grant_type: 'refresh_token',
        }),
      },
      undefined,
      queueSignal
    );
  }

  profile(accessToken: string, signal?: AbortSignal): Promise<z.infer<typeof profileSchema>> {
    return this.request('/users/me', profileSchema, { signal }, accessToken);
  }

  /** Whether Trakt knows the title: it answers with success also when it doesn't. */
  async addToWatchlist(
    item: { mediaType: 'movie' | 'tv'; tmdbId: number },
    accessToken: string,
    signal?: AbortSignal
  ): Promise<boolean> {
    const key = item.mediaType === 'movie' ? 'movies' : 'shows';
    const titles = z.array(z.unknown()).nullish();
    const answer = await this.request(
      '/sync/watchlist',
      z.object({ not_found: z.object({ movies: titles, shows: titles }).nullish() }),
      {
        method: 'POST',
        body: JSON.stringify({ [key]: [{ ids: { tmdb: item.tmdbId } }] }),
        signal,
      },
      accessToken
    );
    return !answer.not_found?.[key]?.length;
  }

  /** The whole watchlist; titles without a TMDB id are left out. An incomplete read throws. */
  async watchlist(accessToken: string, signal?: AbortSignal): Promise<WatchlistRef[]> {
    const media = z.object({ ids: z.object({ tmdb: z.number().int().positive().nullish() }) });
    // An entry without its title is an invalid answer; one whose title has no TMDB id isn't
    const titles = {
      movie: z.array(z.object({ movie: media }).transform(({ movie }) => movie)),
      tv: z.array(z.object({ show: media }).transform(({ show }) => show)),
    };
    const refs: WatchlistRef[] = [];
    for (const [path, mediaType] of [
      ['movies', 'movie'],
      ['shows', 'tv'],
    ] as const) {
      let read = 0;
      for (let page = 1; ; page++) {
        const result = await this.page(
          `/sync/watchlist/${path}?page=${page}&limit=100`,
          accessToken,
          { signal }
        );
        const parsed = titles[mediaType].safeParse(result.items);
        if (!parsed.success)
          throw new TraktProviderError('Trakt API returned an invalid watchlist', 502);
        read += parsed.data.length;
        for (const { ids } of parsed.data)
          if (ids.tmdb) refs.push({ mediaType, mediaId: ids.tmdb });
        if (page < result.totalPages) continue;
        // What is missing would be taken for removed
        if (read !== result.totalItems)
          throw new TraktProviderError('Trakt API returned an incomplete watchlist', 502);
        break;
      }
    }
    return refs;
  }

  removeFromWatchlist(
    item: { mediaType: 'movie' | 'tv'; tmdbId: number },
    accessToken: string,
    signal?: AbortSignal
  ) {
    const key = item.mediaType === 'movie' ? 'movies' : 'shows';
    return this.request(
      '/sync/watchlist/remove',
      z.unknown(),
      {
        method: 'POST',
        body: JSON.stringify({ [key]: [{ ids: { tmdb: item.tmdbId } }] }),
        signal,
      },
      accessToken
    );
  }

  popularLists(
    page: number,
    limit: number
  ): Promise<{
    items: z.infer<typeof popularListSchema>[];
    totalPages: number;
    totalItems: number;
  }> {
    return this.page<unknown>(`/lists/popular?page=${page}&limit=${limit}`).then(result => {
      const parsed = z.array(popularListSchema).safeParse(result.items);
      if (!parsed.success)
        throw new TraktProviderError('Trakt API returned invalid popular lists', 502);
      return { ...result, items: parsed.data };
    });
  }

  revoke(accessToken: string): Promise<unknown> {
    return this.request('/oauth/revoke', z.unknown(), {
      method: 'POST',
      body: JSON.stringify({
        token: accessToken,
        client_id: this.clientId,
      }),
    });
  }

  /**
   * Import all paused movie/episode playback entries, converting runtime minutes and percentages to seconds.
   * Skip entries without a TMDB identity or usable runtime; absent pagination headers mean a single response.
   * Provider/transport errors propagate; invalid payloads or pagination throw TraktProviderError (502).
   */
  async playback(accessToken: string, signal?: AbortSignal): Promise<PlaybackEntry[]> {
    const media = z.object({
      ids: z.object({ tmdb: z.number().int().positive().nullish() }),
      runtime: z.number().finite().positive().nullish(),
    });
    const schema = z
      .discriminatedUnion('type', [
        z.object({ type: z.literal('movie'), movie: media }),
        z.object({
          type: z.literal('episode'),
          show: media,
          episode: z.object({
            season: z.number().int().nonnegative(),
            number: z.number().int().positive(),
            runtime: z.number().finite().positive().nullish(),
          }),
        }),
      ])
      .and(
        z.object({
          progress: z.number().finite().min(0).max(100),
          paused_at: z.string().datetime({ offset: true }),
        })
      );
    const entries: z.infer<typeof schema>[] = [];
    for (let page = 1; ; page++) {
      const response = await this.requestWithHeaders(
        `/sync/playback?extended=full&page=${page}&limit=100`,
        { signal },
        accessToken
      );
      const parsed = schema.array().safeParse(response.data);
      if (!parsed.success)
        throw new TraktProviderError('Trakt API returned an invalid response', 502);
      entries.push(...parsed.data);
      const count = response.headers.get('X-Pagination-Page-Count');
      if (count === null) break; // Trakt also exposes non-paginated playback responses.
      if (!/^\d+$/.test(count) || !Number.isSafeInteger(Number(count)))
        throw new TraktProviderError('Trakt API returned invalid playback pagination', 502);
      if (page >= Number(count)) break;
    }
    return entries.flatMap(entry => {
      const runtime =
        entry.type === 'movie'
          ? entry.movie.runtime
          : (entry.episode.runtime ?? entry.show.runtime);
      const id = entry.type === 'movie' ? entry.movie.ids.tmdb : entry.show.ids.tmdb;
      // Items without a catalog identity or runtime cannot be resumed safely.
      if (!id || !runtime) return [];
      const durationSeconds = runtime * 60;
      return [
        {
          playable:
            entry.type === 'movie'
              ? { kind: 'movie' as const, mediaId: id }
              : {
                  kind: 'episode' as const,
                  showMediaId: id,
                  seasonNumber: entry.episode.season,
                  episodeNumber: entry.episode.number,
                },
          positionSeconds: (durationSeconds * entry.progress) / 100,
          durationSeconds,
          state: 'paused' as const,
          updatedAt: entry.paused_at,
        },
      ];
    });
  }

  /**
   * Export playback as start, pause, or stop; completion and pauses above 80 percent use stop.
   * Completed entries send 100 percent. A stop conflict (409) is treated as already recorded;
   * other provider and transport errors propagate. Returns the history id of the play this added;
   * null when it added none or Trakt named none.
   */
  async scrobble(
    update: PlaybackProgress,
    accessToken: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const percent =
      update.state === 'completed' ? 100 : (update.positionSeconds / update.durationSeconds) * 100;
    const action =
      update.state === 'completed' || (update.state === 'paused' && percent > 80)
        ? 'stop'
        : update.state === 'paused'
          ? 'pause'
          : 'start';
    const playable = update.playable;
    const media =
      playable.kind === 'movie'
        ? { movie: { ids: { tmdb: playable.mediaId } } }
        : {
            show: { ids: { tmdb: playable.showMediaId } },
            episode: { season: playable.seasonNumber, number: playable.episodeNumber },
          };
    try {
      const answer = await this.request(
        `/scrobble/${action}`,
        z.object({ id: historyId, action: z.string().nullish() }).nullish().catch(null),
        {
          method: 'POST',
          body: JSON.stringify({
            ...media,
            progress: percent,
          }),
          signal,
        },
        accessToken
      );
      // Only a play that counts is a `scrobble`; other ids are of paused playback
      return answer?.action === 'scrobble' && answer.id ? String(answer.id) : null;
    } catch (error) {
      // Trakt's duplicate-scrobble response means the completion is already recorded.
      if (action === 'stop' && error instanceof TraktProviderError && error.status === 409)
        return null;
      throw error;
    }
  }

  /**
   * Import paginated completions, skipping entries without a usable movie or episode identity.
   * since is forwarded as Trakt’s start_at timestamp. Returned position and duration are both
   * one second as completion markers, not measured runtimes. Provider/transport errors propagate;
   * invalid history or pagination throws TraktProviderError (502).
   */
  async watchedHistory(
    accessToken: string,
    since?: string,
    signal?: AbortSignal
  ): Promise<WatchedPlay[]> {
    const itemSchema = z.object({
      id: historyId,
      type: z.enum(['movie', 'episode']),
      watched_at: z.string().datetime({ offset: true }),
      movie: z
        .object({ ids: z.object({ tmdb: z.number().int().positive().nullish() }) })
        .optional(),
      show: z.object({ ids: z.object({ tmdb: z.number().int().positive().nullish() }) }).optional(),
      episode: z
        .object({ season: z.number().int().nonnegative(), number: z.number().int().positive() })
        .optional(),
    });
    const entries: WatchedPlay[] = [];
    for (let page = 1; ; page++) {
      const result = await this.page(
        `/sync/history?page=${page}&limit=100${since ? `&start_at=${encodeURIComponent(since)}` : ''}`,
        accessToken,
        { signal }
      );
      const parsed = itemSchema.array().safeParse(result.items);
      if (!parsed.success)
        throw new TraktProviderError('Trakt API returned invalid watched history', 502);
      for (const item of parsed.data) {
        const playable =
          item.type === 'movie' && item.movie?.ids.tmdb
            ? { kind: 'movie' as const, mediaId: item.movie.ids.tmdb }
            : item.type === 'episode' && item.show?.ids.tmdb && item.episode
              ? {
                  kind: 'episode' as const,
                  showMediaId: item.show.ids.tmdb,
                  seasonNumber: item.episode.season,
                  episodeNumber: item.episode.number,
                }
              : null;
        if (playable)
          entries.push({
            playable,
            state: 'completed',
            positionSeconds: 1,
            durationSeconds: 1,
            updatedAt: item.watched_at,
            historyId: item.id ? String(item.id) : null,
          });
      }
      if (page >= result.totalPages) return entries;
    }
  }

  /**
   * Return Trakt’s next unwatched episodes for watched shows, excluding hidden shows and missing TMDB IDs.
   * Entries have zero position, the last-watched timestamp, and runtime in seconds (60 if absent).
   * Shows without a next episode or last-watched timestamp are skipped. Provider/transport errors
   * propagate; invalid payloads or pagination throw TraktProviderError (502).
   */
  async nextEpisodes(accessToken: string, signal?: AbortSignal): Promise<PlaybackEntry[]> {
    const hidden = new Set<number>();
    for (let page = 1; ; page++) {
      const result = await this.page(
        `/users/hidden/progress_watched?type=show&page=${page}&limit=100`,
        accessToken,
        { signal }
      );
      const rows = z
        .array(
          z.object({ show: z.object({ ids: z.object({ trakt: z.number().int().positive() }) }) })
        )
        .safeParse(result.items);
      if (!rows.success)
        throw new TraktProviderError('Trakt API returned invalid hidden shows', 502);
      rows.data.forEach(row => hidden.add(row.show.ids.trakt));
      if (page >= result.totalPages) break;
    }
    const watchedShowSchema = z.object({
      show: z.object({
        ids: z.object({
          trakt: z.number().int().positive(),
          tmdb: z.number().int().positive().nullish(),
        }),
      }),
    });
    const shows: Array<z.infer<typeof watchedShowSchema>> = [];
    for (let page = 1; ; page++) {
      const result = await this.page<unknown>(
        `/sync/watched/shows?page=${page}&limit=250`,
        accessToken,
        { signal }
      );
      const parsed = z.array(watchedShowSchema).safeParse(result.items);
      if (!parsed.success)
        throw new TraktProviderError('Trakt API returned invalid watched shows', 502);
      shows.push(...parsed.data);
      if (page >= result.totalPages) break;
    }
    const entries: PlaybackEntry[] = [];
    const schema = z.object({
      last_watched_at: z.string().datetime({ offset: true }).nullable(),
      next_episode: z
        .object({
          season: z.number().int().nonnegative(),
          number: z.number().int().positive(),
          runtime: z.number().finite().positive().nullish(),
        })
        .nullable(),
    });
    for (const { show } of shows) {
      if (!show.ids.tmdb || hidden.has(show.ids.trakt)) continue;
      const progress = await this.request(
        `/shows/${show.ids.trakt}/progress/watched?hidden=false&specials=false&extended=full`,
        schema,
        { signal },
        accessToken
      );
      if (!progress.next_episode || !progress.last_watched_at) continue;
      entries.push({
        playable: {
          kind: 'episode',
          showMediaId: show.ids.tmdb,
          seasonNumber: progress.next_episode.season,
          episodeNumber: progress.next_episode.number,
        },
        state: 'paused',
        nextEpisode: true,
        positionSeconds: 0,
        durationSeconds: (progress.next_episode.runtime ?? 1) * 60,
        updatedAt: progress.last_watched_at,
      });
    }
    return entries;
  }

  /**
   * Fetch one array response and its nonnegative pagination totals; item shapes are not validated.
   * Provider/transport errors propagate. Non-array data, missing/invalid pagination headers, or
   * inconsistent zero-page results throw TraktProviderError (502). An endpoint Trakt doesn't page
   * (recommendations) is fetched with `paginated: false`: its whole answer is one page.
   */
  async page<T>(
    path: string,
    accessToken?: string,
    {
      paginated = true,
      signal,
      background,
    }: { paginated?: boolean; signal?: AbortSignal; background?: boolean } = {}
  ): Promise<{ items: T[]; totalPages: number; totalItems: number }> {
    const response = await this.requestWithHeaders(
      path,
      { signal },
      accessToken,
      undefined,
      background
    );
    const items = z.array(z.unknown()).safeParse(response.data);
    if (!items.success) throw new TraktProviderError('Trakt API returned an invalid page', 502);
    if (!paginated)
      return { items: items.data as T[], totalPages: 1, totalItems: items.data.length };
    const parsePaginationHeader = (name: string, minimum: number) => {
      const value = response.headers.get(name);
      if (!value || !/^\d+$/.test(value))
        throw new TraktProviderError(`Trakt API returned an invalid ${name} header`, 502);
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed < minimum)
        throw new TraktProviderError(`Trakt API returned an invalid ${name} header`, 502);
      return parsed;
    };
    const totalPages = parsePaginationHeader('X-Pagination-Page-Count', 0);
    const totalItems = parsePaginationHeader('X-Pagination-Item-Count', 0);
    if (totalPages === 0 && (totalItems !== 0 || items.data.length !== 0))
      throw new TraktProviderError('Trakt API returned inconsistent empty pagination', 502);
    return {
      items: items.data as T[],
      totalPages,
      totalItems,
    };
  }
}
