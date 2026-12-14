import '@testing-library/jest-dom/vitest';

import { createRequire } from 'node:module';

import { vi } from 'vitest';

/**
 * jsdom's computed styles check every declaration with css-tree, and a border value is tried as
 * a width, a style and a colour in turn: each miss builds an error with a source-mapped stack.
 * react-native-web puts border longhands on every View and Pressable, and the navigation layer
 * and testing-library's accessible names read computed styles of each one, so those checks were
 * most of a test's time (10x for a page of buttons). The check depends on its two strings only:
 * cached, it runs once per value.
 */
{
  const parsers = createRequire(createRequire(import.meta.url).resolve('jsdom'))(
    'cssstyle/lib/parsers.js'
  ) as { isValidPropertyValue: (property: string, value: unknown) => boolean };
  const validate = parsers.isValidPropertyValue;
  const known = new Map<string, boolean>();
  parsers.isValidPropertyValue = (property, value) => {
    if (typeof value !== 'string') return validate(property, value);
    const key = `${property}:${value}`;
    let valid = known.get(key);
    if (valid === undefined) known.set(key, (valid = validate(property, value)));
    return valid;
  };
}

// Mock gsap to avoid module resolution issues during unit tests
vi.mock('gsap', () => ({
  gsap: {
    set: vi.fn(),
    to: vi.fn(),
    fromTo: vi.fn(),
    timeline: vi.fn(() => ({
      set: vi.fn(),
      to: vi.fn(),
      fromTo: vi.fn(),
      play: vi.fn(),
      pause: vi.fn(),
      kill: vi.fn(),
    })),
  },
  ExpoScaleEase: {
    config: vi.fn(),
  },
}));

vi.mock('gsap/EasePack', () => ({
  ExpoScaleEase: {
    config: vi.fn(),
  },
}));

// Node 26 exposes a global localStorage accessor, so Vitest skips copying jsdom's Storage
// onto the test global. Restore jsdom's real storages instead of using a hand-rolled mock.
const jsdomWindow = (globalThis as { jsdom?: { window: Window } }).jsdom?.window;
if (jsdomWindow) {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: jsdomWindow.localStorage,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: jsdomWindow.sessionStorage,
  });
}

// A function, not an arrow: code under test constructs it with `new`
global.ResizeObserver = vi.fn().mockImplementation(function () {
  return { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
});

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation(query => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});
