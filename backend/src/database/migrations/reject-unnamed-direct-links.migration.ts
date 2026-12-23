import { ContentSource } from '@entities/content-source.entity';
import { isVideoFile } from '@services/source/video-files';

import type { Migration } from './migration.types';

/**
 * Direct links were stored under the wrong line of what their addon says ("Hindi") or a name cut
 * short, with no video's extension. Opening one always ends in it being judged a fake, but until
 * then it takes a place among the sources tried. Judge them now: the next search stores the same
 * links again under their files' names.
 */
export const rejectUnnamedDirectLinks: Migration = async ({ db, logger }) => {
  const links = await db.getRepository(ContentSource).find({
    where: { transport: 'http' },
    select: ['id', 'filename', 'hasVideo'],
  });
  let rejected = 0;
  for (const { id, filename, hasVideo } of links) {
    if (hasVideo === false || !filename || isVideoFile(filename)) continue;
    if (await db.getContentSourceRepository().setHasVideo(id, false)) rejected++;
  }
  if (rejected) logger.info('Migrations', `Set aside ${rejected} wrongly named direct links`);
};
