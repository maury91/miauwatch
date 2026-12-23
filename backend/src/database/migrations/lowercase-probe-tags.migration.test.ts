jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import { TestDataFactory } from '@__test-utils__/test-data.factory';
import { configureFakerSeed } from '@__test-utils__/utils';
import { logger } from '@logger';

import { ContentSource } from '@entities/content-source.entity';
import { MediaProbe } from '@entities/media-probe.entity';

import { lowercaseProbeTags } from './lowercase-probe-tags.migration';

const audio = (...tags: Array<Record<string, string>>) =>
  JSON.stringify({ streams: tags.map(item => ({ codec_type: 'audio', tags: item })) });

describe('lowercaseProbeTags', () => {
  const dbHelper = createTestDatabase();

  beforeAll(() => {
    configureFakerSeed();
  });

  afterEach(async () => {
    await dbHelper.cleanup();
  });

  it('corrects stored probes with capital tag names, and their sources’ languages', async () => {
    const db = await dbHelper.setupTestDatabase();
    const factory = new TestDataFactory(db);
    const movie = await factory.createTestMovie();
    const sources = db.getRepository(ContentSource);
    const add = async (hash: string, audioLangProbed: string[], ...files: string[]) => {
      const { id } = await factory.createTestContentSource(movie.id, { hash: hash.repeat(40) });
      await sources.update(id, { audioLangProbed });
      for (const [index, result] of files.entries())
        await db
          .getRepository(MediaProbe)
          .save({ sourceId: id, filePath: `${index}.mkv`, result, version: 2 });
      return id;
    };
    const capitals = await add('a', ['und'], audio({ LANGUAGE: 'hin' }, { LANGUAGE: 'eng' }));
    const untagged = await add('b', ['und'], audio({}), 'not json');
    const pack = await add('c', ['und', 'ja'], audio({ LANGUAGE: 'eng' }), audio({}));

    await lowercaseProbeTags({ db, logger });
    await lowercaseProbeTags({ db, logger });

    const probedOf = async (id: number) =>
      (await sources.findOneBy({ id }))!.audioLangProbed as string[];
    expect(await probedOf(capitals)).toEqual(['hi', 'en']);
    expect(await probedOf(untagged)).toEqual(['und']);
    expect(await probedOf(pack)).toEqual(['ja', 'en', 'und']);
    expect(await db.getMediaProbeRepository().find(capitals, '0.mkv')).toBe(
      audio({ language: 'hin' }, { language: 'eng' })
    );
  });
});
