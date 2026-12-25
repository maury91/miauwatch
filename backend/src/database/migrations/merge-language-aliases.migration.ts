import { ContentSource } from '@entities/content-source.entity';
import { streamLanguageCode } from '@utils/stream-language.util';

import type { Migration } from './migration.types';

/** The codes recorded as they were before `streamLanguageCode` mapped them. */
const ALIASES = ['nb', 'nn', 'ice', 'scr', 'scc', 'mac', 'alb', 'baq'];

/**
 * Probed tracks were recorded under codes now read as another one: Bokmål and Nynorsk (`no`), and
 * three-letter forms such as `alb` (`sq`). Rename those recorded, so a viewer's language finds them.
 */
export const mergeLanguageAliases: Migration = async ({ db, logger }) => {
  const sources = await db
    .getRepository(ContentSource)
    .createQueryBuilder('cs')
    .select(['cs.id', 'cs.audioLangProbed', 'cs.subLangProbed'])
    .where(
      ['audio_lang_probed', 'sub_lang_probed']
        .flatMap(column => ALIASES.map(code => `cs.${column} LIKE '%"${code}"%'`))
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
  logger.info('Migrations', `Renamed the probed languages of ${sources.length} sources`);
};
