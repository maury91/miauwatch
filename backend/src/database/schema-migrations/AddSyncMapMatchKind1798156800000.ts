import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What the files of a sync map are: the same movie, or each a file of the same episode. The
 * column may be there already: servers that ran a build from before the release have it.
 */
export class AddSyncMapMatchKind1798156800000 implements MigrationInterface {
  name = 'AddSyncMapMatchKind1798156800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('sync_map', 'matchKind')) return;
    await queryRunner.query(
      `ALTER TABLE "sync_map" ADD COLUMN "matchKind" varchar(8) NOT NULL DEFAULT ('movie')`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sync_map" DROP COLUMN "matchKind"`);
  }
}
