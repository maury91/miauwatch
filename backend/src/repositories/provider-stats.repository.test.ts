jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';

describe('ProviderStatsRepository', () => {
  const dbHelper = createTestDatabase();

  afterEach(async () => {
    await dbHelper.cleanup();
  });

  it('keeps a known category when a later search of the episode reports none', async () => {
    const db = await dbHelper.setupTestDatabase();
    const repository = db.getProviderStatsRepository();
    const search = { unit: 'e:321518:1:7', title: 's:321518', position: 7, providerIds: ['nyaa'] };

    await repository.recordSearch({ ...search, category: 'anime' });
    await repository.recordSearch({ ...search, category: null, at: new Date(Date.now() + 1000) });

    const [row] = await repository.searchesOf('s:321518');
    expect(row).toMatchObject({ providerId: 'nyaa', category: 'anime' });
    expect(await repository.latestOf('anime', 10)).toHaveLength(1);
  });
});
