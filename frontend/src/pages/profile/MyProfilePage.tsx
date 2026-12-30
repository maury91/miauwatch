import { traktApi, traktDataChanged } from '@features/integrations/api/trakt-connection.api';
import { TraktModal } from '@features/integrations/ui/TraktModal';
import { useGetLibrarySummaryQuery } from '@features/library/api/library.api';
import {
  useUpdateDualSourceOfferMutation,
  useUpdateLanguagePreferencesMutation,
  useUpdatePlaybackLimitsMutation,
  useUpdatePlaybackPreferencesMutation,
  useUpdateShowSourceStatsMutation,
  useUpdateWatchOnceMutation,
} from '@features/profiles/api/profiles.api';
import {
  languagePreferencesOf,
  supportsAutoSubtitles,
} from '@features/profiles/lib/language-preferences';
import type { LanguagePreferences, UserDto } from '@miauwatch/backend';
import { skipToken } from '@reduxjs/toolkit/query';
import { Button, List, Section, Select, SettingRow } from '@shared/design-system';
import type { SelectItems } from '@shared/design-system/option-list/selectItems';
import {
  INTERFACE_LANGUAGES,
  languageName,
  MEDIA_LANGUAGES,
  mediaLanguage,
  type MessageKey,
  ORIGINAL_LANGUAGE,
  resolveInterfaceLanguage,
  type Translate,
  useT,
} from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';
import { useAppDispatch, useAppSelector } from '@store/hooks';
import { selectCurrentSessionId, selectCurrentUser } from '@store/slices/auth';
import { useState } from 'react';

import { SettingsLayout } from '../settings/SettingsLayout';
import { EmailDialog, PasswordDialog, SignOutDialog } from './AccountDialogs';
import * as styles from './myProfilePage.css';
import { NotificationsSection } from './NotificationsSection';
import { SaveResult } from './SaveResult';
import { SecuritySections } from './SecuritySections';
import { DisconnectTraktDialog, TraktSection } from './TraktSection';
import { type Choice, savesState, useChoice, useSaveQueue } from './useChoices';

/** The select value for "no choice" (null): the device's language, or anime's fallback. */
const AUTOMATIC = 'auto';

const NAV = {
  edit: 'my-profile-edit',
  email: 'my-profile-email',
  storage: 'my-profile-storage',
  autoplay: 'preferences-autoplay',
  interface: 'preferences-interface',
  audio: 'preferences-audio',
  animeAudio: 'preferences-anime-audio',
  subtitles: 'preferences-subtitles',
  autoSubtitles: 'preferences-auto-subtitles',
  animeSubtitles: 'preferences-anime-subtitles',
  watchOnce: 'preferences-watch-once',
  sourceStats: 'preferences-source-stats',
  dualSource: 'preferences-dual-source',
  maxVideoQuality: 'preferences-max-video-quality',
  maxBitrate: 'preferences-max-bitrate',
} as const;

type PlaybackLimits = Partial<Pick<UserDto, 'maxBitrateKbps' | 'maxVideoQuality'>>;

/** The select value for no limit: any picture class, the device's own bitrate. */
const NO_LIMIT = 'none';

/** The bitrates offered, in kbit/s. */
const BITRATES_KBPS = [4_000, 6_000, 8_000, 11_000, 15_000, 20_000, 30_000, 50_000];

type Kind = 'audio' | 'subtitles';
type Audience = 'default' | 'anime';

const ROWS = {
  audio: {
    default: { navId: NAV.audio, description: 'preferences.audioDescription' },
    anime: { navId: NAV.animeAudio, description: 'preferences.animeAudioDescription' },
  },
  subtitles: {
    default: { navId: NAV.subtitles, description: 'preferences.subtitlesDescription' },
    anime: { navId: NAV.animeSubtitles, description: 'preferences.animeSubtitlesDescription' },
  },
} as const satisfies Record<Kind, Record<Audience, { navId: string; description: MessageKey }>>;

type SectionName =
  | 'audio'
  | 'devices'
  | 'general'
  | 'playback'
  | 'security'
  | 'subtitles'
  | 'trakt';

type OpenDialog =
  | { type: 'email' }
  | { type: 'password' }
  | { type: 'trakt' }
  | { type: 'traktDisconnect' }
  | { type: 'signOut'; device?: { id: string; name: string } };

/**
 * Everything of the watching profile in one place: its name, address and interface language, how
 * titles play, the languages they start with (anime has its own), Trakt, what it is told about, and
 * its password and devices. Each preference is saved as soon as it is chosen.
 */
export default function MyProfilePage({
  onDismiss,
  onEdit,
  onOpenStorage,
}: {
  onDismiss: () => void;
  /** Open the editor of the profile's name and Plushie. */
  onEdit: () => void;
  onOpenStorage: () => void;
}) {
  const t = useT();
  const dispatch = useAppDispatch();
  const user = useAppSelector(selectCurrentUser);
  const session = useAppSelector(selectCurrentSessionId) ?? '';
  const [saveLanguages] = useUpdateLanguagePreferencesMutation();
  const [saveWatchOnce] = useUpdateWatchOnceMutation();
  const [saveSourceStats] = useUpdateShowSourceStatsMutation();
  const [saveDualSource] = useUpdateDualSourceOfferMutation();
  const [saveLimits] = useUpdatePlaybackLimitsMutation();
  const [savePlayback] = useUpdatePlaybackPreferencesMutation();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  /** The section last changed: a success shows only there, a failure stays in its own. */
  const [changed, setChanged] = useState<{ section: SectionName; notice?: string } | null>(null);

  // A server from before a setting sends no value for it, and has no route to save it
  const sourceStatsSupported = typeof user?.showSourceStats === 'boolean';
  const dualSourceSupported = typeof user?.dualSourceOffer === 'boolean';
  const limitsSupported = user?.maxVideoQuality !== undefined;
  const autoSubtitlesSupported = supportsAutoSubtitles(user);
  // The changes of the address and password, and the devices, came with this setting
  const accountSupported = typeof user?.autoplayNext === 'boolean';

  // Titles kept on the server came with this setting
  const storageSupported = typeof user?.autoDownloadWatchlist === 'boolean';
  const library = useGetLibrarySummaryQuery(storageSupported && session ? session : skipToken, {
    refetchOnMountOrArgChange: true,
  }).data;

  const queue = useSaveQueue();
  // Each save replaces every language, so later choices build on the unsaved ones
  const languages = useChoice<LanguagePreferences>(queue, next => {
    // A server from before automatic subtitles rejects preferences that carry the setting
    const { autoSubtitles, ...rest } = next;
    return saveLanguages({
      session,
      preferences: autoSubtitlesSupported ? { ...rest, autoSubtitles } : rest,
    }).unwrap();
  });
  const watchOnce = useChoice<boolean>(queue, value =>
    saveWatchOnce({ session, watchOnce: value }).unwrap()
  );
  const sourceStats = useChoice<boolean>(queue, value =>
    saveSourceStats({ session, showSourceStats: value }).unwrap()
  );
  const dualSource = useChoice<boolean>(queue, value =>
    saveDualSource({ session, dualSourceOffer: value }).unwrap()
  );
  const autoplay = useChoice<boolean>(queue, value =>
    savePlayback({ session, preferences: { autoplayNext: value } }).unwrap()
  );
  const limits = useChoice<PlaybackLimits>(queue, value =>
    saveLimits({ session, limits: value }).unwrap()
  );
  const preferences = languages.draft ?? languagePreferencesOf(user);
  const shownLimits = { ...user, ...limits.draft };
  /** The sections whose changes the languages' newest save carries: they are saved together. */
  const [languageSections, setLanguageSections] = useState<SectionName[]>([]);

  const update = (section: SectionName, next: LanguagePreferences) => {
    setChanged({ section });
    setLanguageSections(sections => [
      ...(languages.draft ? sections.filter(other => other !== section) : []),
      section,
    ]);
    languages.choose(next);
  };
  const toggle = (choice: Choice<boolean>, navId: string, saved: boolean) => ({
    navId,
    checked: choice.draft ?? saved,
    onCheckedChange: (value: boolean) => {
      setChanged({ section: 'playback' });
      choice.choose(value);
    },
  });
  const changeLimits = (change: PlaybackLimits) => {
    setChanged({ section: 'playback' });
    // Unsaved choices go along: the newest save carries both limits
    limits.choose({ ...limits.draft, ...change });
  };
  const open = (next: OpenDialog) => {
    setChanged(null);
    setDialog(next);
  };
  const close = () => setDialog(null);
  const done = (section: SectionName) => (notice: string) => {
    setDialog(null);
    setChanged({ section, notice });
  };

  const savesOf = (section: SectionName) => {
    if (section === 'playback')
      return savesState([watchOnce, sourceStats, dualSource, autoplay, limits]);
    return languageSections.includes(section) ? languages.state : null;
  };
  /** What became of the changes made in this section. */
  const result = (section: SectionName) => {
    const last = changed?.section === section ? changed : null;
    const saves = savesOf(section);
    return (
      <>
        {last?.notice && <SaveResult notice={last.notice} saves={null} />}
        {saves && (saves !== 'saved' || (last && !last.notice)) && <SaveResult saves={saves} />}
      </>
    );
  };
  const fromValue = (value: string) => (value === AUTOMATIC ? null : value);
  const choose = (kind: Kind, audience: Audience) => (value: string) =>
    update(kind, {
      ...preferences,
      [kind]: { ...preferences[kind], [audience]: fromValue(value) },
    });

  const row = (kind: Kind, audience: Audience) => {
    const anime = audience === 'anime';
    const { navId, description } = ROWS[kind][audience];
    return (
      <SettingRow
        title={t(anime ? 'preferences.anime' : 'preferences.moviesAndShows')}
        description={t(description)}
        control={props => (
          <Select
            {...props}
            navId={navId}
            value={preferences[kind][audience] ?? AUTOMATIC}
            items={mediaLanguageItems(t, { original: kind === 'audio', anime })}
            onChange={choose(kind, audience)}
          />
        )}
      />
    );
  };

  return (
    <SettingsLayout
      title={t('myProfile.title')}
      description={t('myProfile.description', {
        name: user?.displayName || user?.email || '',
      })}
      onBack={onDismiss}
      backLabel={t('common.backToHome')}
      initialNavId={NAV.edit}
      overlay={
        <>
          {dialog?.type === 'email' && user && (
            <EmailDialog
              email={user.email}
              session={session}
              onDone={done('general')}
              onClose={close}
            />
          )}
          {dialog?.type === 'password' && (
            <PasswordDialog session={session} onDone={done('security')} onClose={close} />
          )}
          {dialog?.type === 'trakt' && (
            <TraktModal
              sessionId={session}
              prompted={false}
              onConnected={() => {
                dispatch(traktApi.util.invalidateTags(['Trakt']));
                traktDataChanged(dispatch);
                done('trakt')(t('trakt.nowConnected'));
              }}
              onDismiss={close}
            />
          )}
          {dialog?.type === 'traktDisconnect' && (
            <DisconnectTraktDialog session={session} onDone={done('trakt')} onClose={close} />
          )}
          {dialog?.type === 'signOut' && (
            <SignOutDialog
              device={dialog.device}
              session={session}
              onDone={done('devices')}
              onClose={close}
            />
          )}
        </>
      }
    >
      <div className={styles.sections}>
        <Section title={t('myProfile.general')}>
          <List>
            <SettingRow
              title={t('profiles.form')}
              value={user?.displayName ?? undefined}
              control={props => (
                <Button {...props} navId={NAV.edit} onClick={onEdit}>
                  {t('myProfile.edit')}
                </Button>
              )}
            />
            <SettingRow
              title={t('myProfile.email')}
              description={t('myProfile.emailDescription')}
              value={user?.email}
              control={
                accountSupported
                  ? props => (
                      <Button {...props} navId={NAV.email} onClick={() => open({ type: 'email' })}>
                        {t('myProfile.change')}
                      </Button>
                    )
                  : undefined
              }
            />
            <SettingRow
              title={t('preferences.interfaceLanguage')}
              description={t('preferences.interfaceLanguageDescription')}
              control={props => (
                <Select
                  {...props}
                  navId={NAV.interface}
                  value={preferences.interface ?? AUTOMATIC}
                  items={interfaceItems(t)}
                  onChange={value =>
                    update('general', { ...preferences, interface: fromValue(value) })
                  }
                />
              )}
            />
            {storageSupported && (
              <SettingRow
                title={t('library.profileRow')}
                description={t('library.profileRowDescription')}
                value={
                  library &&
                  (library.quotaBytes === null
                    ? formatBytes(library.usedBytes)
                    : t('library.usedOf', {
                        used: formatBytes(library.usedBytes),
                        quota: formatBytes(library.quotaBytes),
                      }))
                }
                control={props => (
                  <Button {...props} navId={NAV.storage} onClick={onOpenStorage}>
                    {t('library.open')}
                  </Button>
                )}
              />
            )}
          </List>
          {result('general')}
        </Section>
        <Section title={t('preferences.playback')}>
          <List>
            {accountSupported && (
              <SettingRow
                title={t('myProfile.autoplay')}
                description={t('myProfile.autoplayDescription')}
                toggle={toggle(autoplay, NAV.autoplay, user.autoplayNext)}
              />
            )}
            {limitsSupported && (
              <SettingRow
                title={t('preferences.maxVideoQuality')}
                description={t('preferences.maxVideoQualityDescription')}
                control={props => (
                  <Select
                    {...props}
                    navId={NAV.maxVideoQuality}
                    value={shownLimits.maxVideoQuality ?? NO_LIMIT}
                    items={qualityItems(t)}
                    onChange={value =>
                      changeLimits({
                        maxVideoQuality:
                          value === NO_LIMIT ? null : (value as UserDto['maxVideoQuality']),
                      })
                    }
                  />
                )}
              />
            )}
            {limitsSupported && (
              <SettingRow
                title={t('preferences.maxBitrate')}
                description={t('preferences.maxBitrateDescription')}
                control={props => (
                  <Select
                    {...props}
                    navId={NAV.maxBitrate}
                    value={
                      shownLimits.maxBitrateKbps ? String(shownLimits.maxBitrateKbps) : NO_LIMIT
                    }
                    items={bitrateItems(t, shownLimits.maxBitrateKbps ?? null)}
                    onChange={value =>
                      changeLimits({ maxBitrateKbps: value === NO_LIMIT ? null : Number(value) })
                    }
                  />
                )}
              />
            )}
            {dualSourceSupported && (
              <SettingRow
                title={t('preferences.dualSource')}
                description={t('preferences.dualSourceDescription')}
                toggle={toggle(dualSource, NAV.dualSource, user.dualSourceOffer)}
              />
            )}
            <SettingRow
              title={t('preferences.watchOnce')}
              description={t('preferences.watchOnceDescription')}
              toggle={toggle(watchOnce, NAV.watchOnce, user?.watchOnce ?? false)}
            />
            {sourceStatsSupported && (
              <SettingRow
                title={t('preferences.sourceStats')}
                description={t('preferences.sourceStatsDescription')}
                toggle={toggle(sourceStats, NAV.sourceStats, user.showSourceStats)}
              />
            )}
          </List>
          {result('playback')}
        </Section>
        <Section title={t('preferences.audio')}>
          <List>
            {row('audio', 'default')}
            {row('audio', 'anime')}
          </List>
          {result('audio')}
        </Section>
        <Section title={t('preferences.subtitles')}>
          <List>
            {autoSubtitlesSupported && (
              <SettingRow
                title={t('preferences.autoSubtitles')}
                description={t('preferences.autoSubtitlesDescription')}
                toggle={{
                  navId: NAV.autoSubtitles,
                  checked: preferences.autoSubtitles,
                  onCheckedChange: autoSubtitles =>
                    update('subtitles', { ...preferences, autoSubtitles }),
                }}
              />
            )}
            {row('subtitles', 'default')}
            {row('subtitles', 'anime')}
          </List>
          {result('subtitles')}
        </Section>
        {session && (
          <TraktSection
            session={session}
            notice={changed?.section === 'trakt' ? changed.notice : undefined}
            onConnect={() => open({ type: 'trakt' })}
            onDisconnect={() => open({ type: 'traktDisconnect' })}
          />
        )}
        {session && user?.notifications && <NotificationsSection session={session} user={user} />}
        {accountSupported && (
          <SecuritySections
            session={session}
            onChangePassword={() => open({ type: 'password' })}
            onSignOut={device => open({ type: 'signOut', device })}
            result={result}
          />
        )}
      </div>
    </SettingsLayout>
  );
}

/** The picture classes, highest first; each named by its height, as players show them. */
function qualityItems(t: Translate): SelectItems {
  return [
    { value: NO_LIMIT, label: t('preferences.anyQuality') },
    { value: '4K', label: '4K (2160p)' },
    { value: '2K', label: '1440p' },
    { value: 'FHD', label: '1080p' },
    { value: 'HD', label: '720p' },
  ];
}

/** The offered bitrates, with the saved one when it is not among them. */
function bitrateItems(t: Translate, saved: number | null): SelectItems {
  const values =
    saved && !BITRATES_KBPS.includes(saved) ? [...BITRATES_KBPS, saved] : BITRATES_KBPS;
  return [
    { value: NO_LIMIT, label: t('preferences.deviceBitrate') },
    ...[...values]
      .sort((a, b) => a - b)
      .map(kbps => ({
        value: String(kbps),
        label: t('preferences.megabits', { value: String(kbps / 1000) }),
      })),
  ];
}

function deviceLanguage(t: Translate, code: string): string {
  return t('preferences.deviceLanguage', { language: languageName(code) });
}

/** Device language first, then each interface language in its own name's translation. */
function interfaceItems(t: Translate): SelectItems {
  const device = resolveInterfaceLanguage(null, navigator.languages ?? []);
  return [
    { value: AUTOMATIC, label: deviceLanguage(t, device) },
    ...INTERFACE_LANGUAGES.map(code => ({ value: code, label: languageName(code) })),
  ];
}

function mediaLanguageItems(
  t: Translate,
  { original, anime }: { original: boolean; anime: boolean }
): SelectItems {
  const device = mediaLanguage(navigator.language) ?? 'en';
  return [
    {
      value: AUTOMATIC,
      label: anime ? t('preferences.sameAsMovies') : deviceLanguage(t, device),
    },
    ...(original ? [{ value: ORIGINAL_LANGUAGE, label: t('preferences.original') }] : []),
    ...MEDIA_LANGUAGES.map(code => ({ value: code, label: languageName(code) })).sort(
      (left, right) => left.label.localeCompare(right.label, t('meta.locale'))
    ),
  ];
}
