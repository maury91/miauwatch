import { profileRequest } from '@features/profiles/api/profiles.api';
import type {
  LibraryPage,
  LibraryRemoval,
  LibraryStatus,
  LibrarySummary,
  LibraryTarget,
  OpenStorageRequest,
  PreloadIntentRequest,
  SaveResult,
} from '@miauwatch/backend';
import { createApi } from '@reduxjs/toolkit/query/react';
import { backendClient } from '@shared/api/backend-client';
import { t } from '@shared/i18n';

/** How this device plays, so what is saved is a copy it can play. */
export type SavePreferences = NonNullable<PreloadIntentRequest['preferences']>;

export interface LibraryFilters {
  kind?: 'episode' | 'movie';
  showMediaId?: number;
  watched?: boolean;
  sort: 'added' | 'lastWatched' | 'size';
  order: 'asc' | 'desc';
}

/** The profile's own session goes along with every request, and keeps the caches apart. */
interface Owned {
  session: string;
}

const PAGE_SIZE = 50;
const routes = backendClient.api.library;

/** What the profile keeps on the server (My storage). */
export const libraryApi = createApi({
  reducerPath: 'libraryApi',
  baseQuery: async () => ({ error: { status: 501, data: 'Not implemented' } }),
  tagTypes: ['Library'],
  endpoints: builder => ({
    getLibrarySummary: builder.query<LibrarySummary, string>({
      providesTags: ['Library'],
      queryFn: (session, { dispatch }) =>
        profileRequest<LibrarySummary>(session, dispatch, t('library.loadFailed'), options =>
          routes.summary.$get({}, options)
        ),
    }),

    getLibrary: builder.infiniteQuery<LibraryPage, Owned & LibraryFilters, number>({
      providesTags: ['Library'],
      infiniteQueryOptions: {
        initialPageParam: 0,
        getNextPageParam: page => page.nextOffset ?? undefined,
      },
      queryFn: ({ queryArg: { session, ...filters }, pageParam }, { dispatch }) =>
        profileRequest<LibraryPage>(session, dispatch, t('library.loadFailed'), options =>
          routes.$get(
            {
              query: {
                sort: filters.sort,
                order: filters.order,
                offset: String(pageParam),
                limit: String(PAGE_SIZE),
                ...(filters.kind && { kind: filters.kind }),
                ...(filters.showMediaId && { showMediaId: String(filters.showMediaId) }),
                ...(filters.watched !== undefined && {
                  watched: filters.watched ? ('true' as const) : ('false' as const),
                }),
              },
            },
            options
          )
        ),
    }),

    /** How a movie, or a show's episodes, stand for the profile. */
    getLibraryStatus: builder.query<
      LibraryStatus,
      Owned & { kind: 'movie' | 'show'; mediaId: number }
    >({
      providesTags: ['Library'],
      queryFn: ({ session, kind, mediaId }, { dispatch }) =>
        profileRequest<LibraryStatus>(session, dispatch, t('library.loadFailed'), options =>
          routes.status.$get({ query: { kind, mediaId: String(mediaId) } }, options)
        ),
    }),

    saveToLibrary: builder.mutation<
      SaveResult,
      Owned & { target: LibraryTarget; preferences: SavePreferences; confirmed?: number }
    >({
      invalidatesTags: result => (result?.status === 'saved' ? ['Library'] : []),
      queryFn: ({ session, ...body }, { dispatch }) =>
        profileRequest<SaveResult>(session, dispatch, t('library.saveFailed'), options =>
          routes.$post({ json: body }, options)
        ),
    }),

    /** What removing titles would free. */
    getRemovalPreview: builder.query<LibraryRemoval, Owned & { ids: string[] }>({
      keepUnusedDataFor: 0,
      queryFn: ({ session, ids }, { dispatch }) =>
        profileRequest<LibraryRemoval>(session, dispatch, t('library.removeFailed'), options =>
          routes.remove.$post({ json: { ids, dryRun: true } }, options)
        ),
    }),

    removeFromLibrary: builder.mutation<LibraryRemoval, Owned & { ids: string[] }>({
      invalidatesTags: ['Library'],
      queryFn: ({ session, ids }, { dispatch }) =>
        profileRequest<LibraryRemoval>(session, dispatch, t('library.removeFailed'), options =>
          routes.remove.$post({ json: { ids } }, options)
        ),
    }),

    /** Ask the administrators for more storage, or change what was asked. */
    requestStorage: builder.mutation<
      OpenStorageRequest,
      Owned & { requestedBytes: number; message: string | null }
    >({
      invalidatesTags: ['Library'],
      queryFn: ({ session, ...body }, { dispatch }) =>
        profileRequest<OpenStorageRequest>(session, dispatch, t('library.requestFailed'), options =>
          routes['storage-request'].$post({ json: body }, options)
        ),
    }),
  }),
});

export const {
  useGetLibrarySummaryQuery,
  useGetLibraryInfiniteQuery,
  useGetLibraryStatusQuery,
  useSaveToLibraryMutation,
  useGetRemovalPreviewQuery,
  useRemoveFromLibraryMutation,
  useRequestStorageMutation,
} = libraryApi;
