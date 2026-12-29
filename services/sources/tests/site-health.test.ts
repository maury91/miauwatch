import { expect, it } from 'bun:test';

import { SiteHealth } from '../src/torrent-file/site-health';

const site = { perMinute: 40, typicalMs: 250, typicalHitRate: 0.7 };
const setup = (saved?: ReturnType<SiteHealth['save']>) => {
  const clock = { now: 1_800_000_000_000 };
  const health = new SiteHealth(site, () => clock.now, saved);
  const ask = (end: (health: SiteHealth) => void) => {
    health.begin();
    end(health);
  };
  return { clock, health, ask };
};

it('pauses for as long as the site asks and is asked half as often after', () => {
  const { clock, health, ask } = setup();
  ask(h => h.limited(120_000));
  expect(health.status).toBe('limited');
  expect(health.waitMs('interactive')).toBe(120_000);
  expect(health.save().perMinute).toBe(20);
  clock.now += 120_000;
  expect(health.waitMs('interactive')).toBe(0);
});

it('waits longer each time a site limits it without saying for how long', () => {
  const { clock, health, ask } = setup();
  const pauses = [1, 2, 3].map(() => {
    ask(h => h.limited(null));
    const pause = health.waitMs('interactive');
    clock.now += pause;
    return pause;
  });
  expect(pauses).toEqual([60_000, 120_000, 240_000]);
});

it('asks a site that stopped complaining more often again, up to its limit', () => {
  const { clock, health, ask } = setup();
  ask(h => h.limited(null));
  clock.now += 60_000;
  for (let i = 0; i < 100; i++) ask(h => h.answered(200, true));
  expect(health.save().perMinute).toBe(22);
  for (let i = 0; i < 5_000; i++) ask(h => h.answered(200, true));
  expect(health.save().perMinute).toBe(40);
});

it('takes one slow answer to be about the file, and three in a row about the site', () => {
  const { clock, health, ask } = setup();
  ask(h => h.timedOut(8_000));
  ask(h => h.timedOut(8_000));
  expect(health.status).toBe('healthy');
  ask(h => h.answered(200, true));
  ask(h => h.timedOut(8_000));
  ask(h => h.timedOut(8_000));
  expect(health.status).toBe('healthy');
  ask(h => h.timedOut(8_000));
  expect(health.status).toBe('slow');
  expect(health.waitMs('interactive')).toBe(30_000);
  clock.now += 30_000;
  ask(h => h.answered(200, true));
  expect(health.status).toBe('healthy');
});

it('leaves a site that refuses alone for longer and longer, up to a day', () => {
  const { clock, health, ask } = setup();
  const pauses = Array.from({ length: 7 }, () => {
    ask(h => h.refused());
    const pause = health.waitMs('interactive');
    clock.now += pause;
    return pause / 60_000;
  });
  expect(pauses).toEqual([1, 5, 25, 125, 625, 1440, 1440]);
});

it('tries a site out with one request after a pause', () => {
  const { clock, health, ask } = setup();
  ask(h => h.troubled());
  clock.now += 30_000;
  health.begin();
  expect(health.waitMs('interactive')).toBeGreaterThan(0);
  health.answered(200, true);
  expect(health.waitMs('interactive')).toBe(0);
});

it('keeps a pause when a request from before it is answered', () => {
  const { clock, health } = setup();
  health.begin();
  health.begin();
  clock.now += 100;
  health.limited(120_000);
  clock.now += 100;
  health.answered(200, true);
  expect(health.status).toBe('limited');
  expect(health.waitMs('interactive')).toBe(119_900);
  // Nor once the pause is over: only the request trying it out tells
  health.begin();
  clock.now += 119_900;
  health.answered(120_100, true);
  expect(health.status).toBe('limited');
  health.begin();
  clock.now += 200;
  health.answered(200, true);
  expect(health.status).toBe('healthy');
});

it('spreads background requests and keeps some of each minute for viewers', () => {
  const { clock, health, ask } = setup();
  ask(h => h.answered(200, true));
  expect(health.waitMs('background')).toBe(60_000 / 32);
  expect(health.waitMs('interactive')).toBe(0);
  for (let i = 0; i < 31; i++) {
    clock.now += 60_000 / 32;
    ask(h => h.answered(200, true));
  }
  expect(health.waitMs('background')).toBeGreaterThan(0);
  expect(health.waitMs('interactive')).toBe(0);
});

it('counts a slow or empty-handed site as more costly, and forgets slowness with time', () => {
  const { clock, health, ask } = setup();
  const fresh = health.cost('interactive');
  ask(h => h.answered(5_000, true));
  const slow = health.cost('interactive');
  expect(slow).toBeGreaterThan(fresh * 3);
  clock.now += 3_600_000;
  expect(health.cost('interactive')).toBeLessThan(slow / 2);
  const misses = setup();
  for (let i = 0; i < 20; i++) misses.ask(h => h.answered(250, false));
  misses.clock.now += 120_000;
  expect(misses.health.cost('interactive')).toBeGreaterThan(fresh * 2);
});

it('remembers a pause across restarts', () => {
  const { health, ask } = setup();
  ask(h => h.refused());
  expect(setup(health.save()).health.waitMs('interactive')).toBe(60_000);
});
