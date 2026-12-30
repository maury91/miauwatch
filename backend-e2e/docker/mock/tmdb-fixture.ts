/** The image languages the app asked for when its older details recordings were made. */
const RECORDED_IMAGE_LANGUAGES = 'en,null';

/**
 * The recordings that can answer a TMDB details request whatever image languages it names, best
 * first: one with every language, then one with the languages the app used to ask for. Not the
 * second while `recording`: it lacks the other languages' images, which are then fetched.
 */
export function tmdbFixtureQueries(
  path: string,
  query: Record<string, string>,
  recording = false
): Record<string, string>[] {
  if (
    !/^\/3\/(movie|tv)\/\d+$/.test(path) ||
    !query.include_image_language ||
    !query.append_to_response?.split(',').includes('images')
  )
    return [];
  const { include_image_language: _language, ...recorded } = query;
  if (recording) return [recorded];
  return [recorded, { ...recorded, include_image_language: RECORDED_IMAGE_LANGUAGES }];
}

export function filterTmdbImages(data: unknown, languages: string, language = 'en'): unknown {
  if (!data || typeof data !== 'object') return data;
  const detail = data as { images?: Record<string, unknown> };
  if (!detail.images) return data;
  const allowed = new Set(
    [language, ...languages.split(',')].map(value => value.trim().toLowerCase().split('-')[0])
  );
  return {
    ...detail,
    images: Object.fromEntries(
      Object.entries(detail.images).map(([key, value]) => [
        key,
        Array.isArray(value)
          ? value.filter(image => allowed.has(image.iso_639_1 ?? 'null'))
          : value,
      ])
    ),
  };
}
