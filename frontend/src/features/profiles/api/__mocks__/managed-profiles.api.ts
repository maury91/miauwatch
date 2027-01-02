import { fn } from 'storybook/test';

/** Storybook's stand-in: stories supply the data; actions do nothing. */
export const managedProfilesApi = {
  reducerPath: 'managedProfilesApi',
  reducer: (state: unknown = {}) => state,
  middleware: () => (next: (action: unknown) => unknown) => (action: unknown) => next(action),
  util: { resetApiState: () => ({ type: 'managedProfilesApi/reset' }) },
};

const mutation = () => fn().mockReturnValue([fn(), { isLoading: false }]);

export const useGetManagedProfilesQuery = fn().mockReturnValue({
  data: undefined,
  isLoading: false,
  refetch: fn(),
});
export const useGetProfileActivityInfiniteQuery = fn().mockReturnValue({
  data: undefined,
  isFetching: false,
  hasNextPage: false,
  refetch: fn(),
});
export const useGetDeletionPreviewQuery = fn().mockReturnValue({
  data: undefined,
  isLoading: false,
});
export const useCreateAccountMutation = mutation();
export const useUpdateManagedProfileMutation = mutation();
export const useAnswerStorageRequestMutation = mutation();
export const useBlockProfileMutation = mutation();
export const useUnblockProfileMutation = mutation();
export const useRestoreProfileMutation = mutation();
export const useSignOutProfileMutation = mutation();
export const useDeleteProfileMutation = mutation();
export const useEraseProfileMutation = mutation();
export const useCreateResetLinkMutation = mutation();
export const useGetInvitationsQuery = fn().mockReturnValue({ data: undefined, refetch: fn() });
export const useCreateInvitationMutation = mutation();
export const useUpdateInvitationMutation = mutation();
export const useRenewInvitationMutation = mutation();
export const useRevokeInvitationMutation = mutation();
export const useGetStoragePoolsQuery = fn().mockReturnValue({ data: undefined, refetch: fn() });
export const useCreateStoragePoolMutation = mutation();
export const useUpdateStoragePoolMutation = mutation();
export const useReorderStoragePoolsMutation = mutation();
export const useDeleteStoragePoolMutation = mutation();
