import type { UserDto } from '@miauwatch/backend';
import { lookFor } from '@miauwatch/plushies';
import { PlushieLive } from '@miauwatch/plushies/react';
import { ProfileTile } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { useCallback, useEffect, useMemo, useState } from 'react';

import PlusIcon from '~icons/mdi/plus';

export interface ProfileCardProps {
  navId: string;
  user: UserDto;
  /** Virtual focus is on this card: its Plushie hops as it arrives. */
  focused: boolean;
  onActivate: () => void;
}

/**
 * One profile on Who's watching: a ProfileTile showing its Plushie, which hops each time focus
 * arrives.
 */
export function ProfileCard({ navId, user, focused, onActivate }: ProfileCardProps) {
  const look = useMemo(() => lookFor(user.avatar, user.id), [user.avatar, user.id]);
  const [hops, setHops] = useState(0);
  // The colour and placeholder show until the Plushie has drawn itself
  const [ready, setReady] = useState(false);
  const onReady = useCallback(() => setReady(true), []);
  const onError = useCallback(() => setReady(false), []);
  useEffect(() => {
    if (focused) setHops(count => count + 1);
  }, [focused]);
  return (
    <ProfileTile
      navId={navId}
      data-profile-id={user.id}
      name={user.displayName || user.email}
      picture={
        <PlushieLive
          look={look}
          animated
          keep
          hopSignal={hops}
          onReady={onReady}
          onError={onError}
        />
      }
      pictureLoaded={ready}
      fit="contain"
      color={look.color}
      onClick={onActivate}
    />
  );
}

/** Adds a profile to the device: signs an account in, or (for administrators) creates one. */
export function AddProfileCard({ navId, onActivate }: { navId: string; onActivate: () => void }) {
  const t = useT();
  return (
    <ProfileTile
      navId={navId}
      data-profile-id="add"
      name={t('profiles.add')}
      placeholder={<PlusIcon />}
      onClick={onActivate}
    />
  );
}
