/**
 * The design tokens for React Native styles (docs/plans/react-native-plan.md, Phase 2): the same
 * values as tokens.ts, which stays the one source, in the forms a `StyleSheet` takes.
 *
 * Lengths stay rems ('1.5rem'). react-native-web hands them to the browser, so they follow the
 * root font size like the `*.css.ts` rules (the density, and the browser's font size setting); the
 * TV renderer turns them into points, 24 per rem (packages/react-native-tizen, `RemValue`). Pixel
 * tokens ('999px') become numbers.
 */
import { Easing, type LengthValue, Platform, type RemValue, type TextStyle } from 'react-native';

import * as tokens from './tokens';

export { color, scrim, tileScrim } from './tokens';

/** `value` rems as a style length. */
export const rem = (value: number): RemValue => `${Math.round(value * 10000) / 10000}rem`;

/** A token length ('1.5rem', '2px', '0') as a number of rems. */
export function rems(token: string): number {
  const number = parseFloat(token);
  if (token.endsWith('rem')) return number;
  if (token.endsWith('px') || number === 0) return number / 16;
  throw new Error(`Not a token length: ${token}`);
}

/** A token length as a style length: rems stay rems, pixels become numbers. */
export function length(token: string): LengthValue {
  if (token.endsWith('rem')) return rem(parseFloat(token));
  const number = parseFloat(token);
  if (token.endsWith('px') || number === 0) return number;
  throw new Error(`Not a token length: ${token}`);
}

/**
 * Points per rem where the design system's density is fixed: the TV's surface. On the web a rem
 * follows the root font size; 16 is its default, for the rare value JavaScript must compute.
 */
const remPoints = Platform.OS === 'web' ? 16 : 24;

/** A style length in points (approximate on the web, where rems follow the root font size). */
export function points(value: LengthValue): number {
  return typeof value === 'number' ? value : parseFloat(value) * remPoints;
}

const lengths = <K extends string>(scale: Readonly<Record<K, string>>) =>
  Object.fromEntries(Object.entries<string>(scale).map(([k, v]) => [k, length(v)])) as Record<
    K,
    LengthValue
  >;

export const space = lengths(tokens.space);
export type Space = tokens.Space;

export const radius = lengths(tokens.radius);
export type Radius = tokens.Radius;

export type TypeRole = tokens.TypeRole;

type TypeStyle = Required<Pick<TextStyle, 'fontFamily' | 'fontSize' | 'lineHeight' | 'fontWeight'>>;

/**
 * The type scale's roles as text styles. React Native's line heights are lengths, not factors:
 * the factor times the size, in rems.
 */
export const typeStyle = Object.fromEntries(
  Object.entries(tokens.typeScale).map(([role, { fontSize, lineHeight, fontWeight }]) => [
    role,
    {
      fontFamily: tokens.fontFamily,
      fontSize: rem(rems(fontSize)),
      lineHeight: rem(rems(fontSize) * parseFloat(lineHeight)),
      fontWeight: String(fontWeight) as TextStyle['fontWeight'],
    },
  ])
) as Record<TypeRole, TypeStyle>;

export type ControlSize = tokens.ControlSize;

/** Shared by buttons, icon buttons, fields, select triggers and tabs. */
export const controlSize = Object.fromEntries(
  Object.entries(tokens.controlSize).map(([size, { text, ...rest }]) => [
    size,
    { ...lengths(rest), text },
  ])
) as {
  [S in ControlSize]: Record<Exclude<keyof (typeof tokens.controlSize)[S], 'text'>, LengthValue> & {
    text: TypeRole;
  };
};

export const focusRing = lengths(tokens.focusRing);

/** Motion durations in ms. */
export const duration = Object.fromEntries(
  Object.entries(tokens.duration).map(([k, v]) => [k, parseFloat(v)])
) as Record<keyof typeof tokens.duration, number>;

function bezier(css: string) {
  const [x1, y1, x2, y2] = css.match(/-?[\d.]+/g)!.map(Number) as [number, number, number, number];
  return Easing.bezier(x1, y1, x2, y2);
}

/** The motion curves for `Animated.timing`. */
export const easing = {
  standard: bezier(tokens.easing.standard),
  exit: bezier(tokens.easing.exit),
};

/** TV-only: where interactive content and text may sit. */
export const tvSafeArea = lengths(tokens.tvSafeArea);
