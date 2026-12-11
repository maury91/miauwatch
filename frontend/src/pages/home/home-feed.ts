import type { ListDto } from '@miauwatch/backend';
import type { Translate } from '@shared/i18n/translate';

/** The frontend-owned row of unfinished titles; its cards come from progress, not from a list. */
export const CONTINUE_CATEGORY = {
  name: 'Continue watching',
  slug: 'continue-watching',
  description: 'Pick up where you left off',
  url: '/continue-watching',
};

export type ContinueCategory = typeof CONTINUE_CATEGORY;

/** Home rows in display order: Continue watching first when it has cards, then the lists. */
export function composeHomeCategories<T>(
  lists: readonly T[],
  hasContinueWatching: boolean
): Array<T | ContinueCategory> {
  return hasContinueWatching ? [CONTINUE_CATEGORY, ...lists] : [...lists];
}

/**
 * A row's name in the interface language: Continue watching and the rows the server labels
 * (Top picks, Because you watched …, a genre's row), else the name the server gave.
 */
export function homeRowName(
  category: Pick<ListDto, 'label' | 'name' | 'slug'>,
  t: Translate
): string {
  if (category.slug === CONTINUE_CATEGORY.slug) return t('home.continueWatching');
  const label = category.label;
  if (!label) return category.name;
  switch (label.key) {
    case 'becauseYouWatched':
    case 'becauseYouLoved':
      return t(`home.row.${label.key}`, { title: label.title });
    case 'genreAnime':
    case 'genreMovies':
    case 'genreShows':
      return t(`home.row.${label.key}`, { genre: label.genre });
    default:
      return t(`home.row.${label.key}`);
  }
}
