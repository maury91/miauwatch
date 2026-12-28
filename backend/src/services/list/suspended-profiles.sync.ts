import { logger } from '@logger';
import { isContractError } from '@miauwatch/contract';

import type { UserRepository } from '@repositories/user.repository';

import type { ListClientService } from './list-client.service';

const RETRY_MS = 60_000;

/**
 * Keeps the list service from talking to Trakt for profiles that are blocked or waiting to be deleted. The whole list is sent
 * whenever it changes and each time the service becomes ready, so a change it missed while it
 * was away is made up for without tracking what it knows.
 */
export class SuspendedProfilesSync {
  private sending: Promise<void> | null = null;
  private sendAgain = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private wasReady = false;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly users: Pick<UserRepository, 'findInactiveIds'>,
    private readonly lists: Pick<
      ListClientService,
      'isReady' | 'setSuspendedSubjects' | 'subscribeStatus'
    >
  ) {
    this.unsubscribe = lists.subscribeStatus(() => {
      const ready = lists.isReady();
      if (ready && !this.wasReady) void this.sync();
      this.wasReady = ready;
    });
    this.wasReady = lists.isReady();
    if (this.wasReady) void this.sync();
  }

  /** Send those profiles; one asked for while another is sent runs after it. */
  sync(): Promise<void> {
    if (this.sending) {
      this.sendAgain = true;
      return this.sending;
    }
    this.sending = (async () => {
      do {
        this.sendAgain = false;
        await this.send();
      } while (this.sendAgain);
    })().finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe();
    if (this.retry) clearTimeout(this.retry);
  }

  private async send(): Promise<void> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    // Sent once it is ready again
    if (this.stopped || !this.lists.isReady()) return;
    try {
      await this.lists.setSuspendedSubjects(await this.users.findInactiveIds());
    } catch (error) {
      if (isContractError(error, 'unsupported')) {
        logger.warn('Lists', 'The list service is too old to pause Trakt for blocked profiles');
        return;
      }
      logger.warn('Lists', 'Could not pause Trakt for blocked profiles; trying again', error);
      if (this.stopped) return;
      this.retry = setTimeout(() => void this.sync(), RETRY_MS);
      this.retry.unref?.();
    }
  }
}
