import { ErrorWithStatus } from '@errors/error-with-status.error';
import type { MovieRepository } from '@repositories/movie.repository';

import { matchMovieFile, type MovieNames, packedFilms } from './movie-file-matcher';
import type { SearchTitlesService } from './search-titles.service';
import { mainVideoPath } from './video-files';

/** How long a movie's names are reused: a start checks many sources at once. */
const NAMES_TTL_MS = 10 * 60_000;
const NAMES_LIMIT = 200;

/** A movie's names; `complete` unless a language's title could not be had. */
type KnownNames = MovieNames & { complete: boolean };

/** Finds a movie's file in a source, by the movie's titles and year when it holds several films. */
export class MovieFileService {
  private readonly names = new Map<number, { expiresAt: number; names: Promise<KnownNames> }>();

  constructor(
    private readonly movies: Pick<MovieRepository, 'findById'>,
    private readonly searchTitles: Pick<SearchTitlesService, 'titlesFor'>,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * The path of the movie's video, null when none is (or none in a pack is clearly) the movie.
   * Throws when a pack can't be judged: a title that couldn't be looked up may be the one it uses.
   */
  async pathIn(
    movieId: number,
    files: ReadonlyArray<{ path: string; length: number }>
  ): Promise<string | null> {
    if (!packedFilms(files)) return mainVideoPath(files);
    const names = await this.namesOf(movieId);
    const path = matchMovieFile(files, names);
    if (!path && !names.complete)
      throw new ErrorWithStatus(
        "The movie's titles could not all be looked up",
        'source_file_unavailable'
      );
    return path;
  }

  private namesOf(movieId: number): Promise<KnownNames> {
    const cached = this.names.get(movieId);
    if (cached && cached.expiresAt > this.now()) return cached.names;
    const names = this.loadNames(movieId);
    if (this.names.size >= NAMES_LIMIT) this.names.clear();
    this.names.set(movieId, { expiresAt: this.now() + NAMES_TTL_MS, names });
    const forget = () => {
      if (this.names.get(movieId)?.names === names) this.names.delete(movieId);
    };
    names.then(({ complete }) => {
      if (!complete) forget();
    }, forget);
    return names;
  }

  private async loadNames(movieId: number): Promise<KnownNames> {
    const movie = await this.movies.findById(movieId);
    if (!movie) return { titles: [], year: null, complete: true };
    let complete = true;
    const localized = await this.searchTitles.titlesFor(
      'movie',
      movie.mediaId,
      movie.title,
      undefined,
      () => {
        complete = false;
      }
    );
    return {
      titles: [movie.title, ...localized],
      year: Number(movie.releaseDate?.slice(0, 4)) || null,
      complete,
    };
  }
}
