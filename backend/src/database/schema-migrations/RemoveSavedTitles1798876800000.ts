import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Titles can no longer be saved. Those saved before that are on a watchlist become its downloads;
 * the others go when the libraries are reconciled. media-load drops the claims that kept them, so
 * they are recorded as still to be claimed.
 */
export class RemoveSavedTitles1798876800000 implements MigrationInterface {
  name = 'RemoveSavedTitles1798876800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "profile_library" SET "state" = 'reserved' WHERE "origin" = 'manual' AND "state" IN ('downloading', 'ready')`
    );
    await queryRunner.query(`ALTER TABLE "profile_library" DROP COLUMN "savedAt"`);
    await queryRunner.query(`ALTER TABLE "profile_library" DROP COLUMN "notice"`);
    await queryRunner.query(`ALTER TABLE "profile_library" DROP COLUMN "origin"`);
    // What these told of saved titles means nothing any more
    await queryRunner.query(
      `DELETE FROM "notification" WHERE "type" IN ('library_ready', 'library_waiting', 'library_too_large')`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "profile_library" ADD COLUMN "origin" varchar(16) NOT NULL DEFAULT ('watchlist')`
    );
    await queryRunner.query(`ALTER TABLE "profile_library" ADD COLUMN "notice" varchar(8)`);
    await queryRunner.query(`ALTER TABLE "profile_library" ADD COLUMN "savedAt" datetime`);
    await queryRunner.query(`UPDATE "profile_library" SET "savedAt" = "createdAt"`);
  }
}
