import { CARD_IMAGE_LANGUAGES } from '@miauwatch/service-contracts/card-image/v1';
import { INTERFACE_LANGUAGES } from '@shared/i18n';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { artworkUrl, cardImageUrl, formatRuntime, getImageUrl } from './media.utils';

afterEach(() => vi.unstubAllGlobals());

describe('artwork sizing', () => {
  it('resizes TMDB-layout URLs on any image host while preserving other assets', () => {
    expect(getImageUrl('https://image.tmdb.org/t/p/original/image.jpg', 'w300')).toBe(
      'https://image.tmdb.org/t/p/w300/image.jpg'
    );
    expect(getImageUrl('http://127.0.0.1:3001/t/p/original/image.jpg', 'w300')).toBe(
      'http://127.0.0.1:3001/t/p/w300/image.jpg'
    );
    expect(getImageUrl('/image.jpg', 'w300')).toBe('https://image.tmdb.org/t/p/w300/image.jpg');
    for (const asset of ['/assets/image.jpg', 'https://example.com/image.jpg', '']) {
      expect(getImageUrl(asset, 'w300')).toBe(asset);
    }
  });

  it('selects a size for each use and pixel density', () => {
    vi.stubGlobal('devicePixelRatio', 1);
    expect(artworkUrl('/image.jpg', 'card', 253)).toContain('/w300/');
    expect(artworkUrl('/image.jpg', 'logo', 280)).toContain('/w300/');
    expect(artworkUrl('/image.jpg', 'backdrop', 1280)).toContain('/w1280/');
    expect(artworkUrl('/image.jpg', 'still', 253)).toContain('/w300/');
    vi.stubGlobal('devicePixelRatio', 2);
    expect(artworkUrl('/image.jpg', 'card', 253)).toContain('/w780/');
    expect(artworkUrl('/image.jpg', 'logo', 280)).toContain('/w500/');
    expect(artworkUrl('/image.jpg', 'backdrop', 1280)).toContain('/original/');
  });
});

describe('card images', () => {
  it('asks for the title in the interface language, and room for a line of text over it', () => {
    expect(cardImageUrl('movie', 7, 4, 253, 'it')).toMatch(
      /\/movie\/7\/sm\.webp\?rev=4\.\d+&lang=it$/u
    );
    expect(cardImageUrl('tv', 7, 4, 253, 'en', true)).toMatch(/&lang=en&overlaid=1$/u);
  });

  it('covers every interface language', () => {
    expect([...CARD_IMAGE_LANGUAGES]).toEqual([...INTERFACE_LANGUAGES]);
  });
});

describe('runtime formatting', () => {
  it('shows hours and minutes, dropping empty parts', () => {
    expect(formatRuntime(131)).toBe('2h 11m');
    expect(formatRuntime(120)).toBe('2h');
    expect(formatRuntime(45)).toBe('45m');
  });
});

describe('artworkUrl caching', () => {
  it('returns the same URL for repeated requests and a different one per size', () => {
    const card = artworkUrl('/cached.jpg', 'card', 253);
    expect(artworkUrl('/cached.jpg', 'card', 253)).toBe(card);
    expect(artworkUrl('/cached.jpg', 'still', 253)).toBe(card);
    expect(artworkUrl('/cached.jpg', 'logo', 600)).toContain('/w500/');
    expect(artworkUrl('', 'card', 253)).toBe('');
  });
});
