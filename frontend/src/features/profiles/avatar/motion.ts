export const rest = { squash: 0, hop: 0, blink: 0, lookX: 0, lookY: 0 };
export type Motion = typeof rest;
export const gestures = ['Blink', 'Glance', 'Squish', 'Hop'] as const;
export type Gesture = (typeof gestures)[number];

// One phase per gesture, in milliseconds. Hop is a fraction of the preview height.
export function motion(gesture: Gesture, ms: number): Motion {
  const pose = { ...rest };
  const pulse = (start: number, duration: number) =>
    Math.sin(Math.PI * Math.min(1, Math.max(0, (ms - start) / duration))) ** 2;
  switch (gesture) {
    case 'Blink':
      pose.blink = pulse(0, 190);
      break;
    case 'Glance':
      pose.lookX = pulse(0, 1150) - pulse(1050, 1150);
      pose.lookY = -0.5 * pulse(0, 1150) + 0.25 * pulse(1050, 1150);
      break;
    case 'Squish':
      pose.squash = 0.42 * pulse(0, 400) - 0.12 * pulse(400, 270);
      break;
    case 'Hop': {
      const t = Math.max(0, Math.min(1, (ms - 155) / 440));
      pose.hop = 0.105 * 4 * t * (1 - t);
      pose.squash = 0.38 * pulse(0, 155) - 0.21 * pulse(155, 180) + 0.32 * pulse(595, 185);
      break;
    }
  }
  return pose;
}
export function idle(ms: number): Motion {
  const t = ms % 14000;
  const pose =
    t < 4000
      ? motion('Blink', t - 1500)
      : t < 8100
        ? motion('Glance', t - 4200)
        : t < 11000
          ? motion('Blink', t - 8300)
          : motion('Hop', t - 11500);
  pose.squash += 0.035 * (1 - Math.cos((ms * Math.PI) / 1400)) * (1 - Math.min(1, pose.hop * 12));
  return pose;
}
