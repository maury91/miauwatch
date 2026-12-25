jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import { TestDataFactory } from '@__test-utils__/test-data.factory';
import { configureFakerSeed } from '@__test-utils__/utils';
import { logger } from '@logger';

import { ContentSource } from '@entities/content-source.entity';

import { mergeNorwegianCodes } from './merge-norwegian-codes.migration';

describe('mergeNorwegianCodes', () => {
  const dbHelper = createTestDatabase();

  beforeAll(() => {
    configureFakerSeed();
  });

  afterEach(async () => {
    await dbHelper.cleanup();
  });

  it('records Bokmål and Nynorsk as Norwegian, once, and nothing else', async () => {
    const db = await dbHelper.setupTestDatabase();
    const factory = new TestDataFactory(db);
    const repository = db.getRepository(ContentSource);
    const probed = async (audioLangProbed: string[] | null, subLangProbed: string[] | null) => {
      const { id } = await factory.createTestContentSource(null);
      await repository.update(id, { audioLangProbed, subLangProbed });
      return async () => {
        const source = await repository.findOneByOrFail({ id });
        return [source.audioLangProbed, source.subLangProbed];
      };
    };
    const norwegian = await probed(['en', 'nb'], ['nb', 'no', 'nn', 'sv']);
    const subtitled = await probed(null, ['nn']);
    const other = await probed(['en'], ['da']);

    await mergeNorwegianCodes({ db, logger });
    await mergeNorwegianCodes({ db, logger });

    expect(await norwegian()).toEqual([
      ['en', 'no'],
      ['no', 'sv'],
    ]);
    expect(await subtitled()).toEqual([null, ['no']]);
    expect(await other()).toEqual([['en'], ['da']]);
  });
});
