import type { PlaybackTarget } from './playback-target';
import {
  RECOVERY_LEAD_SECONDS,
  RECOVERY_LIMIT_MS,
  RECOVERY_WINDOW_SECONDS,
  SourceRecovery,
  WARMUP_LEAD_BYTES,
} from './source-recovery';

/** Of a film of an hour: 1 MB a second. */
const LENGTH = 3_600_000_000;
/** Where media-load starts a warmup asked for at `fraction`. */
const startOf = (fraction: unknown) => Number(fraction) * LENGTH - WARMUP_LEAD_BYTES;

const target = (id: number, transport = 'torrent') =>
  ({
    source: { id, size: LENGTH, transport },
    filePath: 'film.mkv',
    matchKind: 'movie',
  }) as unknown as PlaybackTarget;

describe('SourceRecovery', () => {
  const setup = () => {
    const state = { complete: false, paused: false };
    const mediaLoad = {
      getPlaybackHealth: jest.fn(async () => ({ fileLength: LENGTH, paused: state.paused })),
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
      RECOVERY_WINDOW_SECONDS * 1_000_000,
      expect.stringMatching(/^better-video:/),
      expect.any(Number)
    );
    // The stretch itself, not one begun before it that ends too soon
    expect(startOf(mediaLoad.warmSource.mock.calls[0]![3])).toBeCloseTo(
      (600 + RECOVERY_LEAD_SECONDS) * 1_000_000,
      0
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
    expect(startOf(mediaLoad.warmSource.mock.calls.at(-1)![3])).toBeCloseTo(
      (900 + RECOVERY_LEAD_SECONDS) * 1_000_000,
      0
    );
  });

  it('still covers its stretch where the file ends too soon to ask for it later', async () => {
    const { mediaLoad, recovery } = setup();
    // 125 s are left past the start of the stretch, at 0.1 MB/s: less than media-load's lead
    mediaLoad.getPlaybackHealth.mockResolvedValue({ fileLength: LENGTH / 10, paused: false });
    await recovery.begin('viewer', target(1), 3_475 - RECOVERY_LEAD_SECONDS, 3_600, 0);
    const [, bytes, , fraction] = mediaLoad.warmSource.mock.calls[0]!;
    expect(fraction).toBe(1);
    expect(LENGTH / 10 - WARMUP_LEAD_BYTES + Number(bytes)).toBeGreaterThanOrEqual(
      (3_475 + RECOVERY_WINDOW_SECONDS) * 100_000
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
