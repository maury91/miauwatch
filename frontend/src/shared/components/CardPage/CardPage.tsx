import { StaticLogo } from '@shared/brand/logo/StaticLogo';
import {
  Heading,
  Icon,
  ProgressSpinner,
  Stack,
  Surface,
  SurfaceContextProvider,
  Text,
} from '@shared/design-system';
import { FocusScope, NavigationProvider } from '@shared/navigation';
import type { ReactNode } from 'react';

import * as styles from './cardPage.css';

/** A page opened from outside the app (a QR code, a link): the logo over one centred card. */
export function CardPage({
  label,
  screenKey,
  children,
}: {
  label: string;
  /** Which screen shows. A new one gets a scope of its own, which focuses its first action. */
  screenKey: string;
  children: ReactNode;
}) {
  return (
    <main className={styles.screen} aria-label={label}>
      <NavigationProvider>
        <SurfaceContextProvider value="solid">
          {/* A scope focuses its first action when it mounts, and the actions only appear once
              the request has been checked */}
          <FocusScope key={screenKey} autoFocus>
            <div className={styles.stack}>
              <StaticLogo />
              <div className={styles.column}>{children}</div>
            </div>
          </FocusScope>
        </SurfaceContextProvider>
      </NavigationProvider>
    </main>
  );
}

/** The page's card: the picture, the title, what it means. */
export function PageCard({
  mark,
  tone = 'muted',
  live,
  children,
}: {
  mark?: ReactNode;
  tone?: 'success' | 'neutral' | 'muted';
  live?: boolean;
  children: ReactNode;
}) {
  return (
    <Surface as="section" border radius="lg" padding="xl">
      <div aria-live={live ? 'polite' : undefined}>
        <Stack gap="md">
          {mark && (
            <div className={styles.markRow}>
              <span className={styles.mark} data-tone={tone} aria-hidden="true">
                <Icon size="lg">{mark}</Icon>
              </span>
            </div>
          )}
          {children}
        </Stack>
      </div>
    </Surface>
  );
}

/** While the request or link is being checked. */
export function CheckingCard({ label }: { label: string }) {
  return (
    <PageCard>
      <div className={styles.markRow}>
        <ProgressSpinner size="lg" label={label} />
      </div>
    </PageCard>
  );
}

/** How it ended. */
export function OutcomeCard({
  icon,
  tone,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  tone: 'success' | 'muted';
  title: string;
  description: string;
  /** What to do next, when there is something. */
  children?: ReactNode;
}) {
  return (
    <PageCard mark={icon} tone={tone} live>
      <Heading level={1} variant="heading" align="center">
        {title}
      </Heading>
      <Text tone="secondary" align="center">
        {description}
      </Text>
      {children}
    </PageCard>
  );
}
