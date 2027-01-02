import type { StoragePool } from '@miauwatch/service-contracts';
import { describe, expect, it } from 'bun:test';

import {
  type ClaimedFile,
  RETAINED_EVICTION_RANK,
  type RoomRequest,
  SPECULATIVE_EVICTION_RANK,
  StorageStanding,
  type TrimReason,
} from '../../src/storage/storage-standing';
import type { ClaimKind } from '../../src/storage/types';

const held = (
  storageId: number,
  ownerKey: string,
  bytes: number,
  kind: ClaimKind = 'watched'
): ClaimedFile => ({ storageId, path: 'movie.mkv', kind, ownerKey, bytes });

const asks = (ownerKey: string, kind: ClaimKind, bytes: number): RoomRequest => ({
  storageId: null,
  path: 'movie.mkv',
  kind,
  ownerKey,
  bytes,
});

const pool = (
  userIds: string[],
  maxBytes: number | null = null,
  guaranteedBytes = 0
): StoragePool => ({ userIds, maxBytes, guaranteedBytes });

/** The ids of what may go, in the order it goes as each leaves. */
const going = (
  files: ClaimedFile[],
  pools: StoragePool[],
  reason: RoomRequest | TrimReason,
  maxRank = typeof reason === 'object' && reason.kind === 'watched'
    ? RETAINED_EVICTION_RANK
    : SPECULATIVE_EVICTION_RANK
) => {
  const standing = new StorageStanding(files, pools, 300, reason);
  const left = [...new Set(files.map(file => file.storageId))];
  const order: number[] = [];
  for (;;) {
    const next = left
      .flatMap(id => {
        const rank = Math.max(
          ...files.filter(file => file.storageId === id).map(file => standing.rankOf(file))
        );
        return rank <= standing.maxRank(maxRank)
          ? [{ id, order: standing.order(id, 'movie.mkv', rank) }]
          : [];
      })
      .sort((a, b) => {
        const at = a.order.findIndex((value, index) => value !== b.order[index]);
        return at < 0 ? 0 : a.order[at]! - b.order[at]!;
      })[0];
    if (!next) return order;
    order.push(next.id);
    left.splice(left.indexOf(next.id), 1);
    standing.drop(next.id, ['movie.mkv']);
  }
};

describe('StorageStanding', () => {
  it('counts a shared file for the highest pool, in equal parts for its holders there', () => {
    const standing = new StorageStanding(
      [
        held(1, 'user:tester:m:1', 90),
        held(1, 'user:a:m:1', 90),
        held(1, 'user:b:m:1', 90),
        held(1, 'next:b:m:1', 90, 'prefetch'),
        held(2, 'user:tester:m:2', 10),
      ],
      [pool(['a', 'b']), pool(['tester'])],
      300
    );
    expect([0, 1].map(index => standing.poolUsage(index))).toEqual([90, 10]);
    expect(['a', 'b', 'tester'].map(user => standing.usage(user))).toEqual([45, 45, 10]);
  });

  describe('when someone presses Watch', () => {
    const friends = pool(['a', 'b']);
    const testers = pool(['t', 'u'], 100, 30);

    it('takes from the lowest pool first, down to its guarantee, then from their own', () => {
      const files = [
        held(1, 'user:a:m:1', 20),
        held(2, 'user:b:m:2', 90),
        held(3, 'user:t:m:3', 20),
        held(4, 'user:u:m:4', 10),
        held(5, 'user:u:m:5', 20),
      ];
      // 50 for testers, so 20 may go: the oldest of who holds most, and not another 20 after it.
      // Then a's own before b's
      expect(going(files, [friends, testers], asks('user:a:m:9', 'watched', 40))).toEqual([
        4, 1, 2,
      ]);
    });

    it('has a pool beyond its guarantee make the room itself, whoever asks first', () => {
      const files = [
        held(1, 'user:a:m:1', 90),
        held(2, 'user:t:m:2', 10),
        held(3, 'user:u:m:3', 50),
      ];
      expect(
        going(files, [friends, testers], asks('user:t:m:9', 'watched', 20)).slice(0, 2)
      ).toEqual([2, 3]);
    });

    it('takes what a pool lacks to its guarantee from the others, even from higher ones', () => {
      const files = [held(1, 'user:a:m:1', 90), held(2, 'user:t:m:2', 10)];
      expect(going(files, [friends, testers], asks('user:t:m:9', 'watched', 20))).toEqual([1, 2]);
    });

    it('never takes what is guaranteed to another pool, or being watched', () => {
      const files = [held(1, 'user:t:m:1', 30), held(2, 'stream', 50, 'playback')];
      expect(going(files, [friends, testers], asks('user:a:m:9', 'watched', 20))).toEqual([]);
    });

    it('starts with a pool over its maximum, even a higher one', () => {
      const files = [
        held(1, 'user:t:m:1', 50),
        held(2, 'user:a:m:2', 60),
        held(3, 'user:u:m:3', 50),
      ];
      expect(going(files, [pool(['a'], 50), testers], asks('user:t:m:9', 'watched', 1))[0]).toBe(1);
      expect(
        going(files, [pool(['a'], 50), pool(['t', 'u'])], asks('user:t:m:9', 'watched', 1))[0]
      ).toBe(2);
    });
  });

  describe('when nobody waits for the download', () => {
    it('takes nothing of a higher pool, or what its own pool is not ahead with', () => {
      const pools = [pool(['a']), pool(['t', 'u', 'v'], null, 100), pool(['x'])];
      const files = [
        held(1, 'user:a:m:1', 90),
        held(2, 'user:t:m:2', 10),
        held(3, 'library:u:3', 30, 'watchlist'),
        held(4, 'user:u:m:4', 30),
        held(5, 'user:x:m:5', 30),
        held(6, 'user:v:m:6', 20),
      ];
      // u still holds 30 with one of two gone; without the other, or v without theirs, less than t
      const order = going(files, pools, asks('library:t:9', 'watchlist', 10));
      expect(order[0]).toBe(5);
      expect(order.slice(1)).toEqual([3]);
    });

    it('lets the next episode replace what its viewer watched, never a watchlist', () => {
      const files = [held(1, 'user:a:m:1', 30), held(2, 'library:a:2', 30, 'watchlist')];
      expect(going(files, [pool(['a'])], asks('next:a:e:1', 'prefetch', 10))).toEqual([1]);
      expect(going(files, [pool(['a'])], asks('library:a:3', 'watchlist', 10))).toEqual([]);
    });

    it('gives a watchlist no room of others while its pool is full', () => {
      const files = [
        held(1, 'user:a:m:1', 90),
        held(2, 'user:b:m:2', 40),
        held(3, 'user:a:m:3', 60),
      ];
      const ask = asks('library:b:3', 'watchlist', 10);
      expect(going(files, [pool(['a', 'b'], 200)], ask)).toEqual([1]);
      expect(going(files, [pool(['a', 'b'], 130)], ask)).toEqual([]);
    });

    it('takes only from users beyond an equal share when it is for nobody', () => {
      const files = [held(1, 'user:a:m:1', 90), held(2, 'user:b:m:2', 200)];
      expect(going(files, [], asks('race:3:x', 'warmup', 10))).toEqual([2]);
    });
  });

  describe('when trimming', () => {
    it('goes by last use over the target, but for guarantees', () => {
      const files = [
        held(1, 'user:t:m:1', 30),
        held(2, 'user:a:m:2', 10),
        held(3, 'user:b:m:3', 90),
      ];
      expect(going(files, [pool(['a', 'b']), pool(['t'], 100, 30)], 'target')).toEqual([2, 3]);
    });

    it('takes only from pools over their maximum, from who holds most, until within it', () => {
      const files = [
        held(1, 'user:a:m:1', 90),
        held(2, 'user:t:m:2', 30),
        held(3, 'user:u:m:3', 30),
        held(4, 'user:u:m:4', 20),
      ];
      expect(going(files, [pool(['a']), pool(['t', 'u'], 50)], 'maximum')).toEqual([3]);
    });
  });

  it('keeps a race from making room for another', () => {
    const standing = new StorageStanding([], [], 300);
    expect(standing.rankOf(held(1, 'race:3:x', 1, 'warmup'))).toBeGreaterThan(
      SPECULATIVE_EVICTION_RANK
    );
    expect(standing.rankOf(held(1, 'lease', 1, 'warmup'))).toBeLessThanOrEqual(
      SPECULATIVE_EVICTION_RANK
    );
  });
});
