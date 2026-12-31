import type { MediaDto } from '@miauwatch/backend';

import {
  useAddToWatchlistMutation,
  useGetWatchlistMembershipQuery,
  useRemoveFromWatchlistMutation,
} from './api/lists.api';

export function useWatchlist(media: MediaDto) {
  const mediaType: 'movie' | 'tv' = media._type === 'movie' ? 'movie' : 'tv';
  const item = { mediaType, mediaId: media.mediaId };
  const membership = useGetWatchlistMembershipQuery(item);
  const [add, adding] = useAddToWatchlistMutation();
  const [remove, removing] = useRemoveFromWatchlistMutation();
  const included = membership.data?.inWatchlist ?? false;
  return {
    mediaType,
    included,
    pending: adding.isLoading || removing.isLoading,
    toggle: () => {
      void (included ? remove(item) : add(item));
    },
  };
}
