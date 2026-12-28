import { OutcomeCard, PageCard } from '@shared/components';
import { ActionGroup, Button, Heading, Message } from '@shared/design-system';
import { type MessageKey, useT } from '@shared/i18n';

import type { LinkEnd } from './useLinkCheck';

import BrokenLinkIcon from '~icons/mdi/link-off';

const ENDS: Record<LinkEnd, { title: MessageKey; body: MessageKey }> = {
  unknown: { title: 'links.unknownTitle', body: 'links.unknownBody' },
  expired: { title: 'links.expiredTitle', body: 'links.askAgain' },
  revoked: { title: 'links.revokedTitle', body: 'links.askAgain' },
  accepted: { title: 'links.usedTitle', body: 'links.acceptedBody' },
  used: { title: 'links.usedTitle', body: 'links.askAgain' },
};

/** The link can't be used any more: why, and the way into the app. */
export function LinkEnded({ end, onLeave }: { end: LinkEnd; onLeave: () => void }) {
  const t = useT();
  return (
    <OutcomeCard
      icon={<BrokenLinkIcon />}
      tone="muted"
      title={t(ENDS[end].title)}
      description={t(ENDS[end].body)}
    >
      <ActionGroup layout="column">
        <Button navId="link-leave" fullWidth onClick={onLeave}>
          {t('links.openMiauwatch')}
        </Button>
      </ActionGroup>
    </OutcomeCard>
  );
}

/** The server couldn't say what the link is. */
export function LinkCheckFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  const t = useT();
  return (
    <PageCard>
      <Heading level={1} variant="heading" align="center">
        {t('common.somethingWrong')}
      </Heading>
      <Message tone="danger" toneLabel={t('common.error')} live="assertive">
        {message}
      </Message>
      <ActionGroup layout="column">
        <Button navId="link-retry" fullWidth onClick={onRetry}>
          {t('common.tryAgain')}
        </Button>
      </ActionGroup>
    </PageCard>
  );
}
