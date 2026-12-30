import type { BackgroundJobSchedule } from '@services/background-job/background-job.types';

export function librarySchedules(): BackgroundJobSchedule[] {
  return [
    {
      job: 'library.reconcile',
      id: 'library-reconcile',
      intervalSeconds: 15 * 60,
      payload: {},
      priority: 5,
      runOnStart: true,
    },
    {
      // Once a day, so a profile hears of what was removed together
      job: 'library.cleanup',
      id: 'library-cleanup',
      intervalSeconds: 24 * 60 * 60,
      payload: {},
      priority: 1,
      runOnStart: true,
    },
  ];
}
