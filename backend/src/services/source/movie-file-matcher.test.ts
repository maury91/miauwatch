import { matchMovieFile, packedFilms } from './movie-file-matcher';

const GB = 1024 ** 3;
const files = (...paths: Array<string | [string, number]>) =>
  paths.map(item =>
    typeof item === 'string' ? { path: item, length: 2 * GB } : { path: item[0], length: item[1] }
  );
const movie = (year: number | null, ...titles: string[]) => ({ year, titles });

describe('packedFilms', () => {
  it('takes a film with its sample, extras and small videos for one film', () => {
    expect(
      packedFilms(
        files(
          ['Movie (2020)/Movie.mkv', 8 * GB],
          ['Movie (2020)/Sample/movie-sample.mkv', 0.1 * GB],
          ['Movie (2020)/Extras/Making of.mkv', 4 * GB],
          ['Movie (2020)/Interview.mkv', 0.5 * GB]
        )
      )
    ).toBeNull();
  });

  it('keeps the smaller copies of older films in a pack', () => {
    expect(
      packedFilms(files(['P/A.mkv', 10 * GB], ['P/B.mkv', 9 * GB], ['P/C.avi', 0.7 * GB]))
    ).toHaveLength(3);
  });
});

describe('matchMovieFile', () => {
  it('takes the largest video of a source with one film, whatever its name', () => {
    expect(
      matchMovieFile(files(['x/abc.mkv', 5 * GB], ['x/sample.mkv', 1]), movie(2002, 'Movie'))
    ).toBe('x/abc.mkv');
  });

  const saga = 'Harry Potter Saga Completa (2001-2011) 1080p H265 AC3 ITA.ENG';
  const tail = 'AC3 ITA.ENG 1080p H265 sub ita.eng Sp33dy94-MIRCrew.mkv';
  const potter = files(
    `${saga}/Harry Potter 1 e la pietra filosofale - the Philosopher's Stone (2001) ${tail}`,
    `${saga}/Harry Potter 2 e la camera dei segreti - the Chamber of Secrets (2002) ${tail}`,
    `${saga}/Harry Potter 3 e il prigioniero di Azkaban - the Prisoner of Azkaban (2004) ${tail}`,
    [`${saga}/Harry Potter 4 il calice di fuoco - the Globet of Fire (2005) ${tail}`, 4 * GB],
    `${saga}/Harry Potter 7 e i doni della morte parte 1 - the Deathly Hallows part 1 (2010) ${tail}`,
    `${saga}/Harry Potter 8 e i doni della morte parte 2 - the Deathly Hallows part 2 (2011) ${tail}`
  );

  it.each([
    [2001, "Harry Potter and the Philosopher's Stone", 'Harry Potter 1 '],
    [2002, 'Harry Potter and the Chamber of Secrets', 'Harry Potter 2 '],
    [2004, 'Harry Potter and the Prisoner of Azkaban', 'Harry Potter 3 '],
    // Misspelled in the file name: the year tells
    [2005, 'Harry Potter and the Goblet of Fire', 'Harry Potter 4 '],
    [2010, 'Harry Potter and the Deathly Hallows: Part 1', 'Harry Potter 7 '],
    [2011, 'Harry Potter and the Deathly Hallows: Part 2', 'Harry Potter 8 '],
  ])('finds the film of %i in a saga', (year, title, start) => {
    expect(matchMovieFile(potter, movie(year, title))).toContain(`/${start}`);
  });

  it('refuses a saga without the film', () => {
    expect(
      matchMovieFile(potter, movie(2007, 'Harry Potter and the Order of the Phoenix'))
    ).toBeNull();
  });

  it('finds a film by its title in another language, without years', () => {
    const pack = files(
      ['HP/Harry Potter e la camera dei segreti.mkv', GB],
      ['HP/Harry Potter e il calice di fuoco.mkv', 2 * GB]
    );
    const titles = [
      'Harry Potter and the Chamber of Secrets',
      'Harry Potter e la camera dei segreti',
    ];
    expect(matchMovieFile(pack, movie(2002, ...titles))).toBe(pack[0].path);
    expect(matchMovieFile(pack, movie(2002, titles[0]))).toBeNull();
  });

  it.each([
    [
      'with years',
      files('T/The.Matrix.1999.1080p.mkv', 'T/The.Matrix.Reloaded.2003.1080p.mkv', [
        'T/The.Matrix.Revolutions.2003.1080p.mkv',
        3 * GB,
      ]),
    ],
    [
      'without years',
      files('T/01 - The Matrix.mkv', 'T/02 - The Matrix Reloaded.mkv', [
        'T/03 - The Matrix Revolutions.mkv',
        3 * GB,
      ]),
    ],
    [
      'with the names on the folders',
      files('T/The Matrix (1999)/a.mkv', 'T/The Matrix Reloaded (2003)/b.mkv', [
        'T/The Matrix Revolutions (2003)/c.mkv',
        3 * GB,
      ]),
    ],
  ])('tells a first film from its sequels %s', (_, pack) => {
    expect(matchMovieFile(pack, movie(1999, 'The Matrix'))).toBe(pack[0].path);
    expect(matchMovieFile(pack, movie(2003, 'The Matrix Reloaded'))).toBe(pack[1].path);
    expect(matchMovieFile(pack, movie(2003, 'The Matrix Revolutions'))).toBe(pack[2].path);
    // The first film is not in this one
    expect(matchMovieFile(pack.slice(1), movie(1999, 'The Matrix'))).toBeNull();
  });

  it('tells numbered sequels apart, in digits or Roman numerals', () => {
    const shrek = files('S/Shrek.mkv', ['S/Shrek 2.mkv', 3 * GB], 'S/Shrek the Third.mkv');
    expect(matchMovieFile(shrek, movie(2001, 'Shrek'))).toBe('S/Shrek.mkv');
    expect(matchMovieFile(shrek, movie(2004, 'Shrek 2'))).toBe('S/Shrek 2.mkv');
    const godfather = files('G/The Godfather Part 1.mkv', ['G/The Godfather Part II.mkv', 3 * GB]);
    expect(matchMovieFile(godfather, movie(1972, 'The Godfather'))).toBe(godfather[0].path);
    expect(matchMovieFile(godfather, movie(1974, 'The Godfather Part II'))).toBe(godfather[1].path);
  });

  it('keeps a year that is part of the title apart from the release year', () => {
    const pack = files('B/Blade.Runner.1982.Final.Cut.mkv', [
      'B/Blade.Runner.2049.2017.mkv',
      3 * GB,
    ]);
    expect(matchMovieFile(pack, movie(1982, 'Blade Runner'))).toBe(pack[0].path);
    expect(matchMovieFile(pack, movie(2017, 'Blade Runner 2049'))).toBe(pack[1].path);
  });

  it('refuses a remake of the same title', () => {
    const pack = files('D/Dune.1984.mkv', 'D/Dune.Part.Two.2024.mkv');
    expect(matchMovieFile(pack, movie(2021, 'Dune'))).toBeNull();
  });

  it('takes the largest of two copies of the film', () => {
    const pack = files('M/Movie 2020 1080p.mkv', ['M/Movie 2020 2160p.mkv', 4 * GB]);
    expect(matchMovieFile(pack, movie(2020, 'Movie'))).toBe(pack[1].path);
  });

  it.each([
    ['Saw V', 'P/Saw.5.mkv', 'P/Saw.6.mkv'],
    ['Saw 5', 'P/Saw.V.mkv', 'P/Saw.VI.mkv'],
    ['Saw X', 'P/Saw.10.mkv', 'P/Saw.6.mkv'],
  ])('reads %s in digits or Roman numerals', (title, wanted, other) => {
    expect(matchMovieFile(files(wanted, [other, 3 * GB]), movie(null, title))).toBe(wanted);
  });

  it('refuses two copies of a sequel', () => {
    const pack = files('P/The.Matrix.Reloaded.1080p.mkv', [
      'P/The.Matrix.Reloaded.2160p.mkv',
      4 * GB,
    ]);
    expect(matchMovieFile(pack, movie(1999, 'The Matrix'))).toBeNull();
    expect(matchMovieFile(pack, movie(2003, 'The Matrix Reloaded'))).toBe(pack[1].path);
  });

  it.each([
    ['Up', 2009, ['P/Up.in.the.Air.2009.mkv', 'P/Other.2009.mkv']],
    // The only film of the year: the year alone must not bring it back
    ['Up', 2009, ['P/Up.in.the.Air.2009.mkv', 'P/Other.2010.mkv']],
    ['The Matrix Reloaded', 2003, ['P/The.Matrix.1999.mkv', 'P/The.Matrix.Revolutions.2003.mkv']],
    ['Fast & Furious', 2009, ['P/2 Fast 2 Furious.mkv', 'P/Fast Five.mkv']],
  ])('refuses another title that shares words with %s', (title, year, paths) => {
    expect(matchMovieFile(files(...paths), movie(year, title))).toBeNull();
  });

  it('refuses a pack of unrelated films, even with one of the same year', () => {
    const pack = files('Best/Spider-Man (2002).mkv', 'Best/Gladiator (2000).mkv');
    expect(matchMovieFile(pack, movie(2002, 'The Pianist'))).toBeNull();
  });
});
