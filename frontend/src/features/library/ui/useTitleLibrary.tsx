import {
  type SavePreferences,
  useGetLibraryStatusQuery,
  useSaveToLibraryMutation,
} from '@features/library/api/library.api';
import type { LibraryStatus, PlayableRef } from '@miauwatch/backend';
import { skipToken } from '@reduxjs/toolkit/query';
import { Button, Dialog } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { useAppSelector } from '@store/hooks';
import { selectCurrentSessionId } from '@store/slices/auth';
import { type ReactNode, useMemo, useState } from 'react';

import { refusalText } from '../lib/library-copy';
import { RemoveDialog } from './RemoveDialog';
import { SaveEpisodesDialog } from './SaveEpisodesDialog';

/** How often the copies are read again: while something downloads, or only waits for room. */
const DOWNLOADING_POLL_MS = 10_000;
const WAITING_POLL_MS = 60_000;

export type SavedCopy = LibraryStatus['items'][number];

type OpenDialog =
  | { type: 'episodes' }
  | { type: 'refused'; text: string; quota: boolean }
  | { type: 'remove'; id: string; name: string };

const keyOf = (playable: PlayableRef) =>
  playable.kind === 'movie' ? 'movie' : `${playable.seasonNumber}:${playable.episodeNumber}`;

export interface TitleLibrary {
  /** Whether titles can be saved: not on older servers, or for a profile not allowed to. */
  offered: boolean;
  copyOf: (playable: PlayableRef) => SavedCopy | undefined;
  isSaving: (playable: PlayableRef) => boolean;
  /** Save it, or ask to remove it when it is saved. */
  toggle: (playable: PlayableRef, name: string) => void;
  saveEpisodes: () => void;
  /** What was just done, to announce. */
  notice: string;
  dialogs: ReactNode;
}

/** Whether the profile keeps it itself; a download of its watchlist can still be saved. */
export const isSaved = (copy: SavedCopy | undefined): boolean =>
  copy?.origin === 'manual' && copy.state !== 'failed';

/** Saving a movie, or a show's episodes, from its page. */
export function useTitleLibrary({
  kind,
  mediaId,
  season,
  preferences,
  onOpenStorage,
}: {
  kind: 'movie' | 'show';
  mediaId: number;
  season?: { seasonNumber: number; name: string };
  /** How this device plays; without them nothing can be saved. */
  preferences: SavePreferences | undefined;
  /** Without it, nothing leads to the profile's storage. */
  onOpenStorage?: () => void;
}): TitleLibrary {
  const t = useT();
  const session = useAppSelector(selectCurrentSessionId);
  const [pollingInterval, setPollingInterval] = useState(0);
  // After a failed read this is still the last answer
  const { currentData: status } = useGetLibraryStatusQuery(
    session ? { session, kind, mediaId } : skipToken,
    { refetchOnMountOrArgChange: true, pollingInterval }
  );
  const has = (wanted: SavedCopy['state']) => status?.items.some(({ state }) => state === wanted);
  const interval = has('downloading')
    ? DOWNLOADING_POLL_MS
    : has('awaiting_storage')
      ? WAITING_POLL_MS
      : 0;
  if (interval !== pollingInterval) setPollingInterval(interval);

  const [save] = useSaveToLibraryMutation();
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const copies = useMemo(
    () => new Map(status?.items.map(item => [keyOf(item.playable), item])),
    [status]
  );
  const close = () => setDialog(null);
  const done = (text: string) => {
    setDialog(null);
    setNotice(text);
  };

  const saveOne = async (playable: PlayableRef) => {
    if (!session || !preferences) return;
    const key = keyOf(playable);
    setNotice('');
    setSaving(current => new Set(current).add(key));
    try {
      const result = await save({ session, target: playable, preferences }).unwrap();
      if (result.status === 'refused')
        setDialog({
          type: 'refused',
          text: refusalText(t, result),
          quota: result.reason === 'quota',
        });
      else setNotice(t('library.savedOne'));
    } catch {
      setDialog({ type: 'refused', text: t('library.saveFailed'), quota: false });
    } finally {
      setSaving(current => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  return {
    offered: Boolean(status?.available && status.canDownload && preferences),
    copyOf: playable => copies.get(keyOf(playable)),
    isSaving: playable => saving.has(keyOf(playable)),
    toggle: (playable, name) => {
      const key = keyOf(playable);
      const copy = copies.get(key);
      if (copy && isSaved(copy)) setDialog({ type: 'remove', id: copy.id, name });
      else if (!saving.has(key)) void saveOne(playable);
    },
    saveEpisodes: () => {
      setNotice('');
      setDialog({ type: 'episodes' });
    },
    notice,
    dialogs: (
      <>
        {session && dialog?.type === 'remove' && (
          <RemoveDialog
            session={session}
            ids={[dialog.id]}
            name={dialog.name}
            onDone={done}
            onClose={close}
          />
        )}
        {session && preferences && dialog?.type === 'episodes' && (
          <SaveEpisodesDialog
            session={session}
            showMediaId={mediaId}
            season={season}
            preferences={preferences}
            onDone={done}
            onOpenStorage={onOpenStorage}
            onClose={close}
          />
        )}
        {dialog?.type === 'refused' && (
          <Dialog
            open
            title={t('library.notSaved')}
            description={dialog.text}
            size="sm"
            onDismiss={close}
            actions={
              <>
                <Button navId="library-refused-close" onClick={close}>
                  {t('common.close')}
                </Button>
                {dialog.quota && onOpenStorage && (
                  <Button navId="library-refused-storage" onClick={onOpenStorage}>
                    {t('library.openStorage')}
                  </Button>
                )}
              </>
            }
          />
        )}
      </>
    ),
  };
}
