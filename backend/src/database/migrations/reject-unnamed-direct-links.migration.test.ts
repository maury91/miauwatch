jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import { TestDataFactory } from '@__test-utils__/test-data.factory';
import { configureFakerSeed } from '@__test-utils__/utils';
import { logger } from '@logger';

import { ContentSource } from '@entities/content-source.entity';

import { rejectUnnamedDirectLinks } from './reject-unnamed-direct-links.migration';

describe('rejectUnnamedDirectLinks', () => {
  const dbHelper = createTestDatabase();

  beforeAll(() => {
    configureFakerSeed();
  });

  afterEach(async () => {
    await dbHelper.cleanup();
  });

  it('sets aside direct links not named as a video, and nothing else', async () => {
    const db = await dbHelper.setupTestDatabase();
    const factory = new TestDataFactory(db);
    const repository = db.getRepository(ContentSource);
    const stored = async (transport: 'http' | 'torrent', filename: string | null) => {
      const { id } = await factory.createTestContentSource(null);
      await repository.update(id, { transport, filename });
      const { hasVideo: before } = await repository.findOneByOrFail({ id });
      return async () => {
        const { hasVideo } = await repository.findOneByOrFail({ id });
        return hasVideo === before ? 'kept' : hasVideo;
      };
    };
    const wrongLine = await stored('http', 'Hindi');
    const cutShort = await stored('http', 'Prisoners (2013) 1080p.m');
    const video = await stored('http', 'Heat.1995.1080p.mkv');
    const unnamed = await stored('http', null);
    const torrent = await stored('torrent', 'Hindi');

    await rejectUnnamedDirectLinks({ db, logger });

    expect(await wrongLine()).toBe(false);
    expect(await cutShort()).toBe(false);
    expect(await video()).toBe('kept');
    expect(await unnamed()).toBe('kept');
    expect(await torrent()).toBe('kept');
  });
});
