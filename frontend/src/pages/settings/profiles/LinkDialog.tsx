import { IS_TV, webAppOrigin } from '@shared/config/constants';
import { Button, Dialog, Message, Stack, TextField } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { copyText } from '@shared/lib/copy-text';
import { useRef, useState } from 'react';
import QRCode from 'react-qr-code';

import * as styles from '../manageProfilesPage.css';
import { linkReach } from './linkReach';
import { formatDay } from './managedProfile';

/** The SVG scales by its view box. */
const codeStyle = { width: '100%', height: '100%' };

interface LinkDialogProps {
  title: string;
  /** The page of the web app that takes the token. */
  path: '/invite' | '/reset-password';
  token: string;
  expiresAt: string;
  onClose: () => void;
}

/**
 * A link just created, to send to whoever it is for. The server keeps only a hash of the token,
 * so this is the one time it can be shown. Pressing outside doesn't close it.
 */
export function LinkDialog({ title, path, token, expiresAt, onClose }: LinkDialogProps) {
  const t = useT();
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  const origin = webAppOrigin();
  // After the `#`, which browsers send to no server: it stays out of every access log
  const link = `${new URL(path, origin).toString()}#${token}`;
  const reach = linkReach(origin);
  return (
    <Dialog
      open
      title={title}
      description={t('manageProfiles.linkOnce', { date: formatDay(expiresAt) })}
      size="sm"
      actions={
        <>
          {!IS_TV && (
            <Button
              navId="manage-profile-copy"
              onClick={() => void copyText(link, field.current).then(setCopied)}
            >
              {t('manageProfiles.copyLink')}
            </Button>
          )}
          <Button navId="manage-profile-link-close" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      <Stack gap="lg">
        <div className={styles.linkCode}>
          <QRCode
            value={link}
            level="M"
            style={codeStyle}
            role="img"
            aria-label={t('manageProfiles.linkCode')}
          />
        </div>
        <TextField
          ref={field}
          navId="manage-profile-link"
          label={t('manageProfiles.link')}
          value={link}
          readOnly
          onFocus={event => event.target.select()}
        />
        {reach !== 'anyone' && (
          <Message tone="warning">
            {t(reach === 'device' ? 'manageProfiles.linkLocal' : 'manageProfiles.linkNetwork')}
          </Message>
        )}
        <div role="status" aria-live="polite">
          {copied !== null && (
            <Message tone={copied ? 'success' : 'warning'}>
              {t(copied ? 'manageProfiles.linkCopied' : 'manageProfiles.copyFailed')}
            </Message>
          )}
        </div>
      </Stack>
    </Dialog>
  );
}
