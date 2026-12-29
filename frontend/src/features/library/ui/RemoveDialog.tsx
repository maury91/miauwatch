import {
  useGetRemovalPreviewQuery,
  useRemoveFromLibraryMutation,
} from '@features/library/api/library.api';
import { Button, Dialog, Message, Stack, Text } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';
import { useState } from 'react';

/**
 * Asks before titles leave the profile's storage, saying what that frees; Cancel comes first, so a
 * stray press removes nothing.
 */
export function RemoveDialog({
  session,
  ids,
  name,
  onDone,
  onClose,
}: {
  session: string;
  ids: string[];
  /** The title, when it is only one. */
  name?: string;
  /** Removed, with what to announce. */
  onDone: (notice: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const preview = useGetRemovalPreviewQuery({ session, ids }, { refetchOnMountOrArgChange: true });
  const [remove, removal] = useRemoveFromLibraryMutation();
  const [failed, setFailed] = useState(false);
  const close = () => {
    if (!removal.isLoading) onClose();
  };
  const confirm = async () => {
    setFailed(false);
    try {
      const { recoveredBytes } = await remove({ session, ids }).unwrap();
      onDone(t('library.removed', { size: formatBytes(recoveredBytes) }));
    } catch {
      setFailed(true);
    }
  };
  const { data } = preview;
  return (
    <Dialog
      open
      title={
        name ? t('library.removeTitle', { name }) : t('library.removeCount', { count: ids.length })
      }
      description={t('library.removeDescription')}
      size="sm"
      onDismiss={close}
      actions={
        <>
          <Button navId="library-remove-cancel" disabled={removal.isLoading} onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button
            navId="library-remove-confirm"
            loading={removal.isLoading}
            onClick={() => void confirm()}
          >
            {t('library.remove')}
          </Button>
        </>
      }
    >
      <Stack gap="md">
        {data && !preview.isFetching && (
          <div role="status">
            <Text>{t('library.recovers', { size: formatBytes(data.recoveredBytes) })}</Text>
            {data.reclaimableBytes !== undefined && (
              <Text tone="secondary">
                {t('library.reclaimable', { size: formatBytes(data.reclaimableBytes) })}
              </Text>
            )}
          </div>
        )}
        {failed && (
          <Message tone="danger" toneLabel={t('common.error')} live="assertive">
            {t('library.removeFailed')}
          </Message>
        )}
      </Stack>
    </Dialog>
  );
}
