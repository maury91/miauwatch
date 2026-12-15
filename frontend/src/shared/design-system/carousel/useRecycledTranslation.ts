import { useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing } from 'react-native';

const EASE = Easing.out(Easing.cubic);

/** An Animated.Value that eases to `target` whenever it changes (starting there on mount). */
export function useRecycledTranslation(target: number, duration: number, owner = 0) {
  const [value] = useState(() => new Animated.Value(target));
  // A recycled row must start at its own remembered column, even mid-animation.
  const previous = useRef({ owner, target });
  const moved = useRef(false);
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { owner, target };
    if (last.owner !== owner) {
      if (moved.current || last.target !== target) value.setValue(target);
      moved.current = false;
      return;
    }
    if (last.target === target) return;
    moved.current = true;
    Animated.timing(value, {
      toValue: target,
      duration,
      easing: EASE,
      useNativeDriver: true,
    }).start();
  }, [target, duration, owner, value]);
  return value;
}
