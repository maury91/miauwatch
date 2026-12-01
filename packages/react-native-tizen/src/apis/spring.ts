// React Native's spring (Animated.spring), solved in closed form as React Native's
// SpringAnimation does, then sampled at 60 fps into the progress frames a native timing plays.
import { FRAME_MS } from './Easing';

export interface SpringConfig {
  toValue: number;
  /** Units per second at the start, toward `toValue` when positive. */
  velocity?: number;
  overshootClamping?: boolean;
  restDisplacementThreshold?: number;
  restSpeedThreshold?: number;
  delay?: number;
  // One of three ways to describe the spring, as in React Native:
  stiffness?: number;
  damping?: number;
  mass?: number;
  tension?: number;
  friction?: number;
  bounciness?: number;
  speed?: number;
  /** Always native on the TV; false is accepted for code shared with other platforms. */
  useNativeDriver: boolean;
}

/** A spring that never comes to rest (no damping) stops here, at its target. */
const MAX_DURATION_MS = 10000;

const stiffnessFromOrigami = (tension: number) => (tension - 30) * 3.62 + 194;
const dampingFromOrigami = (friction: number) => (friction - 8) * 3 + 25;

// React Native's SpringConfig.fromBouncinessAndSpeed.
function fromBouncinessAndSpeed(bounciness: number, speed: number) {
  const normalize = (value: number, start: number, end: number) => (value - start) / (end - start);
  const project = (n: number, start: number, end: number) => start + n * (end - start);
  const quadraticOut = (t: number, start: number, end: number) => {
    const u = 2 * t - t * t;
    return u * end + (1 - u) * start;
  };
  const noBounce = (tension: number) =>
    tension <= 18
      ? 0.0007 * tension ** 3 - 0.031 * tension ** 2 + 0.64 * tension + 1.28
      : tension <= 44
        ? 0.000044 * tension ** 3 - 0.006 * tension ** 2 + 0.36 * tension + 2
        : 0.00000045 * tension ** 3 - 0.000332 * tension ** 2 + 0.1078 * tension + 5.84;
  const b = project(normalize(bounciness / 1.7, 0, 20), 0, 0.8);
  const tension = project(normalize(speed / 1.7, 0, 20), 0.5, 200);
  return {
    stiffness: stiffnessFromOrigami(tension),
    damping: dampingFromOrigami(quadraticOut(b, noBounce(tension), 0.01)),
  };
}

/**
 * Stiffness, damping and mass from whichever of React Native's three forms the config uses, in
 * React Native's order: physical when any of stiffness, damping or mass is given, then bounciness
 * and speed, else tension and friction (Origami's 40 and 7 when none is given).
 */
export function springParameters(config: SpringConfig) {
  if (config.stiffness !== undefined || config.damping !== undefined || config.mass !== undefined) {
    return {
      stiffness: config.stiffness ?? 100,
      damping: config.damping ?? 10,
      mass: config.mass ?? 1,
    };
  }
  if (config.bounciness !== undefined || config.speed !== undefined) {
    return { ...fromBouncinessAndSpeed(config.bounciness ?? 8, config.speed ?? 12), mass: 1 };
  }
  return {
    stiffness: stiffnessFromOrigami(config.tension ?? 40),
    damping: dampingFromOrigami(config.friction ?? 7),
    mass: 1,
  };
}

/**
 * The spring from `from` to `config.toValue` as progress frames (0 at `from`, 1 at the target,
 * above 1 when it overshoots) and how long it runs until at rest, in ms.
 */
export function sampleSpring(
  from: number,
  config: SpringConfig
): { duration: number; frames: number[] } {
  const to = config.toValue;
  const distance = to - from;
  // Nothing to travel: progress can't describe a spring that leaves and comes back.
  if (distance === 0) return { duration: 0, frames: [] };
  const { stiffness: k, damping: c, mass: m } = springParameters(config);
  const restDisplacement = config.restDisplacementThreshold ?? 0.001;
  const restSpeed = config.restSpeedThreshold ?? 0.001;

  // React Native's SpringAnimation, in units of the value: x0 is the distance left, v0 the
  // velocity away from the target.
  const x0 = distance;
  const v0 = -(config.velocity ?? 0);
  const zeta = c / (2 * Math.sqrt(k * m));
  const omega0 = Math.sqrt(k / m);
  const omega1 = omega0 * Math.sqrt(Math.max(0, 1 - zeta * zeta));
  const at = (seconds: number): [position: number, velocity: number] => {
    const t = seconds;
    if (zeta < 1) {
      const envelope = Math.exp(-zeta * omega0 * t);
      const a = (v0 + zeta * omega0 * x0) / omega1;
      const sin = Math.sin(omega1 * t);
      const cos = Math.cos(omega1 * t);
      return [
        to - envelope * (a * sin + x0 * cos),
        zeta * omega0 * envelope * (sin * a + x0 * cos) -
          envelope * (cos * (v0 + zeta * omega0 * x0) - omega1 * x0 * sin),
      ];
    }
    const envelope = Math.exp(-omega0 * t);
    return [
      to - envelope * (x0 + (v0 + omega0 * x0) * t),
      envelope * (v0 * (t * omega0 - 1) + t * x0 * omega0 * omega0),
    ];
  };

  const frames = [0];
  for (let i = 1; ; i++) {
    const ms = i * FRAME_MS;
    const [position, velocity] = at(ms / 1000);
    const overshot = config.overshootClamping && (distance > 0 ? position > to : position < to);
    const resting =
      k === 0 || (Math.abs(velocity) <= restSpeed && Math.abs(to - position) <= restDisplacement);
    if (overshot || resting || ms >= MAX_DURATION_MS) {
      frames.push(1);
      return { duration: ms, frames };
    }
    frames.push(Math.round(((position - from) / distance) * 10000) / 10000);
  }
}
