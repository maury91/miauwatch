import type { BackgroundJobSchedule } from '@services/background-job/background-job.types';

export function traktSchedules(): BackgroundJobSchedule[] {
  return [
    {
      job: 'trakt.sync',
      id: 'trakt-sync',
      intervalSeconds: 15 * 60,
      payload: {},
      priority: 5,
      runOnStart: true,
    },
  ];
}
