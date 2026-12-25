import { ContentSource } from '@entities/content-source.entity';
import { streamLanguageCode } from '@utils/stream-language.util';

import type { Migration } from './migration.types';

/**
 * Tracks tagged Bokmål or Nynorsk were recorded as `nb` and `nn`, and are now read as `no`, as the
 * other Norwegian ones: rename those recorded, so a viewer's Norwegian finds them.
 */
export const mergeNorwegianCodes: Migration = async ({ db, logger }) => {
  const sources = await db
    .getRepository(ContentSource)
    .createQueryBuilder('cs')
    .select(['cs.id', 'cs.audioLangProbed', 'cs.subLangProbed'])
    .where(
      ['audio_lang_probed', 'sub_lang_probed']
        .flatMap(column => ['nb', 'nn'].map(code => `cs.${column} LIKE '%"${code}"%'`))
        .join(' OR ')
    )
    .getMany();
  const merged = (codes: string[] | null | undefined) =>
    codes ? [...new Set(codes.map(streamLanguageCode))] : codes;
  if (!sources.length) return;
  await db.transaction(async manager => {
    for (const { id, audioLangProbed, subLangProbed } of sources)
      await manager.update(ContentSource, id, {
        audioLangProbed: merged(audioLangProbed),
        subLangProbed: merged(subLangProbed),
      });
  });
  logger.info('Migrations', `Merged the Norwegian languages of ${sources.length} sources`);
};
