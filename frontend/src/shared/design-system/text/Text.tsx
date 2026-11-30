import type { ReactNode } from 'react';
import {
  Platform,
  StyleSheet,
  Text as NativeText,
  type TextProps as NativeTextProps,
} from 'react-native';

import { color, type TypeRole, typeStyle } from '../foundations';
import { webStyle } from '../platform';

interface TypographyProps {
  /** A named role of the type scale; never a size of its own. */
  variant?: TypeRole;
  /** `secondary` for helper text (essential helper text too), `disabled` for unavailable items. */
  tone?: 'primary' | 'secondary' | 'disabled';
  /**
   * Truncation: `1` keeps one line with an ellipsis, 2 to 6 clamp to that many lines. The full
   * text stays readable by assistive technology. Unset, text wraps.
   */
  maxLines?: 1 | 2 | 3 | 4 | 5 | 6;
  /** Start by default (mirrored for right-to-left text on the web). */
  align?: 'start' | 'center' | 'end';
  /** All text comes from the feature (i18n). */
  children: ReactNode;
}

type Attributes = Pick<NativeTextProps, 'id' | 'role' | 'aria-live' | 'aria-label' | 'aria-hidden'>;

export type TextProps = Attributes &
  TypographyProps & {
    /**
     * The element that keeps the text's meaning on the web: a paragraph by default, `strong` or
     * `em` for emphasis, `span` for text inside a line of other content, `div` for none.
     */
    as?: 'p' | 'span' | 'div' | 'strong' | 'em';
  };

const roles = { p: 'paragraph', strong: 'strong', em: 'emphasis', span: undefined, div: undefined };

function textStyle(
  { variant = 'body', tone, maxLines, align }: Omit<TypographyProps, 'children'>,
  inline: boolean
) {
  return [
    styles.text,
    roleStyles[variant],
    tone === 'secondary' && styles.secondary,
    tone === 'disabled' && styles.disabled,
    align === 'center' && styles.center,
    align === 'end' && styles.end,
    // react-native-web draws Text inline; outside a migrated (flex) parent a paragraph must still
    // start its own line, and one line's ellipsis needs a block (inline text never overflows).
    // Clamped to several lines it already is one (a -webkit-box, kept).
    (maxLines === 1 || (!inline && !maxLines)) && styles.block,
  ];
}

/**
 * Text in one of the type scale's roles. Passive: never a focus target. Features never set font
 * sizes or weights of their own.
 */
export function Text({
  as = 'p',
  variant,
  tone,
  maxLines,
  align,
  children,
  role,
  ...props
}: TextProps) {
  return (
    <NativeText
      {...props}
      role={role ?? roles[as]}
      numberOfLines={maxLines}
      style={textStyle({ variant, tone, maxLines, align }, as !== 'p' && as !== 'div')}
    >
      {children}
    </NativeText>
  );
}

export type HeadingProps = Attributes &
  TypographyProps & {
    /** The level in the page outline, independent of how large it looks. */
    level: 1 | 2 | 3 | 4 | 5 | 6;
  };

/** The role each level takes unless `variant` says otherwise. */
const headingRole: Record<HeadingProps['level'], TypeRole> = {
  1: 'title',
  2: 'heading',
  3: 'label',
  4: 'label',
  5: 'label',
  6: 'label',
};

/**
 * A heading: its level is the outline, `variant` the look (a level 2 heading can look like a
 * title). In sentence case, overriding the app's global uppercase headings.
 */
export function Heading({
  level,
  variant,
  tone,
  maxLines,
  align,
  children,
  ...props
}: HeadingProps) {
  return (
    <NativeText
      {...props}
      role="heading"
      aria-level={level}
      numberOfLines={maxLines}
      style={textStyle({ variant: variant ?? headingRole[level], tone, maxLines, align }, false)}
    >
      {children}
    </NativeText>
  );
}

// One class per role on the web (react-native-web turns StyleSheet entries into classes)
const roleStyles = StyleSheet.create(typeStyle);

const styles = StyleSheet.create({
  text: {
    color: color.text,
    minWidth: 0,
    // The app's global heading rule uppercases and lightens h1–h6
    fontStyle: 'normal',
    textTransform: 'none',
  },
  secondary: { color: color.textSecondary },
  disabled: { color: color.textDisabled },
  center: { textAlign: 'center' },
  // CSS's `end` follows the text direction; the TV has no right-to-left text.
  end: Platform.OS === 'web' ? webStyle({ textAlign: 'end' }) : { textAlign: 'right' },
  block: webStyle({ display: 'block' }),
});
