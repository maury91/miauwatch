import { type SavePreferences, useSaveToLibraryMutation } from '@features/library/api/library.api';
import type { LibraryTarget, SaveResult } from '@miauwatch/backend';
import { Button, Dialog, Message, ProgressSpinner, Stack, Text } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';
import { useRef, useState } from 'react';

import { refusalText } from '../lib/library-copy';

type Question = Extract<SaveResult, { status: 'confirm' }>;

/**
 * Saving a season or a whole show: which one, then how many episodes fit and how much they take,
 * and only then the saving.
 */
export function SaveEpisodesDialog({
  session,
  showMediaId,
  season,
  preferences,
  onDone,
  onOpenStorage,
  onClose,
}: {
  session: string;
  showMediaId: number;
  /** The season on screen, offered beside the whole show. */
  season: { seasonNumber: number; name: string } | undefined;
  preferences: SavePreferences;
  /** Saved, with what to announce. */
  onDone: (notice: string) => void;
  onOpenStorage?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [save, saving] = useSaveToLibraryMutation();
  const [question, setQuestion] = useState<{ target: LibraryTarget; answer: Question } | null>(
    null
  );
  const [error, setError] = useState('');
  // The dialog may close while the episodes are looked up, which takes a while
  const closed = useRef(false);
  const close = () => {
    closed.current = true;
    onClose();
  };

  const ask = async (target: LibraryTarget, confirmed?: number) => {
    setError('');
    try {
      const result = await save({ session, target, preferences, confirmed }).unwrap();
      if (closed.current) return;
      if (result.status === 'confirm') setQuestion({ target, answer: result });
      else if (result.status === 'refused') setError(refusalText(t, result));
      else onDone(t('library.savedEpisodes', { count: result.saved }));
    } catch {
      if (!closed.current) setError(t('library.saveFailed'));
    }
  };

  const busy = saving.isLoading;
  const answer = question?.answer;
  /** What the watchlist downloaded needs no room, only to be kept. */
  const count = answer ? answer.fits + answer.automatic : 0;
  const all = answer && count === answer.total - answer.alreadySaved - answer.unavailable;
  const cancel = (
    <Button navId="save-episodes-cancel" fullWidth onClick={close}>
      {t(answer && !count ? 'common.close' : 'common.cancel')}
    </Button>
  );
  return (
    <Dialog
      open
      title={t('library.saveEpisodes')}
      description={answer ? undefined : t('library.saveEpisodesDescription')}
      size="sm"
      actionsLayout="column"
      onDismiss={close}
      actions={
        answer ? (
          <>
            {count > 0 && (
              <Button
                navId="save-episodes-confirm"
                fullWidth
                loading={busy}
                onClick={() => void ask(question.target, answer.fits)}
              >
                {t(all ? 'library.saveCount' : 'library.saveFitting', { count })}
              </Button>
            )}
            {answer.missingBytes > 0 && onOpenStorage && (
              <Button
                navId="save-episodes-storage"
                fullWidth
                disabled={busy}
                onClick={onOpenStorage}
              >
                {t('library.openStorage')}
              </Button>
            )}
            {cancel}
          </>
        ) : (
          <>
            {season && (
              <Button
                navId="save-episodes-season"
                fullWidth
                disabled={busy}
                onClick={() =>
                  void ask({ kind: 'season', showMediaId, seasonNumber: season.seasonNumber })
                }
              >
                {season.name}
              </Button>
            )}
            <Button
              navId="save-episodes-show"
              fullWidth
              disabled={busy}
              onClick={() => void ask({ kind: 'show', showMediaId })}
            >
              {t('library.allSeasons')}
            </Button>
            {cancel}
          </>
        )
      }
    >
      <Stack gap="md">
        {busy && !answer && <ProgressSpinner label={t('library.lookingUp')} showLabel />}
        {answer && (
          <div role="status">
            {answer.fits > 0 && (
              <Text>
                {t('library.takes', { count: answer.fits, size: formatBytes(answer.fitsBytes) })}
              </Text>
            )}
            {answer.automatic > 0 && (
              <Text>{t('library.automaticToo', { count: answer.automatic })}</Text>
            )}
            {answer.alreadySaved > 0 && (
              <Text tone="secondary">
                {t('library.alreadySaved', { count: answer.alreadySaved })}
              </Text>
            )}
            {answer.unavailable > 0 && (
              <Text tone="secondary">
                {t('library.unavailable', { count: answer.unavailable })}
              </Text>
            )}
            {answer.missingBytes > 0 && (
              <Text tone="secondary">
                {t('library.allNeed', { size: formatBytes(answer.missingBytes) })}
              </Text>
            )}
          </div>
        )}
        {error && (
          <Message tone="danger" toneLabel={t('common.error')} live="assertive">
            {error}
          </Message>
        )}
      </Stack>
    </Dialog>
  );
}
