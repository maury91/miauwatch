import { IS_TV } from '@shared/config/constants';
import { useActiveIdWithin } from '@shared/navigation/hooks';
import { FocusGroup } from '@shared/navigation/NavigationProvider';
import { createContext, type ReactNode, useContext, useId } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { ActionBase, type ActionProps } from '../action/Action';
import { CountBadge } from '../badge/CountBadge';
import { color, controlSize, rem, rems, space } from '../foundations';
import { joinIds } from '../ids';
import { webStyle } from '../platform';
import { SurfaceContextProvider } from '../surface';
import * as tokens from '../tokens';

/**
 * NavRail (docs/plans/style-guide.md, sections 4 and 8.2): a column of NavItems, inverted-fill
 * actions like Button. The current route has the translucent fill, the focused item is white; brand
 * red is never a nav fill. Expanded, labels show; compact, each item is a circle around its icon
 * and its label stays its accessible name. The rail's box keeps the compact width, so expanding
 * overlays the page instead of reflowing it.
 */

/** Whether the rail shows its labels, for its items. */
const ExpandedContext = createContext(false);

export interface NavRailProps {
  /** The navigation landmark's name, from the feature (i18n). */
  label: string;
  /**
   * Labels shown. On TV the rail expands while it holds focus; compact, labels stay the items'
   * accessible names. Expanding overlays the page, it never reflows it.
   */
  expanded?: boolean;
  /**
   * On TV, expand while the rail holds focus (default). Off for inner pages' Back-only rail, which
   * stays compact: its one item needs no label to be found.
   */
  expandOnFocus?: boolean;
  /** NavItems from the top. */
  children: ReactNode;
  /** NavItems pinned to the bottom (Settings, or Back on inner pages). */
  end?: ReactNode;
  /**
   * The pointer entered the rail (its expanded panel included), so the navigation layer can expand
   * it before an item takes focus. Web only.
   */
  onMouseEnter?: () => void;
  /** The pointer left the rail, so the navigation layer can give focus back to the page. */
  onMouseLeave?: () => void;
  /**
   * Registers the rail as a vertical group with the navigation layer (its items carry their own
   * `navId`); on TV it then expands while it holds focus. See NavigableProps.
   */
  navId?: string;
  /** With `navId`: the item entered first while the rail remembers none (Search on Home). */
  defaultNavId?: string;
  /**
   * A panel beside the rail (notifications, the profile), placed at the rail's end edge and moving
   * with it as it expands. The pointer travelling into it never leaves the rail.
   */
  flyout?: ReactNode;
}

/**
 * The app's navigation column: Home destinations, or the on-screen Back on inner pages (kept on
 * every platform, alongside the remote's Back key). Its items are inverted-fill actions; the
 * current route is separate from focus.
 */
export function NavRail({
  label,
  expanded = false,
  expandOnFocus = true,
  children,
  end,
  onMouseEnter,
  onMouseLeave,
  navId,
  defaultNavId,
  flyout,
}: NavRailProps) {
  // Not subscribed when focus can't expand the rail: moving focus then never re-renders it
  const holdsFocus = useActiveIdWithin(IS_TV && expandOnFocus ? navId : undefined) !== null;
  const isExpanded = expanded || holdsFocus;
  return (
    <FocusGroup
      id={navId}
      layout="vertical"
      defaultId={defaultNavId}
      disabled={navId === undefined}
    >
      <SurfaceContextProvider value="solid">
        <ExpandedContext.Provider value={isExpanded}>
          <View
            role="navigation"
            aria-label={label}
            dataSet={isExpanded ? { expanded: '' } : undefined}
            onMouseEnter={onMouseEnter}
            onMouseLeave={onMouseLeave}
            style={styles.rail}
          >
            <View style={[styles.panel, isExpanded && styles.panelExpanded]}>
              <View style={[styles.items, styles.start]}>{children}</View>
              {end ? <View style={[styles.items, styles.end]}>{end}</View> : null}
              {flyout ? (
                <View pointerEvents="box-none" style={styles.flyout}>
                  {flyout}
                </View>
              ) : null}
            </View>
          </View>
        </ExpandedContext.Provider>
      </SurfaceContextProvider>
    </FocusGroup>
  );
}

export type NavItemProps = Omit<
  ActionProps,
  'size' | 'selected' | 'loading' | 'type' | 'aria-current'
> & {
  /** Decorative icon; the label names the item. */
  icon: ReactNode;
  /** Visible when the rail is expanded, always the accessible name. */
  label: string;
  /** The current route: translucent fill and `aria-current="page"`. Never shown in brand red. */
  current?: boolean;
  /** A short count formatted by the feature ("3", "99+"). */
  badge?: string;
  /** What the badge means, read after the name ("3 unread"). Required with `badge`. */
  badgeLabel?: string;
  /** The accessible name, when the label alone isn't enough ("Profile, Ann watching"). */
  'aria-label'?: string;
};

/** One destination or action in a NavRail. */
export function NavItem({
  icon,
  label,
  current = false,
  badge,
  badgeLabel,
  'aria-describedby': callerDescribedBy,
  'aria-label': accessibleLabel,
  dataSet,
  ...props
}: NavItemProps) {
  const expanded = useContext(ExpandedContext);
  const badgeId = useId();
  const described = Boolean(badge && badgeLabel);
  return (
    <ActionBase
      {...props}
      shape={expanded ? 'pill' : 'circle'}
      outlined={false}
      size="md"
      selected={current}
      // `data-selected`: the current route, for the web's DOM (until Phase 3)
      dataSet={current ? { selected: '', ...dataSet } : dataSet}
      aria-current={current ? 'page' : undefined}
      aria-describedby={joinIds(callerDescribedBy, described && badgeId)}
      align={expanded ? 'start' : 'center'}
      frame={expanded ? styles.expandedItem : styles.compactItem}
      iconGap={labelGap}
      icon={icon}
      label={expanded ? label : undefined}
      accessibleLabel={accessibleLabel ?? label}
      forwardedRef={null}
      after={onFocus => (
        <>
          {/* Expanded, the label keeps `sm` after it, then the count at the far end */}
          {expanded && <View style={styles.labelEnd} />}
          {badge ? (
            <View style={expanded ? styles.badgeEnd : styles.badgeCorner}>
              <CountBadge inverted={onFocus} hidden>
                {badge}
              </CountBadge>
            </View>
          ) : null}
          {described ? (
            // Hidden from the name, still read as the description
            <Text id={badgeId} aria-hidden style={styles.visuallyHidden}>
              {badgeLabel}
            </Text>
          ) : null}
        </>
      )}
    />
  );
}

const item = controlSize.md;
const labelGap = space.sm;

const styles = StyleSheet.create({
  rail: {
    position: 'relative',
    zIndex: tokens.layer.stickyChrome,
    flexShrink: 0,
    width: rem(rems(tokens.controlSize.md.height) + 2 * rems(tokens.space.xs)),
    height: '100%',
  },
  /** The visible panel: as wide as the rail when compact, as wide as its labels when expanded. */
  panel: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    start: 0,
    minWidth: '100%',
    paddingVertical: space.lg,
    paddingHorizontal: space.xs,
    backgroundColor: color.canvas,
    // The edge: a shadow on the web, so it takes nothing from the items' width; a border on the TV
    ...(Platform.OS === 'web'
      ? webStyle({ boxShadow: `inset -0.0625rem 0 0 ${color.borderSubtle}` })
      : { borderEndWidth: 1, borderColor: color.borderSubtle }),
  },
  /** Expanded, the panel overlays the page. */
  panelExpanded: webStyle({ boxShadow: tokens.shadowOverlay }),
  /**
   * The items' column; the end slot (Settings, Back) sits at the bottom. Items are `xs` apart: each
   * has that margin above it, which the column takes back (no flex gap in Chromium 69).
   */
  items: { alignItems: 'stretch' },
  start: { marginTop: rem(-rems(tokens.space.xs)) },
  end: { marginTop: 'auto', paddingTop: rem(rems(tokens.space.md) - rems(tokens.space.xs)) },
  /** A compact item: a circle around its icon. */
  compactItem: {
    width: item.height,
    height: item.height,
    paddingHorizontal: 0,
    marginTop: space.xs,
  },
  /** An expanded item: the icon where the compact circle has it, the label after it. */
  expandedItem: {
    marginTop: space.xs,
    height: item.height,
    minWidth: item.height,
    paddingStart: rem((rems(tokens.controlSize.md.height) - rems(tokens.controlSize.md.icon)) / 2),
    paddingEnd: item.paddingX,
  },
  labelEnd: { width: space.sm },
  badgeEnd: { marginStart: 'auto' },
  badgeCorner: { position: 'absolute', top: rem(0.125), start: rem(1.375) },
  flyout: { position: 'absolute', top: 0, bottom: 0, start: '100%' },
  visuallyHidden: {
    position: 'absolute',
    width: 1,
    height: 1,
    margin: -1,
    overflow: 'hidden',
    ...webStyle({ clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }),
  },
});
