jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import { TestDataFactory } from '@__test-utils__/test-data.factory';
import { configureFakerSeed } from '@__test-utils__/utils';
import { logger } from '@logger';

import { ContentSource } from '@entities/content-source.entity';

import { dropAssumedDirectAudio } from './drop-assumed-direct-audio.migration';

describe('dropAssumedDirectAudio', () => {
  const dbHelper = createTestDatabase();

  beforeAll(() => {
    configureFakerSeed();
  });

  afterEach(async () => {
    await dbHelper.cleanup();
  });

  it('takes the assumed English off direct links that name another language, and nothing else', async () => {
    const db = await dbHelper.setupTestDatabase();
    const factory = new TestDataFactory(db);
    const repository = db.getRepository(ContentSource);
    const estimated = async (transport: 'http' | 'torrent', audioLangEstimate: string[] | null) => {
      const { id } = await factory.createTestContentSource(null);
      await repository.update(id, { transport, audioLangEstimate });
      return async () => (await repository.findOneByOrFail({ id })).audioLangEstimate;
    };
    const italian = await estimated('http', ['it', 'fr', 'en']);
    const unnamed = await estimated('http', ['en']);
    const japanese = await estimated('http', ['ja', 'it']);
    const unknown = await estimated('http', null);
    const torrent = await estimated('torrent', ['it', 'en']);

    await dropAssumedDirectAudio({ db, logger });

    expect(await italian()).toEqual(['it', 'fr']);
    expect(await unnamed()).toEqual(['en']);
    expect(await japanese()).toEqual(['ja', 'it']);
    expect(await unknown()).toBeNull();
    expect(await torrent()).toEqual(['it', 'en']);
  });
});
