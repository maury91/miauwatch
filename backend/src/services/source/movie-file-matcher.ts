import { isVideoFile, mainVideoPath } from './video-files';

/** What tells a movie's file from the others in a pack. */
export interface MovieNames {
  /** Its title in every language known, the catalog's first. */
  titles: string[];
  /** The year it came out. */
  year: number | null;
}

type ListedFile = { path: string; length: number };

/** The smallest share of the largest video for a second one to be a film, not an extra. */
const FILM_SHARE = 0.25;
/** The same once the source is known to be a pack: old films in one are much smaller copies. */
const PACKED_FILM_SHARE = 0.05;

/** Files beside a film: never the film, whatever their size. */
const EXTRA =
  /(?:^|[^\p{L}])(?:sample|trailers?|featurettes?|extras?|bonus|making[ ._-]of|behind[ ._-]the[ ._-]scenes|deleted[ ._-]scenes)(?:$|[^\p{L}])/iu;

/** Where a release name stops naming the film and starts describing the copy. */
const COPY_TAG =
  /(?:^|[^\p{L}\p{N}])(?:\d{3,4}[pi]|[48]k|uhd|hdr\d*|blu[ ._-]?ray|b[dr]rip|dvd(?:rip|\d)?|web(?:[ ._-]?dl|rip)?|hdtv|hdrip|remux|xvid|divx|[xh][ ._]?26[45]|hevc|avc|av1|ac3|e-?ac-?3|dts|aac|ita|eng|multi|dual|sub)(?=$|[^\p{L}\p{N}])/iu;

/** Words that tell no film of a series from another. */
const NEUTRAL_WORDS = new Set(
  (
    'a an and at by for from in of on or the to with ' +
    'e ed il lo la i gli le l un una di del dello della dei degli delle da in con su per ' +
    'el los las y de en et les des du der die das und o os ' +
    'movie film part parte chapter episode vol volume ' +
    'remastered extended directors director cut edition uncut unrated theatrical imax special ' +
    'anniversary restored complete version'
  ).split(' ')
);

/** Not `I`, which is also an Italian article and an English word. */
const ROMAN: Record<string, string> = {
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
};

/** Lowercase words without accents ("Philosopher's" is one, "L'ordine" two); numbers alike however written. */
function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’`](?=s(?:$|[^\p{L}]))/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(word => ROMAN[word] ?? (/^\d+$/.test(word) ? String(Number(word)) : word));
}

const isNumber = (word: string) => /^\d+$/.test(word);
const isYear = (word: string) => /^(?:19|20)\d\d$/.test(word);

const isFilm = (file: ListedFile) => isVideoFile(file.path) && !EXTRA.test(file.path);

/**
 * The films of a source holding several ("Harry Potter Saga Completa"), or null when it holds
 * one: a lone film with its sample and extras is no pack.
 */
export function packedFilms<T extends ListedFile>(files: readonly T[]): T[] | null {
  const films = files.filter(isFilm);
  const largest = films.reduce((most, file) => Math.max(most, file.length), 0);
  const atLeast = (share: number) => films.filter(file => file.length >= largest * share);
  return atLeast(FILM_SHARE).length > 1 ? atLeast(PACKED_FILM_SHARE) : null;
}

/**
 * The file of a source a movie plays: the largest video, or, in a pack of films, the one named
 * after the movie. Null when no file of a pack is clearly the movie: another film must never play
 * in its place.
 */
export function matchMovieFile(files: readonly ListedFile[], movie: MovieNames): string | null {
  const films = packedFilms(files);
  if (!films) return mainVideoPath(files);

  const titles = movie.titles.map(words).filter(title => title.length);
  const titleWords = new Set(titles.flat());

  const candidates = films.flatMap(film => {
    const names = ownNames(film.path, films);
    // The nearest name that gives a year decides: a folder's only when the file gives none.
    const years = names
      .map(name => words(name).filter(word => isYear(word) && !titleWords.has(word)))
      .find(found => found.length);
    const distance =
      movie.year && years
        ? Math.min(...years.map(year => Math.abs(Number(year) - movie.year!)))
        : null;
    // Release dates differ by a year between countries, no more.
    if (distance !== null && distance > 1) return [];
    // The nearest name that holds a title decides, too: "The Matrix/The Matrix Reloaded.mkv".
    const fit =
      names.map(name => bestFit(name, titles, titleWords)).find(found => found !== 'none') ??
      'none';
    return [{ film, distance, fit }];
  });

  const largestOf = (matches: typeof candidates) => {
    const exact = matches.filter(({ distance }) => distance === 0);
    return mainVideoPath((exact.length ? exact : matches).map(({ film }) => film));
  };
  const named = candidates.filter(({ fit }) => fit === 'title');
  if (named.length) return largestOf(named);
  const mixed = candidates.filter(({ fit, distance }) => fit === 'mixed' && distance !== null);
  if (mixed.length) return largestOf(mixed);

  // Misspelled ("the Globet of Fire"): its year decides when every file gives one, no other has
  // the same and the file has most of a title's words. Sharing a series' name is not enough: "The
  // Matrix Revolutions" came out the same year as "The Matrix Reloaded".
  const sameYear = candidates.filter(({ distance }) => distance === 0);
  if (sameYear.length !== 1 || candidates.some(({ distance }) => distance === null)) return null;
  const [{ film, fit }] = sameYear;
  if (fit === 'other') return null;
  const held = new Set(words(film.path.split('/').at(-1)!));
  const holdsMost = titles.map(distinctive).some(title => {
    const found = title.filter(word => held.has(word));
    return found.some(word => !isNumber(word)) && found.length > title.length / 2;
  });
  return holdsMost ? film.path : null;
}

/** The names a file carries, nearest first: its own, then its folders' that not every film shares. */
function ownNames(path: string, films: readonly ListedFile[]): string[] {
  const segments = path.split('/');
  const names = [segments.at(-1)!.replace(/\.[^.]+$/, '')];
  for (let depth = segments.length - 1; depth > 0; depth--) {
    const folder = segments.slice(0, depth).join('/') + '/';
    if (films.every(film => film.path.startsWith(folder))) break;
    names.push(segments[depth - 1]);
  }
  return names;
}

/** The words that tell a title; all of them for one made only of common words ("The Cut"). */
function distinctive(title: string[]): string[] {
  const own = title.filter(word => !NEUTRAL_WORDS.has(word));
  return own.length ? own : title;
}

/**
 * How a name fits a title:
 * - `title`: it says nothing else
 * - `mixed`: other words stand between the title's, as in a name giving it in two languages
 *   ("Harry Potter 2 e la camera dei segreti - the Chamber of Secrets"); its year must confirm it
 * - `other`: words before or after make it another title ("The Matrix Reloaded", "Up in the
 *   Air"), whatever its year
 * - `none`: it does not hold the title
 */
type Fit = 'mixed' | 'none' | 'other' | 'title';
const FITS: Fit[] = ['title', 'mixed', 'other', 'none'];

/** A name's best fit to any of the titles. */
function bestFit(name: string, titles: string[][], known: ReadonlySet<string>): Fit {
  const fits = titles.map(title => fitOf(name, title, known));
  return FITS.find(fit => fits.includes(fit)) ?? 'none';
}

/** Only what comes before the year and the copy's tags names the film. */
function fitOf(
  name: string,
  title: string[],
  /** The words of all the titles: a name may give two of them. */
  known: ReadonlySet<string>
): Fit {
  const needed = distinctive(title);
  // Group and site tags: "[Group] Film", "www.site.org - Film".
  const text = name.replace(/^\s*\[[^\]]*\]\s*/, '').replace(/^\s*www\.\S+\s*-\s*/i, '');
  const all = words(text);
  const positions = needed.map(word => all.indexOf(word));
  if (positions.includes(-1)) return 'none';
  const start = Math.min(...positions);
  const end = Math.max(...positions);

  const tag = COPY_TAG.exec(text);
  const tagAt = tag ? words(text.slice(0, tag.index)).length : all.length;
  const yearAt = all.findIndex(word => isYear(word) && !known.has(word));
  const describes = Math.max(end + 1, Math.min(tagAt, yearAt < 0 ? all.length : yearAt));

  let mixed = false;
  for (const [index, word] of all.slice(0, describes).entries()) {
    if (needed.includes(word)) continue;
    if (isNumber(word)) {
      // After the title it names a sequel ("Shrek 2"); before its end, the film's place in the
      // series ("Harry Potter 2 e la camera dei segreti"), unless the title is too short to tell
      // ("2 Fast 2 Furious").
      if (index > end && word !== '1') return 'other';
      if (index > start && index < end && needed.length < 3) mixed = true;
    } else if (!NEUTRAL_WORDS.has(word) && !known.has(word)) {
      if (index < start || index > end) return 'other';
      mixed = true;
    }
  }
  return mixed ? 'mixed' : 'title';
}
