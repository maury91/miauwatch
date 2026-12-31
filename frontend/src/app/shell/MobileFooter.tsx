import { type AppRoute, navigate } from '@app/router';
import { useGetNotificationCountsQuery } from '@features/notifications/api/notifications.api';
import { BottomNav } from '@shared/design-system/bottom-nav/BottomNav';
import { useT } from '@shared/i18n';
import { useAppDispatch, useAppSelector } from '@store/hooks';
import { homeNavigationActions } from '@store/slices/homeNavigation';

import Bell from '~icons/mdi/bell-outline';
import Cog from '~icons/mdi/cog-outline';
import Home from '~icons/mdi/home-outline';
import Search from '~icons/mdi/magnify';

export function MobileFooter({ route }: { route: AppRoute }) {
  const t = useT();
  const dispatch = useAppDispatch();
  const panel = useAppSelector(({ homeNavigation }) =>
    homeNavigation.activeRegion === 'sidebar' ? homeNavigation.railItem : null
  );
  const { data } = useGetNotificationCountsQuery(undefined, { pollingInterval: 60000 });
  const count = data?.unreadCount ?? 0;
  const active =
    route.type === 'home'
      ? panel === 'profile'
        ? 'settings'
        : (panel ?? 'home')
      : route.type === 'search'
        ? 'search'
        : ['movieDetails', 'showDetails'].includes(route.type)
          ? 'home'
          : route.type === 'notFound'
            ? null
            : 'settings';
  const items = [
    ['home', Home, t('common.home')],
    ['search', Search, t('search.search')],
    ['notifications', Bell, t('home.notifications')],
    ['settings', Cog, t('home.settings')],
  ] as const;
  return (
    <BottomNav
      label={t('home.navigation')}
      items={items.map(([id, Icon, label]) => ({
        label,
        icon: <Icon aria-hidden="true" />,
        current: active === id,
        badge:
          id === 'notifications' && count > 0
            ? { text: count > 99 ? '99+' : String(count), label: t('home.unread', { count }) }
            : undefined,
        onSelect: () => {
          dispatch(
            id === 'settings' || id === 'notifications'
              ? homeNavigationActions.returnToRail(id)
              : homeNavigationActions.setActiveRegion('carousel')
          );
          const destination = id === 'search' ? 'search' : 'home';
          if (route.type !== destination)
            // Search records the page it was really opened from, so its Back to Home knows whether
            // Home is the previous entry
            navigate({ type: destination }, { parent: destination === 'home' ? null : undefined });
        },
      }))}
    />
  );
}
