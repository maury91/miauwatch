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
  ];
}
