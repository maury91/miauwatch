import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Carousel } from './Carousel';
import { useCarouselNavigation } from './carouselNavigation';

const geometry = { itemWidth: 100, gap: 10, perPage: 3, peek: 16, contentWidth: 320 };

const setupTest = (initialIndex = 0) => {
  const { result } = renderHook(() =>
    useCarouselNavigation({ count: 40, perPage: 3, paging: 'item' }, initialIndex)
  );
  const navigation = result.current;
  const { container } = render(
    <Carousel
      label="Movies"
      count={40}
      geometry={geometry}
      overscan={2}
      navigation={navigation}
      nativeScroll
      renderItem={index => <button>{`Item ${index}`}</button>}
    />
  );
  const scroller = container.querySelector<HTMLElement>('section > div')!;
  const mounted = () => [...container.querySelectorAll('li')].map(item => item.textContent);
  return { navigation, scroller, mounted };
};

describe('Carousel scrolled natively', () => {
  it('mounts the items scrolled to and keeps the focused item', () => {
    const { navigation, scroller, mounted } = setupTest();
    expect(mounted()).toEqual(['Item 0', 'Item 1', 'Item 2', 'Item 3', 'Item 4']);

    scroller.scrollLeft = 1125;
    fireEvent.scroll(scroller);

    expect(navigation.position()).toEqual({ focused: 0, leading: 10 });
    expect(mounted()[0]).toBe('Item 8');
    // The finger decides where the track is: nothing snaps it to an item
    expect(scroller.scrollLeft).toBe(1125);
  });

  it('opens on the remembered item and scrolls to one a key reaches', () => {
    const { navigation, scroller } = setupTest(12);
    expect(scroller.scrollLeft).toBe(12 * 110);

    act(() => void navigation.move(1));

    expect(scroller.scrollLeft).toBe(13 * 110);
  });
});
