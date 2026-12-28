import { listsApi } from '@features/media/api/lists.api';
import { profileRequest } from '@features/profiles/api/profiles.api';
import { progressApi } from '@features/progress/api/progress.api';
import type {
  ProviderAssociation,
  TraktSettings,
  TraktSyncAnswer,
} from '@miauwatch/service-contracts';
import type { UnknownAction } from '@reduxjs/toolkit';
import { createApi } from '@reduxjs/toolkit/query/react';
import { backendClient } from '@shared/api/backend-client';
import { t } from '@shared/i18n';

const routes = backendClient.api.integrations.trakt;

interface SyncAnswer {
  state: TraktSyncAnswer;
}

/** What a profile's Trakt connection brings, or takes away: its progress and its lists. */
export const traktDataChanged = (dispatch: (action: UnknownAction) => unknown): void => {
  dispatch(progressApi.util.invalidateTags(['Progress']));
  // Home's lists are per account. The lists query and My watchlist are both tagged 'Watchlist'.
  dispatch(listsApi.util.invalidateTags(['Watchlist']));
};

/** The profile's connection to Trakt. Every argument carries the session it is for. */
export const traktApi = createApi({
  reducerPath: 'traktApi',
  baseQuery: async () => ({ error: { status: 501, data: 'Not implemented' } }),
  tagTypes: ['Trakt'],
  endpoints: builder => ({
    getTraktConnection: builder.query<ProviderAssociation, string>({
      providesTags: ['Trakt'],
      queryFn: (session, { dispatch }) =>
        profileRequest<ProviderAssociation>(
          session,
          dispatch,
          t('api.unableToLoadTraktAssociation'),
          options => routes.association.$get({}, options)
        ),
    }),

    updateTraktSettings: builder.mutation<
      ProviderAssociation,
      { session: string; settings: Partial<TraktSettings> }
    >({
      queryFn: ({ session, settings }, { dispatch }) =>
        profileRequest<ProviderAssociation>(
          session,
          dispatch,
          t('preferences.saveFailed'),
          options => routes.association.$patch({ json: settings }, options)
        ),
      onQueryStarted: async ({ session }, { dispatch, queryFulfilled }) => {
        try {
          const { data } = await queryFulfilled;
          dispatch(traktApi.util.upsertQueryData('getTraktConnection', session, data));
          traktDataChanged(dispatch);
        } catch {
          // The page says it
        }
      },
    }),

    /** Exchange with Trakt now, which takes a few seconds; at most once a minute. */
    syncTrakt: builder.mutation<SyncAnswer, string>({
      queryFn: (session, { dispatch }) =>
        profileRequest<SyncAnswer>(session, dispatch, t('trakt.syncFailed'), options =>
          routes.sync.$post({}, options)
        ),
    }),

    disconnectTrakt: builder.mutation<ProviderAssociation, string>({
      invalidatesTags: ['Trakt'],
      queryFn: (session, { dispatch }) =>
        profileRequest<ProviderAssociation>(
          session,
          dispatch,
          t('api.unableToDisconnectTrakt'),
          options => routes.association.$delete({}, options)
        ),
      onQueryStarted: (_session, { dispatch, queryFulfilled }) =>
        queryFulfilled.then(
          () => traktDataChanged(dispatch),
          () => undefined
        ),
    }),
  }),
});

export const {
  useGetTraktConnectionQuery,
  useUpdateTraktSettingsMutation,
  useSyncTraktMutation,
  useDisconnectTraktMutation,
} = traktApi;
