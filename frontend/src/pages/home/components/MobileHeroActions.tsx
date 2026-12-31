import { useWatchlist } from '@features/media/useWatchlist';
import type { MediaDto } from '@miauwatch/backend';
import { Button, SurfaceContextProvider } from '@shared/design-system';
import { useT } from '@shared/i18n';

import * as styles from '../homePage.css';

import Check from '~icons/mdi/check';
import Info from '~icons/mdi/information-outline';
import Play from '~icons/mdi/play';
import Plus from '~icons/mdi/plus';

export function MobileHeroActions({
  media,
  onOpen,
  onPlay,
}: {
  media: MediaDto;
  onOpen: () => void;
  onPlay: () => void;
}) {
  const t = useT();
  const list = useWatchlist(media);
  const movie = media._type === 'movie';
  return (
    <div className={styles.heroActions}>
      <SurfaceContextProvider value="overMedia">
        <Button icon={movie ? <Play /> : <Info />} onClick={movie ? onPlay : onOpen}>
          {movie ? t('details.watchNow') : t('details.rail')}
        </Button>
        <Button
          icon={list.included ? <Check /> : <Plus />}
          loading={list.pending}
          aria-label={
            list.included ? t('details.removeFromWatchlist') : t('details.addToWatchlist')
          }
          onClick={list.toggle}
        >
          {t('home.row.myWatchlist')}
        </Button>
      </SurfaceContextProvider>
    </div>
  );
}
