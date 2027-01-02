import { profileRequest } from '@features/profiles/api/profiles.api';
import type {
  LibraryPage,
  LibraryRemoval,
  LibrarySummary,
  OpenStorageRequest,
} from '@miauwatch/backend';
import { createApi } from '@reduxjs/toolkit/query/react';
import { backendClient } from '@shared/api/backend-client';
import { t } from '@shared/i18n';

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

/** What is on the server for the profile (My storage). */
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
    requestStorage: builder.mutation<OpenStorageRequest, Owned & { message: string | null }>({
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
  useGetRemovalPreviewQuery,
  useRemoveFromLibraryMutation,
  useRequestStorageMutation,
} = libraryApi;
