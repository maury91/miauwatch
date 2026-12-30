import { describe, expect, it } from 'bun:test';
import { filterTmdbImages, tmdbFixtureQueries } from './tmdb-fixture';

describe('TMDB recorded image language replay', () => {
  it('reuses only details recordings and preserves other query parameters', () => {
    const query = {
      append_to_response: 'translations,images',
      language: 'en',
      include_image_language: 'en,it,lt,null',
    };
    // One recorded with every language first, then one with the languages asked for before
    expect(tmdbFixtureQueries('/3/movie/550', query)).toEqual([
      { append_to_response: 'translations,images', language: 'en' },
      {
        append_to_response: 'translations,images',
        language: 'en',
        include_image_language: 'en,null',
      },
    ]);
    // Recording: one without the other languages would keep them from being fetched
    expect(tmdbFixtureQueries('/3/movie/550', query, true)).toEqual([
      { append_to_response: 'translations,images', language: 'en' },
    ]);
    expect(tmdbFixtureQueries('/3/tv/100', query)).toHaveLength(2);
    expect(tmdbFixtureQueries('/3/movie/popular', query)).toEqual([]);
    expect(tmdbFixtureQueries('/3/movie/550', { language: 'en' })).toEqual([]);
  });
  it('filters images without mutating the recording', () => {
    const data = {
      title: 'Movie',
      images: { logos: [{ iso_639_1: 'en' }, { iso_639_1: null }, { iso_639_1: 'fr' }] },
    };
    expect(filterTmdbImages(data, 'en,null')).toEqual({
      title: 'Movie',
      images: { logos: [{ iso_639_1: 'en' }, { iso_639_1: null }] },
    });
    expect(data.images.logos).toHaveLength(3);
  });
  it.each([
    ['null', 'en-US', ['en', null]],
    ['en-US,null', 'en-US', ['en', null]],
    ['fr-CA,null', 'en-US', ['en', null, 'fr']],
    ['en-US', 'fr-CA', ['en', 'fr']],
  ])('combines base and additional image languages: %s + %s', (additional, base, expected) => {
    const data = {
      images: {
        logos: [{ iso_639_1: 'en' }, { iso_639_1: null }, { iso_639_1: 'fr' }, { iso_639_1: 'de' }],
      },
    };
    expect(filterTmdbImages(data, additional, base)).toEqual({
      images: { logos: expected.map(iso_639_1 => ({ iso_639_1 })) },
    });
    expect(data.images.logos).toHaveLength(4);
  });
});
