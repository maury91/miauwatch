jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import { TestDataFactory } from '@__test-utils__/test-data.factory';
import { configureFakerSeed } from '@__test-utils__/utils';
import { logger } from '@logger';
import { Language } from '@miauwatch/source-metadata-extractor';

import { ContentSource } from '@entities/content-source.entity';

import { reestimateDutchAudio } from './reestimate-dutch-audio.migration';

describe('reestimateDutchAudio', () => {
  const dbHelper = createTestDatabase();

  beforeAll(() => {
    configureFakerSeed();
  });

  afterEach(async () => {
    await dbHelper.cleanup();
  });

  it('forgets the estimate of torrents that name Dutch without Dutch audio, and nothing else', async () => {
    const db = await dbHelper.setupTestDatabase();
    const factory = new TestDataFactory(db);
    const repository = db.getRepository(ContentSource);
    const estimated = async (
      transport: 'http' | 'torrent',
      languages: Language[] | null,
      audioLangEstimate: string[]
    ) => {
      const { id } = await factory.createTestContentSource(null);
      await repository.update(id, { transport, languages, audioLangEstimate });
      return async () => (await repository.findOneByOrFail({ id })).audioLangEstimate;
    };
    const missed = await estimated('torrent', [Language.ENGLISH, Language.DUTCH], ['en']);
    const known = await estimated('torrent', [Language.DUTCH], ['nl', 'en']);
    const french = await estimated('torrent', [Language.FRENCH], ['fr', 'en']);
    const unnamed = await estimated('torrent', null, ['en']);
    const direct = await estimated('http', [Language.DUTCH], ['en']);

    await reestimateDutchAudio({ db, logger });

    expect(await missed()).toBeNull();
    expect(await known()).toEqual(['nl', 'en']);
    expect(await french()).toEqual(['fr', 'en']);
    expect(await unnamed()).toEqual(['en']);
    expect(await direct()).toEqual(['en']);
  });
});
