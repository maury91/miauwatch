import { createSelector } from '@reduxjs/toolkit';
import {
  type CollectionGeometry,
  collectionGeometry,
} from '@shared/design-system/carousel/collectionGeometry';
import { selectWindowSize, type WindowSize } from '@store/slices/measurements';

/**
 * Every row is exactly this tall (vh), space below included: title 6vh, cards 22vh, gap 5vh.
 * A fixed height lets Home place and scroll to any row without measuring it.
 */
export const ROW_HEIGHT_VH = 33;
export const ROW_GAP_VH = 5;

export interface MediaBoxSizes {
  /** The same sizes for a Carousel. */
  geometry: CollectionGeometry;
  mediaWidth: number;
  /** Whole cards that fit in a row between the side margins. */
  mediaPerPage: number;
  gap: number;
  /** Space on each side that centres the whole cards. */
  margin: number;
  /** Width of the partial card shown at each edge. */
  peekWidth: number;
  /** Width of the whole cards and the gaps between them. */
  width: number;
  /** Height of one row, the space below it included. */
  rowHeight: number;
  windowWidth: number;
  windowHeight: number;
}

/** Card sizes for Home rows, in pixels, for a window size: the design system's collection geometry. */
export function mediaBoxSizes({ width, height }: WindowSize): MediaBoxSizes {
  const geometry = collectionGeometry({ width, height });
  return {
    geometry,
    mediaWidth: geometry.itemWidth,
    mediaPerPage: geometry.perPage,
    gap: geometry.gap,
    margin: (width - geometry.contentWidth) / 2,
    peekWidth: geometry.peek,
    width: geometry.contentWidth,
    rowHeight: (ROW_HEIGHT_VH / 100) * height,
    windowWidth: width,
    windowHeight: height,
  };
}

/** The strip a phone's logo sits on (px); what scrolls passes under it. */
export const MOBILE_HEADER = 64;

/** How much of the next card shows at a phone row's edge: there is more to scroll to. */
const MOBILE_PART_CARD = 0.35;

// Keep one stride for the virtual row window. The taller of the two tile formats
// determines it, plus title, focus room and separation from the following row.
export function mobileRows(width: number) {
  const gap = 10;
  const margin = 16;
  const geometry = (perPage: number): CollectionGeometry => {
    const itemWidth = Math.max(1, (width - margin - perPage * gap) / (perPage + MOBILE_PART_CARD));
    return {
      itemWidth,
      gap,
      perPage,
      peek: margin,
      contentWidth: itemWidth * perPage + gap * (perPage - 1),
    };
  };
  const posters = geometry(Math.max(3, Math.round(width / 128)));
  const resume = geometry(Math.max(2, Math.round(width / 200)));
  return {
    posters,
    resume,
    /** What the resume row leaves empty of that stride; the rows after it move up by it. */
    resumeSlack: Math.max(0, Math.floor(posters.itemWidth * 1.5 - (resume.itemWidth * 9) / 16)),
    rowHeight: Math.ceil(Math.max(posters.itemWidth * 1.5, (resume.itemWidth * 9) / 16)) + 64,
  };
}

/** Where a phone's rows sit in the page's scroll (px). */
export interface PhoneRowsLayout {
  /** The scroll position that shows the first row, past the hero. */
  start: number;
  rowHeight: number;
  /** What the rows after the first one move up by (`resumeSlack`). */
  slack: number;
}

/** A scroll position that survives a change of the rows' size: a row and how far into it, as a share
 * of its height, or while the hero shows (`row` null) the position itself. */
export interface PhonePlace {
  row: number | null;
  offset: number;
}

const phoneRowTop = (row: number, { rowHeight, slack }: PhoneRowsLayout) =>
  Math.max(0, row * rowHeight - slack);

/** The first row is shorter: the next one moved up over what it leaves empty. */
const phoneRowHeight = (row: number, { rowHeight, slack }: PhoneRowsLayout) =>
  row === 0 ? rowHeight - slack : rowHeight;

export function phonePlaceAt(scroll: number, layout: PhoneRowsLayout): PhonePlace {
  const within = scroll - layout.start;
  if (within < 0) return { row: null, offset: scroll };
  const row = Math.floor((within + layout.slack) / layout.rowHeight);
  return { row, offset: (within - phoneRowTop(row, layout)) / phoneRowHeight(row, layout) };
}

export function phonePlaceScroll({ row, offset }: PhonePlace, layout: PhoneRowsLayout): number {
  if (row === null) return Math.min(offset, layout.start);
  return layout.start + phoneRowTop(row, layout) + offset * phoneRowHeight(row, layout);
}

export const selectMediaBoxSizes = createSelector([selectWindowSize], mediaBoxSizes);

/** Rows, beyond the visible ones, whose first page is fetched ahead of navigation. */
export const PREFETCH_ROWS = 4;

/** Rows below the visible ones that Home readies while the user is idle (see useIdleRowWarmup). */
export const WARM_ROWS = 10;

export interface RowLoadState {
  /** The rows on screen (the focused row, the first row in view, and those below each): fully
   * loaded and promoted. */
  visible: Set<number>;
  /** The nearest other rows, fetched at prefetch priority. */
  prefetch: Set<number>;
  /**
   * The rows below the visible ones up to `warmUntil` (at most WARM_ROWS of them): fetched at
   * prefetch priority, mounted and rendered in full off screen, so moving down finds them ready.
   * Not promoted to the backend.
   */
  warm: Set<number>;
}

/**
 * Which Home rows load, from the focused row and, when the content was scrolled away from it (a
 * mouse wheel or touch scroll), from the first row in view. The rows on screen are visible; the
 * nearest rows are prefetched, the row below before the row above at the same distance; every
 * other row stays dormant.
 */
export function homeRowLoadState(
  activeCategory: number,
  categoryCount: number,
  warmUntil = -1,
  shownRow = activeCategory,
  rowsInView = 2
): RowLoadState {
  const inRange = (index: number) => index >= 0 && index < categoryCount;
  const anchors = shownRow === activeCategory ? [activeCategory] : [activeCategory, shownRow];
  const visible = new Set(
    anchors
      .flatMap(anchor => Array.from({ length: rowsInView }, (_, offset) => anchor + offset))
      .filter(inRange)
  );
  const prefetch = new Set<number>();
  for (const anchor of anchors) {
    let added = 0;
    for (let distance = 1; added < PREFETCH_ROWS && distance <= categoryCount; distance++) {
      for (const index of [anchor + rowsInView - 1 + distance, anchor - distance]) {
        if (inRange(index) && added < PREFETCH_ROWS && !visible.has(index)) {
          if (!prefetch.has(index)) prefetch.add(index);
          added++;
        }
      }
    }
  }
  const warm = new Set<number>();
  const lastWarm = Math.min(warmUntil, activeCategory + 1 + WARM_ROWS);
  for (let index = activeCategory + 2; index <= lastWarm; index++) {
    if (inRange(index) && !visible.has(index)) warm.add(index);
  }
  return { visible, prefetch, warm };
}

/** Rows kept mounted above and below the shown ones; further rows are empty space. */
const MOUNTED_ROWS_ABOVE = PREFETCH_ROWS;
const MOUNTED_ROWS_BELOW = 4;

/**
 * The rows Home mounts, ascending: those around the focused row and those around the rows
 * scrolled into view, covering every row `homeRowLoadState` loads (`warmUntil` and `rowsInView` as there). Every
 * other row is empty space.
 */
export function homeMountedRows(
  activeCategory: number,
  firstShownRow: number,
  categoryCount: number,
  warmUntil = -1,
  rowsInView = 2
) {
  const rows = new Set<number>();
  const lastWarm = Math.min(warmUntil, activeCategory + 1 + WARM_ROWS);
  for (const anchor of [activeCategory, firstShownRow]) {
    const end = Math.min(
      categoryCount - 1,
      Math.max(anchor + rowsInView - 1 + MOUNTED_ROWS_BELOW, lastWarm)
    );
    for (let row = Math.max(0, anchor - MOUNTED_ROWS_ABOVE); row <= end; row++) rows.add(row);
  }
  return [...rows].sort((left, right) => left - right);
}
