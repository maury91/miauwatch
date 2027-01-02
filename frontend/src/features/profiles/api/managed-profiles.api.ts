import { authApi } from '@features/auth/api/auth.api';
import type {
  DeleteProfileResponse,
  Invitation,
  InvitationLink,
  ManagedProfile,
  ManagedProfileListItem,
  PasswordResetLink,
  ProfileActivityPage,
  ProfileDeletionPreview,
  StoragePoolsResponse,
  UserDto,
  UserRole,
} from '@miauwatch/backend';
import type { BaseQueryApi } from '@reduxjs/toolkit/query';
import { createApi } from '@reduxjs/toolkit/query/react';
import { type ApiRequestResult, authenticatedRequest } from '@shared/api/authenticated-request';
import { backendClient } from '@shared/api/backend-client';
import { t } from '@shared/i18n';
import { selectCurrentSessionId } from '@store/slices/auth';
import type { RootState } from '@store/store';

const routes = backendClient.api.admin.profiles;
const invitationRoutes = backendClient.api.admin.invitations;
const poolRoutes = backendClient.api.admin['storage-pools'];

type Api = Pick<BaseQueryApi, 'dispatch' | 'getState'>;
interface RequestOptions {
  headers: Record<string, string>;
}

/** A request as the watching administrator. */
function adminRequest<T>(
  { dispatch, getState }: Api,
  errorContext: string,
  send: (options: RequestOptions) => Promise<Response>
): Promise<ApiRequestResult<T>> {
  const session = selectCurrentSessionId(getState() as RootState);
  return authenticatedRequest<T>({
    requestFn: () => send({ headers: session ? { 'X-Session-Id': session } : {} }),
    session,
    errorContext,
    onInvalidSession: () => {
      // Another profile may be watching since: it isn't the one refused
      if (selectCurrentSessionId(getState() as RootState) === session)
        dispatch({ type: 'auth/clearAuth' });
      relistSessions({ dispatch });
    },
  });
}

/** This device's profiles again: one of them may have changed or lost its access. */
function relistSessions({ dispatch }: Pick<Api, 'dispatch'>): void {
  dispatch(authApi.endpoints.listSessions.initiate(undefined, { forceRefetch: true }) as never);
}

export interface CreateAccountRequest {
  displayName: string;
  email: string;
  password: string;
}

/** What a profile may do on the server; servers from before a limit reject it. */
export interface ProfileLimits {
  /** The profiles it shares storage with. */
  storagePoolId?: string;
  canDownload?: boolean;
  canUseAiSubtitles?: boolean;
}

/** A pool of profiles that share storage, as an administrator sets it. */
export interface StoragePoolDetails {
  name: string;
  /** Null is no maximum. */
  maxBytes: number | null;
  guaranteedBytes: number;
  /** New profiles join it from now on; only another pool can take that over. */
  isDefault?: true;
}

export interface InvitationDetails extends ProfileLimits {
  label?: string | null;
  email?: string | null;
  /** From now; unchanged when missing. */
  expiresInDays?: number;
}

export interface UpdateManagedProfileRequest {
  id: string;
  changes: { displayName?: string; email?: string; role?: UserRole } & ProfileLimits;
}

/** Administrators' management of every account on the server (Manage profiles). */
export const managedProfilesApi = createApi({
  reducerPath: 'managedProfilesApi',
  baseQuery: async () => ({ error: { status: 501, data: 'Not implemented' } }),
  tagTypes: ['Invitation', 'ManagedProfile', 'StoragePool'],
  endpoints: builder => {
    const action = (send: (id: string, options: RequestOptions) => Promise<Response>) =>
      builder.mutation<ManagedProfile, string>({
        invalidatesTags: ['ManagedProfile', 'StoragePool'],
        async queryFn(id, api) {
          const result = await adminRequest<ManagedProfile>(
            api,
            t('manageProfiles.actionFailed'),
            options => send(id, options)
          );
          if ('data' in result) relistSessions(api);
          return result;
        },
      });
    /** Every change of the pools may move profiles and invitations, and is an activity. */
    const poolChange = <Arg>(send: (arg: Arg, options: RequestOptions) => Promise<Response>) =>
      builder.mutation<StoragePoolsResponse, Arg>({
        invalidatesTags: ['Invitation', 'ManagedProfile', 'StoragePool'],
        queryFn: (arg, api) =>
          adminRequest<StoragePoolsResponse>(api, t('manageProfiles.actionFailed'), options =>
            send(arg, options)
          ),
      });
    return {
      getManagedProfiles: builder.query<ManagedProfileListItem[], void>({
        providesTags: ['ManagedProfile'],
        queryFn: (_arg, api) =>
          adminRequest<ManagedProfileListItem[]>(api, t('manageProfiles.loadFailed'), options =>
            routes.$get({}, options)
          ),
      }),
      /** What administrators did, latest first, a page at a time. */
      getProfileActivity: builder.infiniteQuery<ProfileActivityPage, void, string | null>({
        providesTags: ['ManagedProfile'],
        infiniteQueryOptions: {
          initialPageParam: null,
          getNextPageParam: page => page.next ?? undefined,
        },
        queryFn: ({ pageParam }, api) =>
          adminRequest<ProfileActivityPage>(api, t('manageProfiles.activityFailed'), options =>
            routes.activity.$get({ query: pageParam ? { before: pageParam } : {} }, options)
          ),
      }),
      getDeletionPreview: builder.query<ProfileDeletionPreview, string>({
        keepUnusedDataFor: 0,
        queryFn: (id, api) =>
          adminRequest<ProfileDeletionPreview>(api, t('manageProfiles.actionFailed'), options =>
            routes[':id'].deletion.$get({ param: { id } }, options)
          ),
      }),
      /** Create an account for someone else, without signing it in on this device. */
      createAccount: builder.mutation<UserDto, CreateAccountRequest>({
        invalidatesTags: ['ManagedProfile', 'StoragePool'],
        queryFn: (account, api) =>
          adminRequest<UserDto>(api, t('api.failedToCreateTheProfile'), options =>
            backendClient.api.auth.users.$post(
              { json: { ...account, role: 'user' as UserRole } },
              options
            )
          ),
      }),
      updateManagedProfile: builder.mutation<ManagedProfile, UpdateManagedProfileRequest>({
        invalidatesTags: ['ManagedProfile', 'StoragePool'],
        async queryFn({ id, changes }, api) {
          const result = await adminRequest<ManagedProfile>(
            api,
            t('api.failedToSaveTheProfile'),
            options => routes[':id'].$patch({ param: { id }, json: changes }, options)
          );
          if ('data' in result) relistSessions(api);
          return result;
        },
      }),
      /** Put a profile that asked for storage in this pool, or turn the request down. */
      answerStorageRequest: builder.mutation<
        { success: true },
        {
          id: string;
          answer:
            | { answer: 'approve'; requestId: string; storagePoolId: string }
            | { answer: 'decline'; requestId: string };
        }
      >({
        invalidatesTags: ['ManagedProfile', 'StoragePool'],
        queryFn: ({ id, answer }, api) =>
          adminRequest<{ success: true }>(api, t('manageProfiles.actionFailed'), options =>
            routes[':id']['storage-request'].$post({ param: { id }, json: answer }, options)
          ),
      }),
      blockProfile: action((id, options) => routes[':id'].block.$post({ param: { id } }, options)),
      unblockProfile: action((id, options) =>
        routes[':id'].unblock.$post({ param: { id } }, options)
      ),
      restoreProfile: action((id, options) =>
        routes[':id'].restore.$post({ param: { id } }, options)
      ),
      signOutProfile: action((id, options) =>
        routes[':id'].sessions.$delete({ param: { id } }, options)
      ),
      /** Start the recovery period: the profile can be restored until it is over. */
      deleteProfile: builder.mutation<DeleteProfileResponse, string>({
        invalidatesTags: ['ManagedProfile', 'StoragePool'],
        async queryFn(id, api) {
          const result = await adminRequest<DeleteProfileResponse>(
            api,
            t('manageProfiles.actionFailed'),
            options => routes[':id'].$delete({ param: { id } }, options)
          );
          if ('data' in result) relistSessions(api);
          return result;
        },
      }),
      /** Erase it for good; `email` confirms which one. */
      eraseProfile: builder.mutation<DeleteProfileResponse, { id: string; email: string }>({
        invalidatesTags: ['ManagedProfile', 'StoragePool'],
        queryFn: ({ id, email }, api) =>
          adminRequest<DeleteProfileResponse>(api, t('manageProfiles.actionFailed'), options =>
            routes[':id'].erase.$post({ param: { id }, json: { email } }, options)
          ),
      }),
      /** The link is in this answer only: the server keeps no copy of its token. */
      createResetLink: builder.mutation<PasswordResetLink, string>({
        invalidatesTags: ['ManagedProfile', 'StoragePool'],
        queryFn: (id, api) =>
          adminRequest<PasswordResetLink>(api, t('manageProfiles.actionFailed'), options =>
            routes[':id']['reset-link'].$post({ param: { id } }, options)
          ),
      }),
      getInvitations: builder.query<Invitation[], void>({
        providesTags: ['Invitation'],
        queryFn: (_arg, api) =>
          adminRequest<Invitation[]>(api, t('manageProfiles.invitationsFailed'), options =>
            invitationRoutes.$get({}, options)
          ),
      }),
      createInvitation: builder.mutation<InvitationLink, InvitationDetails>({
        invalidatesTags: ['Invitation', 'ManagedProfile'],
        queryFn: (details, api) =>
          adminRequest<InvitationLink>(api, t('manageProfiles.actionFailed'), options =>
            invitationRoutes.$post({ json: details }, options)
          ),
      }),
      updateInvitation: builder.mutation<Invitation, { id: string; changes: InvitationDetails }>({
        invalidatesTags: ['Invitation', 'ManagedProfile'],
        queryFn: ({ id, changes }, api) =>
          adminRequest<Invitation>(api, t('manageProfiles.actionFailed'), options =>
            invitationRoutes[':id'].$patch({ param: { id }, json: changes }, options)
          ),
      }),
      /** A new link for an invitation, whose earlier one stops working. */
      renewInvitation: builder.mutation<InvitationLink, string>({
        invalidatesTags: ['Invitation', 'ManagedProfile'],
        queryFn: (id, api) =>
          adminRequest<InvitationLink>(api, t('manageProfiles.actionFailed'), options =>
            invitationRoutes[':id'].renew.$post({ param: { id } }, options)
          ),
      }),
      revokeInvitation: builder.mutation<Invitation, string>({
        invalidatesTags: ['Invitation', 'ManagedProfile'],
        queryFn: (id, api) =>
          adminRequest<Invitation>(api, t('manageProfiles.actionFailed'), options =>
            invitationRoutes[':id'].$delete({ param: { id } }, options)
          ),
      }),
      /** The pools profiles share storage in, the last to make room first. */
      getStoragePools: builder.query<StoragePoolsResponse, void>({
        providesTags: ['StoragePool'],
        queryFn: (_arg, api) =>
          adminRequest<StoragePoolsResponse>(api, t('storage.poolsFailed'), options =>
            poolRoutes.$get({}, options)
          ),
      }),
      createStoragePool: poolChange<StoragePoolDetails>((details, options) =>
        poolRoutes.$post({ json: details }, options)
      ),
      updateStoragePool: poolChange<{ id: string; changes: Partial<StoragePoolDetails> }>(
        ({ id, changes }, options) =>
          poolRoutes[':id'].$patch({ param: { id }, json: changes }, options)
      ),
      /** All of them, the highest first. */
      reorderStoragePools: poolChange<string[]>((ids, options) =>
        poolRoutes.order.$put({ json: { ids } }, options)
      ),
      /** Delete a pool, whose profiles and invitations move to another. */
      deleteStoragePool: poolChange<{ id: string; moveTo: string }>(({ id, moveTo }, options) =>
        poolRoutes[':id'].$delete({ param: { id }, json: { moveTo } }, options)
      ),
    };
  },
});

export const {
  useGetManagedProfilesQuery,
  useGetProfileActivityInfiniteQuery,
  useGetDeletionPreviewQuery,
  useCreateAccountMutation,
  useUpdateManagedProfileMutation,
  useAnswerStorageRequestMutation,
  useBlockProfileMutation,
  useUnblockProfileMutation,
  useRestoreProfileMutation,
  useSignOutProfileMutation,
  useDeleteProfileMutation,
  useEraseProfileMutation,
  useCreateResetLinkMutation,
  useGetInvitationsQuery,
  useCreateInvitationMutation,
  useUpdateInvitationMutation,
  useRenewInvitationMutation,
  useRevokeInvitationMutation,
  useGetStoragePoolsQuery,
  useCreateStoragePoolMutation,
  useUpdateStoragePoolMutation,
  useReorderStoragePoolsMutation,
  useDeleteStoragePoolMutation,
} = managedProfilesApi;
