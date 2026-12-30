import { fn } from 'storybook/test';

/** Stand-in for stories and tests of other features: nothing is kept, and nothing can be saved. */
export const libraryApi = {
  reducerPath: 'libraryApi',
  reducer: (state: unknown = {}) => state,
  middleware: () => (next: (action: unknown) => unknown) => (action: unknown) => next(action),
  util: { invalidateTags: () => ({ type: 'libraryApi/invalidate' }) },
};

// Implementations, not return values: those are reset between stories
const mutation = () => fn(() => [fn(), { isLoading: false }]);
const query = () => fn(() => ({ data: undefined, isLoading: false, refetch: fn() }));

export const useGetLibrarySummaryQuery = query();
export const useGetLibraryInfiniteQuery = query();
export const useGetLibraryStatusQuery = query();
export const useGetRemovalPreviewQuery = query();
export const useSaveToLibraryMutation = mutation();
export const useRemoveFromLibraryMutation = mutation();
export const useRequestStorageMutation = mutation();
