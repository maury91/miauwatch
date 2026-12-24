import { ResourceUsageRecorder } from './resource-usage.recorder';

const MINUTE = 60_000;
const NOON = Date.UTC(2026, 11, 24, 12);

const setup = () => {
  const state = { now: NOON, enabled: true };
  const usage = { runtime: 'Bun 1.4.0', startedAt: 1, rssBytes: 500, cpuMs: 1_000 };
  const repository = {
    add: jest.fn().mockResolvedValue(undefined),
    saveStorage: jest.fn().mockResolvedValue(undefined),
  };
  const server = jest.fn(() => ({ ...usage }));
  const away = jest.fn().mockRejectedValue(new Error('not connected'));
  const sizes = { downloadsBytes: 10, databasesBytes: 2, backupsBytes: 1 };
  const storage = jest.fn().mockResolvedValue(sizes);
  const recorder = new ResourceUsageRecorder({
    repository,
    enabled: () => state.enabled,
    processes: { server, catalog: away, list: away, sources: away, 'media-load': away },
    storage,
    now: () => state.now,
  });
  /** A sample `minutes` later, with `cpuMs` more CPU used; the rows it saved. */
  const later = async (minutes: number, cpuMs: number) => {
    state.now += minutes * MINUTE;
    usage.cpuMs += cpuMs;
    await recorder.sample();
    return repository.add.mock.calls.at(-1)?.[0];
  };
  return { state, usage, repository, server, storage, sizes, recorder, later };
};

describe('ResourceUsageRecorder', () => {
  it('measures nothing while diagnostics are not collected', async () => {
    const { state, recorder, repository, server, storage, later } = setup();
    state.enabled = false;
    await recorder.sample();
    expect(server).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
    expect(repository.add).not.toHaveBeenCalled();

    // Switched on: recorded from the next sample, and off again it stops
    state.enabled = true;
    await later(1, 0);
    expect(repository.add).toHaveBeenCalledTimes(1);
    state.enabled = false;
    await later(1, 0);
    expect(repository.add).toHaveBeenCalledTimes(1);
    // The CPU used while it was off is not counted once it is on again
    state.enabled = true;
    expect(await later(1, 30_000)).toMatchObject([{ cpuMs: 0, cpuElapsedMs: 0 }]);
  });

  it('records the CPU used between two samples, leaving out services that are away', async () => {
    const { later } = setup();
    expect(await later(0, 0)).toEqual([
      {
        at: NOON,
        service: 'server',
        runtime: 'Bun 1.4.0',
        samples: 1,
        rssSum: 500,
        rssMax: 500,
        cpuMs: 0,
        cpuElapsedMs: 0,
      },
    ]);
    expect(await later(1, 15_000)).toMatchObject([
      { at: NOON, cpuMs: 15_000, cpuElapsedMs: MINUTE },
    ]);
  });

  it('starts the CPU again after a restart or a long gap', async () => {
    const { usage, later } = setup();
    await later(0, 0);
    usage.startedAt = 2;
    expect(await later(1, 15_000)).toMatchObject([{ cpuMs: 0, cpuElapsedMs: 0 }]);
    expect(await later(10, 15_000)).toMatchObject([{ cpuMs: 0, cpuElapsedMs: 0 }]);
  });

  it('measures storage once per 5 minutes, trying again when it fails', async () => {
    const { storage, sizes, repository, later } = setup();
    storage.mockRejectedValueOnce(new Error('not ready'));
    await later(0, 0);
    expect(repository.add).toHaveBeenCalledTimes(1);
    expect(repository.saveStorage).not.toHaveBeenCalled();
    await later(1, 0);
    await later(1, 0);
    expect(repository.saveStorage.mock.calls).toEqual([[{ at: NOON, ...sizes }]]);
    await later(3, 0);
    expect(repository.saveStorage).toHaveBeenLastCalledWith({ at: NOON + 5 * MINUTE, ...sizes });
  });

  it('keeps going after a failed write', async () => {
    const { repository, later } = setup();
    repository.add.mockRejectedValueOnce(new Error('disk full'));
    await later(0, 0);
    await later(1, 0);
    expect(repository.add).toHaveBeenCalledTimes(2);
  });
});
