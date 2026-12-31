import type { UserDto } from '@miauwatch/backend';
import { lookFor } from '@miauwatch/plushies';
import { PlushiePicture } from '@miauwatch/plushies/react';
import { memo, useCallback, useMemo, useState } from 'react';

import * as styles from './avatar.css';

export interface ProfileAvatarProps {
  user: Pick<UserDto, 'avatar' | 'id'>;
  className?: string;
}

/** A still picture of a profile's Plushie, its colour until that shows. */
export const ProfileAvatar = memo(function ProfileAvatar({ user, className }: ProfileAvatarProps) {
  const look = useMemo(() => lookFor(user.avatar, user.id), [user.avatar, user.id]);
  const [drawnLook, setDrawnLook] = useState<typeof look | null>(null);
  const drawn = drawnLook === look;
  const onDrawn = useCallback(() => setDrawnLook(look), [look]);

  return (
    <div
      className={className ? `${styles.frame} ${className}` : styles.frame}
      data-avatar={drawn ? 'picture' : 'color'}
    >
      <PlushiePicture look={look} onReady={onDrawn} />
      {!drawn && (
        <div
          className={styles.placeholder}
          style={{ backgroundColor: look.color }}
          aria-hidden="true"
        />
      )}
    </div>
  );
});
