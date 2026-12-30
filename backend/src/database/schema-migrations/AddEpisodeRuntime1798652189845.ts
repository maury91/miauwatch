import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Each episode's length in minutes, to hold files to a bitrate limit. Filled in from the catalog
 * whenever a season is read, which playback does first. Written by hand: the generated version
 * copies the whole table.
 */
export class AddEpisodeRuntime1798652189845 implements MigrationInterface {
  name = 'AddEpisodeRuntime1798652189845';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "episode" ADD COLUMN "runtime" integer`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "episode" DROP COLUMN "runtime"`);
  }
}
