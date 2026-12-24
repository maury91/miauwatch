import type { PlaybackTarget } from './playback-target';
import {
  RECOVERY_LEAD_SECONDS,
  RECOVERY_LIMIT_MS,
  RECOVERY_WINDOW_SECONDS,
  SourceRecovery,
} from './source-recovery';

const target = (id: number, transport = 'torrent') =>
  ({
    source: { id, size: 3_600_000, transport },
    filePath: 'film.mkv',
    matchKind: 'movie',
  }) as unknown as PlaybackTarget;

describe('SourceRecovery', () => {
  const setup = () => {
    const state = { complete: false, paused: false };
    const mediaLoad = {
      getPlaybackHealth: jest.fn(async () => ({ fileLength: 3_600_000, paused: state.paused })),
      getRangeProgress: jest.fn(async () => ({ isComplete: state.complete })),
      releaseClaims: jest.fn(async (..._args: unknown[]) => undefined),
      warmSource: jest.fn(async (..._args: unknown[]) => ({ firstPiece: 0, lastPiece: 3 })),
    };
    const recovered = jest.fn();
    const recovery = new SourceRecovery(mediaLoad as never, recovered);
    let now = 0;
    const pass = async (ms: number, position: number | undefined = 600) => {
      for (const end = now + ms; now < end; ) {
        now += 5_000;
        await recovery.check(() => position, now);
      }
    };
    return { state, mediaLoad, recovered, recovery, pass };
  };

  it('downloads ahead of the viewer, and tells once it filled its stretch', async () => {
    const { state, mediaLoad, recovered, recovery, pass } = setup();
    await recovery.begin('viewer', target(1), 600, 3_600, 0);
    expect(mediaLoad.warmSource).toHaveBeenCalledWith(
      target(1),
      RECOVERY_WINDOW_SECONDS * 1_000,
      expect.stringMatching(/^better-video:/),
      (600 + RECOVERY_LEAD_SECONDS) / 3_600
    );
    await pass(60_000);
    expect(recovered).not.toHaveBeenCalled();
    state.complete = true;
    await pass(30_000);
    expect(recovered).toHaveBeenCalledTimes(1);
    expect(recovered).toHaveBeenCalledWith('viewer', target(1));
    // Kept while it is checked, then let go
    expect(mediaLoad.releaseClaims).not.toHaveBeenCalled();
    await pass(5 * 60_000);
    expect(mediaLoad.releaseClaims).toHaveBeenCalledTimes(1);
    expect(recovery.size).toBe(0);
  });

  it('lets go of one that stays slow, not counting the time it is held back', async () => {
    const { state, recovery, pass } = setup();
    await recovery.begin('viewer', target(1), 600, 3_600, 0);
    state.paused = true;
    await pass(RECOVERY_LIMIT_MS);
    expect(recovery.size).toBe(1);
    state.paused = false;
    await pass(RECOVERY_LIMIT_MS);
    expect(recovery.size).toBe(0);
    // One chance per viewer and title
    await recovery.begin('viewer', target(1), 600, 3_600, 2 * RECOVERY_LIMIT_MS);
    expect(recovery.size).toBe(0);
  });

  it('moves its stretch on once the viewer reaches it', async () => {
    const { mediaLoad, recovery, pass } = setup();
    await recovery.begin('viewer', target(1), 600, 3_600, 0);
    await pass(5_000, 900);
    expect(mediaLoad.warmSource).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      (900 + RECOVERY_LEAD_SECONDS) / 3_600
    );
  });

  it('gives no chance to a direct link, near the end, or without a viewer', async () => {
    const { recovery, pass } = setup();
    await recovery.begin('viewer', target(1, 'http'), 600, 3_600, 0);
    await recovery.begin('viewer', target(2), 3_400, 3_600, 0);
    expect(recovery.size).toBe(0);
    await recovery.begin('viewer', target(3), 600, 3_600, 0);
    for (let now = 5_000; now <= 125_000; now += 5_000) await recovery.check(() => undefined, now);
    expect(recovery.size).toBe(0);
    await pass(0);
  });
});
