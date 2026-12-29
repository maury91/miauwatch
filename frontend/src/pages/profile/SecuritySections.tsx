import { describeDevice } from '@features/auth/lib/describeDevice';
import { useGetDevicesQuery } from '@features/profiles/api/profiles.api';
import type { DeviceSession } from '@miauwatch/backend';
import {
  Badge,
  Button,
  List,
  Message,
  ProgressSpinner,
  Section,
  SettingRow,
} from '@shared/design-system';
import { useT } from '@shared/i18n';
import { formatRelativeTime } from '@shared/lib/relative-time';
import type { ReactNode } from 'react';

interface SecuritySectionsProps {
  session: string;
  onChangePassword: () => void;
  /** Sign out one device, or with no `device` all the others. */
  onSignOut: (device?: { id: string; name: string }) => void;
  /** What just changed in a section. */
  result: (section: 'devices' | 'security') => ReactNode;
}

/** The profile's password, and the devices it is signed in on. */
export function SecuritySections({
  session,
  onChangePassword,
  onSignOut,
  result,
}: SecuritySectionsProps) {
  const t = useT();
  const { data, error, isLoading, refetch } = useGetDevicesQuery(session, {
    refetchOnMountOrArgChange: true,
  });
  const devices = data ? sortDevices(data) : [];
  return (
    <>
      <Section title={t('myProfile.security')}>
        <List>
          <SettingRow
            title={t('myProfile.password')}
            description={t('myProfile.passwordDescription')}
            control={props => (
              <Button {...props} navId="my-profile-password" onClick={onChangePassword}>
                {t('myProfile.change')}
              </Button>
            )}
          />
        </List>
        {result('security')}
      </Section>
      <Section
        title={t('myProfile.devices')}
        description={t('myProfile.devicesDescription')}
        actions={
          devices.some(({ current }) => !current) ? (
            <Button navId="my-profile-sign-out-others" onClick={() => onSignOut()}>
              {t('myProfile.signOutOthers')}
            </Button>
          ) : undefined
        }
      >
        {isLoading && <ProgressSpinner label={t('myProfile.devicesLoading')} />}
        {!isLoading && error && (
          <Message
            tone="danger"
            toneLabel={t('common.error')}
            actions={
              <Button navId="my-profile-devices-retry" onClick={() => void refetch()}>
                {t('common.tryAgain')}
              </Button>
            }
          >
            {t('myProfile.devicesFailed')}
          </Message>
        )}
        {devices.length > 0 && (
          <List label={t('myProfile.devices')}>
            {devices.map(device => {
              const { name } = describeDevice(device.userAgent);
              return (
                <SettingRow
                  key={device.id}
                  title={name}
                  description={[
                    t('myProfile.lastUsed', { when: formatRelativeTime(device.lastAccessedAt) }),
                    device.lastIpAddress,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  value={device.current ? <Badge>{t('myProfile.thisDevice')}</Badge> : undefined}
                  control={
                    device.current
                      ? undefined
                      : props => (
                          <Button
                            {...props}
                            navId={`my-profile-device:${device.id}`}
                            onClick={() => onSignOut({ id: device.id, name })}
                          >
                            {t('myProfile.signOut')}
                          </Button>
                        )
                  }
                />
              );
            })}
          </List>
        )}
        {result('devices')}
      </Section>
    </>
  );
}

/** This device first, then the latest used. */
const sortDevices = (devices: DeviceSession[]): DeviceSession[] =>
  [...devices].sort(
    (a, b) =>
      Number(b.current) - Number(a.current) || b.lastAccessedAt.localeCompare(a.lastAccessedAt)
  );
