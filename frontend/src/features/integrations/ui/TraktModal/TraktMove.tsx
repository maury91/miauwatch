import { answerTraktMove } from '@features/integrations/api/trakt.api';
import { Button, Dialog, Message } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { useState } from 'react';

interface TraktMoveProps {
  sessionId: string;
  authorizationId: string;
  /** The Trakt account's name. */
  username: string;
  onMoved: () => void;
  /** The account stays where it is. */
  onDeclined: () => void;
  /** Too late to answer: the user has to sign in to Trakt again. */
  onEnded: (message: string) => void;
}

/**
 * Asked after signing in to a Trakt account another profile uses: move it here, or leave it. Which
 * profile that is isn't said. Cancel comes first, so a stray press changes nothing.
 */
export function TraktMove({
  sessionId,
  authorizationId,
  username,
  onMoved,
  onDeclined,
  onEnded,
}: TraktMoveProps) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decline = () => {
    if (busy) return;
    // Trakt forgets the sign-in; unanswered, it does after ten minutes
    void answerTraktMove(authorizationId, false, sessionId);
    onDeclined();
  };
  const move = async () => {
    setBusy(true);
    setError(null);
    const result = await answerTraktMove(authorizationId, true, sessionId);
    if ('error' in result) {
      setError(result.error.data);
      setBusy(false);
    } else if (result.data.state === 'connected') onMoved();
    else onEnded(t('integrations.expired'));
  };

  return (
    <Dialog
      open
      size="sm"
      title={t('integrations.inUse')}
      description={t('integrations.inUseDescription', { name: `@${username}` })}
      onDismiss={decline}
      actions={
        <>
          <Button navId="trakt-move-cancel" disabled={busy} onClick={decline}>
            {t('common.cancel')}
          </Button>
          <Button navId="trakt-move" loading={busy} onClick={() => void move()}>
            {t('integrations.moveHere')}
          </Button>
        </>
      }
    >
      {error && (
        <Message tone="danger" toneLabel={t('common.error')} live="assertive">
          {error}
        </Message>
      )}
    </Dialog>
  );
}
