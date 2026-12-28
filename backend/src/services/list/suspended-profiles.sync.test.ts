jest.mock('@logger');

import { ContractError } from '@miauwatch/contract';

import { SuspendedProfilesSync } from './suspended-profiles.sync';

const setupTest = (startReady = true) => {
  let ready = startReady;
  let listener: () => void = () => undefined;
  const users = { findInactiveIds: jest.fn().mockResolvedValue(['user-1']) };
  const lists = {
    isReady: () => ready,
    setSuspendedSubjects: jest.fn().mockResolvedValue(undefined),
    subscribeStatus: jest.fn((next: () => void) => {
      listener = next;
      return () => undefined;
    }),
  };
  const sync = new SuspendedProfilesSync(users, lists as never);
  return {
    sync,
    users,
    lists,
    setReady: (value: boolean) => {
      ready = value;
      listener();
    },
  };
};
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('SuspendedProfilesSync', () => {
  it('sends the blocked profiles each time the list service becomes ready', async () => {
    const { sync, lists, setReady } = setupTest(false);
    await sync.sync();
    expect(lists.setSuspendedSubjects).not.toHaveBeenCalled();

    setReady(true);
    setReady(true);
    await settle();
    expect(lists.setSuspendedSubjects).toHaveBeenCalledTimes(1);
    expect(lists.setSuspendedSubjects).toHaveBeenCalledWith(['user-1']);

    setReady(false);
    setReady(true);
    await settle();
    expect(lists.setSuspendedSubjects).toHaveBeenCalledTimes(2);
    sync.stop();
  });

  it('sends the latest list after one already being sent', async () => {
    const { sync, users, lists } = setupTest();
    users.findInactiveIds.mockResolvedValue(['user-1', 'user-2']);
    await sync.sync();
    expect(lists.setSuspendedSubjects).toHaveBeenLastCalledWith(['user-1', 'user-2']);
    sync.stop();
  });

  it('retries a failure, but not a service too old for it', async () => {
    jest.useFakeTimers();
    try {
      const { sync, lists } = setupTest();
      await sync.sync();
      lists.setSuspendedSubjects.mockClear();
      lists.setSuspendedSubjects.mockRejectedValueOnce(new Error('down'));
      await sync.sync();
      expect(lists.setSuspendedSubjects).toHaveBeenCalledTimes(1);
      // The retry is its own: nothing else asks for one
      jest.advanceTimersByTime(60_000);
      for (let step = 0; step < 10; step++) await Promise.resolve();
      expect(lists.setSuspendedSubjects).toHaveBeenCalledTimes(2);

      lists.setSuspendedSubjects.mockClear();
      lists.setSuspendedSubjects.mockRejectedValueOnce(new ContractError('unsupported', 'old'));
      await sync.sync();
      jest.advanceTimersByTime(120_000);
      expect(lists.setSuspendedSubjects).toHaveBeenCalledTimes(1);
      sync.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});
