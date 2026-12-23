import { ContentSource } from '@entities/content-source.entity';
import { MediaProbe } from '@entities/media-probe.entity';
import { lowerCaseTags, mergeLanguages, probedLanguages } from '@utils/stream-language.util';

import type { Migration } from './migration.types';

/**
 * Files that spell their tags in capitals (`LANGUAGE`) were stored as probed and read as untagged.
 * Rewrite those probes as they are stored from now on, and record on their sources the languages
 * they name in place of `und`, which stays only when a file of the source has an untagged track.
 */
export const lowercaseProbeTags: Migration = async ({ db, logger }) => {
  const probes = db.getMediaProbeRepository();
  const languages = new Map<number, { audio: string[]; subtitles: string[] }>();
  const rewritten = new Map<number, Array<{ filePath: string; result: string }>>();
  for (const { sourceId, filePath, result } of await probes.all()) {
    let probe;
    try {
      probe = JSON.parse(result);
    } catch {
      continue;
    }
    const changed = lowerCaseTags(probe);
    if (changed)
      rewritten.set(sourceId, [
        ...(rewritten.get(sourceId) ?? []),
        { filePath, result: JSON.stringify(probe) },
      ]);
    const { audio, subtitles } = probedLanguages(probe);
    const all = languages.get(sourceId);
    languages.set(sourceId, {
      audio: mergeLanguages(all?.audio, audio) ?? [],
      subtitles: mergeLanguages(all?.subtitles, subtitles) ?? [],
    });
  }
  const named = (current: string[] | null | undefined, probed: string[]) =>
    mergeLanguages(
      current?.filter(language => language !== 'und'),
      probed
    );
  for (const [sourceId, files] of rewritten)
    await db.transaction(async manager => {
      for (const { filePath, result } of files)
        await manager.update(MediaProbe, { sourceId, filePath }, { result });
      const source = await manager.findOne(ContentSource, {
        select: ['id', 'audioLangProbed', 'subLangProbed'],
        where: { id: sourceId },
      });
      if (!source) return;
      const { audio, subtitles } = languages.get(sourceId)!;
      await manager.update(ContentSource, sourceId, {
        audioLangProbed: named(source.audioLangProbed, audio),
        subLangProbed: named(source.subLangProbed, subtitles),
      });
    });
  if (rewritten.size)
    logger.info('Migrations', `Corrected the audio languages of ${rewritten.size} sources`);
};
