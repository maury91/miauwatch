jest.mock('@logger');
jest.unmock('@database/database');
jest.mock('parse-torrent', () => ({ __esModule: true, default: jest.fn() }));

import { createTestDatabase } from '@__test-utils__/database.helpers';
import { TestDataFactory } from '@__test-utils__/test-data.factory';
import { configureFakerSeed } from '@__test-utils__/utils';
import { logger } from '@logger';
import parseTorrent from 'parse-torrent';

import { MovieSource } from '@entities/movie-source.entity';

import { resetPackMovieFiles } from './reset-pack-movie-files.migration';

describe('resetPackMovieFiles', () => {
  const dbHelper = createTestDatabase();

  beforeAll(() => {
    configureFakerSeed();
  });

  afterEach(async () => {
    await dbHelper.cleanup();
  });

  it('forgets the files chosen in packs and keeps the others', async () => {
    const db = await dbHelper.setupTestDatabase();
    const factory = new TestDataFactory(db);
    const [first, second] = [await factory.createTestMovie(), await factory.createTestMovie()];
    const lists: Record<string, Array<{ path: string; length: number }>> = {
      pack: [
        { path: 'P/A.mkv', length: 100 },
        { path: 'P/B.mkv', length: 200 },
      ],
      single: [{ path: 'S/A.mkv', length: 100 }],
    };
    jest
      .mocked(parseTorrent)
      .mockImplementation(async file => ({ files: lists[String(file)] }) as never);
    const source = (letter: string, file?: string) =>
      factory.createTestContentSource(first.id, {
        hash: letter.repeat(40),
        file: file ? Buffer.from(file) : undefined,
      });
    const pack = await source('a', 'pack');
    const single = await source('b', 'single');
    const unknownShared = await source('c');
    const unknown = await source('d');
    const repository = db.getContentSourceRepository();
    await repository.linkMovie(second.id, single.id);
    await repository.linkMovie(second.id, unknownShared.id);
    const all = [pack, single, unknownShared, unknown];
    for (const { id } of all) await repository.setMovieVideoFilePath(first.id, id, 'P/B.mkv');

    await resetPackMovieFiles({ db, logger });
    await resetPackMovieFiles({ db, logger });

    const kept = await db.getRepository(MovieSource).findBy({ movieId: first.id });
    const pathOf = (id: number) => kept.find(link => link.sourceId === id)?.videoFilePath;
    expect(all.map(({ id }) => pathOf(id))).toEqual([null, 'P/B.mkv', null, 'P/B.mkv']);
  });
});
