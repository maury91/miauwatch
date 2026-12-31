import { type ReactNode, useLayoutEffect, useRef } from 'react';

import type { CarouselProps } from './Carousel';
import * as styles from './carousel.css';
import { DomSlot } from './CarouselDom';
import { itemExtent } from './collectionGeometry';
import { useCarousel } from './useCarousel';

/**
 * Carousel scrolled by the browser (`nativeScroll`): the same positioned slots, only those near the
 * visible ones mounted, in a track as wide as the whole row. Scrolling reports the leading item to
 * `navigation`; a move of `navigation` that didn't come from scrolling (a key, a remembered item)
 * scrolls there.
 */
export function CarouselScroll(props: CarouselProps) {
  const { labelledBy, label, count, renderItem, geometry, navigation } = props;
  const carousel = useCarousel(props);
  const { composite, focusedIndex, leadingIndex, height } = carousel;
  const { itemWidth, gap, peek } = geometry;
  const stride = itemWidth + gap;
  const viewport = useRef<HTMLDivElement>(null);
  /** The leading item the last scroll reported: the track is there already, maybe further on. */
  const scrolled = useRef<number | null>(null);
  const placed = useRef({ stride, ready: count > 0 });
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    if (!count) {
      // An empty track scrolls back to its start: put it back once there are items again
      placed.current = { stride, ready: false };
      scrolled.current = null;
      return;
    }
    const same = placed.current.stride === stride && placed.current.ready;
    placed.current = { stride, ready: true };
    if (same && scrolled.current === leadingIndex) return;
    scrolled.current = null;
    element.scrollLeft = leadingIndex * stride;
  }, [count, leadingIndex, stride]);

  const slots: ReactNode[] = [];
  const mounted = Array.from(
    { length: Math.max(0, carousel.last - carousel.first + 1) },
    (_, offset) => carousel.first + offset
  );
  // Scrolling leaves the focus where it was: its item stays mounted, so Confirm still opens it
  if (focusedIndex !== null && focusedIndex < count) {
    if (focusedIndex < carousel.first) mounted.unshift(focusedIndex);
    else if (focusedIndex > carousel.last) mounted.push(focusedIndex);
  }
  for (const index of mounted) {
    slots.push(
      <DomSlot
        key={index}
        index={index}
        count={count}
        x={itemExtent(index, geometry).start}
        width={itemWidth}
        height={height}
        focused={index === focusedIndex}
        renderItem={renderItem}
        onPointer={carousel.handlePointer}
      />
    );
  }
  return (
    <section
      ref={composite.ref}
      className={styles.root}
      aria-roledescription="carousel"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : label}
    >
      <div
        ref={viewport}
        className={styles.scrollViewport}
        style={{ height }}
        // While no item has the focus none is a Tab stop: the row itself is, so keys can scroll it
        tabIndex={focusedIndex === null ? 0 : undefined}
        onScroll={event => {
          if (!navigation || !count) return;
          navigation.scrolledTo(Math.round(event.currentTarget.scrollLeft / stride));
          scrolled.current = navigation.position().leading;
        }}
      >
        <ul
          className={styles.scrollTrack}
          style={{ width: count ? count * stride - gap + peek * 2 : 0 }}
        >
          {slots}
        </ul>
      </div>
    </section>
  );
}
