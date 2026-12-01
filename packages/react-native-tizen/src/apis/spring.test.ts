import { describe, expect, it } from 'vitest';

import { sampleSpring, springParameters } from './spring';

const config = { toValue: 1, useNativeDriver: true };
/** The curve these tests reason about: underdamped, overshooting past 1.1. */
const physical = { ...config, stiffness: 100, damping: 10 };

describe('sampleSpring', () => {
  it('starts at 0, overshoots and ends at 1, at rest', () => {
    const { duration, frames } = sampleSpring(0, physical);
    expect(frames[0]).toBe(0);
    expect(frames[frames.length - 1]).toBe(1);
    expect(Math.max(...frames)).toBeGreaterThan(1.1);
    // One frame every 1/60 s, both ends included.
    expect(frames.length).toBe(Math.round(duration / (1000 / 60)) + 1);
    // Damping 10 on stiffness 100 settles within 0.001 in a little over a second.
    expect(duration).toBeGreaterThan(1000);
    expect(duration).toBeLessThan(2000);
  });

  it('is progress, the same whichever way and how far the value travels', () => {
    const up = sampleSpring(0, { ...physical, toValue: 100, restDisplacementThreshold: 0.1 });
    const down = sampleSpring(100, { ...physical, toValue: 0, restDisplacementThreshold: 0.1 });
    expect(down.frames).toEqual(up.frames);
  });

  it('never passes the target with overshootClamping, and stops when it would', () => {
    const { frames } = sampleSpring(0, { ...physical, overshootClamping: true });
    expect(Math.max(...frames)).toBe(1);
    expect(frames.length).toBeLessThan(sampleSpring(0, physical).frames.length);
  });

  it('does not overshoot when critically damped or more', () => {
    const { frames } = sampleSpring(0, { ...config, stiffness: 100, damping: 20 });
    expect(Math.max(...frames)).toBe(1);
    for (let i = 1; i < frames.length; i++)
      expect(frames[i]).toBeGreaterThanOrEqual(frames[i - 1]!);
  });

  it('leaves faster with velocity toward the target', () => {
    const still = sampleSpring(0, physical).frames;
    const thrown = sampleSpring(0, { ...physical, velocity: 10 }).frames;
    expect(thrown[3]!).toBeGreaterThan(still[3]!);
  });

  it('ends at once when there is nowhere to go', () => {
    expect(sampleSpring(1, config)).toEqual({ duration: 0, frames: [] });
  });

  it('stops an undamped spring at 10 s, on its target', () => {
    const { duration, frames } = sampleSpring(0, { ...config, damping: 0 });
    expect(duration).toBeGreaterThanOrEqual(10000);
    expect(frames[frames.length - 1]).toBe(1);
  });
});

describe('springParameters', () => {
  it("defaults to React Native's Origami tension 40 and friction 7", () => {
    expect(springParameters(config)).toEqual({
      stiffness: (40 - 30) * 3.62 + 194,
      damping: (7 - 8) * 3 + 25,
      mass: 1,
    });
  });

  it('fills the physical form with stiffness 100, damping 10 and mass 1 once one is given', () => {
    expect(springParameters({ ...config, mass: 2 })).toEqual({
      stiffness: 100,
      damping: 10,
      mass: 2,
    });
    expect(springParameters({ ...config, damping: 0 })).toEqual({
      stiffness: 100,
      damping: 0,
      mass: 1,
    });
  });

  it('converts tension and friction as Origami does', () => {
    expect(springParameters({ ...config, tension: 40, friction: 7 })).toEqual({
      stiffness: (40 - 30) * 3.62 + 194,
      damping: (7 - 8) * 3 + 25,
      mass: 1,
    });
  });

  it('converts bounciness and speed, with more bounce meaning less damping', () => {
    const soft = springParameters({ ...config, bounciness: 0 });
    const bouncy = springParameters({ ...config, bounciness: 20 });
    expect(bouncy.stiffness).toBeCloseTo(soft.stiffness);
    expect(bouncy.damping).toBeLessThan(soft.damping);
  });
});
