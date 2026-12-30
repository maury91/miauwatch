import { describe, expect, it } from 'bun:test';

import { BurstLane, RequestLane, retryAfterMs } from '../src/trakt-rate-limit';

describe('Trakt Retry-After', () => {
  it('honors delays longer than thirty seconds and HTTP dates', () => {
    const now = Date.parse('2026-10-04T10:00:00Z');
    expect(retryAfterMs('120', now)).toBe(120_000);
    expect(retryAfterMs('Sun, 04 Oct 2026 10:02:00 GMT', now)).toBe(120_000);
    expect(retryAfterMs(null, now)).toBe(5_000);
  });

  it('caps excessive provider delays and uses the default for past dates', () => {
    const now = Date.parse('2026-10-04T10:00:00Z');
    expect(retryAfterMs('86400', now)).toBe(5 * 60_000);
    expect(retryAfterMs('Sun, 04 Oct 2026 09:59:00 GMT', now)).toBe(5_000);
  });
});

describe('RequestLane', () => {
  it('runs requests one at a time, spaced, and waits out a cooldown', async () => {
    const lane = new RequestLane();
    const started: number[] = [];
    const request = async () => {
      started.push(Date.now());
    };
    const begin = Date.now();
    await Promise.all([lane.run(request, 40), lane.run(request, 40)]);
    expect(started[1]! - started[0]!).toBeGreaterThanOrEqual(35);
    lane.coolDown(120);
    await lane.run(request, 0);
    expect(started[2]! - begin).toBeGreaterThanOrEqual(150);
  });

  it('keeps going after a failed request', async () => {
    const lane = new RequestLane();
    await expect(
      lane.run(async () => {
        throw new Error('down');
      }, 0)
    ).rejects.toThrow('down');
    await expect(lane.run(async () => 'next', 0)).resolves.toBe('next');
  });

  it('drops a request cancelled while it waits, without using its slot', async () => {
    const lane = new RequestLane();
    const ran: string[] = [];
    await lane.run(async () => ran.push('first'), 200);
    const controller = new AbortController();
    const cancelled = lane.run(async () => ran.push('cancelled'), 200, controller.signal);
    const next = lane.run(async () => ran.push('next'), 0);
    controller.abort(new Error('caller left'));
    await expect(cancelled).rejects.toThrow('caller left');
    await next;
    expect(ran).toEqual(['first', 'next']);
  });
});

describe('BurstLane', () => {
  /** Requests that end when told to, noting their start order. */
  const requests = () => {
    const started: string[] = [];
    const finish = new Map<string, () => void>();
    const request = (name: string) => () => {
      started.push(name);
      return new Promise<string>(resolve => finish.set(name, () => resolve(name)));
    };
    return { started, finish, request };
  };

  it('runs several requests at once and the next when one ends, background ones last', async () => {
    const lane = new BurstLane(2, 100, 1_000);
    const { started, finish, request } = requests();
    const first = lane.run(request('a'));
    void lane.run(request('b'));
    void lane.run(request('refresh'), { background: true });
    void lane.run(request('c'));
    expect(started).toEqual(['a', 'b']);
    finish.get('a')!();
    expect(await first).toBe('a');
    await Bun.sleep(0);
    expect(started).toEqual(['a', 'b', 'c']);
    finish.get('b')!();
    await Bun.sleep(0);
    expect(started).toEqual(['a', 'b', 'c', 'refresh']);
  });

  it('holds what goes over the limit until the window has room, background ones at half', async () => {
    const lane = new BurstLane(10, 4, 100);
    const started: string[] = [];
    const request = (name: string) => async () => void started.push(name);
    const background = ['r1', 'r2', 'r3'].map(name =>
      lane.run(request(name), { background: true })
    );
    expect(started).toEqual(['r1', 'r2']);
    const others = ['a', 'b', 'c'].map(name => lane.run(request(name)));
    expect(started).toEqual(['r1', 'r2', 'a', 'b']);
    await Promise.all([...background, ...others]);
    expect(started.slice(4, 5)).toEqual(['c']);
    expect(started).toContain('r3');
  });

  it('waits out a cooldown, and keeps going after a failed request', async () => {
    const lane = new BurstLane(1, 100, 1_000);
    await expect(
      lane.run(async () => {
        throw new Error('down');
      })
    ).rejects.toThrow('down');
    lane.coolDown(60);
    const begin = Date.now();
    await expect(lane.run(async () => 'next')).resolves.toBe('next');
    expect(Date.now() - begin).toBeGreaterThanOrEqual(55);
  });

  it('drops a request cancelled while it waits', async () => {
    const lane = new BurstLane(1, 100, 1_000);
    const { started, finish, request } = requests();
    void lane.run(request('a'));
    const controller = new AbortController();
    const cancelled = lane.run(request('cancelled'), { signal: controller.signal });
    void lane.run(request('b'));
    controller.abort(new Error('caller left'));
    await expect(cancelled).rejects.toThrow('caller left');
    finish.get('a')!();
    await Bun.sleep(0);
    expect(started).toEqual(['a', 'b']);
  });
});
