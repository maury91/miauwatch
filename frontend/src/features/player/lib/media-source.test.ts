import { afterEach, describe, expect, it, vi } from 'vitest';

import { mediaSourceClass } from './media-source';

describe('mediaSourceClass', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('prefers the ordinary MediaSource, which leaves AirPlay on, where both exist', () => {
    const ordinary = class {};
    const managed = class {};
    vi.stubGlobal('MediaSource', ordinary);
    vi.stubGlobal('ManagedMediaSource', managed);
    expect(mediaSourceClass()).toBe(ordinary);
    vi.stubGlobal('MediaSource', undefined);
    expect(mediaSourceClass()).toBe(managed);
  });
});
